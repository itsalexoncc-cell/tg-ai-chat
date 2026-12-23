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
import { getUserCredits, releaseHold, reserveCredits, settleUsage } from "../credits.js";
import { getOpenRouterBudget } from "../billingConfig.js";
import {
  clampMaxOut,
  estimateInputTokens,
  extractModelNames,
  extractUsageFromEvent,
  requestedMaxOut
} from "./usage.js";

const FREE_TTS_MODELS = new Set(["fish-audio/s3-pro:free", "fish-audio/s2.1-pro-free:free"]);
const FREE_STT_MODELS = new Set(["fish-audio/transcribe-2-pro:free"]);
const ALLOWED_TTS_MODELS = new Set(["fish-audio/s3-pro:free", "fish-audio/s2.1-pro-free:free", "fish-audio/s3-pro", "gpt-4o-mini-tts", "tts-1", "tts-1-hd"]);
const ALLOWED_STT_MODELS = new Set(["fish-audio/transcribe-2-pro:free", "fish-audio/transcribe-2-pro", "whisper-large-v3-turbo", "whisper-large-v3", "whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe"]);
const VOICE_TTS_MAX_BODY = 65536;
const VOICE_STT_MAX_BODY = 10 * 1024 * 1024;

function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function managedProxy(request, env, userId, url, ctx) {
  const d = await loadManaged(env, userId);
  if (!d) return response({ error: "Системное подключение не настроено", code: "no_managed" }, 404);

  const meta = PROVIDER_META[d.provider] || { type: "oai", base: "" };
  const base = String(d.base || meta.base || "").replace(/\/+$/, "");
  if (!/^https:\/\//i.test(base)) return response({ error: "Некорректный адрес провайдера", code: "server" }, 500);

  const op = url.searchParams.get("op");
  const isGenOp = op === "chat" || op === "responses" || op === "conversations" || op === "image";
  let model = url.searchParams.get("model") || "";
  const voiceTurn = url.searchParams.get("vturn") || "";
  let target, init;
  let billing = { enabled: false, hold: 0 };
  let reqChars = 0;
  let billingCategory = "general";
  let fixedImageCredits = 0;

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
    // FREE/BASIC: только бесплатные OpenRouter-модели. Серверная проверка не зависит от интерфейса.
    if (d.provider === "openrouter") {
      const credits = await getUserCredits(env, userId, d);
      if (["free", "basic"].includes(credits.tier) && model && !/:free(?:$|:)/i.test(model)) {
        return response({ error: "Для тарифа FREE/BASIC доступны только бесплатные модели OpenRouter", code: "tier_model" }, 403);
      }
      const budget = await getOpenRouterBudget(env);
      const now = Date.now();
      const [day, month] = await Promise.all([
        env.DB.prepare("SELECT COALESCE(SUM(cost_usd),0) AS cost FROM usage_logs WHERE provider = 'openrouter' AND created_at >= ?").bind(now - 86400000).first(),
        env.DB.prepare("SELECT COALESCE(SUM(cost_usd),0) AS cost FROM usage_logs WHERE provider = 'openrouter' AND created_at >= ?").bind(now - 30 * 86400000).first()
      ]);
      if (budget.daily_usd > 0 && Number(day && day.cost || 0) >= budget.daily_usd) {
        return response({ error: "Дневной лимит расходов OpenRouter достигнут", code: "budget_limit" }, 503);
      }
      if (budget.monthly_usd > 0 && Number(month && month.cost || 0) >= budget.monthly_usd) {
        return response({ error: "Месячный лимит расходов OpenRouter достигнут", code: "budget_limit" }, 503);
      }
    }
    if (parsed && parsed.documentMode === true) {
      const credits = await getUserCredits(env, userId, d);
      if (credits.tier !== "ultra" && !credits.unlimited) {
        return response({ error: "Генерация документов доступна только на тарифе ULTRA", code: "tier_document" }, 403);
      }
      delete parsed.documentMode;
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
  } else if (op === "image") {
    billingCategory = "image";
    if (d.provider !== "openrouter") {
      return response({ error: "Генерация изображений через системный провайдер временно поддерживается только через OpenRouter", code: "unsupported_provider" }, 400);
    }
    if (await rateLimited(env, "image:" + userId)) {
      return response({ error: "Слишком много запросов генерации изображений", code: "rate" }, 429);
    }
    const bodyBuf = await readLimited(request, 10 * 1024 * 1024);
    if (!bodyBuf) return response({ error: "Запрос изображения слишком большой", code: "too_large" }, 413);
    let parsed = null;
    try { parsed = JSON.parse(decoder.decode(bodyBuf)); } catch {}
    if (!parsed || typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
      return response({ error: "Введите текстовый запрос для изображения", code: "bad_request" }, 400);
    }
    model = String(parsed.model || model || "").trim();
    let imageConfig = { enabled: true, base_credits: 1000, model: "" };
    try {
      const cfgRow = await env.DB.prepare("SELECT value FROM app_config WHERE key = 'image_generation_config'").first();
      if (cfgRow && cfgRow.value) imageConfig = Object.assign(imageConfig, JSON.parse(cfgRow.value));
    } catch {}
    if (imageConfig.enabled === false) return response({ error: "Генерация изображений отключена администратором", code: "disabled" }, 403);
    if (!model) model = String(imageConfig.model || "").trim();
    if (!model) return response({ error: "Модель генерации изображений не настроена", code: "not_configured" }, 503);
    if (!/^[\w.-]+\/[\w.-]+(?::[\w.-]+)?$/i.test(model)) {
      return response({ error: "Некорректный идентификатор модели", code: "bad_request" }, 400);
    }
    const fixedCredits = Math.max(1, Math.round(Number(imageConfig.base_credits) || 1000));
    fixedImageCredits = fixedCredits;
    billing = await reserveCredits(env, userId, d, fixedCredits, 1);
    if (billing.enabled && billing.insufficient) {
      return response({ error: "Недостаточно VEYRA Credits", code: "no_credits", balance: billing.balance }, 402);
    }
    const content = [{ type: "text", text: parsed.prompt.trim().slice(0, 4000) }];
    if (typeof parsed.source_image === "string" && /^data:image\/(png|jpeg|webp);base64,/i.test(parsed.source_image)) {
      content.push({ type: "image_url", image_url: { url: parsed.source_image.slice(0, 6 * 1024 * 1024) } });
    }
    const payload = {
      model,
      messages: [{ role: "user", content }],
      modalities: ["image", "text"]
    };
    const aspect = ["1:1", "16:9", "9:16"].includes(parsed.aspect) ? parsed.aspect : "1:1";
    payload.image_config = { aspect_ratio: aspect };
    const headers = { "Content-Type": "application/json", Authorization: "Bearer " + d.key };
    if (env.APP_URL) {
      headers["HTTP-Referer"] = env.APP_URL;
      headers["X-Title"] = "AI Chat";
    }
    target = base + "/chat/completions";
    init = { method: "POST", headers, body: JSON.stringify(payload) };
  } else if (op === "tts") {
    if (meta.type !== "oai") {
      return response({ error: "Озвучка не поддерживается этим провайдером", code: "bad_request" }, 400);
    }
    if (await rateLimited(env, "voice:" + userId)) {
      return response({ error: "Слишком много голосовых запросов. Подождите немного.", code: "rate" }, 429);
    }
    const bodyBuf = await readLimited(request, VOICE_TTS_MAX_BODY);
    if (!bodyBuf) return response({ error: "Текст для озвучки слишком длинный", code: "too_large" }, 413);
    let parsed = null;
    try { parsed = JSON.parse(decoder.decode(bodyBuf)); } catch {}
    if (!parsed || typeof parsed !== "object") return response({ error: "Некорректный запрос TTS", code: "bad_request" }, 400);
    const ttsModel = String(parsed.model || model || (d.provider === "openrouter" ? "fish-audio/s3-pro:free" : "gpt-4o-mini-tts")).trim();
    const input = String(parsed.input || "").trim().slice(0, 1500);
    if (!input) return response({ error: "Пустой текст для озвучки", code: "bad_request" }, 400);
    const whitelist = (env.ENFORCE_MODELS !== "0" && Array.isArray(d.models) && d.models.length) ? d.models : null;
    if (!ALLOWED_TTS_MODELS.has(ttsModel) && (!whitelist || whitelist.indexOf(ttsModel) < 0)) {
      return response({ error: "Эта модель озвучки недоступна", code: "bad_request" }, 400);
    }
    if (!FREE_TTS_MODELS.has(ttsModel)) {
      const check = await reserveCredits(env, userId, d, 0, 1);
      if (check.enabled && check.insufficient) {
        return response({ error: "Недостаточно VEYRA Credits на балансе.", code: "no_credits", balance: check.balance }, 402);
      }
    }
    const payload = {
      model: ttsModel,
      input,
      response_format: parsed.response_format === "wav" || parsed.response_format === "pcm" ? parsed.response_format : "mp3"
    };
    if (typeof parsed.voice === "string" && parsed.voice.trim()) payload.voice = parsed.voice.trim();
    const headers = { "Content-Type": "application/json" };
    if (d.key) headers.Authorization = "Bearer " + d.key;
    if (d.provider === "openrouter" && env.APP_URL) {
      headers["HTTP-Referer"] = env.APP_URL;
      headers["X-Title"] = "AI Chat";
    }
    target = base + "/audio/speech";
    init = { method: "POST", headers, body: JSON.stringify(payload) };
  } else if (op === "stt") {
    if (meta.type !== "oai") {
      return response({ error: "Распознавание речи не поддерживается этим провайдером", code: "bad_request" }, 400);
    }
    if (await rateLimited(env, "voice:" + userId)) {
      return response({ error: "Слишком много голосовых запросов. Подождите немного.", code: "rate" }, 429);
    }
    const bodyBuf = await readLimited(request, VOICE_STT_MAX_BODY);
    if (!bodyBuf) return response({ error: "Аудиозапись слишком большая", code: "too_large" }, 413);
    let parsed = null;
    try { parsed = JSON.parse(decoder.decode(bodyBuf)); } catch {}
    const audioObj = parsed && parsed.input_audio && typeof parsed.input_audio === "object" ? parsed.input_audio : null;
    const audioData = audioObj && typeof audioObj.data === "string" ? audioObj.data.trim() : "";
    const audioFmt = audioObj && typeof audioObj.format === "string" ? audioObj.format.toLowerCase().replace(/[^a-z0-9]/g, "") : "wav";
    if (!audioData) return response({ error: "Пустая аудиозапись", code: "bad_request" }, 400);
    const defaultStt = d.provider === "openrouter" ? "fish-audio/transcribe-2-pro:free" : (d.provider === "groq" ? "whisper-large-v3-turbo" : "whisper-1");
    const sttModel = String((parsed && parsed.model) || model || defaultStt).trim();
    const whitelist = (env.ENFORCE_MODELS !== "0" && Array.isArray(d.models) && d.models.length) ? d.models : null;
    if (!ALLOWED_STT_MODELS.has(sttModel) && (!whitelist || whitelist.indexOf(sttModel) < 0)) {
      return response({ error: "Эта модель распознавания недоступна", code: "bad_request" }, 400);
    }
    if (!FREE_STT_MODELS.has(sttModel)) {
      const check = await reserveCredits(env, userId, d, 0, 1);
      if (check.enabled && check.insufficient) {
        return response({ error: "Недостаточно VEYRA Credits на балансе.", code: "no_credits", balance: check.balance }, 402);
      }
    }
    target = base + "/audio/transcriptions";
    if (d.provider === "openrouter") {
      const headers = { "Content-Type": "application/json" };
      if (d.key) headers.Authorization = "Bearer " + d.key;
      if (env.APP_URL) {
        headers["HTTP-Referer"] = env.APP_URL;
        headers["X-Title"] = "AI Chat";
      }
      const payload = { model: sttModel, input_audio: { data: audioData, format: audioFmt || "wav" } };
      init = { method: "POST", headers, body: JSON.stringify(payload) };
    } else {
      let bytes;
      try { bytes = b64ToUint8(audioData); } catch {
        return response({ error: "Некорректные аудиоданные", code: "bad_request" }, 400);
      }
      const mimeMap = { wav: "audio/wav", mp3: "audio/mpeg", webm: "audio/webm", ogg: "audio/ogg", m4a: "audio/mp4" };
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: mimeMap[audioFmt] || "audio/wav" }), "audio." + (audioFmt || "wav"));
      form.append("model", sttModel);
      if (parsed && typeof parsed.language === "string" && parsed.language.trim()) {
        form.append("language", parsed.language.trim().slice(0, 8));
      }
      const headers = {};
      if (d.key) headers.Authorization = "Bearer " + d.key;
      init = { method: "POST", headers, body: form };
    }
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
    const acc = { inTok: 0, outTok: 0, outChars: 0, got: false, costUsd: null };
    try { extractUsageFromEvent(JSON.parse(rawText), meta.type, acc); } catch {}
    const settleP = settleUsage(env, {
      userId, hold: billing.hold, unlimited: !!billing.unlimited, provider: d.provider, model,
      promptTokens: acc.inTok, completionTokens: acc.outTok,
      reqChars, outChars: acc.outChars, gotUsage: acc.got, status: "ok", voiceTurn
      , category: billingCategory, apiCostUsd: acc.costUsd, fixedCredits: fixedImageCredits
    });
    if (ctx && ctx.waitUntil) ctx.waitUntil(settleP);
    else await settleP;
    return new Response(rawText, { status: up.status, headers: corsHeaders });
  }

  // Стриминг: отдаём чанки мгновенно, параллельно перехватываем usage и фиксируем списание при завершении/отмене
  const reader = up.body.getReader();
  const sseDec = new TextDecoder();
  let sseBuf = "";
  const acc = { inTok: 0, outTok: 0, outChars: 0, got: false, costUsd: null };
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
      reqChars, outChars: acc.outChars, gotUsage: acc.got, status: st || "ok", voiceTurn,
      category: billingCategory, apiCostUsd: acc.costUsd, fixedCredits: fixedImageCredits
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
