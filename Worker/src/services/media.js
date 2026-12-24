import { PROVIDER_META } from "../config/providers.js";
import { decryptKey } from "../core/crypto.js";
import { decoder, logErr, readLimited, response } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { getCreditCoefficients } from "./billingConfig.js";
import { expireWelcomeTier, getUserCredits, recordTurnSpendTx } from "./credits.js";
import { loadManaged } from "./managed.js";

/* =====================================================================
   ЕДИНЫЙ ШЛЮЗ СЛУЖЕБНЫХ AI-ФУНКЦИЙ: STT, TTS, ГЕНЕРАЦИЯ ИЗОБРАЖЕНИЙ
   ---------------------------------------------------------------------
   Приоритет источника для каждой функции:
     1) own    — собственный API-ключ пользователя подходящего провайдера
                 (пользователь платит провайдеру сам, VEYRA Credits не списываются);
     2) system — системная настройка администратора (подписка / безлимит),
                 операция тарифицируется VEYRA Credits по коэффициенту категории;
     3) free   — системный ключ + ТОЛЬКО бесплатная модель (100% free, без списания);
     4) none   — функция недоступна, клиент показывает пояснение.
   Функции независимы друг от друга и от чат-модели.
   ===================================================================== */

export const MEDIA_CFG_KEY = "media_config";
export const IMAGE_CFG_KEY = "image_generation_config";

/* Модели по умолчанию. Проверены по каталогу OpenRouter (audio-input / image-output / pricing).
   Бесплатных TTS- и image-моделей в каталоге нет, поэтому free-резерв для них пуст по умолчанию —
   администратор может задать свою бесплатную модель в настройках, не меняя код. */
export const MEDIA_DEFAULTS = {
  free: {
    stt: { provider: "openrouter", model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free" },
    tts: { provider: "", model: "" },
    image: { provider: "", model: "" }
  },
  own: {
    stt: {
      openai: "whisper-1",
      groq: "whisper-large-v3-turbo",
      openrouter: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
      gemini: "gemini-2.5-flash-lite"
    },
    tts: {
      openai: "gpt-4o-mini-tts",
      openrouter: "openai/gpt-audio-mini"
    },
    image: {
      openrouter: "google/gemini-3.1-flash-lite-image",
      openai: "gpt-image-1",
      gemini: "gemini-2.5-flash-image"
    }
  }
};

const OWN_ORDER = {
  stt: ["openai", "groq", "openrouter", "gemini"],
  tts: ["openai", "openrouter"],
  image: ["openrouter", "openai", "gemini"]
};

const MEDIA_FUNCS = ["stt", "tts", "image"];

/* Порядок выбора источника по правилу продукта:
   подписка/безлимит/тариф PRO-ULTRA → системная (настроенная администратором) модель,
   без подписки → собственный ключ пользователя, затем системная, затем бесплатный резерв.
   ownKeyFirst=true переворачивает первые два шага (свой ключ даже при подписке). */
export const MEDIA_POLICY = { ownKeyFirst: false };

/* ---------- конфигурация бесплатного резерва ---------- */
function sanitizeMediaCfg(raw) {
  const out = JSON.parse(JSON.stringify(MEDIA_DEFAULTS));
  const free = raw && typeof raw === "object" && raw.free && typeof raw.free === "object" ? raw.free : null;
  if (free) {
    for (const fn of MEDIA_FUNCS) {
      const f = free[fn];
      if (!f || typeof f !== "object") continue;
      const provider = typeof f.provider === "string" ? f.provider.trim().slice(0, 40) : "";
      const model = typeof f.model === "string" ? f.model.trim().slice(0, 120) : "";
      out.free[fn] = { provider, model };
    }
  }
  for (const fn of MEDIA_FUNCS) {
    const f = out.free[fn];
    if (!f.provider || !f.model || !MEDIA_DEFAULTS.own[fn][f.provider]) {
      out.free[fn] = { provider: "", model: "" };
    }
  }
  return out;
}

let _mediaCfgCache = { ts: 0, val: null };

export async function getMediaConfig(env, force) {
  const now = Date.now();
  if (!force && _mediaCfgCache.val && now - _mediaCfgCache.ts < 30000) return _mediaCfgCache.val;
  let cfg = sanitizeMediaCfg(null);
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(MEDIA_CFG_KEY).first();
    if (row && row.value) cfg = sanitizeMediaCfg(JSON.parse(row.value));
  } catch {}
  _mediaCfgCache = { ts: now, val: cfg };
  return cfg;
}

export async function saveMediaConfig(env, body) {
  const cur = await getMediaConfig(env, true);
  const next = sanitizeMediaCfg({ free: Object.assign({}, cur.free, (body && body.free) || {}) });
  await env.DB.prepare(`
    INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
  `).bind(MEDIA_CFG_KEY, JSON.stringify(next)).run();
  _mediaCfgCache = { ts: Date.now(), val: next };
  return next;
}

export async function getImageConfig(env) {
  const cfg = { enabled: true, model: "", base_credits: 1000 };
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(IMAGE_CFG_KEY).first();
    if (row && row.value) Object.assign(cfg, JSON.parse(row.value));
  } catch {}
  cfg.enabled = cfg.enabled !== false;
  cfg.model = String(cfg.model || "").trim();
  cfg.base_credits = Math.max(1, Math.round(Number(cfg.base_credits) || 1000));
  return cfg;
}

/* ---------- системные ключи для бесплатного резерва ---------- */
export function systemFreeKey(env, provider) {
  const pick = (...names) => {
    for (const n of names) {
      const v = env[n];
      if (v && String(v).trim()) return String(v).trim();
    }
    return "";
  };
  if (provider === "openrouter") return pick("MEDIA_OPENROUTER_KEY", "VOICE_OPENROUTER_KEY");
  if (provider === "openai") return pick("MEDIA_OPENAI_KEY");
  if (provider === "gemini") return pick("MEDIA_GEMINI_KEY");
  if (provider === "groq") return pick("MEDIA_GROQ_KEY", "VOICE_GROQ_KEY");
  return "";
}

/* ---------- собственные ключи пользователя ---------- */
async function pickOwnKey(env, userId, fn) {
  const order = OWN_ORDER[fn] || [];
  if (!order.length) return null;
  let rows = [];
  try {
    const res = await env.DB.prepare(
      "SELECT provider, encrypted_key, iv FROM user_keys WHERE telegram_user_id = ?"
    ).bind(userId).all();
    rows = res.results || [];
  } catch (e) { logErr("media.ownKeys", e); }
  for (const provider of order) {
    const row = rows.find(r => r.provider === provider);
    if (!row) continue;
    let key = "";
    try { key = await decryptKey(row.encrypted_key, row.iv, env.ENCRYPTION_SECRET); } catch { continue; }
    if (!key) continue;
    const meta = PROVIDER_META[provider];
    return { provider, model: MEDIA_DEFAULTS.own[fn][provider], base: meta ? meta.base : "", key };
  }
  return null;
}

/* ---------- выбор системной (платной) модели для голоса ---------- */
export function pickSystemVoice(cfg, env, fn) {
  const dg = !!(env.VOICE_DEEPGRAM_KEY && String(env.VOICE_DEEPGRAM_KEY).trim());
  const groq = !!(env.VOICE_GROQ_KEY && String(env.VOICE_GROQ_KEY).trim());
  const or = !!(env.VOICE_OPENROUTER_KEY && String(env.VOICE_OPENROUTER_KEY).trim());
  if (fn === "stt") {
    const wantDg = cfg.stt_model === "deepgram:nova-3" || (cfg.stt_model === "auto" && dg);
    if (wantDg && dg) return { provider: "deepgram", model: "nova-3", base: "https://api.deepgram.com", key: String(env.VOICE_DEEPGRAM_KEY).trim() };
    const wantGroq = groq && (cfg.stt_model === "auto" || /^whisper/i.test(cfg.stt_model));
    if (wantGroq) {
      return { provider: "groq", model: cfg.stt_model === "auto" ? "whisper-large-v3-turbo" : cfg.stt_model, base: PROVIDER_META.groq.base, key: String(env.VOICE_GROQ_KEY).trim() };
    }
    if (or) {
      return { provider: "openrouter", model: MEDIA_DEFAULTS.own.stt.openrouter, base: PROVIDER_META.openrouter.base, key: String(env.VOICE_OPENROUTER_KEY).trim() };
    }
    return null;
  }
  if (fn === "tts") {
    const wantDg = cfg.tts_model === "deepgram:flux" || (cfg.tts_model === "auto" && dg);
    if (wantDg && dg) return { provider: "deepgram", model: cfg.dg_voice || "flux-olga-ru", base: "https://api.deepgram.com", key: String(env.VOICE_DEEPGRAM_KEY).trim() };
    if (or) {
      return { provider: "openrouter", model: MEDIA_DEFAULTS.own.tts.openrouter, base: PROVIDER_META.openrouter.base, key: String(env.VOICE_OPENROUTER_KEY).trim() };
    }
    return null;
  }
  return null;
}

/* ---------- разрешение источника для функции ---------- */
export async function resolveMedia(env, userId, fn, opts) {
  const o = opts || {};
  const plan = { fn, source: "none", provider: "", model: "", base: "", key: "", charge: false, reason: "", tier: "basic", unlimited: false, balance: 0, available: 0, coefficient: 1, cost: 0, baseCredits: 0 };

  const managed = o.managed !== undefined ? o.managed : await loadManaged(env, userId);
  const credits = await getUserCredits(env, userId, managed || null);
  plan.tier = credits.tier;
  plan.unlimited = !!credits.unlimited;
  plan.balance = credits.balance;
  plan.available = credits.available;
  plan.initialCredits = managed ? Math.max(0, Number(managed.initial_credits != null ? managed.initial_credits : managed.limit) || 0) : 0;

  const skip = Array.isArray(o.skip) ? o.skip : [];
  const useOwnFirst = (o.ownKeyFirst != null ? !!o.ownKeyFirst : MEDIA_POLICY.ownKeyFirst);

  // 1) собственный ключ пользователя (при приоритете своего ключа)
  if (useOwnFirst && skip.indexOf("own") < 0) {
    const own = await pickOwnKey(env, userId, fn);
    if (own) {
      return Object.assign(plan, own, { source: "own", charge: false, reason: "own_key" });
    }
  }

  // 2) системная настройка администратора (подписка / безлимит)
  const isSubscriber = plan.unlimited || !!o.isAdmin || ["pro", "ultra"].includes(plan.tier) || !!managed;
  if (fn === "image") {
    const img = o.imageCfg || await getImageConfig(env);
    if (skip.indexOf("system") < 0 && isSubscriber && img.enabled && img.model && managed && managed.provider === "openrouter" && managed.key) {
      const meta = PROVIDER_META.openrouter;
      return Object.assign(plan, {
        source: "system",
        charge: !o.isAdmin,
        reason: "subscription",
        provider: "openrouter",
        model: img.model,
        base: String(managed.base || meta.base).replace(/\/+$/, ""),
        key: managed.key,
        baseCredits: img.base_credits
      });
    }
  } else {
    const voice = o.voiceCfg || null;
    const allowSystem = skip.indexOf("system") < 0;
    // 2a) явная системная настройка голоса администратора (Deepgram / Groq / OpenRouter-секрет)
    if (allowSystem && isSubscriber && voice && voice.enabled !== false) {
      const sys = pickSystemVoice(voice, env, fn);
      if (sys) {
        const baseCredits = fn === "stt" ? Math.max(1, Math.round(voice.stt_base || 0)) : 0;
        return Object.assign(plan, sys, {
          source: "system",
          charge: !o.isAdmin,
          reason: "subscription",
          baseCredits,
          voiceCfg: voice
        });
      }
    }
    // 2b) ключ из системного подключения пользователя (код быстрой настройки), если провайдер умеет функцию
    const ownCaps = MEDIA_DEFAULTS.own[fn] || {};
    if (allowSystem && isSubscriber && managed && managed.key && ownCaps[managed.provider]) {
      const meta = PROVIDER_META[managed.provider];
      return Object.assign(plan, {
        source: "system",
        charge: !o.isAdmin,
        reason: "subscription",
        provider: managed.provider,
        model: ownCaps[managed.provider],
        base: String(managed.base || (meta ? meta.base : "")).replace(/\/+$/, ""),
        key: managed.key,
        baseCredits: fn === "stt" ? Math.max(1, Math.round((voice && voice.stt_base) || 0)) : 0,
        voiceCfg: voice
      });
    }
  }

  // 2c) собственный ключ пользователя, если подписки нет или она не дала модель
  if (!useOwnFirst && skip.indexOf("own") < 0) {
    const own = await pickOwnKey(env, userId, fn);
    if (own) {
      return Object.assign(plan, own, { source: "own", charge: false, reason: "own_key" });
    }
  }

  // 3) бесплатный системный резерв (только модели с нулевой стоимостью)
  if (skip.indexOf("free") >= 0) return Object.assign(plan, { reason: "skipped" });
  const cfg = o.mediaCfg || await getMediaConfig(env);
  const free = cfg.free[fn];
  if (free && free.provider && free.model) {
    const key = systemFreeKey(env, free.provider);
    if (key) {
      const meta = PROVIDER_META[free.provider];
      return Object.assign(plan, {
        source: "free",
        charge: false,
        reason: "free_fallback",
        provider: free.provider,
        model: free.model,
        base: meta ? meta.base : "",
        key
      });
    }
    return Object.assign(plan, { reason: "no_system_key" });
  }
  return Object.assign(plan, { reason: "no_free_model" });
}

/* ---------- публичный статус для /config ---------- */
export async function mediaStatus(env, userId, opts) {
  const out = {};
  const o = opts || {};
  for (const fn of MEDIA_FUNCS) {
    const plan = await resolveMedia(env, userId, fn, o);
    out[fn] = {
      source: plan.source,
      reason: plan.reason,
      provider: plan.provider,
      model: plan.model,
      charge: !!plan.charge
    };
  }
  return out;
}

/* ---------- биллинг платных (системных) операций ---------- */
export async function mediaCost(env, plan, category, baseCredits) {
  const base = Math.max(0, Math.round(Number(baseCredits) || 0));
  if (!base) return { cost: 0, coefficient: 1 };
  const coefficients = await getCreditCoefficients(env);
  const tier = ["free", "basic", "pro", "ultra"].includes(plan.tier) ? plan.tier : "basic";
  const coefficient = Number(coefficients[tier] && coefficients[tier][category]) || 1;
  return { cost: Math.max(1, Math.ceil(base * coefficient)), coefficient };
}

export function mediaCanPay(plan, cost) {
  if (!plan.charge || cost <= 0) return { ok: true };
  if (plan.unlimited) return { ok: true };
  if (plan.available >= cost) return { ok: true };
  return { ok: false, balance: plan.balance };
}

export async function mediaCharge(env, userId, plan, { cost, coefficient, category, baseCredits, provider, model, units, kind, turnId, meta }) {
  if (!plan.charge || !cost || cost <= 0) return;
  const now = Date.now();
  try {
    let balAfter = -1;
    // гарантируем строку баланса (например, у подписки с начальными кредитами в коде)
    await env.DB.prepare(
      "INSERT OR IGNORE INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, updated_at) VALUES (?, ?, 0, ?, 0, 0, ?)"
    ).bind(userId, Math.max(0, Number(plan.initialCredits) || 0), Math.max(0, Number(plan.initialCredits) || 0), now).run();
    if (plan.unlimited) {
      await env.DB.prepare(
        "UPDATE user_balances SET total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(cost, now, userId).run();
    } else {
      await env.DB.prepare(
        "UPDATE user_balances SET balance = MAX(0, balance - ?), total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(cost, cost, now, userId).run();
      const row = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
      balAfter = row ? Math.max(0, Number(row.balance) || 0) : 0;
    }
    await env.DB.prepare(
      "INSERT INTO usage_logs (id, user_id, provider, model, prompt_tokens, completion_tokens, credits_charged, cost_usd, status, created_at, category, tier, coefficient, base_credits, conversion_rate, api_cost_usd, own_key) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'ok', ?, ?, ?, ?, ?, 0, 0, 0)"
    ).bind(
      crypto.randomUUID(), userId, provider || "", model || "", Number(units) || 0, 0, cost, now,
      category, plan.tier, coefficient, Math.max(0, Math.round(Number(baseCredits) || 0))
    ).run();
    await expireWelcomeTier(env, userId);
    await recordTurnSpendTx(env, {
      userId,
      turnId: turnId || "",
      credits: cost,
      balAfter,
      unlimited: !!plan.unlimited,
      now,
      part: Object.assign({ kind: kind || category, provider, model, category, base_credits: baseCredits, coefficient, tier: plan.tier }, meta || {})
    });
  } catch (e) { logErr("media.charge", e); }
}

/* ---------- HTTP-помощники ---------- */
function b64ToBytes(b64) {
  const bin = atob(String(b64 || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function textFromChat(j) {
  const c = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map(x => (x && typeof x.text === "string" ? x.text : "")).join(" ").trim();
  return "";
}

const STT_PROMPT = "Распознай речь из аудио дословно. Верни только текст без пояснений.";

/* ---------- STT ---------- */
export async function execStt(plan, { audioData, audioFmt, language }) {
  const fmt = (audioFmt || "webm").replace(/[^a-z0-9]/g, "") || "webm";
  const mime = ({ wav: "audio/wav", mp3: "audio/mpeg", webm: "audio/webm", ogg: "audio/ogg", m4a: "audio/mp4" })[fmt] || "audio/webm";
  const lang = String(language || "ru").slice(0, 8);

  if (plan.provider === "deepgram") {
    const up = await fetch("https://api.deepgram.com/v1/listen?model=nova-3&language=" + encodeURIComponent(lang) + "&smart_format=true", {
      method: "POST",
      headers: { Authorization: "Token " + plan.key, "Content-Type": mime },
      body: b64ToBytes(audioData)
    });
    if (!up.ok) return { error: "Deepgram STT HTTP " + up.status, status: up.status };
    let text = "";
    try {
      const j = await up.json();
      text = (((j.results || {}).channels || [{}])[0].alternatives || [{}])[0].transcript || "";
    } catch {}
    return { text };
  }

  if (plan.provider === "gemini") {
    const url = plan.base.replace(/\/+$/, "") + "/models/" + encodeURIComponent(plan.model) + ":generateContent?key=" + encodeURIComponent(plan.key);
    const up = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data: audioData } }, { text: STT_PROMPT }] }]
      })
    });
    if (!up.ok) return { error: "Gemini STT HTTP " + up.status, status: up.status };
    let text = "";
    try {
      const j = await up.json();
      const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
      text = parts.map(p => (p && typeof p.text === "string" ? p.text : "")).join(" ").trim();
    } catch {}
    return { text };
  }

  if (plan.provider === "openrouter") {
    // OpenRouter принимает во input_audio только wav/mp3 — остальное отбивает 400
    if (fmt !== "wav" && fmt !== "mp3") {
      return { error: "OpenRouter принимает для распознавания только wav или mp3", status: 415 };
    }
    const headers = { "Content-Type": "application/json", Authorization: "Bearer " + plan.key };
    const up = await fetch(plan.base.replace(/\/+$/, "") + "/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: plan.model,
        messages: [{
          role: "user",
          content: [
            { type: "text", text: STT_PROMPT },
            { type: "input_audio", input_audio: { data: audioData, format: fmt } }
          ]
        }]
      })
    });
    if (!up.ok) return { error: "OpenRouter STT HTTP " + up.status, status: up.status };
    let j = {};
    try { j = await up.json(); } catch {}
    return { text: textFromChat(j) };
  }

  // OpenAI-совместимые (openai, groq и др.)
  const form = new FormData();
  form.append("file", new Blob([b64ToBytes(audioData)], { type: mime }), "audio." + fmt);
  form.append("model", plan.model);
  form.append("language", lang);
  const up = await fetch(plan.base.replace(/\/+$/, "") + "/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: "Bearer " + plan.key },
    body: form
  });
  if (!up.ok) return { error: "STT HTTP " + up.status, status: up.status };
  let text = "";
  try { const j = await up.json(); text = typeof j.text === "string" ? j.text : ""; } catch {}
  return { text };
}

/* ---------- TTS ---------- */
export async function execTts(plan, { input, voice, format }) {
  const fmt = format === "wav" || format === "pcm" ? format : "mp3";
  if (plan.provider === "deepgram") {
    const up = await fetch("https://api.deepgram.com/v2/speak?model=" + encodeURIComponent(plan.model) + "&encoding=mp3", {
      method: "POST",
      headers: { Authorization: "Token " + plan.key, "Content-Type": "application/json" },
      body: JSON.stringify({ text: input })
    });
    if (!up.ok) return { error: "Deepgram TTS HTTP " + up.status, status: up.status };
    return { bytes: new Uint8Array(await up.arrayBuffer()), mime: "audio/mpeg" };
  }

  if (plan.provider === "openai") {
    const payload = { model: plan.model, input, response_format: fmt };
    if (voice) payload.voice = voice;
    const up = await fetch(plan.base.replace(/\/+$/, "") + "/audio/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + plan.key },
      body: JSON.stringify(payload)
    });
    if (!up.ok) return { error: "OpenAI TTS HTTP " + up.status, status: up.status };
    return { bytes: new Uint8Array(await up.arrayBuffer()), mime: fmt === "wav" ? "audio/wav" : "audio/mpeg" };
  }

  // OpenRouter: аудио приходит в chat completions (modalities: text+audio)
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + plan.key };
  const payload = {
    model: plan.model,
    modalities: ["text", "audio"],
    audio: { format: fmt === "wav" ? "wav" : "mp3" },
    messages: [{ role: "user", content: "Озвучь дословно следующий текст, без добавлений:\n\n" + input }]
  };
  if (voice) payload.audio.voice = voice;
  let up = await fetch(plan.base.replace(/\/+$/, "") + "/chat/completions", { method: "POST", headers, body: JSON.stringify(payload) });
  if (up.status === 400 && payload.audio.voice) {
    delete payload.audio.voice;
    up = await fetch(plan.base.replace(/\/+$/, "") + "/chat/completions", { method: "POST", headers, body: JSON.stringify(payload) });
  }
  if (!up.ok) return { error: "OpenRouter TTS HTTP " + up.status, status: up.status };
  let audio = "";
  try {
    const j = await up.json();
    const a = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.audio;
    audio = a && typeof a.data === "string" ? a.data : "";
  } catch {}
  if (!audio) return { error: "Провайдер не вернул аудио", status: 502 };
  return { bytes: b64ToBytes(audio), mime: fmt === "wav" ? "audio/wav" : "audio/mpeg" };
}

/* ---------- Генерация изображений ---------- */
const ASPECT = {
  "1:1": { openai: "1024x1024", prompt: "square 1:1" },
  "16:9": { openai: "1536x1024", prompt: "wide landscape 16:9" },
  "9:16": { openai: "1024x1536", prompt: "vertical portrait 9:16" }
};

export async function execImage(plan, { prompt, aspect, sourceImage }) {
  const a = ASPECT[aspect] || ASPECT["1:1"];
  const text = String(prompt || "").slice(0, 4000);

  if (plan.provider === "openai") {
    const up = await fetch(plan.base.replace(/\/+$/, "") + "/images/generations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + plan.key },
      body: JSON.stringify({ model: plan.model, prompt: text + ". Aspect ratio " + a.prompt, size: a.openai, n: 1 })
    });
    if (!up.ok) return { error: "OpenAI Image HTTP " + up.status, status: up.status };
    let j = {};
    try { j = await up.json(); } catch {}
    const item = (j.data || [])[0] || {};
    if (item.b64_json) return { images: [{ b64: item.b64_json, mime: "image/png" }] };
    if (item.url) {
      const r = await fetch(item.url);
      if (!r.ok) return { error: "Не удалось скачать изображение", status: 502 };
      const mime = (r.headers.get("Content-Type") || "image/png").split(";")[0];
      return { images: [{ b64: bytesToB64(new Uint8Array(await r.arrayBuffer())), mime }] };
    }
    return { error: "Провайдер не вернул изображение", status: 502 };
  }

  if (plan.provider === "gemini") {
    const parts = [{ text: text + ". Aspect ratio " + a.prompt }];
    if (sourceImage) {
      const m = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(String(sourceImage));
      if (m) parts.push({ inline_data: { mime_type: m[1], data: m[2] } });
    }
    const url = plan.base.replace(/\/+$/, "") + "/models/" + encodeURIComponent(plan.model) + ":generateContent?key=" + encodeURIComponent(plan.key);
    const up = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } })
    });
    if (!up.ok) return { error: "Gemini Image HTTP " + up.status, status: up.status };
    const images = [];
    try {
      const j = await up.json();
      const ps = (((j.candidates || [])[0] || {}).content || {}).parts || [];
      for (const p of ps) {
        const d = p && p.inlineData ? p.inlineData : (p && p.inline_data ? p.inline_data : null);
        if (d && d.data) images.push({ b64: d.data, mime: d.mimeType || d.mime_type || "image/png" });
      }
    } catch {}
    return images.length ? { images } : { error: "Провайдер не вернул изображение", status: 502 };
  }

  // OpenRouter: изображения в chat completions (modalities: image+text)
  const content = [{ type: "text", text: text + ". Aspect ratio " + a.prompt }];
  if (sourceImage && /^data:image\/(png|jpeg|webp);base64,/i.test(String(sourceImage))) {
    content.push({ type: "image_url", image_url: { url: String(sourceImage).slice(0, 6 * 1024 * 1024) } });
  }
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + plan.key };
  const up = await fetch(plan.base.replace(/\/+$/, "") + "/chat/completions", {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: plan.model,
      messages: [{ role: "user", content }],
      modalities: ["image", "text"],
      image_config: { aspect_ratio: ASPECT[aspect] ? aspect : "1:1" }
    })
  });
  if (!up.ok) return { error: "OpenRouter Image HTTP " + up.status, status: up.status };
  const images = [];
  try {
    const j = await up.json();
    const list = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.images) || [];
    for (const im of list) {
      const u = im && ((im.image_url && im.image_url.url) || im.url);
      const m = /^data:([^;,]+);base64,(.+)$/i.exec(String(u || ""));
      if (m) images.push({ b64: m[2], mime: m[1] });
    }
  } catch {}
  return images.length ? { images } : { error: "Провайдер не вернул изображение", status: 502 };
}

/* ---------- HTTP-обработчик генерации изображений ----------
   Единая точка для /managed/proxy?op=image (совместимость) и новых клиентов.
   Свой ключ → системная модель по подписке (ULTRA) → бесплатная модель → отказ. */
export async function imageGeneration(request, env, userId, opts) {
  const o = opts || {};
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

  const imgCfg = await getImageConfig(env);
  if (!imgCfg.enabled) return response({ error: "Генерация изображений отключена администратором", code: "disabled" }, 403);

  const plan = await resolveMedia(env, userId, "image", { imageCfg: imgCfg, isAdmin: o.isAdmin });
  if (plan.source === "none") {
    const msg = plan.reason === "no_system_key"
      ? "Ваш API не поддерживает генерацию изображений, а системный ключ для бесплатной версии не настроен."
      : "Ваш API не поддерживает генерацию изображений, и бесплатная версия недоступна. Добавьте свой API-ключ OpenRouter / OpenAI / Gemini или оформите подписку ULTRA.";
    return response({ error: msg, code: "no_media", reason: plan.reason, source: "none" }, 403);
  }

  if (plan.source === "system" && !plan.unlimited && plan.tier !== "ultra") {
    return response({ error: "Генерация изображений по системной модели доступна на тарифе ULTRA", code: "tier_image" }, 403);
  }

  const baseCredits = plan.source === "system" ? imgCfg.base_credits : 0;
  const { cost, coefficient } = await mediaCost(env, plan, "image", baseCredits);
  const pay = mediaCanPay(plan, cost);
  if (!pay.ok) {
    return response({ error: "Недостаточно VEYRA Credits для генерации изображения", code: "no_credits", balance: pay.balance }, 402);
  }

  const aspect = ["1:1", "16:9", "9:16"].includes(parsed.aspect) ? parsed.aspect : "1:1";
  let res;
  try {
    res = await execImage(plan, {
      prompt: parsed.prompt.trim(),
      aspect,
      sourceImage: typeof parsed.source_image === "string" ? parsed.source_image : ""
    });
  } catch (e) {
    logErr("media.image", e);
    return response({ error: "Сервис генерации изображений недоступен", code: "upstream" }, 502);
  }
  if (res.error) {
    const st = res.status && res.status >= 400 && res.status < 600 ? res.status : 502;
    return response({ error: res.error, code: "upstream", source: plan.source, reason: plan.reason }, st);
  }

  if (cost > 0) {
    await mediaCharge(env, userId, plan, {
      cost, coefficient, category: "image", baseCredits,
      provider: plan.provider, model: plan.model,
      units: res.images.length, kind: "image",
      meta: { images: res.images.length, aspect }
    });
  }

  return response({
    ok: true,
    images: res.images,
    source: plan.source,
    reason: plan.reason,
    provider: plan.provider,
    model: plan.model
  });
}
