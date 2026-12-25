import { ALLOWED_ORIGIN, CORS_METHODS } from "../config/constants.js";
import { getProviderSecret, hasProviderSecret } from "../config/secrets.js";
import { authUser } from "../core/auth.js";
import { decryptKey } from "../core/crypto.js";
import { decoder, logErr, readJson, readLimited, response } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { ensureSchema } from "../db/schema.js";
import { getCoefficientsConfig } from "../services/catalog.js";
import { getUserCredits, normTierId } from "../services/credits.js";
import { runPreflightGuardrails } from "../services/guardrails.js";
import { loadManaged } from "../services/managed.js";
import { checkProFeatureAccess, decideSystemRoute } from "../services/routing.js";

const STT_MAX_BODY = 10 * 1024 * 1024;
const TTS_MAX_BODY = 65536;
const MIME_MAP = { wav: "audio/wav", mp3: "audio/mpeg", webm: "audio/webm", ogg: "audio/ogg", m4a: "audio/mp4" };

function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function cleanSttText(raw) {
  return String(raw || "").replace(/<\|[^|<>]{1,64}\|>/g, " ").replace(/\s+/g, " ").trim();
}

async function loadUserByokKey(env, userId, provider, inlineKey) {
  const k = typeof inlineKey === "string" ? inlineKey.trim() : "";
  if (k) return k;
  const row = await env.DB.prepare(
    "SELECT encrypted_key, iv FROM user_keys WHERE telegram_user_id = ? AND provider = ?"
  ).bind(userId, provider).first();
  if (!row || !row.encrypted_key || !row.iv) return "";
  try {
    return (await decryptKey(row.encrypted_key, row.iv, env.ENCRYPTION_SECRET)).trim();
  } catch {
    return "";
  }
}

export async function handleRouting(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    await ensureSchema(env);

    const p = url.pathname;
    if (request.method !== "POST") return response({ error: "Method not allowed" }, 405);

    /* ---------- POST /route/decide — системная маршрутизация Decisions (ТОЛЬКО подписка / админ) ---------- */
    if (p === "/route/decide") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const text = typeof body.text === "string" ? body.text : "";
      const res = await decideSystemRoute(env, { userId: a.userId, isAdmin: a.isAdmin, text });
      if (!res.ok) {
        return response({ error: res.error, code: res.code }, res.status || 400);
      }
      return response(res);
    }

    /* ---------- POST /byok/voice/stt — готовый BYOK-адаптер STT (Deepgram) на личном ключе пользователя ---------- */
    if (p === "/byok/voice/stt") {
      const bodyBuf = await readLimited(request, STT_MAX_BODY);
      if (!bodyBuf) return response({ error: "Аудиозапись слишком большая", code: "too_large" }, 413);
      let parsed = null;
      try { parsed = JSON.parse(decoder.decode(bodyBuf)); } catch {}
      const prov = String((parsed && parsed.provider) || "deepgram").trim().toLowerCase();
      if (prov !== "deepgram") {
        return response({ error: "Провайдер не требует проксирования через BYOK-шлюз", code: "bad_request" }, 400);
      }
      const userKey = await loadUserByokKey(env, a.userId, "deepgram", parsed && parsed.api_key);
      if (!userKey) return response({ error: "Ключ Deepgram не найден в вашем профиле", code: "no_key" }, 401);

      const audioObj = parsed && parsed.input_audio && typeof parsed.input_audio === "object" ? parsed.input_audio : null;
      const audioData = audioObj && typeof audioObj.data === "string" ? audioObj.data.trim() : "";
      const audioFmt = audioObj && typeof audioObj.format === "string" ? audioObj.format.toLowerCase().replace(/[^a-z0-9]/g, "") : "webm";
      if (!audioData) return response({ error: "Пустая аудиозапись", code: "bad_request" }, 400);

      let bytes;
      try { bytes = b64ToUint8(audioData); } catch {
        return response({ error: "Некорректные аудиоданные", code: "bad_request" }, 400);
      }
      const dgModel = (parsed && typeof parsed.model === "string" && /^[a-z0-9._-]{2,48}$/i.test(parsed.model.trim()))
        ? parsed.model.trim()
        : "nova-3";
      let up;
      try {
        up = await fetch("https://api.deepgram.com/v1/listen?model=" + encodeURIComponent(dgModel) + "&language=ru&smart_format=true", {
          method: "POST",
          headers: {
            Authorization: "Token " + userKey,
            "Content-Type": MIME_MAP[audioFmt] || "audio/webm"
          },
          body: bytes
        });
      } catch {
        return response({ error: "Deepgram STT недоступен", code: "upstream" }, 502);
      }
      if (!up.ok) {
        let errMsg = "Deepgram STT HTTP " + up.status;
        try { const j = await up.json(); errMsg = j.err_msg || j.message || errMsg; } catch {}
        return response({ error: errMsg, code: up.status === 429 ? "rate" : "upstream" }, up.status);
      }
      let transcript = "";
      try {
        const j = await up.json();
        transcript = cleanSttText((j && j.results && j.results.channels && j.results.channels[0] && j.results.channels[0].alternatives && j.results.channels[0].alternatives[0] && j.results.channels[0].alternatives[0].transcript) || "");
      } catch {}
      return response({ text: transcript });
    }

    /* ---------- POST /byok/voice/tts — готовый BYOK-адаптер TTS (Deepgram) на личном ключе пользователя ---------- */
    if (p === "/byok/voice/tts") {
      const bodyBuf = await readLimited(request, TTS_MAX_BODY);
      if (!bodyBuf) return response({ error: "Текст для озвучки слишком длинный", code: "too_large" }, 413);
      let parsed = null;
      try { parsed = JSON.parse(decoder.decode(bodyBuf)); } catch {}
      const prov = String((parsed && parsed.provider) || "deepgram").trim().toLowerCase();
      if (prov !== "deepgram") {
        return response({ error: "Провайдер не требует проксирования через BYOK-шлюз", code: "bad_request" }, 400);
      }
      const userKey = await loadUserByokKey(env, a.userId, "deepgram", parsed && parsed.api_key);
      if (!userKey) return response({ error: "Ключ Deepgram не найден в вашем профиле", code: "no_key" }, 401);

      const input = parsed && typeof parsed.input === "string" ? parsed.input.trim().slice(0, 1500) : "";
      if (!input) return response({ error: "Пустой текст для озвучки", code: "bad_request" }, 400);
      const voice = (parsed && typeof parsed.voice === "string" && /^flux-[a-z0-9-]{2,48}$/i.test(parsed.voice.trim()))
        ? parsed.voice.trim().toLowerCase()
        : "flux-olga-ru";

      let up;
      try {
        up = await fetch("https://api.deepgram.com/v2/speak?model=" + encodeURIComponent(voice) + "&encoding=mp3", {
          method: "POST",
          headers: { Authorization: "Token " + userKey, "Content-Type": "application/json" },
          body: JSON.stringify({ text: input })
        });
      } catch {
        return response({ error: "Deepgram TTS недоступен", code: "upstream" }, 502);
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

    /* ---------- POST /images/generate — жёстко защищённая генерация изображений на системных ключах (Pro / Ultra / Infinity / Admin) ---------- */
    if (p === "/images/generate") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 4000) : "";
      if (!prompt) return response({ error: "Опишите изображение для генерации", code: "bad_request" }, 400);

      const managed = a.isAdmin ? null : await loadManaged(env, a.userId);
      const credits = await getUserCredits(env, a.userId, managed, a.isAdmin);
      const tier = a.isAdmin ? "infinity" : normTierId(credits && credits.tier, "basic");
      const access = checkProFeatureAccess({ isAdmin: a.isAdmin, hasManaged: !!managed, tier, intent: "generate_image" });
      if (!access.allowed) {
        return response({ error: access.message, code: access.code, required_tiers: access.required_tiers || ["pro", "ultra"] }, 403);
      }

      if (!a.isAdmin && await rateLimited(env, "img:" + a.userId)) {
        return response({ error: "Слишком много запросов генерации изображений. Подождите немного.", code: "rate" }, 429);
      }

      const cfg = await getCoefficientsConfig(env);
      const guard = runPreflightGuardrails(prompt, cfg.guardrails);
      if (!guard.allowed) {
        return response({ error: guard.reason, code: guard.code }, 400);
      }

      const orKey = getProviderSecret(env, "openrouter");
      const gemKey = getProviderSecret(env, "gemini");
      const oaiKey = getProviderSecret(env, "openai");
      if (!orKey && !gemKey && !oaiKey) {
        return response({ error: "На сервере не настроен провайдер генерации изображений", code: "not_configured" }, 503);
      }

      const sl = (cfg.slots && cfg.slots.image) || { mode: "auto", model: "auto", fallback: "google/gemini-2.5-flash-image" };
      const reqModel = (sl.mode === "manual" && sl.model && sl.model !== "auto") ? sl.model : (sl.fallback || "google/gemini-2.5-flash-image");

      if (orKey && (reqModel.includes("/") || (!gemKey && !oaiKey))) {
        const headers = { "Content-Type": "application/json", Authorization: "Bearer " + orKey };
        if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
        const up = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: reqModel.includes("/") ? reqModel : "google/gemini-2.5-flash-image",
            modalities: ["image", "text"],
            messages: [{ role: "user", content: prompt }]
          })
        });
        if (!up.ok) return response({ error: "Ошибка генерации изображения (" + up.status + ")", code: "upstream" }, up.status);
        const j = await up.json();
        return response({ ok: true, provider: "openrouter", model: reqModel, raw: j });
      }
      if (gemKey && (/^gemini/i.test(reqModel) || !oaiKey)) {
        const gm = /^gemini/i.test(reqModel) ? reqModel : "gemini-2.5-flash-image";
        const up = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(gm) + ":generateContent", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": gemKey },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { responseModalities: ["IMAGE", "TEXT"] }
          })
        });
        if (!up.ok) return response({ error: "Ошибка генерации изображения (" + up.status + ")", code: "upstream" }, up.status);
        const j = await up.json();
        return response({ ok: true, provider: "gemini", model: gm, raw: j });
      }
      if (oaiKey) {
        const om = /^gpt-image|dall-e/i.test(reqModel) ? reqModel : "gpt-image-1";
        const up = await fetch("https://api.openai.com/v1/images/generations", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + oaiKey },
          body: JSON.stringify({ model: om, prompt, n: 1, size: "1024x1024" })
        });
        if (!up.ok) return response({ error: "Ошибка генерации изображения (" + up.status + ")", code: "upstream" }, up.status);
        const j = await up.json();
        return response({ ok: true, provider: "openai", model: om, raw: j });
      }
      return response({ error: "Провайдер изображений недоступен", code: "not_configured" }, 503);
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("routing", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
