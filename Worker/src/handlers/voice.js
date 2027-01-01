import { ALLOWED_ORIGIN, CORS_METHODS } from "../config/constants.js";
import { getProviderSecret, hasProviderSecret } from "../config/secrets.js";
import { authUser } from "../core/auth.js";
import { decoder, logErr, readJson, readLimited, response } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { ensureSchema } from "../db/schema.js";
import { getFreeLimits } from "../services/billingConfig.js";
import { loadManaged } from "../services/managed.js";
import {
  computeFreeQuota,
  getUtcDayKey,
  getUtcWeekKey,
  normTierId,
  normVoiceTurn,
  recordTurnSpendTx
} from "../services/credits.js";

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
  tts_speed: 1.15,
  tts_model: "auto",
  stt_model: "auto",
  stt_fallback: "whisper-large-v3-turbo",
  tts_fallback: "fish-audio/s3-pro:free",
  voice_id: DEFAULT_FISH_VOICE,
  dg_voice: DEFAULT_DG_VOICE
};

const VALID_VOICE_MODEL_RE = /^[a-zA-Z0-9._:/-]{2,140}$/;

let _vCfgCache = { ts: 0, val: null };

export function invalidateVoiceCache() {
  _vCfgCache = { ts: 0, val: null };
}

function normVoiceModelId(raw, fallback) {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return fallback;
  if (s === "auto") return "auto";
  return VALID_VOICE_MODEL_RE.test(s) ? s : fallback;
}

function normDgSttId(raw) {
  return /^deepgram:flux/i.test(String(raw || "")) ? "deepgram:nova-3" : raw;
}

function normVoiceCfg(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const num = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  const ttsM = normVoiceModelId(o.tts_model, DEFAULT_CFG.tts_model);
  const sttM = normDgSttId(normVoiceModelId(o.stt_model, DEFAULT_CFG.stt_model));
  const sttFb = normDgSttId(normVoiceModelId(o.stt_fallback, DEFAULT_CFG.stt_fallback));
  const ttsFb = normVoiceModelId(o.tts_fallback, DEFAULT_CFG.tts_fallback);
  const rawVid = typeof o.voice_id === "string" ? o.voice_id.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) : DEFAULT_FISH_VOICE;
  const rawDgV = typeof o.dg_voice === "string" ? o.dg_voice.trim() : DEFAULT_DG_VOICE;
  const dgVoice = /^flux-[a-z0-9-]{2,48}$/i.test(rawDgV) ? rawDgV.toLowerCase() : DEFAULT_DG_VOICE;
  return {
    enabled: o.enabled !== false,
    stt_base: Math.round(num(o.stt_base, DEFAULT_CFG.stt_base, 0, 100000)),
    tts_per_100: Math.round(num(o.tts_per_100, DEFAULT_CFG.tts_per_100, 0, 100000)),
    multiplier: Math.round(num(o.multiplier, DEFAULT_CFG.multiplier, 0, 100) * 100) / 100,
    tts_speed: Math.round(num(o.tts_speed, DEFAULT_CFG.tts_speed, 0.8, 1.6) * 100) / 100,
    tts_model: ttsM,
    stt_model: sttM,
    stt_fallback: sttFb === "auto" ? "" : sttFb,
    tts_fallback: ttsFb === "auto" ? "" : ttsFb,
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

export async function getVoicePublicStatus(env, isAdmin = false) {
  const cfg = await getVoiceConfig(env);
  const hasDg = hasProviderSecret(env, "deepgram");
  const hasGroq = hasProviderSecret(env, "groq");
  const hasOr = hasProviderSecret(env, "openrouter");
  const effEnabled = cfg.enabled || !!isAdmin;
  const sttLabel = (cfg.stt_model.startsWith("deepgram:") || (cfg.stt_model === "auto" && hasDg))
    ? "Deepgram Nova-3"
    : (cfg.stt_model !== "auto" ? cfg.stt_model : (hasGroq ? "Groq Whisper" : (hasOr ? "Transcribe 2 Pro" : "")));
  const ttsLabel = (cfg.tts_model.startsWith("deepgram:") || (cfg.tts_model === "auto" && hasDg))
    ? "Deepgram Flux"
    : (cfg.tts_model !== "auto" ? cfg.tts_model : (hasOr ? "S3 Pro" : ""));
  return {
    enabled: effEnabled,
    stt: effEnabled && (hasDg || hasGroq || hasOr),
    tts: effEnabled && (hasDg || hasOr),
    byok_free_stt: effEnabled && (hasOr || hasGroq),
    byok_free_tts: effEnabled && hasOr,
    stt_label: sttLabel,
    tts_label: ttsLabel,
    tts_speed: cfg.tts_speed,
    stt_credits: isAdmin ? 0 : calcSttCredits(cfg),
    tts_per_100_credits: isAdmin ? 0 : calcTtsCredits(cfg, 100)
  };
}

function calcSttCredits(cfg) {
  if (!cfg.multiplier || !cfg.stt_base) return 0;
  return Math.max(1, Math.round(cfg.stt_base * cfg.multiplier));
}

function calcTtsCredits(cfg, chars) {
  if (!cfg.multiplier || !cfg.tts_per_100) return 0;
  const units = Math.max(1, Math.ceil((chars || 1) / 100));
  return Math.max(1, Math.round(units * cfg.tts_per_100 * cfg.multiplier));
}

function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function checkCreditsForVoice(env, userId, need, isAdmin) {
  if (isAdmin) return { ok: true, unlimited: true, freeMode: false, balance: 0, freeAdmin: true };
  if (need <= 0) return { ok: true, unlimited: false, freeMode: false, balance: 0 };
  const selSql = "SELECT balance, reserved, COALESCE(unlimited, 0) AS unlimited, COALESCE(NULLIF(tier, ''), 'basic') AS tier, COALESCE(free_day_key, '') AS free_day_key, COALESCE(free_day_spent, 0) AS free_day_spent, COALESCE(free_week_key, '') AS free_week_key, COALESCE(free_week_spent, 0) AS free_week_spent FROM user_balances WHERE telegram_user_id = ?";
  let row = await env.DB.prepare(selSql).bind(userId).first();
  if (!row) {
    const md = await loadManaged(env, userId);
    if (md) {
      const initCr = Math.max(0, Number(md.initial_credits != null ? md.initial_credits : md.limit) || 0);
      const initTier = initCr > 0 ? "basic" : "free";
      await env.DB.prepare(
        "INSERT OR IGNORE INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, updated_at) VALUES (?, ?, 0, ?, 0, 0, ?, ?)"
      ).bind(userId, initCr, initCr, initTier, Date.now()).run();
      row = await env.DB.prepare(selSql).bind(userId).first();
    }
  }
  if (!row) return { ok: false, unlimited: false, freeMode: false, balance: 0 };
  const rawTier = normTierId(row.tier, "basic");
  if (Number(row.unlimited) === 1 || rawTier === "infinity") return { ok: true, unlimited: true, freeMode: false, balance: 0 };
  const bal = Math.max(0, Number(row.balance) || 0);
  const res = Math.max(0, Number(row.reserved) || 0);
  if (rawTier === "free" || bal <= 0) {
    const limits = await getFreeLimits(env);
    const fq = computeFreeQuota(row, Date.now(), limits);
    const avail = Math.max(0, fq.available - res);
    return { ok: avail >= need, unlimited: false, freeMode: true, balance: bal };
  }
  const avail = bal - res;
  return { ok: avail >= need, unlimited: false, freeMode: false, balance: bal };
}

async function chargeVoiceCredits(env, userId, credits, unlimited, freeMode, info) {
  if (credits <= 0) return;
  const now = Date.now();
  try {
    let balAfter = -1;
    if (unlimited) {
      await env.DB.prepare(
        "UPDATE user_balances SET total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(credits, now, userId).run();
    } else if (freeMode) {
      const dayKey = getUtcDayKey(now);
      const weekKey = getUtcWeekKey(now);
      await env.DB.prepare(`
        UPDATE user_balances
        SET free_day_key = ?,
            free_day_spent = CASE WHEN free_day_key = ? THEN free_day_spent + ? ELSE ? END,
            free_week_key = ?,
            free_week_spent = CASE WHEN free_week_key = ? THEN free_week_spent + ? ELSE ? END,
            total_spent = total_spent + ?,
            updated_at = ?
        WHERE telegram_user_id = ?
      `).bind(dayKey, dayKey, credits, credits, weekKey, weekKey, credits, credits, credits, now, userId).run();
      const [row, limits] = await Promise.all([
        env.DB.prepare(
          "SELECT free_day_key, free_day_spent, free_week_key, free_week_spent FROM user_balances WHERE telegram_user_id = ?"
        ).bind(userId).first(),
        getFreeLimits(env)
      ]);
      balAfter = computeFreeQuota(row, now, limits).available;
    } else {
      await env.DB.prepare(
        "UPDATE user_balances SET balance = MAX(0, balance - ?), total_spent = total_spent + ?, tier = CASE WHEN MAX(0, balance - ?) <= 0 AND COALESCE(unlimited, 0) = 0 AND tier != 'infinity' THEN 'free' ELSE tier END, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(credits, credits, credits, now, userId).run();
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
      part: Object.assign({ kind: info.kind, voice: info.kind, provider: info.provider, model: info.model }, freeMode ? { free: true } : {}, info.meta || {})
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
        deepgram: hasProviderSecret(env, "deepgram"),
        groq: hasProviderSecret(env, "groq"),
        openrouter: hasProviderSecret(env, "openrouter")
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
    if (!cfg.enabled && !a.isAdmin) {
      return response({ error: "Серверный голосовой режим отключён администратором", code: "disabled" }, 403);
    }
    const VOICE_OVERLOAD_MSG = "Голосовой режим сейчас перегружен, попробуйте чуть позже или подключите тариф";
    const isByokFallback = !a.isAdmin && (url.searchParams.get("byok_fallback") === "1" || !(await loadManaged(env, a.userId)));

    if (!a.isAdmin && await rateLimited(env, (isByokFallback ? "voice_free:" : "voice:") + a.userId)) {
      return response({
        error: isByokFallback ? VOICE_OVERLOAD_MSG : "Слишком много голосовых запросов. Подождите немного.",
        code: isByokFallback ? "voice_overloaded" : "rate"
      }, 429);
    }

    const dgKey = getProviderSecret(env, "deepgram");
    const groqKey = getProviderSecret(env, "groq");
    const orKey = getProviderSecret(env, "openrouter");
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
      const chatId = parsed && typeof parsed.chat_id === "string" ? parsed.chat_id.trim().slice(0, 80) : "";
      const chatTitle = parsed && typeof parsed.chat_title === "string" ? parsed.chat_title.trim().slice(0, 80) : "";
      if (!audioData) return response({ error: "Пустая аудиозапись", code: "bad_request" }, 400);

      /* --- Мягкий free-tier fallback для BYOK-пользователей (без использования платных моделей и без списания Credits) --- */
      if (isByokFallback) {
        if (!orKey && !groqKey) {
          return response({ error: VOICE_OVERLOAD_MSG, code: "voice_overloaded" }, 429);
        }
        let sawRateLimit = false;
        if (orKey) {
          try {
            const headers = { "Content-Type": "application/json", Authorization: "Bearer " + orKey };
            if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
            const up = await fetch("https://openrouter.ai/api/v1/audio/transcriptions", {
              method: "POST",
              headers,
              body: JSON.stringify({ model: "fish-audio/transcribe-2-pro:free", input_audio: { data: audioData, format: audioFmt || "webm" } })
            });
            if (up.ok) {
              const rawText = await up.text();
              try {
                const j = JSON.parse(rawText);
                if (j && typeof j.text === "string") return response({ text: cleanSttText(j.text), free_fallback: true });
              } catch {}
              return response({ text: cleanSttText(rawText), free_fallback: true });
            }
            if (up.status === 429) sawRateLimit = true;
          } catch {}
        }
        if (groqKey) {
          try {
            const bytes = b64ToUint8(audioData);
            const form = new FormData();
            form.append("file", new Blob([bytes], { type: mimeMap[audioFmt] || "audio/webm" }), "audio." + (audioFmt || "webm"));
            form.append("model", "whisper-large-v3-turbo");
            form.append("language", "ru");
            const up = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
              method: "POST",
              headers: { Authorization: "Bearer " + groqKey },
              body: form
            });
            if (up.ok) {
              const j = await up.json();
              return response({ text: cleanSttText((j && j.text) || ""), free_fallback: true });
            }
            if (up.status === 429) sawRateLimit = true;
          } catch {}
        }
        return response({ error: VOICE_OVERLOAD_MSG, code: sawRateLimit ? "voice_overloaded" : "upstream" }, sawRateLimit ? 429 : 502);
      }

      const cost = calcSttCredits(cfg);
      const chk = await checkCreditsForVoice(env, a.userId, cost, a.isAdmin);
      if (!chk.ok) {
        return response({
          error: chk.freeMode
            ? "Исчерпан лимит тарифа Free для голосового режима. Пополните баланс или добавьте свой API-ключ."
            : "Недостаточно токенов для голосового режима. Пополните баланс или добавьте свой API-ключ Groq / OpenRouter.",
          code: "no_credits",
          balance: chk.balance
        }, 402);
      }

      const pickStt = () => {
        const cands = [cfg.stt_model];
        if (cfg.stt_model !== "auto" && cfg.stt_fallback) cands.push(cfg.stt_fallback);
        for (const m of cands) {
          if (!m || m === "auto") return "auto";
          if (m.startsWith("deepgram:") && dgKey) return m;
          if (/^whisper/i.test(m) && groqKey) return m;
          if (!m.startsWith("deepgram:") && !/^whisper/i.test(m) && orKey) return m;
        }
        return cfg.stt_model || "auto";
      };
      const effStt = pickStt();
      const wantDg = effStt.startsWith("deepgram:") || (effStt === "auto" && !!dgKey);
      let wantGroq = !wantDg && (effStt === "auto" || /^whisper/i.test(effStt)) && !!groqKey;
      let dgErrRes = null;

      /* --- Deepgram STT --- */
      if (wantDg) {
        if (!dgKey) {
          dgErrRes = response({ error: "Ключ DEEPGRAM_API_KEY не задан", code: "not_configured" }, 503);
        } else {
          let dgSttModel = effStt.startsWith("deepgram:") ? (effStt.slice(9) || "nova-3") : "nova-3";
          if (/^flux/i.test(dgSttModel)) dgSttModel = "nova-3";
          let bytes;
          try { bytes = b64ToUint8(audioData); } catch {
            return response({ error: "Некорректные аудиоданные", code: "bad_request" }, 400);
          }
          const callDg = (m) => fetch("https://api.deepgram.com/v1/listen?model=" + encodeURIComponent(m) + "&language=ru&smart_format=true", {
            method: "POST",
            headers: {
              Authorization: "Token " + dgKey,
              "Content-Type": mimeMap[audioFmt] || "audio/webm"
            },
            body: bytes
          });
          let up = null;
          let dgNetErr = false;
          try {
            up = await callDg(dgSttModel);
          } catch {
            dgNetErr = true;
          }
          if ((!up || !up.ok) && dgSttModel !== "nova-3") {
            try {
              dgSttModel = "nova-3";
              up = await callDg("nova-3");
              dgNetErr = false;
            } catch {
              dgNetErr = true;
              up = null;
            }
          }
          if (up && up.ok) {
            let transcript = "";
            try {
              const j = await up.json();
              transcript = cleanSttText((j && j.results && j.results.channels && j.results.channels[0] && j.results.channels[0].alternatives && j.results.channels[0].alternatives[0] && j.results.channels[0].alternatives[0].transcript) || "");
            } catch {}
            if (cost > 0 && !chk.freeAdmin) {
              const p = chargeVoiceCredits(env, a.userId, cost, chk.unlimited, chk.freeMode, {
                kind: "stt",
                turnId,
                provider: "voice-deepgram",
                model: dgSttModel,
                inUnits: Math.ceil(audioData.length / 1024),
                outUnits: 0,
                meta: Object.assign({ multiplier: cfg.multiplier }, chatId ? { chat_id: chatId } : {}, chatTitle ? { chat_title: chatTitle } : {})
              });
              if (ctx && ctx.waitUntil) ctx.waitUntil(p);
              else await p;
            }
            return response({ text: transcript });
          }
          if (dgNetErr || !up) {
            dgErrRes = response({ error: "Deepgram STT недоступен", code: "upstream" }, 502);
          } else {
            let errMsg = "Deepgram STT HTTP " + up.status;
            try { const j = await up.json(); errMsg = j.err_msg || j.message || errMsg; } catch {}
            dgErrRes = response({ error: errMsg, code: "upstream" }, up.status);
          }
          // Если настроены Groq или OpenRouter — мягко переключаемся на них вместо возврата ошибки
          if (groqKey) wantGroq = true;
          else if (!orKey) return dgErrRes;
        }
      }

      /* --- Groq Whisper или OpenRouter STT --- */
      let target, init, providerName, modelName;
      if (wantGroq) {
        let bytes;
        try { bytes = b64ToUint8(audioData); } catch {
          return response({ error: "Некорректные аудиоданные", code: "bad_request" }, 400);
        }
        modelName = (effStt === "auto" || /^deepgram:/i.test(effStt)) ? "whisper-large-v3-turbo" : effStt;
        providerName = "voice-groq";
        const form = new FormData();
        form.append("file", new Blob([bytes], { type: mimeMap[audioFmt] || "audio/webm" }), "audio." + (audioFmt || "webm"));
        form.append("model", modelName);
        form.append("language", "ru");
        target = "https://api.groq.com/openai/v1/audio/transcriptions";
        init = { method: "POST", headers: { Authorization: "Bearer " + groqKey }, body: form };
      } else {
        if (!orKey) return dgErrRes || response({ error: "Ключ OPENROUTER_API_KEY не задан", code: "not_configured" }, 503);
        modelName = (effStt === "auto" || /^whisper|^deepgram:/i.test(effStt)) ? "fish-audio/transcribe-2-pro:free" : effStt;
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
      if (up.status === 429 && /:free$/i.test(modelName)) {
        return response({ error: VOICE_OVERLOAD_MSG, code: "voice_overloaded" }, 429);
      }

      if (up.ok && cost > 0 && !chk.freeAdmin) {
        const p = chargeVoiceCredits(env, a.userId, cost, chk.unlimited, chk.freeMode, {
          kind: "stt",
          turnId,
          provider: providerName,
          model: modelName,
          inUnits: Math.ceil(audioData.length / 1024),
          outUnits: 0,
          meta: Object.assign({ multiplier: cfg.multiplier }, chatId ? { chat_id: chatId } : {}, chatTitle ? { chat_title: chatTitle } : {})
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
      const chatId = parsed && typeof parsed.chat_id === "string" ? parsed.chat_id.trim().slice(0, 80) : "";
      const chatTitle = parsed && typeof parsed.chat_title === "string" ? parsed.chat_title.trim().slice(0, 80) : "";
      if (!input) return response({ error: "Пустой текст для озвучки", code: "bad_request" }, 400);

      /* --- Мягкий free-tier fallback для BYOK-пользователей (только бесплатные системные модели TTS) --- */
      if (isByokFallback) {
        if (!orKey) return response({ error: VOICE_OVERLOAD_MSG, code: "voice_overloaded" }, 429);
        const headers = { "Content-Type": "application/json", Authorization: "Bearer " + orKey };
        if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
        const freeModels = ["fish-audio/s3-pro:free", "fish-audio/s2.1-pro-free:free"];
        let sawRateLimit = false;
        for (const fm of freeModels) {
          const payload = {
            model: fm,
            input,
            response_format: parsed && (parsed.response_format === "wav" || parsed.response_format === "pcm") ? parsed.response_format : "mp3"
          };
          const vid = (parsed && typeof parsed.voice === "string" && parsed.voice.trim()) || cfg.voice_id || "";
          if (vid) payload.voice = vid;
          try {
            let up = await fetch("https://openrouter.ai/api/v1/audio/speech", {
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
            if (up.ok) {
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
            if (up.status === 429) sawRateLimit = true;
          } catch {}
        }
        return response({ error: VOICE_OVERLOAD_MSG, code: sawRateLimit ? "voice_overloaded" : "upstream" }, sawRateLimit ? 429 : 502);
      }

      const cost = calcTtsCredits(cfg, input.length);
      const chk = await checkCreditsForVoice(env, a.userId, cost, a.isAdmin);
      if (!chk.ok) {
        return response({
          error: chk.freeMode
            ? "Исчерпан лимит тарифа Free для озвучки. Пополните баланс или добавьте свой ключ OpenRouter."
            : "Недостаточно токенов для озвучки. Пополните баланс или добавьте свой ключ OpenRouter.",
          code: "no_credits",
          balance: chk.balance
        }, 402);
      }

      const pickTts = () => {
        const cands = [cfg.tts_model];
        if (cfg.tts_model !== "auto" && cfg.tts_fallback) cands.push(cfg.tts_fallback);
        for (const m of cands) {
          if (!m || m === "auto") return "auto";
          if (m.startsWith("deepgram:") && dgKey) return m;
          if (!m.startsWith("deepgram:") && orKey) return m;
        }
        return cfg.tts_model || "auto";
      };
      const effTts = pickTts();
      const wantDgTts = effTts.startsWith("deepgram:") || (effTts === "auto" && !!dgKey);

      /* --- Deepgram Flux / Aura TTS --- */
      if (wantDgTts) {
        if (!dgKey) return response({ error: "Ключ DEEPGRAM_API_KEY не задан", code: "not_configured" }, 503);
        const dgModel = cfg.dg_voice || DEFAULT_DG_VOICE;
        const dgUrl = effTts === "deepgram:aura-2"
          ? "https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=mp3"
          : "https://api.deepgram.com/v2/speak?model=" + encodeURIComponent(dgModel) + "&encoding=mp3";
        let up;
        try {
          up = await fetch(dgUrl, {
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
          const p = chargeVoiceCredits(env, a.userId, cost, chk.unlimited, chk.freeMode, {
            kind: "tts",
            turnId,
            provider: "voice-deepgram",
            model: dgModel,
            inUnits: input.length,
            outUnits: 0,
            meta: Object.assign({ chars: input.length, multiplier: cfg.multiplier }, chatId ? { chat_id: chatId } : {}, chatTitle ? { chat_title: chatTitle } : {})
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

      /* --- OpenRouter TTS --- */
      if (!orKey) return response({ error: "Ключ OPENROUTER_API_KEY не задан", code: "not_configured" }, 503);
      const modelName = (!effTts || effTts === "auto" || effTts.startsWith("deepgram:"))
        ? "fish-audio/s3-pro:free"
        : effTts;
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
      if (up.status === 429 && /:free$/i.test(modelName)) {
        return response({ error: VOICE_OVERLOAD_MSG, code: "voice_overloaded" }, 429);
      }

      if (up.ok && cost > 0 && !chk.freeAdmin) {
        const p = chargeVoiceCredits(env, a.userId, cost, chk.unlimited, chk.freeMode, {
          kind: "tts",
          turnId,
          provider: "voice-openrouter",
          model: modelName,
          inUnits: input.length,
          outUnits: 0,
          meta: Object.assign({ chars: input.length, multiplier: cfg.multiplier }, chatId ? { chat_id: chatId } : {}, chatTitle ? { chat_title: chatTitle } : {})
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
