import { ALLOWED_ORIGIN, CORS_METHODS } from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { decoder, logErr, readJson, readLimited, response } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { ensureSchema } from "../db/schema.js";
import { loadManaged } from "../services/managed.js";
import { normVoiceTurn, recordTurnSpendTx } from "../services/credits.js";
import { getCreditCoefficients } from "../services/billingConfig.js";
import { getUserCredits } from "../services/credits.js";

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
  const sttLabel = (cfg.stt_model === "deepgram:nova-3" || (cfg.stt_model === "auto" && hasDg))
    ? "Deepgram Nova-3"
    : (hasGroq ? "Groq Whisper" : (hasOr ? "Transcribe 2 Pro" : ""));
  const ttsLabel = (cfg.tts_model === "deepgram:flux" || (cfg.tts_model === "auto" && hasDg))
    ? "Deepgram Flux"
    : (hasOr ? "S3 Pro" : "");
  return {
    enabled: cfg.enabled,
    stt: cfg.enabled && (hasDg || hasGroq || hasOr),
    tts: cfg.enabled && (hasDg || hasOr),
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

function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function applyVoiceCoefficient(env, userId, baseCost) {
  if (!baseCost) return { cost: 0, tier: "basic", coefficient: 1 };
  const credits = await getUserCredits(env, userId, null);
  const tier = ["free", "basic", "pro", "ultra"].includes(credits.tier) ? credits.tier : "basic";
  const coefficients = await getCreditCoefficients(env);
  const coefficient = Number(coefficients[tier] && coefficients[tier].voice) || 1;
  return { cost: Math.max(1, Math.ceil(baseCost * coefficient)), tier, coefficient };
}

async function checkCreditsForVoice(env, userId, need, isAdmin) {
  if (isAdmin) return { ok: true, unlimited: true, balance: 0, freeAdmin: true };
  if (need <= 0) return { ok: true, unlimited: false, balance: 0 };
  let row = await env.DB.prepare(
    "SELECT balance, reserved, COALESCE(unlimited, 0) AS unlimited FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();
  if (!row) {
    const md = await loadManaged(env, userId);
    if (md) {
      const initCr = Math.max(0, Number(md.initial_credits != null ? md.initial_credits : md.limit) || 0);
      await env.DB.prepare(
        "INSERT OR IGNORE INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, updated_at) VALUES (?, ?, 0, ?, 0, 0, ?)"
      ).bind(userId, initCr, initCr, Date.now()).run();
      row = await env.DB.prepare(
        "SELECT balance, reserved, COALESCE(unlimited, 0) AS unlimited FROM user_balances WHERE telegram_user_id = ?"
      ).bind(userId).first();
    }
  }
  if (!row) return { ok: false, unlimited: false, balance: 0 };
  if (Number(row.unlimited) === 1) return { ok: true, unlimited: true, balance: 0 };
  const bal = Math.max(0, Number(row.balance) || 0);
  const avail = bal - Math.max(0, Number(row.reserved) || 0);
  return { ok: avail >= need, unlimited: false, balance: bal };
}

async function chargeVoiceCredits(env, userId, credits, unlimited, info) {
  if (credits <= 0) return;
  const now = Date.now();
  try {
    let balAfter = -1;
    if (unlimited) {
      await env.DB.prepare(
        "UPDATE user_balances SET total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(credits, now, userId).run();
    } else {
      await env.DB.prepare(
        "UPDATE user_balances SET balance = MAX(0, balance - ?), total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(credits, credits, now, userId).run();
      const row = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
      balAfter = row ? Math.max(0, Number(row.balance) || 0) : 0;
    }
    await env.DB.prepare(
      "INSERT INTO usage_logs (id, user_id, provider, model, prompt_tokens, completion_tokens, credits_charged, cost_usd, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'ok', ?)"
    ).bind(crypto.randomUUID(), userId, info.provider, info.model, info.inUnits || 0, info.outUnits || 0, credits, now).run();

    await recordTurnSpendTx(env, {
      userId,
      turnId: info.turnId || "",
      credits,
      balAfter,
      unlimited,
      now,
      part: Object.assign({ kind: info.kind, voice: info.kind, provider: info.provider, model: info.model }, info.meta || {})
    });
  } catch (e) {
    logErr("voice_charge", e);
  }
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
        return response({ config: cfg, keys });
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
      return response({ error: "Серверный голосовой режим отключён администратором", code: "disabled" }, 403);
    }
    if (await rateLimited(env, "voice:" + a.userId)) {
      return response({ error: "Слишком много голосовых запросов. Подождите немного.", code: "rate" }, 429);
    }

    const dgKey = String(env.VOICE_DEEPGRAM_KEY || "").trim();
    const groqKey = String(env.VOICE_GROQ_KEY || "").trim();
    const orKey = String(env.VOICE_OPENROUTER_KEY || "").trim();
    const mimeMap = { wav: "audio/wav", mp3: "audio/mpeg", webm: "audio/webm", ogg: "audio/ogg", m4a: "audio/mp4" };

    /* ---------- POST /voice/stt ---------- */
    if (url.pathname === "/voice/stt") {
      if (!dgKey && !groqKey && !orKey) {
        return response({ error: "Серверный ключ для распознавания речи не настроен", code: "not_configured" }, 503);
      }
      const bodyBuf = await readLimited(request, STT_MAX_BODY);
      if (!bodyBuf) return response({ error: "Аудиозапись слишком большая", code: "too_large" }, 413);
      let parsed = null;
      try { parsed = JSON.parse(decoder.decode(bodyBuf)); } catch {}
      const audioObj = parsed && parsed.input_audio && typeof parsed.input_audio === "object" ? parsed.input_audio : null;
      const audioData = audioObj && typeof audioObj.data === "string" ? audioObj.data.trim() : "";
      const audioFmt = audioObj && typeof audioObj.format === "string" ? audioObj.format.toLowerCase().replace(/[^a-z0-9]/g, "") : "webm";
      const turnId = normVoiceTurn(parsed && parsed.turn_id);
      if (!audioData) return response({ error: "Пустая аудиозапись", code: "bad_request" }, 400);

      const voiceCost = await applyVoiceCoefficient(env, a.userId, calcSttCredits(cfg));
      const cost = voiceCost.cost;
      const chk = await checkCreditsForVoice(env, a.userId, cost, a.isAdmin);
      if (!chk.ok) {
        return response({
          error: "Недостаточно VEYRA Credits для голосового режима. Пополните баланс или добавьте свой API-ключ Groq / OpenRouter.",
          code: "no_credits",
          balance: chk.balance
        }, 402);
      }

      const wantDg = cfg.stt_model === "deepgram:nova-3" || (cfg.stt_model === "auto" && !!dgKey);
      const wantGroq = !wantDg && (cfg.stt_model === "auto" || /^whisper/i.test(cfg.stt_model)) && !!groqKey;

      /* --- Deepgram Nova-3 STT --- */
      if (wantDg) {
        if (!dgKey) return response({ error: "Ключ VOICE_DEEPGRAM_KEY не задан", code: "not_configured" }, 503);
        let bytes;
        try { bytes = b64ToUint8(audioData); } catch {
          return response({ error: "Некорректные аудиоданные", code: "bad_request" }, 400);
        }
        let up;
        try {
          up = await fetch("https://api.deepgram.com/v1/listen?model=nova-3&language=ru&smart_format=true", {
            method: "POST",
            headers: {
              Authorization: "Token " + dgKey,
              "Content-Type": mimeMap[audioFmt] || "audio/webm"
            },
            body: bytes
          });
        } catch {
          return response({ error: "Deepgram STT недоступен", code: "upstream" }, 502);
        }
        if (!up.ok) {
          let errMsg = "Deepgram STT HTTP " + up.status;
          try { const j = await up.json(); errMsg = j.err_msg || j.message || errMsg; } catch {}
          return response({ error: errMsg, code: "upstream" }, up.status);
        }
        let transcript = "";
        try {
          const j = await up.json();
          transcript = cleanSttText((j && j.results && j.results.channels && j.results.channels[0] && j.results.channels[0].alternatives && j.results.channels[0].alternatives[0] && j.results.channels[0].alternatives[0].transcript) || "");
        } catch {}
        if (cost > 0 && !chk.freeAdmin) {
          const p = chargeVoiceCredits(env, a.userId, cost, chk.unlimited, {
            kind: "stt",
            turnId,
            provider: "voice-deepgram",
            model: "nova-3",
            inUnits: Math.ceil(audioData.length / 1024),
            outUnits: 0,
            meta: { base_credits: calcSttCredits(cfg), tier: voiceCost.tier, coefficient: voiceCost.coefficient, category: "voice" }
          });
          if (ctx && ctx.waitUntil) ctx.waitUntil(p);
          else await p;
        }
        return response({ text: transcript });
      }

      /* --- Groq Whisper или OpenRouter STT --- */
      let target, init, providerName, modelName;
      if (wantGroq) {
        let bytes;
        try { bytes = b64ToUint8(audioData); } catch {
          return response({ error: "Некорректные аудиоданные", code: "bad_request" }, 400);
        }
        modelName = cfg.stt_model === "auto" ? "whisper-large-v3-turbo" : cfg.stt_model;
        providerName = "voice-groq";
        const form = new FormData();
        form.append("file", new Blob([bytes], { type: mimeMap[audioFmt] || "audio/webm" }), "audio." + (audioFmt || "webm"));
        form.append("model", modelName);
        form.append("language", "ru");
        target = "https://api.groq.com/openai/v1/audio/transcriptions";
        init = { method: "POST", headers: { Authorization: "Bearer " + groqKey }, body: form };
      } else {
        if (!orKey) return response({ error: "Ключ VOICE_OPENROUTER_KEY не задан", code: "not_configured" }, 503);
        modelName = (cfg.stt_model === "auto" || /^whisper|^deepgram:/i.test(cfg.stt_model)) ? "fish-audio/transcribe-2-pro:free" : cfg.stt_model;
        providerName = "voice-openrouter";
        const headers = { "Content-Type": "application/json", Authorization: "Bearer " + orKey };
        if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
        target = "https://openrouter.ai/api/v1/audio/transcriptions";
        init = { method: "POST", headers, body: JSON.stringify({ model: modelName, input_audio: { data: audioData, format: audioFmt || "webm" } }) };
      }

      let up;
      try { up = await fetch(target, init); } catch {
        return response({ error: "Сервис распознавания речи недоступен", code: "upstream" }, 502);
      }

      if (up.ok && cost > 0 && !chk.freeAdmin) {
        const p = chargeVoiceCredits(env, a.userId, cost, chk.unlimited, {
          kind: "stt",
          turnId,
          provider: providerName,
          model: modelName,
          inUnits: Math.ceil(audioData.length / 1024),
          outUnits: 0,
          meta: { base_credits: calcSttCredits(cfg), tier: voiceCost.tier, coefficient: voiceCost.coefficient, category: "voice" }
        });
        if (ctx && ctx.waitUntil) ctx.waitUntil(p);
        else await p;
      }

      if (up.ok) {
        const rawText = await up.text();
        try {
          const j = JSON.parse(rawText);
          if (j && typeof j.text === "string") {
            j.text = cleanSttText(j.text);
            return response(j, up.status);
          }
        } catch {}
        return new Response(rawText, {
          status: up.status,
          headers: {
            "Content-Type": up.headers.get("Content-Type") || "application/json",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
            "Access-Control-Allow-Methods": CORS_METHODS,
            "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
            "Vary": "Origin"
          }
        });
      }

      return new Response(up.body, {
        status: up.status,
        headers: {
          "Content-Type": up.headers.get("Content-Type") || "application/json",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
          "Access-Control-Allow-Methods": CORS_METHODS,
          "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
          "Vary": "Origin"
        }
      });
    }

    /* ---------- POST /voice/tts ---------- */
    if (url.pathname === "/voice/tts") {
      if (!dgKey && !orKey) {
        return response({ error: "Серверный ключ для озвучки не настроен", code: "not_configured" }, 503);
      }
      const bodyBuf = await readLimited(request, TTS_MAX_BODY);
      if (!bodyBuf) return response({ error: "Текст для озвучки слишком длинный", code: "too_large" }, 413);
      let parsed = null;
      try { parsed = JSON.parse(decoder.decode(bodyBuf)); } catch {}
      const input = parsed && typeof parsed.input === "string" ? parsed.input.trim().slice(0, 1500) : "";
      const turnId = normVoiceTurn(parsed && parsed.turn_id);
      if (!input) return response({ error: "Пустой текст для озвучки", code: "bad_request" }, 400);

      const ttsBase = calcTtsCredits(cfg, input.length);
      const ttsCost = await applyVoiceCoefficient(env, a.userId, ttsBase);
      const cost = ttsCost.cost;
      const chk = await checkCreditsForVoice(env, a.userId, cost, a.isAdmin);
      if (!chk.ok) {
        return response({
          error: "Недостаточно VEYRA Credits для озвучки. Пополните баланс или добавьте свой ключ OpenRouter.",
          code: "no_credits",
          balance: chk.balance
        }, 402);
      }

      const wantDgTts = cfg.tts_model === "deepgram:flux" || (cfg.tts_model === "auto" && !!dgKey);

      /* --- Deepgram Flux TTS (/v2/speak) --- */
      if (wantDgTts) {
        if (!dgKey) return response({ error: "Ключ VOICE_DEEPGRAM_KEY не задан", code: "not_configured" }, 503);
        const dgModel = cfg.dg_voice || DEFAULT_DG_VOICE;
        let up;
        try {
          up = await fetch("https://api.deepgram.com/v2/speak?model=" + encodeURIComponent(dgModel) + "&encoding=mp3", {
            method: "POST",
            headers: {
              Authorization: "Token " + dgKey,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ text: input })
          });
        } catch {
          return response({ error: "Deepgram TTS недоступен", code: "upstream" }, 502);
        }

        if (up.ok && cost > 0 && !chk.freeAdmin) {
          const p = chargeVoiceCredits(env, a.userId, cost, chk.unlimited, {
            kind: "tts",
            turnId,
            provider: "voice-deepgram",
            model: dgModel,
            inUnits: input.length,
            outUnits: 0,
            meta: { chars: input.length, base_credits: ttsBase, tier: ttsCost.tier, coefficient: ttsCost.coefficient, category: "voice" }
          });
          if (ctx && ctx.waitUntil) ctx.waitUntil(p);
          else await p;
        }

        return new Response(up.body, {
          status: up.status,
          headers: {
            "Content-Type": up.headers.get("Content-Type") || "audio/mpeg",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
            "Access-Control-Allow-Methods": CORS_METHODS,
            "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
            "Vary": "Origin"
          }
        });
      }

      /* --- OpenRouter Fish Audio TTS --- */
      if (!orKey) return response({ error: "Ключ VOICE_OPENROUTER_KEY не задан", code: "not_configured" }, 503);
      const modelName = (!cfg.tts_model || cfg.tts_model === "auto" || cfg.tts_model === "deepgram:flux")
        ? "fish-audio/s3-pro:free"
        : cfg.tts_model;
      const headers = { "Content-Type": "application/json", Authorization: "Bearer " + orKey };
      if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
      const payload = {
        model: modelName,
        input,
        response_format: parsed && (parsed.response_format === "wav" || parsed.response_format === "pcm") ? parsed.response_format : "mp3"
      };
      const vid = (parsed && typeof parsed.voice === "string" && parsed.voice.trim()) || cfg.voice_id || "";
      if (vid) payload.voice = vid;

      let up;
      try {
        up = await fetch("https://openrouter.ai/api/v1/audio/speech", {
          method: "POST",
          headers,
          body: JSON.stringify(payload)
        });
        if (up.status === 400 && payload.voice) {
          delete payload.voice;
          up = await fetch("https://openrouter.ai/api/v1/audio/speech", {
            method: "POST",
            headers,
            body: JSON.stringify(payload)
          });
        }
      } catch {
        return response({ error: "Сервис озвучки недоступен", code: "upstream" }, 502);
      }

      if (up.ok && cost > 0 && !chk.freeAdmin) {
        const p = chargeVoiceCredits(env, a.userId, cost, chk.unlimited, {
          kind: "tts",
          turnId,
          provider: "voice-openrouter",
          model: modelName,
          inUnits: input.length,
          outUnits: 0,
          meta: { chars: input.length, base_credits: ttsBase, tier: ttsCost.tier, coefficient: ttsCost.coefficient, category: "voice" }
        });
        if (ctx && ctx.waitUntil) ctx.waitUntil(p);
        else await p;
      }

      return new Response(up.body, {
        status: up.status,
        headers: {
          "Content-Type": up.headers.get("Content-Type") || "audio/mpeg",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
          "Access-Control-Allow-Methods": CORS_METHODS,
          "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
          "Vary": "Origin"
        }
      });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("voice", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
