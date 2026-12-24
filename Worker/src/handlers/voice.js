import { ALLOWED_ORIGIN, CORS_METHODS } from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { decoder, logErr, readJson, readLimited, response } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { ensureSchema } from "../db/schema.js";
import {
  execStt,
  execTts,
  getMediaConfig,
  mediaCanPay,
  mediaCharge,
  mediaCost,
  resolveMedia,
  systemFreeKey
} from "../services/media.js";

function cleanSttText(raw) {
  return String(raw || "").replace(/<\|[^|<>]{1,64}\|>/g, " ").replace(/\s+/g, " ").trim();
}

const VOICE_CFG_KEY = "voice_billing";
const TTS_MAX_BODY = 65536;
const STT_MAX_BODY = 10 * 1024 * 1024;
const DEFAULT_FISH_VOICE = "6d23d3209d6849e0b24ddae6f734afe9"; // Екатерина (официальный русский голос Fish Audio)
const DEFAULT_DG_VOICE = "flux-olga-ru";                       // Ольга (русский голос Deepgram Flux TTS)

const DEFAULT_CFG = {
  enabled: true,
  stt_base: 50,
  tts_per_100: 50,
  multiplier: 1,
  tts_model: "auto",
  stt_model: "auto",
  voice_id: DEFAULT_FISH_VOICE,
  dg_voice: DEFAULT_DG_VOICE
};

const ALLOWED_TTS = new Set([
  "auto",
  "deepgram:flux",
  "fish-audio/s3-pro:free",
  "fish-audio/s3-pro",
  "fish-audio/s2.1-pro-free:free",
  "fish-audio/s2.1-pro"
]);
const ALLOWED_STT = new Set([
  "auto",
  "deepgram:nova-3",
  "whisper-large-v3-turbo",
  "whisper-large-v3",
  "fish-audio/transcribe-2-pro:free",
  "fish-audio/transcribe-2-pro"
]);

let _vCfgCache = { ts: 0, val: null };

function normVoiceCfg(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const num = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  const ttsM = typeof o.tts_model === "string" && ALLOWED_TTS.has(o.tts_model.trim()) ? o.tts_model.trim() : DEFAULT_CFG.tts_model;
  const sttM = typeof o.stt_model === "string" && ALLOWED_STT.has(o.stt_model.trim()) ? o.stt_model.trim() : DEFAULT_CFG.stt_model;
  const rawVid = typeof o.voice_id === "string" ? o.voice_id.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) : DEFAULT_FISH_VOICE;
  const rawDgV = typeof o.dg_voice === "string" ? o.dg_voice.trim() : DEFAULT_DG_VOICE;
  const dgVoice = /^flux-[a-z0-9-]{2,48}$/i.test(rawDgV) ? rawDgV.toLowerCase() : DEFAULT_DG_VOICE;
  return {
    enabled: o.enabled !== false,
    stt_base: Math.round(num(o.stt_base, DEFAULT_CFG.stt_base, 0, 100000)),
    tts_per_100: Math.round(num(o.tts_per_100, DEFAULT_CFG.tts_per_100, 0, 100000)),
    multiplier: Math.round(num(o.multiplier, DEFAULT_CFG.multiplier, 0, 100) * 100) / 100,
    tts_model: ttsM,
    stt_model: sttM,
    voice_id: rawVid,
    dg_voice: dgVoice
  };
}

export async function getVoiceConfig(env, force) {
  const now = Date.now();
  if (!force && _vCfgCache.val && now - _vCfgCache.ts < 30000) return _vCfgCache.val;
  let cfg = Object.assign({}, DEFAULT_CFG);
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(VOICE_CFG_KEY).first();
    if (row && row.value) cfg = normVoiceCfg(JSON.parse(row.value));
  } catch {}
  _vCfgCache = { ts: now, val: cfg };
  return cfg;
}

export async function getVoicePublicStatus(env) {
  const cfg = await getVoiceConfig(env);
  const hasDg = !!(env.VOICE_DEEPGRAM_KEY && String(env.VOICE_DEEPGRAM_KEY).trim());
  const hasGroq = !!(env.VOICE_GROQ_KEY && String(env.VOICE_GROQ_KEY).trim());
  const hasOr = !!(env.VOICE_OPENROUTER_KEY && String(env.VOICE_OPENROUTER_KEY).trim());
  // бесплатный резерв тоже делает функцию доступной даже без платных системных ключей
  const media = await getMediaConfig(env);
  const freeStt = !!(media.free.stt.model && systemFreeKey(env, media.free.stt.provider));
  const freeTts = !!(media.free.tts.model && systemFreeKey(env, media.free.tts.provider));
  const sttLabel = (cfg.stt_model === "deepgram:nova-3" || (cfg.stt_model === "auto" && hasDg))
    ? "Deepgram Nova-3"
    : (hasGroq ? "Groq Whisper" : (hasOr ? "OpenRouter STT" : ""));
  const ttsLabel = (cfg.tts_model === "deepgram:flux" || (cfg.tts_model === "auto" && hasDg))
    ? "Deepgram Flux"
    : (hasOr ? "OpenRouter Audio" : "");
  return {
    enabled: cfg.enabled,
    stt: cfg.enabled && (hasDg || hasGroq || hasOr || freeStt),
    tts: cfg.enabled && (hasDg || hasOr || freeTts),
    stt_label: sttLabel,
    tts_label: ttsLabel,
    stt_credits: calcSttCredits(cfg),
    tts_per_100_credits: calcTtsCredits(cfg, 100)
  };
}

function calcSttCredits(cfg) {
  if (!cfg.stt_base) return 0;
  return Math.max(1, Math.round(cfg.stt_base));
}

function calcTtsCredits(cfg, chars) {
  if (!cfg.tts_per_100) return 0;
  const units = Math.max(1, Math.ceil((chars || 1) / 100));
  return Math.max(1, Math.round(units * cfg.tts_per_100));
}

/* Порядок источников для голоса: если выбранный источник отвечает ошибкой (нет модели,
   неверный формат, отказ провайдера), пробуем следующий — системный → свой ключ → бесплатный. */
async function voicePlanChain(env, userId, fn, opts) {
  const list = [];
  const skip = [];
  for (let i = 0; i < 4; i++) {
    const plan = await resolveMedia(env, userId, fn, Object.assign({}, opts, { skip: skip.slice() }));
    if (!plan || plan.source === "none" || skip.indexOf(plan.source) >= 0) break;
    list.push(plan);
    skip.push(plan.source);
  }
  return list;
}

function mediaHeaders(contentType, plan) {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": CORS_METHODS,
    "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
    "Access-Control-Expose-Headers": "X-Media-Source, X-Media-Model",
    "Vary": "Origin",
    "X-Media-Source": (plan && plan.source) || "none",
    "X-Media-Model": (plan && plan.model) || ""
  };
}

function unavailableResponse(fn, plan) {
  const what = fn === "stt" ? "распознавание речи" : "озвучку";
  const msg = plan.reason === "no_system_key"
    ? "Ваш API не поддерживает " + what + ", а системный ключ для бесплатной версии не настроен."
    : "Ваш API не поддерживает " + what + ", и бесплатная версия недоступна. Добавьте свой API-ключ OpenRouter / OpenAI / Groq или оформите подписку.";
  return response({ error: msg, code: "no_media", source: "none", reason: plan.reason }, 503);
}

export async function handleVoice(request, env, url, ctx) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    await ensureSchema(env);

    // Админ-эндпоинт: просмотр и настройка голосового ассистента
    if (url.pathname === "/admin/voice-config") {
      if (!a.isAdmin) return response({ error: "Forbidden" }, 403);
      const keys = {
        deepgram: !!(env.VOICE_DEEPGRAM_KEY && String(env.VOICE_DEEPGRAM_KEY).trim()),
        groq: !!(env.VOICE_GROQ_KEY && String(env.VOICE_GROQ_KEY).trim()),
        openrouter: !!(env.VOICE_OPENROUTER_KEY && String(env.VOICE_OPENROUTER_KEY).trim())
      };
      if (request.method === "GET") {
        const cfg = await getVoiceConfig(env, true);
        const media = await getMediaConfig(env, true);
        return response({ config: cfg, keys, free: media.free });
      }
      if (request.method === "PUT") {
        const body = await readJson(request);
        if (!body) return response({ error: "Некорректный формат запроса" }, 400);
        const cfg = normVoiceCfg(body);
        await env.DB.prepare(`
          INSERT INTO app_config (key, value, updated_at)
          VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key)
          DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        `).bind(VOICE_CFG_KEY, JSON.stringify(cfg)).run();
        _vCfgCache = { ts: Date.now(), val: cfg };
        return response({ ok: true, config: cfg, keys });
      }
      return response({ error: "Method not allowed" }, 405);
    }

    if (request.method !== "POST") return response({ error: "Method not allowed" }, 405);

    const cfg = await getVoiceConfig(env);
    if (!cfg.enabled) {
      return response({ error: "Голосовой режим отключён администратором", code: "disabled" }, 403);
    }
    if (await rateLimited(env, "voice:" + a.userId)) {
      return response({ error: "Слишком много голосовых запросов. Подождите немного.", code: "rate" }, 429);
    }

    /* ---------- POST /voice/stt ---------- */
    if (url.pathname === "/voice/stt") {
      const bodyBuf = await readLimited(request, STT_MAX_BODY);
      if (!bodyBuf) return response({ error: "Аудиозапись слишком большая", code: "too_large" }, 413);
      let parsed = null;
      try { parsed = JSON.parse(decoder.decode(bodyBuf)); } catch {}
      const audioObj = parsed && parsed.input_audio && typeof parsed.input_audio === "object" ? parsed.input_audio : null;
      const audioData = audioObj && typeof audioObj.data === "string" ? audioObj.data.trim() : "";
      const audioFmt = audioObj && typeof audioObj.format === "string" ? audioObj.format.toLowerCase().replace(/[^a-z0-9]/g, "") : "webm";
      const turnId = parsed && typeof parsed.turn_id === "string" ? parsed.turn_id : "";
      if (!audioData) return response({ error: "Пустая аудиозапись", code: "bad_request" }, 400);

      const plans = await voicePlanChain(env, a.userId, "stt", { voiceCfg: cfg, isAdmin: a.isAdmin });
      if (!plans.length) {
        return unavailableResponse("stt", await resolveMedia(env, a.userId, "stt", { voiceCfg: cfg, isAdmin: a.isAdmin }));
      }

      let lastErr = null, noCredits = null;
      for (const plan of plans) {
        const baseCredits = plan.source === "system" ? Math.max(1, Math.round(cfg.stt_base || 0)) : 0;
        const { cost, coefficient } = await mediaCost(env, plan, "voice", baseCredits);
        const pay = mediaCanPay(plan, cost);
        if (!pay.ok) { noCredits = pay; continue; }   // свой ключ или бесплатный резерв могут сработать без кредитов

        let res;
        try {
          res = await execStt(plan, { audioData, audioFmt, language: "ru" });
        } catch (e) {
          logErr("voice.stt", e);
          lastErr = { error: "Сервис распознавания речи недоступен", status: 502, source: plan.source };
          continue;
        }
        if (res.error) {
          lastErr = { error: res.error, status: res.status, source: plan.source };
          continue;
        }

        if (cost > 0) {
          const p = mediaCharge(env, a.userId, plan, {
            cost, coefficient, category: "voice", baseCredits,
            provider: "voice-" + plan.provider, model: plan.model,
            units: Math.ceil(audioData.length / 1024), kind: "stt", turnId
          });
          if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
        }

        return new Response(JSON.stringify({
          text: cleanSttText(res.text),
          source: plan.source,
          reason: plan.reason,
          provider: plan.provider,
          model: plan.model
        }), { status: 200, headers: mediaHeaders("application/json", plan) });
      }
      if (noCredits) {
        return response({
          error: "Недостаточно VEYRA Credits для распознавания речи. Пополните баланс или добавьте свой API-ключ.",
          code: "no_credits",
          balance: noCredits.balance
        }, 402);
      }
      {
        const st = lastErr && lastErr.status && lastErr.status >= 400 && lastErr.status < 600 ? lastErr.status : 502;
        return response({
          error: (lastErr && lastErr.error) || "Сервис распознавания речи недоступен",
          code: "upstream",
          source: lastErr ? lastErr.source : "none"
        }, st);
      }
    }

    /* ---------- POST /voice/tts ---------- */
    if (url.pathname === "/voice/tts") {
      const bodyBuf = await readLimited(request, TTS_MAX_BODY);
      if (!bodyBuf) return response({ error: "Текст для озвучки слишком длинный", code: "too_large" }, 413);
      let parsed = null;
      try { parsed = JSON.parse(decoder.decode(bodyBuf)); } catch {}
      const input = parsed && typeof parsed.input === "string" ? parsed.input.trim().slice(0, 1500) : "";
      const turnId = parsed && typeof parsed.turn_id === "string" ? parsed.turn_id : "";
      if (!input) return response({ error: "Пустой текст для озвучки", code: "bad_request" }, 400);

      const plans = await voicePlanChain(env, a.userId, "tts", { voiceCfg: cfg, isAdmin: a.isAdmin });
      if (!plans.length) {
        return unavailableResponse("tts", await resolveMedia(env, a.userId, "tts", { voiceCfg: cfg, isAdmin: a.isAdmin }));
      }

      let lastErr = null, noCredits = null;
      for (const plan of plans) {
        const baseCredits = plan.source === "system" ? calcTtsCredits(cfg, input.length) : 0;
        const { cost, coefficient } = await mediaCost(env, plan, "voice", baseCredits);
        const pay = mediaCanPay(plan, cost);
        if (!pay.ok) { noCredits = pay; continue; }

        const voice = (parsed && typeof parsed.voice === "string" && parsed.voice.trim())
          || (plan.provider === "deepgram" ? cfg.dg_voice : cfg.voice_id) || "";
        let res;
        try {
          res = await execTts(plan, {
            input,
            voice,
            format: parsed && (parsed.response_format === "wav" || parsed.response_format === "pcm") ? parsed.response_format : "mp3"
          });
        } catch (e) {
          logErr("voice.tts", e);
          lastErr = { error: "Сервис озвучки недоступен", status: 502, source: plan.source };
          continue;
        }
        if (res.error) {
          lastErr = { error: res.error, status: res.status, source: plan.source };
          continue;
        }

        if (cost > 0) {
          const p = mediaCharge(env, a.userId, plan, {
            cost, coefficient, category: "voice", baseCredits,
            provider: "voice-" + plan.provider, model: plan.model,
            units: input.length, kind: "tts", turnId,
            meta: { chars: input.length }
          });
          if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
        }

        return new Response(res.bytes, { status: 200, headers: mediaHeaders(res.mime || "audio/mpeg", plan) });
      }
      if (noCredits) {
        return response({
          error: "Недостаточно VEYRA Credits для озвучки. Пополните баланс или добавьте свой API-ключ.",
          code: "no_credits",
          balance: noCredits.balance
        }, 402);
      }
      {
        const st = lastErr && lastErr.status && lastErr.status >= 400 && lastErr.status < 600 ? lastErr.status : 502;
        return response({
          error: (lastErr && lastErr.error) || "Сервис озвучки недоступен",
          code: "upstream",
          source: lastErr ? lastErr.source : "none"
        }, st);
      }
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("voice", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
