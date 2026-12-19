import {
  ALLOWED_ORIGIN,
  BIG_BODY_EST_TOKENS,
  CORS_METHODS,
  DEFAULT_OUT_EST,
  HOLD_AMOUNT,
  PARSE_MAX,
  PROXY_MAX_BODY
} from "../../config/constants.js";
import { PROVIDER_META, STREAM_USAGE_PROVS } from "../../config/providers.js";
import { decoder, encoder, readLimited, response } from "../../core/http.js";
import { rateLimited } from "../../core/rateLimit.js";
import { loadManaged } from "../managed.js";
import { releaseHold, reserveCredits, settleUsage } from "../credits.js";
import {
  clampMaxOut,
  estimateInputTokens,
  extractModelNames,
  extractUsageFromEvent,
  requestedMaxOut
} from "./usage.js";

export async function managedProxy(request, env, userId, url, ctx) {
  const d = await loadManaged(env, userId);
  if (!d) return response({ error: "Системное подключение не настроено", code: "no_managed" }, 404);

  const meta = PROVIDER_META[d.provider] || { type: "oai", base: "" };
  const base = String(d.base || meta.base || "").replace(/\/+$/, "");
  if (!/^https:\/\//i.test(base)) return response({ error: "Некорректный адрес провайдера", code: "server" }, 500);

  const op = url.searchParams.get("op");
  const isGenOp = op === "chat" || op === "responses" || op === "conversations";
  let model = url.searchParams.get("model") || "";
  let target, init;
  let billing = { enabled: false, hold: 0 };
  let reqChars = 0;

  if (op === "models") {
    if (meta.type === "anthropic") {
      target = base + "/v1/models?limit=100";
      init = { method: "GET", headers: { "x-api-key": d.key, "anthropic-version": "2023-06-01" } };
    } else if (meta.type === "gemini") {
      target = base + "/models?pageSize=200";
      init = { method: "GET", headers: { "x-goog-api-key": d.key } };
    } else {
      target = base + "/models";
      init = { method: "GET", headers: d.key ? { Authorization: "Bearer " + d.key } : {} };
    }
  } else if (isGenOp) {
    if (await rateLimited(env, "chat:" + userId)) return response({ error: "Слишком много запросов. Подождите немного.", code: "rate" }, 429);
    const len = parseInt(request.headers.get("Content-Length") || "0");
    if (len > PROXY_MAX_BODY) return response({ error: "Запрос слишком большой: вложения и переписка весят больше " + Math.round(PROXY_MAX_BODY / 1048576) + " МБ", code: "too_large" }, 413);
    // читаем тело целиком с жёстким ограничением: без заголовка Content-Length (chunked) лимит иначе не сработал бы
    let bodyBuf = await readLimited(request, PROXY_MAX_BODY);
    if (!bodyBuf) return response({ error: "Запрос слишком большой: вложения и переписка весят больше " + Math.round(PROXY_MAX_BODY / 1048576) + " МБ", code: "too_large" }, 413);

    // небольшие запросы разбираем целиком; большие (с вложениями) не копируем в память лишний раз
    let parsed = null, rawModels = null;
    const bodyBytes = bodyBuf.byteLength;
    const whitelist = (env.ENFORCE_MODELS !== "0" && Array.isArray(d.models) && d.models.length) ? d.models : null;
    if (bodyBytes <= PARSE_MAX) {
      try {
        const txt = decoder.decode(bodyBuf);
        reqChars = txt.length;
        const pj = JSON.parse(txt);
        if (pj && typeof pj === "object" && !Array.isArray(pj)) parsed = pj;
      } catch {}
    } else {
      reqChars = Math.min(bodyBytes, 400000);
      if (whitelist && meta.type !== "gemini") {
        try { rawModels = extractModelNames(decoder.decode(bodyBuf)); } catch { rawModels = []; }
      }
    }

    // белый список моделей: проверяем и модель из адреса, и модель из тела запроса
    if (whitelist) {
      const bodyModels = parsed ? (typeof parsed.model === "string" ? [parsed.model] : []) : (rawModels || []);
      const all = (model ? [model] : []).concat(bodyModels);
      const needBody = meta.type !== "gemini";
      if (!all.length || (needBody && !bodyModels.length) || all.some(x => whitelist.indexOf(x) < 0)) {
        return response({ error: "Эта модель недоступна для вашего подключения", code: "bad_request" }, 400);
      }
    }
    if (!model) {
      if (parsed && typeof parsed.model === "string") model = parsed.model;
      else if (rawModels && rawModels[0]) model = rawModels[0];
    }

    // проверка баланса VEYRA Credits и атомарный резерв перед отправкой провайдеру
    const strict = env.STRICT_HOLD !== "0";
    const estIn = parsed ? estimateInputTokens(parsed) : BIG_BODY_EST_TOKENS;
    const outReq = parsed ? requestedMaxOut(parsed) : 0;
    const want = strict ? estIn + (outReq || DEFAULT_OUT_EST) : HOLD_AMOUNT;
    billing = await reserveCredits(env, userId, d, want, strict ? estIn : 0);
    if (billing.enabled && billing.insufficient) {
      return response({
        error: "Недостаточно VEYRA Credits на балансе. Пополните баланс или примените промокод.",
        code: "no_credits",
        balance: billing.balance
      }, 402);
    }

    if (parsed) {
      let changed = false;
      // потолок вывода по остатку баланса: только если клиент сам задал max_tokens (иначе поведение модели не трогаем)
      if (strict && billing.enabled && !billing.unlimited && !parsed.thinking) {
        const cap = Math.max(256, (billing.available || 0) - estIn);
        if (clampMaxOut(parsed, cap)) changed = true;
      }
      // для Chat Completions OpenAI-совместимых провайдеров просим usage в стриме (в /responses и /conversations это поле не используется)
      if (op === "chat" && billing.enabled && meta.type === "oai" && STREAM_USAGE_PROVS.has(d.provider) && parsed.stream && !parsed.stream_options) {
        parsed.stream_options = { include_usage: true };
        changed = true;
      }
      if (changed) bodyBuf = encoder.encode(JSON.stringify(parsed)).buffer;
    }

    const headers = { "Content-Type": "application/json" };
    if (op === "responses") {
      target = base + "/responses";
      if (d.key) headers.Authorization = "Bearer " + d.key;
    } else if (op === "conversations") {
      target = base + "/conversations";
      headers["Accept"] = "text/event-stream";
      if (d.key) headers.Authorization = "Bearer " + d.key;
    } else if (meta.type === "anthropic") {
      target = base + "/v1/messages";
      headers["x-api-key"] = d.key;
      headers["anthropic-version"] = "2023-06-01";
    } else if (meta.type === "gemini") {
      if (!/^[\w.\-]{1,100}$/.test(model)) {
        await releaseHold(env, userId, billing.hold);
        return response({ error: "Некорректная модель", code: "bad_request" }, 400);
      }
      target = base + "/models/" + encodeURIComponent(model) + ":streamGenerateContent?alt=sse";
      headers["x-goog-api-key"] = d.key;
    } else {
      target = base + "/chat/completions";
      if (d.key) headers.Authorization = "Bearer " + d.key;
    }
    init = { method: "POST", headers, body: bodyBuf };
  } else {
    return response({ error: "Неизвестная операция", code: "bad_request" }, 400);
  }

  let up;
  try {
    up = await fetch(target, init);
  } catch {
    if (billing.enabled) await releaseHold(env, userId, billing.hold);
    return response({ error: "Провайдер ИИ недоступен", code: "upstream" }, 502);
  }

  const corsHeaders = {
    "Content-Type": up.headers.get("Content-Type") || "application/json",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": CORS_METHODS,
    "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
    "Vary": "Origin"
  };

  if (!billing.enabled || !isGenOp) {
    return new Response(up.body, { status: up.status, headers: corsHeaders });
  }

  // ошибка провайдера — ничего не списываем, возвращаем резерв
  if (!up.ok || !up.body) {
    await releaseHold(env, userId, billing.hold);
    return new Response(up.body, { status: up.status, headers: corsHeaders });
  }

  const ct = String(up.headers.get("Content-Type") || "");
  if (/application\/json/i.test(ct)) {
    const rawText = await up.text();
    const acc = { inTok: 0, outTok: 0, outChars: 0, got: false };
    try { extractUsageFromEvent(JSON.parse(rawText), meta.type, acc); } catch {}
    const settleP = settleUsage(env, {
      userId, hold: billing.hold, unlimited: !!billing.unlimited, provider: d.provider, model,
      promptTokens: acc.inTok, completionTokens: acc.outTok,
      reqChars, outChars: acc.outChars, gotUsage: acc.got, status: "ok"
    });
    if (ctx && ctx.waitUntil) ctx.waitUntil(settleP);
    else await settleP;
    return new Response(rawText, { status: up.status, headers: corsHeaders });
  }

  // Стриминг: отдаём чанки мгновенно, параллельно перехватываем usage и фиксируем списание при завершении/отмене
  const reader = up.body.getReader();
  const sseDec = new TextDecoder();
  let sseBuf = "";
  const acc = { inTok: 0, outTok: 0, outChars: 0, got: false };
  let settled = false;

  const parseSseBuf = (flush) => {
    const lines = sseBuf.split(/\r?\n/);
    sseBuf = flush ? "" : (lines.pop() || "");
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const v = line.slice(5).trim();
      if (!v || v === "[DONE]") continue;
      try { extractUsageFromEvent(JSON.parse(v), meta.type, acc); } catch {}
    }
  };

  const finalize = (st) => {
    if (settled) return;
    settled = true;
    try { sseBuf += sseDec.decode(); parseSseBuf(true); } catch {}
    const p = settleUsage(env, {
      userId, hold: billing.hold, unlimited: !!billing.unlimited, provider: d.provider, model,
      promptTokens: acc.inTok, completionTokens: acc.outTok,
      reqChars, outChars: acc.outChars, gotUsage: acc.got, status: st || "ok"
    });
    if (ctx && ctx.waitUntil) ctx.waitUntil(p);
  };

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finalize("ok");
          controller.close();
          return;
        }
        controller.enqueue(value);
        try {
          sseBuf += sseDec.decode(value, { stream: true });
          if (sseBuf.length > 65536) parseSseBuf(false);
          else if (sseBuf.indexOf("\n") >= 0) parseSseBuf(false);
        } catch {}
      } catch (err) {
        finalize("error");
        try { controller.error(err); } catch {}
      }
    },
    async cancel() {
      try { await reader.cancel(); } catch {}
      finalize("cancelled");
    }
  });

  return new Response(stream, { status: up.status, headers: corsHeaders });
}
