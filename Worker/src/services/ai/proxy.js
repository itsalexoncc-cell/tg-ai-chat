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
import { getProviderSecret, hasProviderSecret } from "../../config/secrets.js";
import { decoder, encoder, readLimited, response } from "../../core/http.js";
import { rateLimited } from "../../core/rateLimit.js";
import { loadManaged } from "../managed.js";
import { getCoefficientsConfig, listCatalogModels } from "../catalog.js";
import { releaseHold, reserveCredits, settleUsage, getUserCredits, normTierId } from "../credits.js";
import { runPreflightGuardrails } from "../guardrails.js";
import { checkProFeatureAccess } from "../routing.js";
import {
  clampMaxOut,
  estimateInputTokens,
  extractModelNames,
  extractUsageFromEvent,
  requestedMaxOut
} from "./usage.js";
import { createAdminTraceRecorder, extractRequestTraceId } from "../adminTrace.js";

const FREE_TTS_MODELS = new Set(["fish-audio/s3-pro:free", "fish-audio/s2.1-pro-free:free"]);
const FREE_STT_MODELS = new Set(["fish-audio/transcribe-2-pro:free"]);
const ALLOWED_TTS_MODELS = new Set(["fish-audio/s3-pro:free", "fish-audio/s2.1-pro-free:free", "fish-audio/s3-pro", "gpt-4o-mini-tts", "tts-1", "tts-1-hd"]);
const ALLOWED_STT_MODELS = new Set(["fish-audio/transcribe-2-pro:free", "fish-audio/transcribe-2-pro", "whisper-large-v3-turbo", "whisper-large-v3", "whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe"]);
const SAFE_ROUTED_TEXT_FALLBACKS = new Set([
  "openrouter|openrouter/free",
  "groq|llama-3.3-70b-versatile",
  "gemini|gemini-2.5-flash-lite",
  "gemini|gemini-2.5-flash",
  "openrouter|google/gemini-2.5-flash-lite",
  "openrouter|openai/gpt-4.1-nano",
  "openrouter|openai/gpt-4o-mini",
  "deepseek|deepseek-chat",
  "openai|gpt-4o-mini"
]);
const VOICE_TTS_MAX_BODY = 65536;
const VOICE_STT_MAX_BODY = 10 * 1024 * 1024;

function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function managedProxy(request, env, userId, url, ctx, isAdmin = false) {
  const reqProv = String(url.searchParams.get("provider") || "").trim().toLowerCase();
  const isRouted = url.searchParams.get("routed") === "1";
  let d = null;
  let adminDirect = false;
  let routedCatalogOk = false;

  // Для администратора Worker автоматически подставляет свои секреты напрямую (без хранения ключа на клиенте)
  if (isAdmin && reqProv) {
    const pMeta = PROVIDER_META[reqProv];
    if (!pMeta) return response({ error: "Неизвестный провайдер", code: "bad_request" }, 400);
    const secKey = getProviderSecret(env, reqProv);
    if (!secKey) return response({ error: "Секрет провайдера не настроен в Cloudflare Worker", code: "not_configured" }, 503);
    d = { provider: reqProv, key: secKey, base: pMeta.base, models: [], billing: false };
    adminDirect = true;
  } else {
    d = await loadManaged(env, userId);
    if (!d) return response({ error: "Системное подключение не настроено", code: "no_managed" }, 404);
    if ((d.use_worker_key || !d.key) && hasProviderSecret(env, d.provider)) {
      d = Object.assign({}, d, { key: getProviderSecret(env, d.provider) });
    }
    // Для системной авто-маршрутизации проверяем, что выбранная модель активна в каталоге и настроен секрет провайдера
    if (isRouted && url.searchParams.get("model")) {
      const reqModel = url.searchParams.get("model");
      const catModels = await listCatalogModels(env);
      const hit = catModels.find(m => m.id === reqModel && m.status !== "deprecated" && (!reqProv || m.provider === reqProv));
      if (hit && PROVIDER_META[hit.provider] && hasProviderSecret(env, hit.provider)) {
        if (hit.type === "image") {
          const cr = await getUserCredits(env, userId, d, isAdmin);
          const access = checkProFeatureAccess({ isAdmin, hasManaged: true, tier: normTierId(cr && cr.tier, "basic"), intent: "generate_image" });
          if (!access.allowed) {
            return response({ error: access.message, code: access.code, required_tiers: access.required_tiers || ["pro", "ultra"] }, 403);
          }
        }
        d = Object.assign({}, d, {
          provider: hit.provider,
          key: getProviderSecret(env, hit.provider),
          base: PROVIDER_META[hit.provider].base
        });
        routedCatalogOk = true;
      } else if (reqProv && PROVIDER_META[reqProv] && hasProviderSecret(env, reqProv) && SAFE_ROUTED_TEXT_FALLBACKS.has(reqProv + "|" + reqModel)) {
        d = Object.assign({}, d, {
          provider: reqProv,
          key: getProviderSecret(env, reqProv),
          base: PROVIDER_META[reqProv].base
        });
        routedCatalogOk = true;
      }
    }
  }

  const meta = PROVIDER_META[d.provider] || { type: "oai", base: "" };
  // Для серверного секрета админа или маршрутизатора всегда используем официальный базовый URL провайдера
  const base = String(((adminDirect || routedCatalogOk) ? meta.base : (d.base || meta.base)) || "").replace(/\/+$/, "");
  if (!/^https:\/\//i.test(base)) return response({ error: "Некорректный адрес провайдера", code: "server" }, 500);

  const op = url.searchParams.get("op");
  const isGenOp = op === "chat" || op === "responses" || op === "conversations";
  let model = url.searchParams.get("model") || "";
  const voiceTurn = url.searchParams.get("vturn") || "";
  const slotName = (url.searchParams.get("slot") || "").trim().slice(0, 48);
  const decModel = (url.searchParams.get("dec_model") || "").trim().slice(0, 120);
  const decEngine = (url.searchParams.get("dec_engine") || "").trim().slice(0, 48);
  const chatId = (url.searchParams.get("chat_id") || "").trim().slice(0, 80);
  const chatTitle = (url.searchParams.get("chat_title") || "").trim().slice(0, 80);
  let target, init;
  let genParsed = null;
  let billing = { enabled: false, hold: 0, freeMode: false };
  let reqChars = 0;

  if (op === "balance") {
    if (d.provider === "deepseek") {
      try {
        const up = await fetch(base + "/user/balance", { headers: { Authorization: "Bearer " + d.key } });
        if (!up.ok) return response({ error: "DeepSeek HTTP " + up.status, code: "upstream" }, up.status);
        const j = await up.json();
        const text = (j.balance_infos || []).map(b => b.total_balance + " " + b.currency).join(" · ") || "—";
        return response({ ok: true, provider: "deepseek", text });
      } catch {
        return response({ error: "DeepSeek недоступен", code: "upstream" }, 502);
      }
    }
    if (d.provider === "openrouter") {
      try {
        const headers = { Authorization: "Bearer " + d.key };
        if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
        let up = await fetch(base + "/credits", { headers });
        if (up.ok) {
          const j = await up.json();
          const cd = j && j.data;
          if (cd && cd.total_credits != null) {
            const rem = Number(cd.total_credits) - Number(cd.total_usage || 0);
            return response({ ok: true, provider: "openrouter", text: "$" + rem.toFixed(2) });
          }
        }
        up = await fetch(base + "/key", { headers });
        if (!up.ok) return response({ error: "OpenRouter HTTP " + up.status, code: "upstream" }, up.status);
        const j = await up.json();
        const kd = j && j.data;
        const text = kd && kd.limit_remaining != null
          ? "$" + Number(kd.limit_remaining).toFixed(2)
          : ("потрачено $" + Number((kd && kd.usage) || 0).toFixed(2));
        return response({ ok: true, provider: "openrouter", text });
      } catch {
        return response({ error: "OpenRouter недоступен", code: "upstream" }, 502);
      }
    }
    return response({ error: "Баланс не поддерживается этим провайдером", code: "bad_request" }, 400);
  }

  if (op === "models") {
    if (meta.type === "anthropic") {
      target = base + "/v1/models?limit=100";
      init = { method: "GET", headers: { "x-api-key": d.key, "anthropic-version": "2023-06-01" } };
    } else if (meta.type === "gemini") {
      target = base + "/models?pageSize=200";
      init = { method: "GET", headers: { "x-goog-api-key": d.key } };
    } else {
      const headers = d.key ? { Authorization: "Bearer " + d.key } : {};
      if (d.provider === "openrouter" && env.APP_URL) {
        headers["HTTP-Referer"] = env.APP_URL;
        headers["X-Title"] = "AI Chat";
      }
      target = base + "/models";
      init = { method: "GET", headers };
    }
  } else if (isGenOp) {
    if (!isAdmin && await rateLimited(env, "chat:" + userId)) return response({ error: "Слишком много запросов. Подождите немного.", code: "rate" }, 429);
    const len = parseInt(request.headers.get("Content-Length") || "0");
    if (len > PROXY_MAX_BODY) return response({ error: "Запрос слишком большой: вложения и переписка весят больше " + Math.round(PROXY_MAX_BODY / 1048576) + " МБ", code: "too_large" }, 413);
    // читаем тело целиком с жёстким ограничением: без заголовка Content-Length (chunked) лимит иначе не сработал бы
    let bodyBuf = await readLimited(request, PROXY_MAX_BODY);
    if (!bodyBuf) return response({ error: "Запрос слишком большой: вложения и переписка весят больше " + Math.round(PROXY_MAX_BODY / 1048576) + " МБ", code: "too_large" }, 413);

    // небольшие запросы разбираем целиком; большие (с вложениями) не копируем в память лишний раз
    let parsed = null, rawModels = null;
    const bodyBytes = bodyBuf.byteLength;
    const whitelist = (!isAdmin && !routedCatalogOk && env.ENFORCE_MODELS !== "0" && Array.isArray(d.models) && d.models.length) ? d.models : null;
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

    // Pre-flight Guardrails: проверка на спам/абьюз перед отправкой на мастер-ключи Worker
    if (!isAdmin && parsed) {
      try {
        const coeffCfg = await getCoefficientsConfig(env);
        if (coeffCfg && coeffCfg.guardrails && coeffCfg.guardrails.enabled) {
          let probeText = "";
          if (Array.isArray(parsed.messages) && parsed.messages.length) {
            const last = parsed.messages[parsed.messages.length - 1];
            probeText = typeof last.content === "string"
              ? last.content
              : (Array.isArray(last.content) ? last.content.map(x => (x && x.text) || "").join(" ") : "");
          } else if (Array.isArray(parsed.contents) && parsed.contents.length) {
            const last = parsed.contents[parsed.contents.length - 1];
            probeText = Array.isArray(last.parts) ? last.parts.map(x => (x && x.text) || "").join(" ") : "";
          } else if (Array.isArray(parsed.input) && parsed.input.length) {
            const last = parsed.input[parsed.input.length - 1];
            probeText = typeof last.content === "string" ? last.content : "";
          }
          const guard = runPreflightGuardrails(probeText, coeffCfg.guardrails);
          if (!guard.allowed) {
            return response({ error: guard.reason, code: guard.code }, 400);
          }
        }
      } catch {}
    }

    // проверка баланса VEYRA Credits (или квоты Free) и атомарный резерв перед отправкой провайдеру
    const strict = env.STRICT_HOLD !== "0";
    const estIn = parsed ? estimateInputTokens(parsed) : BIG_BODY_EST_TOKENS;
    const outReq = parsed ? requestedMaxOut(parsed) : 0;
    const want = strict ? estIn + (outReq || DEFAULT_OUT_EST) : HOLD_AMOUNT;
    billing = await reserveCredits(env, userId, d, want, strict ? estIn : 0, isAdmin);
    if (billing.enabled && billing.insufficient) {
      const msg = billing.freeMode
        ? "Исчерпан лимит тарифа Free (5 000 кредитов в день / 15 000 в неделю). Пополните баланс или дождитесь обновления лимита."
        : "Недостаточно VC на балансе. Пополните баланс или примените промокод.";
      return response({
        error: msg,
        code: "no_credits",
        balance: billing.balance,
        free_mode: !!billing.freeMode,
        free_daily_remaining: billing.free_daily_remaining,
        free_weekly_remaining: billing.free_weekly_remaining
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
      // Ограничение максимальной цены и cost_tier для OpenRouter в режиме «Авто»
      if (d.provider === "openrouter") {
        const effModel = String(parsed.model || model || "").trim().toLowerCase();
        const isImgModal = Array.isArray(parsed.modalities) && parsed.modalities.includes("image");
        const rawMaxPrice = Number(url.searchParams.get("max_price"));
        if (!isImgModal && Number.isFinite(rawMaxPrice) && rawMaxPrice > 0) {
          const prevProv = (parsed.provider && typeof parsed.provider === "object" && !Array.isArray(parsed.provider)) ? parsed.provider : {};
          parsed.provider = Object.assign({}, prevProv, {
            max_price: { prompt: rawMaxPrice, completion: rawMaxPrice }
          });
          changed = true;
        }
        if (effModel === "openrouter/auto" && !parsed.cost_tier) {
          parsed.cost_tier = "low";
          changed = true;
        }
      }
      if (changed) bodyBuf = encoder.encode(JSON.stringify(parsed)).buffer;
      genParsed = parsed;
    }

    const headers = { "Content-Type": "application/json" };
    if (d.provider === "openrouter" && env.APP_URL) {
      headers["HTTP-Referer"] = env.APP_URL;
      headers["X-Title"] = "AI Chat";
    }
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
  } else if (op === "tts") {
    if (meta.type !== "oai") {
      return response({ error: "Озвучка не поддерживается этим провайдером", code: "bad_request" }, 400);
    }
    if (!isAdmin && await rateLimited(env, "voice:" + userId)) {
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
    const whitelist = (!isAdmin && env.ENFORCE_MODELS !== "0" && Array.isArray(d.models) && d.models.length) ? d.models : null;
    if (!isAdmin && !ALLOWED_TTS_MODELS.has(ttsModel) && (!whitelist || whitelist.indexOf(ttsModel) < 0)) {
      return response({ error: "Эта модель озвучки недоступна", code: "bad_request" }, 400);
    }
    if (!isAdmin && !FREE_TTS_MODELS.has(ttsModel)) {
      const check = await reserveCredits(env, userId, d, 0, 1, false);
      if (check.enabled && check.insufficient) {
        return response({ error: "Недостаточно VC на балансе.", code: "no_credits", balance: check.balance }, 402);
      }
      if (check.hold > 0) await releaseHold(env, userId, check.hold);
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
    if (!isAdmin && await rateLimited(env, "voice:" + userId)) {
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
    const whitelist = (!isAdmin && env.ENFORCE_MODELS !== "0" && Array.isArray(d.models) && d.models.length) ? d.models : null;
    if (!isAdmin && !ALLOWED_STT_MODELS.has(sttModel) && (!whitelist || whitelist.indexOf(sttModel) < 0)) {
      return response({ error: "Эта модель распознавания недоступна", code: "bad_request" }, 400);
    }
    if (!isAdmin && !FREE_STT_MODELS.has(sttModel)) {
      const check = await reserveCredits(env, userId, d, 0, 1, false);
      if (check.enabled && check.insufficient) {
        return response({ error: "Недостаточно VC на балансе.", code: "no_credits", balance: check.balance }, 402);
      }
      if (check.hold > 0) await releaseHold(env, userId, check.hold);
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

  const trace = (isGenOp || op === "tts" || op === "stt")
    ? createAdminTraceRecorder(env, { userId, isAdmin }, {
        traceId: extractRequestTraceId(request, url, genParsed),
        sourceMode: "managed",
        routingType: isRouted ? "system_auto" : (voiceTurn ? "voice" : "manual"),
        initialProvider: d.provider,
        initialModel: model,
        seqBase: 200
      })
    : null;

  const tUp0 = Date.now();
  if (trace) {
    trace.addEvent({
      stage: "provider_request",
      operation: `proxy:${op}`,
      provider: d.provider,
      model,
      status: "ok",
      meta: isRouted ? { routed: true } : {}
    });
  }

  let up;
  try {
    up = await fetch(target, init);
  } catch {
    if (billing.enabled) await releaseHold(env, userId, billing.hold);
    if (trace) {
      trace.addEvent({
        stage: "provider_error",
        operation: `proxy:${op}`,
        provider: d.provider,
        model,
        status: "error",
        duration_ms: Date.now() - tUp0,
        reason: "Провайдер ИИ недоступен (сетевой сбой)"
      });
      trace.setSummary({ final_provider: d.provider, final_model: model, error_reason: "Провайдер ИИ недоступен" });
      await trace.flush(ctx);
    }
    return response({ error: "Провайдер ИИ недоступен", code: "upstream" }, 502);
  }

  // Авто-переключение при исчерпании дневного/минутного лимита бесплатных моделей OpenRouter (openrouter/free, *:free)
  const isOrFreeChat = op === "chat" && d.provider === "openrouter" && (model === "openrouter/free" || /:free$/i.test(model));
  if (isOrFreeChat && !up.ok && (up.status === 429 || up.status === 502 || up.status === 503 || up.status === 529) && genParsed) {
    let origErrText = "";
    try { origErrText = await up.text(); } catch {}
    const origModel = model;
    const origStatus = up.status;
    if (trace) {
      trace.addEvent({
        stage: "provider_error",
        operation: "proxy:chat",
        provider: "openrouter",
        model: origModel,
        status: "error",
        duration_ms: Date.now() - tUp0,
        reason: `HTTP ${origStatus}${origErrText ? ": " + origErrText.slice(0, 180) : ""}`
      });
    }
    const fbCands = [];
    const groqKey = getProviderSecret(env, "groq");
    if (groqKey && PROVIDER_META.groq) {
      fbCands.push({ provider: "groq", model: "llama-3.3-70b-versatile", key: groqKey, base: PROVIDER_META.groq.base });
    }
    if (d.key && PROVIDER_META.openrouter) {
      fbCands.push({ provider: "openrouter", model: "google/gemini-2.5-flash-lite", key: d.key, base: PROVIDER_META.openrouter.base });
      fbCands.push({ provider: "openrouter", model: "openai/gpt-4.1-nano", key: d.key, base: PROVIDER_META.openrouter.base });
      fbCands.push({ provider: "openrouter", model: "openai/gpt-4o-mini", key: d.key, base: PROVIDER_META.openrouter.base });
    }
    const oaiKey = getProviderSecret(env, "openai");
    if (oaiKey && PROVIDER_META.openai) {
      fbCands.push({ provider: "openai", model: "gpt-4o-mini", key: oaiKey, base: PROVIDER_META.openai.base });
    }

    let recovered = false;
    for (const cand of fbCands) {
      const tFb0 = Date.now();
      if (trace) {
        trace.addEvent({
          stage: "model_switch",
          operation: "proxy:chat_failover",
          provider: cand.provider,
          model: cand.model,
          status: "fallback",
          reason: `Переключение после HTTP ${origStatus} на бесплатной модели ${origModel}`
        });
      }
      try {
        const fbBody = Object.assign({}, genParsed, { model: cand.model });
        delete fbBody.provider;
        delete fbBody.cost_tier;
        if (cand.provider !== "openrouter") {
          delete fbBody.reasoning;
          delete fbBody.plugins;
          delete fbBody.transforms;
          delete fbBody.route;
          delete fbBody.models;
          delete fbBody.modalities;
          if (!STREAM_USAGE_PROVS.has(cand.provider)) delete fbBody.stream_options;
        }
        const fbHeaders = { "Content-Type": "application/json", Authorization: "Bearer " + cand.key };
        if (cand.provider === "openrouter" && env.APP_URL) {
          fbHeaders["HTTP-Referer"] = env.APP_URL;
          fbHeaders["X-Title"] = "AI Chat";
        }
        const fbUp = await fetch(cand.base.replace(/\/+$/, "") + "/chat/completions", {
          method: "POST",
          headers: fbHeaders,
          body: JSON.stringify(fbBody)
        });
        if (fbUp.ok && fbUp.body) {
          up = fbUp;
          d = Object.assign({}, d, { provider: cand.provider });
          model = cand.model;
          recovered = true;
          if (trace) {
            trace.addEvent({
              stage: "provider_response",
              operation: "proxy:chat_failover",
              provider: cand.provider,
              model: cand.model,
              status: "ok",
              duration_ms: Date.now() - tFb0,
              reason: `Успешный ответ резервной модели вместо ${origModel}`
            });
            trace.setSummary({ final_provider: cand.provider, final_model: cand.model });
          }
          break;
        }
        if (trace) {
          trace.addEvent({
            stage: "provider_error",
            operation: "proxy:chat_failover",
            provider: cand.provider,
            model: cand.model,
            status: "error",
            duration_ms: Date.now() - tFb0,
            reason: `HTTP ${fbUp.status} на резервной модели`
          });
        }
      } catch (fbErr) {
        if (trace) {
          trace.addEvent({
            stage: "provider_error",
            operation: "proxy:chat_failover",
            provider: cand.provider,
            model: cand.model,
            status: "error",
            duration_ms: Date.now() - tFb0,
            reason: (fbErr && fbErr.message) ? String(fbErr.message) : "Сбой резервной модели"
          });
        }
      }
    }

    if (!recovered) {
      if (billing.enabled) await releaseHold(env, userId, billing.hold);
      if (trace) {
        trace.setSummary({
          final_provider: "openrouter",
          final_model: origModel,
          error_reason: `HTTP ${origStatus} (${origModel})`
        });
        await trace.flush(ctx);
      }
      if (/free-models-per-day/i.test(origErrText)) {
        return response({
          error: "Исчерпан дневной лимит бесплатных моделей OpenRouter (50 запросов/день при балансе < $5). Пополните баланс OpenRouter или выберите другую модель.",
          code: "rate"
        }, 429);
      }
      return new Response(origErrText, {
        status: up.status,
        headers: {
          "Content-Type": up.headers.get("Content-Type") || "application/json",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
          "Access-Control-Allow-Methods": CORS_METHODS,
          "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data, X-Trace-Id",
          "Vary": "Origin"
        }
      });
    }
    if (trace) {
      await trace.flush(ctx);
    }
  } else if (trace) {
    if (up.ok) {
      trace.addEvent({
        stage: "provider_response",
        operation: `proxy:${op}`,
        provider: d.provider,
        model,
        status: "ok",
        duration_ms: Date.now() - tUp0,
        meta: { http_status: up.status }
      });
      trace.setSummary({ final_provider: d.provider, final_model: model });
    } else {
      trace.addEvent({
        stage: "provider_error",
        operation: `proxy:${op}`,
        provider: d.provider,
        model,
        status: "error",
        duration_ms: Date.now() - tUp0,
        reason: `HTTP ${up.status}`
      });
      trace.setSummary({ final_provider: d.provider, final_model: model, error_reason: `HTTP ${up.status}` });
    }
    await trace.flush(ctx);
  }

  const corsHeaders = {
    "Content-Type": up.headers.get("Content-Type") || "application/json",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": CORS_METHODS,
    "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data, X-Trace-Id",
    "Access-Control-Expose-Headers": "X-Final-Provider, X-Final-Model",
    "X-Final-Provider": d.provider || "",
    "X-Final-Model": model || "",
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
    const acc = { inTok: 0, outTok: 0, outChars: 0, cacheReadTok: 0, cacheCreateTok: 0, got: false };
    try { extractUsageFromEvent(JSON.parse(rawText), meta.type, acc); } catch {}
    const settleP = settleUsage(env, {
      userId, hold: billing.hold, unlimited: !!billing.unlimited, freeMode: !!billing.freeMode, tier: billing.tier, provider: d.provider, model,
      promptTokens: acc.inTok, completionTokens: acc.outTok, cachedTokens: acc.cacheReadTok || 0,
      reqChars, outChars: acc.outChars, gotUsage: acc.got, status: "ok", voiceTurn,
      slot: slotName, decisionModel: decModel, decisionEngine: decEngine, chatId, chatTitle
    });
    if (ctx && ctx.waitUntil) ctx.waitUntil(settleP);
    else await settleP;
    return new Response(rawText, { status: up.status, headers: corsHeaders });
  }

  // Стриминг: отдаём чанки мгновенно, параллельно перехватываем usage и фиксируем списание при завершении/отмене
  const reader = up.body.getReader();
  const sseDec = new TextDecoder();
  let sseBuf = "";
  const acc = { inTok: 0, outTok: 0, outChars: 0, cacheReadTok: 0, cacheCreateTok: 0, got: false };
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
      userId, hold: billing.hold, unlimited: !!billing.unlimited, freeMode: !!billing.freeMode, tier: billing.tier, provider: d.provider, model,
      promptTokens: acc.inTok, completionTokens: acc.outTok, cachedTokens: acc.cacheReadTok || 0,
      reqChars, outChars: acc.outChars, gotUsage: acc.got, status: st || "ok", voiceTurn,
      slot: slotName, decisionModel: decModel, decisionEngine: decEngine, chatId, chatTitle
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
