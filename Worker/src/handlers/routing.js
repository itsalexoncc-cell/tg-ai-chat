import { ALLOWED_ORIGIN, CORS_METHODS } from "../config/constants.js";
import { PROVIDER_META } from "../config/providers.js";
import { getProviderSecret, hasProviderSecret } from "../config/secrets.js";
import { authUser } from "../core/auth.js";
import { decryptKey } from "../core/crypto.js";
import { decoder, logErr, readJson, readLimited, response } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { ensureSchema } from "../db/schema.js";
import {
  getCoefficientsConfig,
  isImageEditCapable,
  isOpenRouterImagesOnlyModel,
  listCatalogModels,
  resolveOpenRouterImageEndpoint
} from "../services/catalog.js";
import { chargeDecisionsCredits, chargeFixedCredits, checkImageEditDailyLimit, getUserCredits, incrementImageEditDailyUsage, normTierId, settleUsage } from "../services/credits.js";
import { runPreflightGuardrails } from "../services/guardrails.js";
import { loadManaged } from "../services/managed.js";
import {
  buildImageCandidates,
  checkProFeatureAccess,
  CARD_SEARCH_ROUTES,
  classifySearchRouteLocal,
  decideSearchRoute,
  decideSystemRoute,
  isNativeDecisionApiModel,
  normSearchRoute,
  pickModelForSlot
} from "../services/routing.js";
import { SEARCH_PROVIDERS, fetchLiveWeatherFromOpenMeteo, runWebSearchGateway } from "../services/search.js";
import { synthesizeSearchWidgetResponse, validateWidgetResponse } from "../services/widgets.js";
import { createAdminTraceRecorder, extractRequestTraceId } from "../services/adminTrace.js";

const STT_MAX_BODY = 10 * 1024 * 1024;
const TTS_MAX_BODY = 65536;
const IMG_DOWNLOAD_MAX_BYTES = 12 * 1024 * 1024;
const IMG_TOTAL_BUDGET_MS = 85000;
function getImgAttemptTimeoutMs(tStart, hasMoreCandidates) {
  const remaining = IMG_TOTAL_BUDGET_MS - (Date.now() - tStart);
  return hasMoreCandidates
    ? Math.min(45000, Math.max(12000, remaining - 6000))
    : Math.min(75000, Math.max(15000, remaining));
}
const MIME_MAP = { wav: "audio/wav", mp3: "audio/mpeg", webm: "audio/webm", ogg: "audio/ogg", m4a: "audio/mp4" };
const BYOK_LLM_PROVS = ["openrouter", "openai", "gemini", "anthropic", "groq", "deepseek", "mistral", "xai"];
const BYOK_DEFAULT_MODELS = {
  openrouter: "openai/gpt-4o-mini",
  openai: "gpt-4o-mini",
  gemini: "gemini-2.5-flash",
  anthropic: "claude-haiku-4-5",
  groq: "llama-3.3-70b-versatile",
  deepseek: "deepseek-chat",
  mistral: "mistral-small-latest",
  xai: "grok-3-mini"
};

function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(uint8) {
  const CHUNK = 0x8000;
  let bin = "";
  for (let i = 0; i < uint8.length; i += CHUNK) {
    bin += String.fromCharCode(...uint8.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function cleanSttText(raw) {
  return String(raw || "").replace(/<\|[^|<>]{1,64}\|>/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeImageMime(raw) {
  const s = String(raw || "").toLowerCase().split(";")[0].trim();
  if (s === "image/jpg") return "image/jpeg";
  if (/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(s)) return s;
  return "image/png";
}

function parseDataUrl(u) {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(u || "").trim());
  return m ? { mime: normalizeImageMime(m[1]), b64: m[2] } : null;
}

function isSafeImageDownloadUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    if (!h || h === "localhost" || h === "0.0.0.0" || h === "::1" || h === "[::1]") return false;
    if (h.endsWith(".local") || h.endsWith(".internal")) return false;
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

async function materializeGeneratedImages(images, downloadTimeoutMs = 15000) {
  const out = [];
  const dlTimeout = Math.min(20000, Math.max(5000, downloadTimeoutMs));
  for (const im of (Array.isArray(images) ? images : [])) {
    if (!im) continue;
    const mime = normalizeImageMime(im.mime);
    if (im.b64) {
      out.push({ mime, b64: String(im.b64) });
      continue;
    }
    if (im.url && isSafeImageDownloadUrl(im.url)) {
      try {
        const res = await fetch(im.url, { method: "GET", signal: AbortSignal.timeout(dlTimeout) });
        if (res.ok) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 0 && buf.byteLength <= IMG_DOWNLOAD_MAX_BYTES) {
            const ct = String(res.headers.get("content-type") || "").toLowerCase().split(";")[0].trim();
            const finalMime = /^image\//.test(ct) ? normalizeImageMime(ct) : mime;
            out.push({ mime: finalMime, b64: bytesToBase64(new Uint8Array(buf)) });
            continue;
          }
        }
      } catch (e) {
        logErr("image_url_download", e);
      }
      out.push({ mime, url: String(im.url) });
    }
  }
  return out;
}

function pushUrlOrDataImage(images, rawUrl, fallbackMime = "image/png") {
  const u = String(rawUrl || "").trim();
  if (!u) return;
  const parsed = parseDataUrl(u);
  if (parsed) {
    images.push(parsed);
  } else if (/^https?:\/\//i.test(u)) {
    images.push({ mime: normalizeImageMime(fallbackMime), url: u });
  }
}

function extractGeneratedImages(provider, j) {
  const images = [];
  const texts = [];
  if (!j || typeof j !== "object") return { images, text: "" };

  if (provider === "openrouter") {
    // 1. Формат OpenRouter Images API (/api/v1/images): data[].b64_json | data[].url + media_type
    if (Array.isArray(j.data)) {
      for (const item of j.data) {
        if (!item || typeof item !== "object") continue;
        const mime = normalizeImageMime(item.media_type || item.mime_type || item.content_type || "image/png");
        if (typeof item.b64_json === "string" && item.b64_json.trim()) {
          const rawB64 = item.b64_json.trim();
          const asData = parseDataUrl(rawB64);
          if (asData) images.push(asData);
          else images.push({ mime, b64: rawB64 });
        } else if (typeof item.url === "string" && item.url.trim()) {
          pushUrlOrDataImage(images, item.url, mime);
        }
        if (item.revised_prompt) texts.push(String(item.revised_prompt));
      }
    }
    // 2. Формат Chat Completions (/api/v1/chat/completions): choices[0].message.images / content
    const msg = j.choices && j.choices[0] && j.choices[0].message;
    if (msg) {
      if (Array.isArray(msg.images)) {
        for (const im of msg.images) {
          const u = (im && im.image_url && im.image_url.url) || (im && im.url) || "";
          const mime = (im && (im.media_type || im.mime_type)) || "image/png";
          pushUrlOrDataImage(images, u, mime);
        }
      }
      if (typeof msg.content === "string" && msg.content.trim()) {
        const trimmed = msg.content.trim();
        const parsed = parseDataUrl(trimmed);
        if (parsed) images.push(parsed);
        else texts.push(trimmed);
      } else if (Array.isArray(msg.content)) {
        for (const p of msg.content) {
          if (!p) continue;
          if (p.type === "text" && p.text) texts.push(String(p.text));
          const u = (p.image_url && p.image_url.url) || p.url || "";
          const mime = p.media_type || p.mime_type || "image/png";
          pushUrlOrDataImage(images, u, mime);
        }
      }
    }
  } else if (provider === "gemini") {
    const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    for (const p of parts) {
      if (!p) continue;
      if (p.text) texts.push(String(p.text));
      const inl = p.inlineData || p.inline_data;
      if (inl && inl.data) {
        images.push({ mime: normalizeImageMime(inl.mimeType || inl.mime_type || "image/png"), b64: String(inl.data) });
      }
    }
  } else if (provider === "openai") {
    const arr = Array.isArray(j.data) ? j.data : [];
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      const mime = normalizeImageMime(item.media_type || item.mime_type || "image/png");
      if (item.b64_json) {
        images.push({ mime, b64: String(item.b64_json) });
      } else if (item.url) {
        pushUrlOrDataImage(images, item.url, mime);
      }
      if (item.revised_prompt) texts.push(String(item.revised_prompt));
    }
  }
  return { images, text: texts.join("\n").trim() };
}

function isOpenRouterNeedsImagesApiError(status, errText) {
  if (status !== 400 && status !== 404 && status !== 405 && status !== 422 && status !== 500) return false;
  return /(?:use|via)\s+(?:the\s+)?\/?api\/v1\/images|cannot be used with(?: the)?\s+chat\/completions|does not support\s+chat\/completions|image generation model.*chat\/completions|only supports?\s+(?:the\s+)?images?\s+(?:api|endpoint)/i.test(String(errText || ""));
}

function isOpenRouterNeedsChatApiError(status, errText) {
  if (status !== 400 && status !== 404 && status !== 405 && status !== 422) return false;
  return /(?:use|via)\s+(?:the\s+)?\/?api\/v1\/chat\/completions|not supported on(?: the)?\s+\/?api\/v1\/images|does not support(?: the)?\s+images?\s+(?:api|endpoint)|not an image api model/i.test(String(errText || ""));
}

async function readUpstreamError(res, fallback) {
  try {
    const txt = await res.text();
    if (!txt) return fallback;
    try {
      const j = JSON.parse(txt);
      const msg = (j && j.error && (j.error.message || j.error.raw)) || j.message || j.error;
      if (typeof msg === "string" && msg.trim()) return msg.trim().slice(0, 320);
    } catch {}
    return txt.trim().slice(0, 240);
  } catch {
    return fallback;
  }
}

function preferredOpenRouterImageModalities(modelId, outputModalities) {
  if (Array.isArray(outputModalities) && outputModalities.length) {
    const hasImg = outputModalities.includes("image");
    const hasTxt = outputModalities.includes("text");
    if (hasImg && !hasTxt) return [["image"], ["image", "text"]];
    if (hasImg && hasTxt) return [["image", "text"], ["image"]];
  }
  if (/(?:muse-image|flux|imagen|seedream|recraft|ideogram|riverflow|grok-imagine|hy-image|mai-image|qwen-image|krea|stable-diffusion|sdxl|dall-e)/i.test(String(modelId || ""))) {
    return [["image"], ["image", "text"]];
  }
  return [["image", "text"], ["image"]];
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

function buildSystemSearchLlmCandidates(env, { isAdmin, managed, cfg, catModels, tier, targetProvider, targetModel, maxPrice }) {
  const out = [];
  const seen = new Set();
  const push = (prov, mdl, mp, customKey = "", customBase = "") => {
    const p = String(prov || "").trim().toLowerCase();
    const m = String(mdl || "").trim();
    if (!p || !m || m === "auto" || !PROVIDER_META[p]) return;
    if (isNativeDecisionApiModel(null, m)) return;
    const key = customKey || getProviderSecret(env, p);
    if (!key) return;
    const sig = p + "|" + m;
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push({ provider: p, model: m, apiKey: key, base: customBase || PROVIDER_META[p].base, maxPrice: mp });
  };

  const reqProv = String(targetProvider || "").trim().toLowerCase();
  const reqModel = String(targetModel || "").trim();
  if (reqModel && reqModel !== "auto") {
    if (isAdmin && reqProv && hasProviderSecret(env, reqProv)) {
      push(reqProv, reqModel, maxPrice);
    } else if (managed) {
      const catHit = (catModels || []).find(m => m.id === reqModel && m.type === "text" && m.status !== "deprecated" && (!reqProv || m.provider === reqProv));
      if (catHit && hasProviderSecret(env, catHit.provider)) {
        push(catHit.provider, catHit.id, maxPrice);
      } else if ((!reqProv || reqProv === "managed" || reqProv === managed.provider) && Array.isArray(managed.models) && (managed.models.length === 0 || managed.models.includes(reqModel))) {
        const mKey = (managed.use_worker_key || !managed.key) ? getProviderSecret(env, managed.provider) : managed.key;
        push(managed.provider, reqModel, maxPrice, mKey, managed.base || "");
      }
    }
  }

  const slotPick = pickModelForSlot(env, cfg, catModels, "simple_chat", tier);
  if (slotPick && slotPick.model && !slotPick.error) {
    push(slotPick.provider, slotPick.model, slotPick.max_price);
  }

  const slSimple = (cfg && cfg.slots && cfg.slots.simple_chat) || {};
  const fallbackMp = slSimple.max_price != null && Number(slSimple.max_price) > 0 ? Number(slSimple.max_price) : null;
  if (hasProviderSecret(env, "openrouter")) {
    push("openrouter", "google/gemini-2.5-flash-lite", fallbackMp);
    push("openrouter", "openai/gpt-4o-mini", fallbackMp);
  }
  if (hasProviderSecret(env, "gemini")) {
    push("gemini", "gemini-2.5-flash", null);
  }
  return out;
}

export async function handleRouting(request, env, url, ctx) {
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
      const forceIntent = typeof body.force_intent === "string" ? body.force_intent.trim() : "";
      const fastVoice = !!body.fast_voice;
      const fastRoute = !!body.fast_route;
      const isWarmup = !!body.warmup;
      const prefRaw = body.preferred_added && typeof body.preferred_added === "object" ? body.preferred_added : null;
      const preferredAdded = (prefRaw && typeof prefRaw.model === "string" && prefRaw.model.trim())
        ? { provider: String(prefRaw.provider || "").trim().slice(0, 48), model: prefRaw.model.trim().slice(0, 140) }
        : null;
      const trace = isWarmup ? null : createAdminTraceRecorder(env, a, {
        traceId: extractRequestTraceId(request, url, body),
        sourceMode: "managed",
        routingType: fastVoice ? "voice" : "system_auto",
        queryPreview: text,
        seqBase: 20
      });
      if (trace) {
        trace.addEvent({
          stage: "route_decide_received",
          operation: "/route/decide",
          status: "ok",
          meta: Object.assign({}, forceIntent ? { force_intent: forceIntent } : {}, fastVoice ? { fast_voice: true } : {}, fastRoute ? { fast_route: true } : {})
        });
      }
      const reqTurnId = typeof body.turn_id === "string" ? body.turn_id.trim() : "";
      const reqChatId = typeof body.chat_id === "string" ? body.chat_id.trim().slice(0, 80) : "";
      const reqChatTitle = typeof body.chat_title === "string" ? body.chat_title.trim().slice(0, 80) : "";
      const routerContext = (body.router_context && typeof body.router_context === "object" && !Array.isArray(body.router_context))
        ? body.router_context
        : null;
      const res = await decideSystemRoute(env, { userId: a.userId, isAdmin: a.isAdmin, text, forceIntent, fastVoice, fastRoute, preferredAdded, routerContext, trace });
      if (trace) await trace.flush(ctx);
      if (!res.ok) {
        return response({ error: res.error, code: res.code }, res.status || 400);
      }
      let decCharged = 0;
      const isCloudDec = !!(res.decision_model && res.engine && res.engine !== "local" && res.engine !== "fast_voice" && res.engine !== "fast_route" && res.engine !== "forced" && res.engine !== "precomputed");
      if (isCloudDec && !a.isAdmin) {
        try {
          const [cfg, managed] = await Promise.all([getCoefficientsConfig(env), loadManaged(env, a.userId)]);
          const db = (cfg && cfg.decisions_billing) || { base_credits: 10, multiplier: 1 };
          const decCost = (db.multiplier > 0 && db.base_credits > 0) ? Math.max(1, Math.round(db.base_credits * db.multiplier)) : 0;
          if (decCost > 0 && managed && managed.billing !== false) {
            decCharged = decCost;
            const pCharge = chargeDecisionsCredits(env, a.userId, managed, decCost, {
              kind: "decisions",
              turn_id: reqTurnId,
              chat_id: reqChatId,
              chat_title: reqChatTitle,
              slot: res.slot || "",
              target_model: (res.route && res.route.model) || "",
              decision_model: res.decision_model || "",
              decision_engine: res.engine || ""
            }, false);
            if (ctx && ctx.waitUntil) ctx.waitUntil(pCharge);
            else await pCharge;
          }
        } catch (e) { logErr("decide_bill", e); }
      }
      const out = Object.assign({}, res, decCharged ? { decision_credits: decCharged } : {}, trace ? { trace_id: trace.traceId } : {});
      return response(out);
    }

    /* ---------- POST /search/web — единый системный поисковый шлюз + структурированные виджеты (Pro / Ultra / Infinity / Admin) ---------- */
    if (p === "/search/web") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const query = typeof body.query === "string" ? body.query.trim().slice(0, 500) : "";
      if (!query) return response({ error: "Введите поисковый запрос", code: "bad_request" }, 400);

      const trace = createAdminTraceRecorder(env, a, {
        traceId: extractRequestTraceId(request, url, body),
        sourceMode: "managed",
        queryPreview: query,
        seqBase: 60
      });
      if (trace) {
        trace.addEvent({
          stage: "provider_request",
          operation: "/search/web",
          status: "ok"
        });
      }

      const managed = a.isAdmin ? null : await loadManaged(env, a.userId);
      const credits = await getUserCredits(env, a.userId, managed, a.isAdmin);
      const tier = a.isAdmin ? "infinity" : normTierId(credits && credits.tier, "basic");
      const access = checkProFeatureAccess({ isAdmin: a.isAdmin, hasManaged: !!managed, tier, intent: "web_search" });
      if (!access.allowed) {
        return response({ error: access.message, code: access.code, required_tiers: access.required_tiers || ["pro", "ultra"] }, 403);
      }

      if (!a.isAdmin && await rateLimited(env, "search:" + a.userId)) {
        return response({ error: "Слишком много поисковых запросов. Подождите немного.", code: "rate" }, 429);
      }

      const [cfg, catModels] = await Promise.all([
        getCoefficientsConfig(env),
        listCatalogModels(env)
      ]);
      const guard = runPreflightGuardrails(query, cfg.guardrails);
      if (!guard.allowed) {
        if (trace) {
          trace.addEvent({ stage: "guardrails_blocked", operation: "/search/web", status: "error", reason: guard.reason });
          await trace.flush(ctx);
        }
        return response({ error: guard.reason, code: guard.code }, 400);
      }

      const searchCfg = cfg.search || {};
      const cost = Math.max(1, Math.round((Number(searchCfg.base_credits) || 400) * (Number(searchCfg.multiplier) || 1)));
      if (!a.isAdmin && !credits.unlimited && (credits.free_active || credits.available < cost)) {
        return response({
          error: "Недостаточно токенов для веб-поиска (требуется " + cost + " ток.).",
          code: "no_credits",
          balance: credits.balance
        }, 402);
      }

      const keys = {};
      for (const sp of SEARCH_PROVIDERS) {
        const k = getProviderSecret(env, sp);
        if (k) keys[sp] = k;
      }

      const preRoute = typeof body.route === "string" ? body.route.trim() : "";
      const localRouteHint = preRoute ? normSearchRoute(preRoute) : classifySearchRouteLocal(query);
      const tWeather0 = Date.now();
      const liveWeatherP = localRouteHint === "weather"
        ? fetchLiveWeatherFromOpenMeteo(query).catch(() => null)
        : Promise.resolve(null);

      const [decRoute, res, preLiveWeather] = await Promise.all([
        decideSearchRoute(env, { cfg, models: catModels, text: query, tier, preRoute, trace }),
        runWebSearchGateway({
          query,
          keys,
          mode: searchCfg.mode || "auto",
          provider: searchCfg.provider || "auto",
          fallback: searchCfg.fallback || "",
          maxResults: searchCfg.max_results || 6,
          maxTokens: searchCfg.max_tokens || 2400,
          appUrl: env.APP_URL || "",
          route: localRouteHint,
          trace
        }),
        liveWeatherP
      ]);

      const resolvedRoute = normSearchRoute(decRoute.route);
      const liveWeather = resolvedRoute === "weather"
        ? (preLiveWeather || await fetchLiveWeatherFromOpenMeteo(query).catch(() => null))
        : null;

      if (!res.ok && !(liveWeather && liveWeather.ok)) {
        if (trace) {
          trace.setSummary({ error_reason: res.error || "Ошибка веб-поиска" });
          await trace.flush(ctx);
        }
        return response({ error: res.error, code: res.code }, res.status || 502);
      }

      const reqTurnId = typeof body.turn_id === "string" ? body.turn_id.trim() : "";
      const reqChatId = typeof body.chat_id === "string" ? body.chat_id.trim().slice(0, 80) : "";
      const reqChatTitle = typeof body.chat_title === "string" ? body.chat_title.trim().slice(0, 80) : "";
      const reqSlot = typeof body.slot === "string" ? body.slot.trim() : "";
      const reqDecModel = typeof body.decision_model === "string" && body.decision_model.trim()
        ? body.decision_model.trim()
        : (decRoute.decision_model || "");
      const reqDecEngine = typeof body.decision_engine === "string" && body.decision_engine.trim()
        ? body.decision_engine.trim()
        : (decRoute.engine && decRoute.engine !== "precomputed" && decRoute.engine !== "local" ? decRoute.engine : "");
      let primaryModel = typeof body.target_model === "string" && body.target_model.trim()
        ? body.target_model.trim()
        : (typeof body.model === "string" && body.model.trim() ? body.model.trim() : "");
      let primaryProvider = typeof body.target_provider === "string" ? body.target_provider.trim() : "";
      let primarySlot = reqSlot;
      if (!primaryModel) {
        const fbSlot = pickModelForSlot(env, cfg, catModels, reqSlot || "simple_chat", tier);
        if (fbSlot && !fbSlot.error && fbSlot.model) {
          primaryModel = fbSlot.model;
          primaryProvider = fbSlot.provider || primaryProvider;
          if (!primarySlot) primarySlot = reqSlot || "simple_chat";
        }
      }
      if (!a.isAdmin && decRoute.decision_model && decRoute.engine && decRoute.engine !== "precomputed" && decRoute.engine !== "local" && managed && managed.billing !== false) {
        const db = (cfg && cfg.decisions_billing) || { base_credits: 10, multiplier: 1 };
        const decCost = (db.multiplier > 0 && db.base_credits > 0) ? Math.max(1, Math.round(db.base_credits * db.multiplier)) : 0;
        if (decCost > 0) {
          const pDec = chargeDecisionsCredits(env, a.userId, managed, decCost, {
            kind: "decisions",
            turn_id: reqTurnId,
            chat_id: reqChatId,
            chat_title: reqChatTitle,
            slot: primarySlot,
            target_model: primaryModel,
            decision_model: decRoute.decision_model,
            decision_engine: decRoute.engine
          }, false);
          if (ctx && ctx.waitUntil) ctx.waitUntil(pDec);
          else await pDec;
        }
      }
      const isWeatherHit = !!(liveWeather && liveWeather.ok);
      const billed = await chargeFixedCredits(env, a.userId, managed, cost, {
        kind: "web_search",
        turn_id: reqTurnId,
        chat_id: reqChatId,
        chat_title: reqChatTitle,
        slot: primarySlot,
        target_model: primaryModel,
        target_provider: primaryProvider,
        decision_model: reqDecModel,
        decision_engine: reqDecEngine,
        provider: isWeatherHit ? "open-meteo" : res.provider,
        model: primaryModel || (isWeatherHit ? "Погода (Open-Meteo)" : ("Веб-поиск (" + (res.model || res.provider) + ")")),
        aux: isWeatherHit ? "open-meteo" : (res.model || res.provider),
        results: (res.ok && Array.isArray(res.results)) ? res.results.length : 1
      }, a.isAdmin);
      if (!billed.ok) {
        return response({ error: "Недостаточно токенов на балансе.", code: "no_credits", balance: billed.balance }, 402);
      }

      // Для погоды приоритетно используем актуальные метеоданные Open-Meteo в реальном времени (исключает летние кэши поисковиков)
      if (resolvedRoute === "weather" && liveWeather && liveWeather.ok && body.synthesize !== false) {
        const webSources = (res.ok && Array.isArray(res.results))
          ? res.results.slice(0, 3).map(r => ({ title: r.title, url: r.url }))
          : [];
        const weatherSources = [liveWeather.source].concat(webSources);
        const validated = validateWidgetResponse({
          route: "weather",
          widget_type: "weather",
          summary: liveWeather.summary,
          data: liveWeather.data,
          sources: weatherSources
        }, "weather", weatherSources, [], liveWeather.summary);
        if (validated && validated.widget_type === "weather") {
          if (trace) {
            trace.addEvent({
              stage: "provider_response",
              operation: "weather_widget",
              provider: "open-meteo",
              model: "open-meteo",
              status: "ok",
              duration_ms: Date.now() - tWeather0,
              meta: { location: validated.data && validated.data.location }
            });
            trace.setSummary({ final_provider: "open-meteo", final_model: "open-meteo" });
            await trace.flush(ctx);
          }
          return response({
            route: validated.route,
            widget_type: validated.widget_type,
            summary: validated.summary,
            data: validated.data,
            sources: validated.sources,
            ok: true,
            synthesized: true,
            decision_engine: decRoute.engine,
            decision_model: decRoute.decision_model || "",
            llm_provider: "open-meteo",
            llm_model: "open-meteo",
            provider: "open-meteo",
            model: "open-meteo",
            query,
            results: [],
            context_text: "",
            credits_charged: billed.charged || 0
          });
        }
      }

      // Синтез карточки — только для «карточных» маршрутов (погода/финансы/…); для default отвечает выбранная пользователем модель с контекстом поиска
      const wantSynthesize = body.synthesize === true || (body.synthesize !== false && CARD_SEARCH_ROUTES.has(resolvedRoute));
      const llmCandidates = wantSynthesize
        ? buildSystemSearchLlmCandidates(env, {
            isAdmin: a.isAdmin,
            managed,
            cfg,
            catModels,
            tier,
            targetProvider: body.target_provider,
            targetModel: body.target_model,
            maxPrice: body.max_price != null && Number(body.max_price) > 0 ? Number(body.max_price) : null
          })
        : [];

      const synth = await synthesizeSearchWidgetResponse({
        query,
        route: resolvedRoute,
        searchRes: res,
        llmCandidates,
        history: Array.isArray(body.history) ? body.history : [],
        userSystemPrompt: typeof body.system === "string" ? body.system.slice(0, 3000) : "",
        appUrl: env.APP_URL || "",
        trace
      });
      if (trace) {
        if (synth.synthesized && synth.llm) {
          trace.setSummary({ final_provider: synth.llm.provider, final_model: synth.llm.model });
        }
        await trace.flush(ctx);
      }

      if (synth.usage && synth.llm && !a.isAdmin && managed && managed.billing !== false) {
        const settleP = settleUsage(env, {
          userId: a.userId,
          hold: 0,
          unlimited: !!credits.unlimited,
          freeMode: !!credits.free_active,
          tier,
          provider: synth.llm.provider,
          model: synth.llm.model,
          promptTokens: synth.usage.promptTokens,
          completionTokens: synth.usage.completionTokens,
          reqChars: synth.usage.reqChars,
          outChars: synth.usage.outChars,
          gotUsage: synth.usage.gotUsage,
          status: "ok",
          voiceTurn: reqTurnId,
          slot: primarySlot,
          decisionModel: reqDecModel,
          decisionEngine: reqDecEngine,
          chatId: reqChatId,
          chatTitle: reqChatTitle
        });
        if (ctx && ctx.waitUntil) ctx.waitUntil(settleP);
        else await settleP;
      }

      const dropRawSearch = !!(synth.synthesized && synth.payload.route !== "default");
      return response({
        route: synth.payload.route,
        widget_type: synth.payload.widget_type,
        summary: synth.payload.summary,
        data: synth.payload.data,
        sources: synth.payload.sources,
        ok: true,
        synthesized: synth.synthesized,
        decision_engine: decRoute.engine,
        decision_model: decRoute.decision_model || "",
        llm_provider: synth.llm ? synth.llm.provider : "",
        llm_model: synth.llm ? synth.llm.model : "",
        provider: res.provider,
        model: res.model || res.provider,
        query: res.query,
        results: dropRawSearch ? [] : res.results,
        context_text: dropRawSearch ? "" : res.context_text,
        credits_charged: billed.charged || 0
      });
    }

    /* ---------- POST /byok/search — BYOK поисковый шлюз + виджеты ТОЛЬКО на личных ключах пользователя (без списания баланса админа) ---------- */
    if (p === "/byok/search") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const query = typeof body.query === "string" ? body.query.trim().slice(0, 500) : "";
      if (!query) return response({ error: "Введите поисковый запрос", code: "bad_request" }, 400);

      const trace = createAdminTraceRecorder(env, a, {
        traceId: extractRequestTraceId(request, url, body),
        sourceMode: "byok",
        queryPreview: query,
        seqBase: 60
      });
      if (trace) {
        trace.addEvent({
          stage: "provider_request",
          operation: "/byok/search",
          source_mode: "byok",
          status: "ok"
        });
      }

      const inlineKeys = (body.keys && typeof body.keys === "object") ? body.keys : {};
      const keys = {};
      for (const sp of SEARCH_PROVIDERS) {
        const k = await loadUserByokKey(env, a.userId, sp, inlineKeys[sp]);
        if (k) keys[sp] = k;
      }
      if (!Object.keys(keys).length) {
        if (trace) {
          trace.addEvent({ stage: "provider_error", operation: "/byok/search", source_mode: "byok", status: "error", reason: "Не найден личный BYOK-ключ поиска" });
          await trace.flush(ctx);
        }
        return response({
          error: "Добавьте ключ Serper, Tavily, Brave, Exa, OpenRouter, Google Gemini или OpenAI в Профиле («Ручная настройка API») либо подключите тариф Pro / Ultra.",
          code: "search_not_configured"
        }, 403);
      }

      const preRoute = typeof body.route === "string" && body.route.trim() ? normSearchRoute(body.route) : classifySearchRouteLocal(query);
      const maxResults = Math.max(1, Math.min(10, Math.round(Number(body.max_results) || 6)));
      const maxTokens = Math.max(400, Math.min(8000, Math.round(Number(body.max_tokens) || 2400)));
      const tWeather0 = Date.now();
      const [res, liveWeather] = await Promise.all([
        runWebSearchGateway({
          query,
          keys,
          mode: "auto",
          provider: typeof body.provider === "string" ? body.provider : "auto",
          fallback: "",
          maxResults,
          maxTokens,
          appUrl: env.APP_URL || "",
          route: preRoute,
          trace
        }),
        preRoute === "weather" ? fetchLiveWeatherFromOpenMeteo(query).catch(() => null) : Promise.resolve(null)
      ]);
      if (!res.ok && !(liveWeather && liveWeather.ok)) {
        if (trace) {
          trace.setSummary({ error_reason: res.error || "Ошибка BYOK-поиска" });
          await trace.flush(ctx);
        }
        return response({ error: res.error, code: res.code }, res.status || 502);
      }

      if (preRoute === "weather" && liveWeather && liveWeather.ok && body.synthesize !== false) {
        const webSources = (res.ok && Array.isArray(res.results))
          ? res.results.slice(0, 3).map(r => ({ title: r.title, url: r.url }))
          : [];
        const weatherSources = [liveWeather.source].concat(webSources);
        const validated = validateWidgetResponse({
          route: "weather",
          widget_type: "weather",
          summary: liveWeather.summary,
          data: liveWeather.data,
          sources: weatherSources
        }, "weather", weatherSources, [], liveWeather.summary);
        if (validated && validated.widget_type === "weather") {
          if (trace) {
            trace.addEvent({
              stage: "provider_response",
              operation: "weather_widget",
              source_mode: "byok",
              provider: "open-meteo",
              model: "open-meteo",
              status: "ok",
              duration_ms: Date.now() - tWeather0,
              meta: { location: validated.data && validated.data.location }
            });
            trace.setSummary({ final_provider: "open-meteo", final_model: "open-meteo" });
            await trace.flush(ctx);
          }
          return response({
            route: validated.route,
            widget_type: validated.widget_type,
            summary: validated.summary,
            data: validated.data,
            sources: validated.sources,
            ok: true,
            synthesized: true,
            llm_provider: "open-meteo",
            llm_model: "open-meteo",
            provider: "open-meteo",
            model: "open-meteo",
            query,
            results: [],
            context_text: ""
          });
        }
      }

      const wantSynthesize = body.synthesize === true || (body.synthesize !== false && CARD_SEARCH_ROUTES.has(preRoute));
      const llmCandidates = [];
      if (wantSynthesize) {
        const seenLlm = new Set();
        const pushByokLlm = (prov, mdl, apiKey, baseUrl = "") => {
          const lp = String(prov || "").trim().toLowerCase();
          const lm = String(mdl || "").trim();
          const lk = String(apiKey || "").trim();
          if (!lp || !lm || !lk || !PROVIDER_META[lp]) return;
          const sig = lp + "|" + lm;
          if (seenLlm.has(sig)) return;
          seenLlm.add(sig);
          llmCandidates.push({ provider: lp, model: lm, apiKey: lk, base: baseUrl || PROVIDER_META[lp].base, maxPrice: null });
        };

        const reqLlm = (body.llm && typeof body.llm === "object") ? body.llm : null;
        if (reqLlm && reqLlm.provider && reqLlm.model && PROVIDER_META[String(reqLlm.provider).toLowerCase()]) {
          const rProv = String(reqLlm.provider).toLowerCase();
          const rKey = await loadUserByokKey(env, a.userId, rProv, reqLlm.key || inlineKeys[rProv]);
          const rBase = typeof reqLlm.base === "string" && /^https:\/\//i.test(reqLlm.base.trim()) ? reqLlm.base.trim() : "";
          pushByokLlm(rProv, reqLlm.model, rKey, rBase);
        }
        for (const lp of BYOK_LLM_PROVS) {
          if (llmCandidates.length >= 2) break;
          const lk = keys[lp] || (await loadUserByokKey(env, a.userId, lp, inlineKeys[lp]));
          if (lk) pushByokLlm(lp, BYOK_DEFAULT_MODELS[lp], lk);
        }
      }

      const synth = await synthesizeSearchWidgetResponse({
        query,
        route: preRoute,
        searchRes: res,
        llmCandidates,
        history: Array.isArray(body.history) ? body.history : [],
        userSystemPrompt: typeof body.system === "string" ? body.system.slice(0, 3000) : "",
        appUrl: env.APP_URL || "",
        trace
      });
      if (trace) {
        if (synth.synthesized && synth.llm) {
          trace.setSummary({ final_provider: synth.llm.provider, final_model: synth.llm.model });
        }
        await trace.flush(ctx);
      }

      const dropRawSearch = !!(synth.synthesized && synth.payload.route !== "default");
      return response({
        route: synth.payload.route,
        widget_type: synth.payload.widget_type,
        summary: synth.payload.summary,
        data: synth.payload.data,
        sources: synth.payload.sources,
        ok: true,
        synthesized: synth.synthesized,
        llm_provider: synth.llm ? synth.llm.provider : "",
        llm_model: synth.llm ? synth.llm.model : "",
        provider: res.provider,
        model: res.model || res.provider,
        query: res.query,
        results: dropRawSearch ? [] : res.results,
        context_text: dropRawSearch ? "" : res.context_text
      });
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
      let dgModel = (parsed && typeof parsed.model === "string" && /^[a-z0-9._-]{2,48}$/i.test(parsed.model.trim()))
        ? parsed.model.trim()
        : "nova-3";
      if (/^flux/i.test(dgModel)) dgModel = "nova-3";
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

    /* ---------- POST /images/generate — жёстко защищённая генерация и редактирование изображений на системных ключах (Pro / Ultra / Infinity / Admin) ---------- */
    if (p === "/images/generate") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 4000) : "";
      if (!prompt) return response({ error: "Опишите изображение для генерации", code: "bad_request" }, 400);

      // Необязательное исходное изображение для режима редактирования (image-to-image)
      let refImg = null;
      if (body.reference_image && typeof body.reference_image === "object") {
        const rawMime = String(body.reference_image.mime || "image/jpeg").toLowerCase().split(";")[0].trim();
        const rawData = typeof body.reference_image.data === "string" ? body.reference_image.data.replace(/\s+/g, "") : "";
        if (/^image\/(png|jpeg|jpg|webp|gif)$/.test(rawMime) && rawData.length > 64 && rawData.length <= 6_000_000) {
          refImg = { mime: rawMime === "image/jpg" ? "image/jpeg" : rawMime, data: rawData };
        }
      }
      const editInstruction = typeof body.edit_prompt === "string" ? body.edit_prompt.trim().slice(0, 2000) : "";
      const isEdit = !!(refImg || body.is_edit || body.slot === "image_edit");
      const multimodalPrompt = refImg
        ? (
          "Отредактируй приложенное изображение строго по указанию пользователя, сохранив общую композицию, стиль и детали, которые не просили менять.\n" +
          (editInstruction ? ("Правка: " + editInstruction + "\n") : "") +
          "Полный контекст изображения: " + prompt
        ).slice(0, 4000)
        : prompt;

      const trace = createAdminTraceRecorder(env, a, {
        traceId: extractRequestTraceId(request, url, body),
        sourceMode: "managed",
        queryPreview: editInstruction || prompt,
        seqBase: 140
      });
      const tImgStart = Date.now();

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

      const [cfg, catModels] = await Promise.all([
        getCoefficientsConfig(env),
        listCatalogModels(env)
      ]);
      const guard = runPreflightGuardrails(editInstruction || prompt, cfg.guardrails);
      if (!guard.allowed) {
        if (trace) {
          trace.addEvent({ stage: "guardrails_blocked", operation: "/images/generate", status: "error", reason: guard.reason });
          trace.setSummary({ status: "error", error_reason: guard.reason });
          await trace.flush(ctx);
        }
        return response({ error: guard.reason, code: guard.code }, 400);
      }

      const imgSlotId = isEdit ? "image_edit" : "image";
      const editQuota = await checkImageEditDailyLimit(env, a.userId, tier, cfg.image_edit_billing, a.isAdmin);
      if (isEdit && !editQuota.allowed) {
        const ultraLimit = cfg.image_edit_billing && cfg.image_edit_billing.ultra_daily_limit != null
          ? Math.max(0, Math.round(Number(cfg.image_edit_billing.ultra_daily_limit)))
          : 20;
        const canUpgradeUltra = tier !== "ultra" && (ultraLimit === 0 || ultraLimit > editQuota.limit);
        const limitMsg = "Дневной лимит редактирования изображений исчерпан (" + editQuota.used + " из " + editQuota.limit + "). Сброс " + editQuota.resetIn + ". Вы можете продолжать генерировать новые изображения по тексту" + (canUpgradeUltra ? (ultraLimit === 0 ? " или перейти на тариф Ultra — там редактирование без ограничений." : " или перейти на тариф Ultra (до " + ultraLimit + " редактирований в день).") : ".");
        if (trace) {
          trace.addEvent({ stage: "quota_blocked", operation: "image_edit_limit", status: "error", reason: limitMsg });
          trace.setSummary({ status: "error", error_reason: limitMsg });
          await trace.flush(ctx);
        }
        return response({
          error: limitMsg,
          code: "image_edit_limit",
          edit_limit: editQuota.limit,
          edit_used: editQuota.used,
          reset_at: editQuota.resetAt,
          reset_in: editQuota.resetIn,
          required_tiers: canUpgradeUltra ? ["ultra"] : []
        }, 429);
      }

      const imgBill = isEdit ? (cfg.image_edit_billing || {}) : (cfg.image_billing || {});
      const rawBase = imgBill.base_credits != null ? Number(imgBill.base_credits) : (isEdit ? 750 : 500);
      const rawMult = imgBill.multiplier != null ? Number(imgBill.multiplier) : 1;
      const imgCost = (rawBase > 0 && rawMult > 0) ? Math.max(1, Math.round(rawBase * rawMult)) : 0;
      if (!a.isAdmin && !credits.unlimited && imgCost > 0 && (credits.free_active || credits.available < imgCost)) {
        return response({
          error: "Недостаточно токенов для " + (isEdit ? "редактирования" : "генерации") + " изображения (требуется " + imgCost + " ток.).",
          code: "no_credits",
          balance: credits.balance
        }, 402);
      }

      const orKey = getProviderSecret(env, "openrouter");
      const gemKey = getProviderSecret(env, "gemini");
      const oaiKey = getProviderSecret(env, "openai");
      if (!orKey && !gemKey && !oaiKey) {
        if (trace) {
          trace.addEvent({ stage: "provider_error", operation: "/images/generate", status: "error", reason: "На сервере не настроен провайдер генерации изображений" });
          trace.setSummary({ status: "error", error_reason: "Провайдер изображений не настроен" });
          await trace.flush(ctx);
        }
        return response({ error: "На сервере не настроен провайдер генерации изображений", code: "not_configured" }, 503);
      }

      const built = buildImageCandidates(env, cfg, catModels, tier, imgSlotId, { textOnlyOnly: !isEdit && !editQuota.allowed });
      if (built && built.error) {
        if (trace) {
          trace.addEvent({ stage: "model_selected", operation: "slot:" + imgSlotId, status: "error", reason: built.error });
          trace.setSummary({ status: "error", error_reason: built.error });
          await trace.flush(ctx);
        }
        return response({ error: built.error, code: built.code || "no_model_within_price_limit" }, 400);
      }
      const imgSlot = (cfg && cfg.slots && cfg.slots[imgSlotId]) || {};
      const hasPriceCap = imgSlot.mode !== "manual" && imgSlot.max_price != null && Number(imgSlot.max_price) > 0;
      if ((!built || !Array.isArray(built.candidates) || !built.candidates.length) && hasPriceCap) {
        const errTxt = "В каталоге нет моделей " + (isEdit ? "редактирования " : "") + "изображений дешевле $" + Number(imgSlot.max_price) + " за картинку. Увеличьте лимит «Макс. цена» в разделе «Коэффициенты» или выберите модель вручную.";
        if (trace) {
          trace.addEvent({ stage: "model_selected", operation: "slot:" + imgSlotId, status: "error", reason: errTxt });
          trace.setSummary({ status: "error", error_reason: errTxt });
          await trace.flush(ctx);
        }
        return response({
          error: errTxt,
          code: "no_model_within_price_limit"
        }, 400);
      }
      const rawCandidates = (built && Array.isArray(built.candidates) && built.candidates.length)
        ? built.candidates.slice()
        : (orKey
          ? [{ provider: "openrouter", model: "google/gemini-2.5-flash-image", output_modalities: ["image", "text"], supports_input_references: true }]
          : (gemKey
            ? [{ provider: "gemini", model: "gemini-2.5-flash-image", output_modalities: null, supports_input_references: true }]
            : [{ provider: "openai", model: "gpt-image-1", output_modalities: null, supports_input_references: true }]));

      // При редактировании учитываем preferred_model ТОЛЬКО если модель поддерживает входное изображение
      const prefProv = typeof body.preferred_provider === "string" ? body.preferred_provider.trim().toLowerCase() : "";
      const prefModel = typeof body.preferred_model === "string" ? body.preferred_model.trim() : "";
      const candidates = rawCandidates.slice();
      if (prefModel) {
        const matchIdx = candidates.findIndex(c => c.model === prefModel && (!prefProv || c.provider === prefProv));
        const effProv = (prefProv === "openrouter" && orKey) ? "openrouter"
          : ((prefProv === "gemini" && gemKey) ? "gemini"
            : ((prefProv === "openai" && oaiKey) ? "openai" : (matchIdx >= 0 ? candidates[matchIdx].provider : "")));
        const catHit = (effProv && Array.isArray(catModels))
          ? catModels.find(m => m && m.provider === effProv && m.id === prefModel)
          : null;
        const hitMeta = (catHit && catHit.meta && typeof catHit.meta === "object") ? catHit.meta : {};
        const prefEditCapable = isImageEditCapable(catHit || { id: prefModel, provider: effProv, meta: hitMeta });
        const allowPref = isEdit ? prefEditCapable : (!editQuota.allowed ? !prefEditCapable : true);

        if (allowPref) {
          if (matchIdx > 0) {
            const [matched] = candidates.splice(matchIdx, 1);
            candidates.unshift(matched);
          } else if (matchIdx < 0 && effProv) {
            candidates.unshift({
              provider: effProv,
              model: prefModel,
              output_modalities: Array.isArray(hitMeta.output_modalities) ? hitMeta.output_modalities : null,
              input_modalities: Array.isArray(hitMeta.input_modalities) ? hitMeta.input_modalities : null,
              image_endpoint: typeof hitMeta.image_endpoint === "string" ? hitMeta.image_endpoint : "",
              supports_input_references: prefEditCapable
            });
          }
        }
      }

      // При редактировании (refImg) стабильно предпочитаем модели с поддержкой input_references
      if (isEdit && refImg && candidates.length > 1) {
        const refCapable = candidates.filter(c => c.supports_input_references !== false);
        const refOnlyText = candidates.filter(c => c.supports_input_references === false);
        if (refCapable.length && refOnlyText.length) {
          candidates.splice(0, candidates.length, ...refCapable, ...refOnlyText);
        }
      }

      const imgOp = isEdit ? "image_edit" : "image_generation";
      if (trace && candidates[0]) {
        trace.addEvent({
          stage: "model_selected",
          operation: "slot:" + imgSlotId,
          provider: candidates[0].provider,
          model: candidates[0].model,
          status: "ok",
          meta: { candidates_count: candidates.length, is_edit: isEdit, has_ref: !!refImg, reused_model: !!(prefModel && candidates[0].model === prefModel) }
        });
        trace.setSummary({
          initial_provider: candidates[0].provider,
          initial_model: candidates[0].model
        });
      }

      let usedProv = "";
      let usedModel = "";
      let extracted = { images: [], text: "" };
      let lastStatus = 502;
      let lastErr = "Не удалось сгенерировать изображение";
      let lastModel = candidates[0] ? candidates[0].model : "";

      for (let ci = 0; ci < candidates.length; ci++) {
        if (ci > 0 && (IMG_TOTAL_BUDGET_MS - (Date.now() - tImgStart)) < 8000) break;
        const hasMore = ci + 1 < candidates.length;
        const cand = candidates[ci];
        const prov = cand.provider;
        const mdl = cand.model;
        lastModel = mdl;
        const tCand = Date.now();
        if (trace && ci > 0) {
          trace.addEvent({
            stage: "model_switch",
            operation: imgOp,
            provider: prov,
            model: mdl,
            status: "fallback",
            reason: `Переключение модели после ошибки: ${lastErr}`
          });
        }

        if (prov === "openrouter" && orKey) {
          const headers = { "Content-Type": "application/json", Authorization: "Bearer " + orKey };
          if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
          const primaryEp = resolveOpenRouterImageEndpoint(mdl, cand);

          const runOpenRouterAttempt = async (ep) => {
            const epPath = ep === "images" ? "/api/v1/images" : "/api/v1/chat/completions";
            const targetUrl = "https://openrouter.ai" + epPath;
            const attemptMs = getImgAttemptTimeoutMs(tImgStart, hasMore);
            let orBody;
            if (ep === "images") {
              const useRef = Boolean(refImg && cand.supports_input_references !== false);
              orBody = {
                model: mdl,
                prompt: useRef ? multimodalPrompt : prompt
              };
              if (useRef) {
                orBody.input_references = [
                  { type: "image_url", image_url: { url: "data:" + refImg.mime + ";base64," + refImg.data } }
                ];
              }
            } else {
              const modPlans = preferredOpenRouterImageModalities(mdl, cand.output_modalities);
              const msgContent = refImg
                ? [
                  { type: "image_url", image_url: { url: "data:" + refImg.mime + ";base64," + refImg.data } },
                  { type: "text", text: multimodalPrompt }
                ]
                : prompt;
              orBody = {
                model: mdl,
                modalities: modPlans[0] || ["image", "text"],
                messages: [{ role: "user", content: msgContent }]
              };
            }

            if (trace) {
              trace.addEvent({
                stage: "provider_request",
                operation: imgOp,
                provider: "openrouter",
                model: mdl,
                status: "ok",
                meta: { endpoint: epPath, timeout_ms: attemptMs }
              });
            }

            let up;
            try {
              up = await fetch(targetUrl, {
                method: "POST",
                headers,
                body: JSON.stringify(orBody),
                signal: AbortSignal.timeout(attemptMs)
              });
            } catch (fetchErr) {
              const isTo = fetchErr && (fetchErr.name === "TimeoutError" || fetchErr.name === "AbortError");
              const err = isTo
                ? ("Превышено время ожидания ответа OpenRouter (" + Math.round(attemptMs / 1000) + "с)")
                : "Нет ответа от OpenRouter при генерации изображения";
              if (trace) {
                trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "openrouter", model: mdl, status: "error", duration_ms: Date.now() - tCand, reason: err, meta: { endpoint: epPath } });
              }
              return { ok: false, status: isTo ? 504 : 502, err };
            }
            if (!up.ok) {
              const err = await readUpstreamError(up, "Ошибка генерации изображения (" + up.status + ")");
              if (trace) {
                trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "openrouter", model: mdl, status: "error", duration_ms: Date.now() - tCand, reason: `HTTP ${up.status}: ${err}`, meta: { endpoint: epPath } });
              }
              return { ok: false, status: up.status, err };
            }
            let okJson = null;
            try { okJson = await up.json(); } catch { okJson = null; }
            if (okJson) {
              const rawEx = extractGeneratedImages("openrouter", okJson);
              const images = await materializeGeneratedImages(rawEx.images, IMG_TOTAL_BUDGET_MS - (Date.now() - tImgStart));
              if (images.length) {
                return { ok: true, ex: { images, text: rawEx.text }, endpoint: epPath };
              }
              const err = rawEx.text
                ? ("Модель " + mdl + " ответила текстом вместо изображения: " + rawEx.text.slice(0, 160))
                : ("Модель " + mdl + " не вернула изображение");
              if (trace) {
                trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "openrouter", model: mdl, status: "error", duration_ms: Date.now() - tCand, reason: err, meta: { endpoint: epPath } });
              }
              return { ok: false, status: 502, err };
            }
            const err = "Модель " + mdl + " вернула пустой ответ";
            if (trace) {
              trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "openrouter", model: mdl, status: "error", duration_ms: Date.now() - tCand, reason: err, meta: { endpoint: epPath } });
            }
            return { ok: false, status: 502, err };
          };

          let orRes = await runOpenRouterAttempt(primaryEp);
          if (!orRes.ok) {
            if (primaryEp === "chat" && isOpenRouterNeedsImagesApiError(orRes.status, orRes.err)) {
              if (trace) {
                trace.addEvent({
                  stage: "fallback",
                  operation: "openrouter_endpoint_switch",
                  provider: "openrouter",
                  model: mdl,
                  status: "fallback",
                  reason: "Модель требует /api/v1/images вместо /api/v1/chat/completions"
                });
              }
              orRes = await runOpenRouterAttempt("images");
            } else if (primaryEp === "images" && !isOpenRouterImagesOnlyModel(mdl, cand) && isOpenRouterNeedsChatApiError(orRes.status, orRes.err)) {
              if (trace) {
                trace.addEvent({
                  stage: "fallback",
                  operation: "openrouter_endpoint_switch",
                  provider: "openrouter",
                  model: mdl,
                  status: "fallback",
                  reason: "Модель требует /api/v1/chat/completions вместо /api/v1/images"
                });
              }
              orRes = await runOpenRouterAttempt("chat");
            }
          }

          if (orRes.ok) {
            usedProv = "openrouter";
            usedModel = mdl;
            extracted = orRes.ex;
            if (trace) {
              trace.addEvent({
                stage: "provider_response",
                operation: imgOp,
                provider: "openrouter",
                model: mdl,
                status: "ok",
                duration_ms: Date.now() - tCand,
                meta: { images_count: orRes.ex.images.length, endpoint: orRes.endpoint }
              });
            }
            break;
          }
          lastStatus = orRes.status;
          lastErr = orRes.err;
          continue;
        } else if (prov === "gemini" && gemKey) {
          const gModel = /^gemini/i.test(mdl) ? mdl : "gemini-2.5-flash-image";
          const attemptMs = getImgAttemptTimeoutMs(tImgStart, hasMore);
          const parts = refImg
            ? [{ inline_data: { mime_type: refImg.mime, data: refImg.data } }, { text: multimodalPrompt }]
            : [{ text: prompt }];
          if (trace) {
            trace.addEvent({
              stage: "provider_request",
              operation: imgOp,
              provider: "gemini",
              model: gModel,
              status: "ok",
              meta: { timeout_ms: attemptMs }
            });
          }
          let up;
          try {
            up = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(gModel) + ":generateContent", {
              method: "POST",
              headers: { "Content-Type": "application/json", "x-goog-api-key": gemKey },
              body: JSON.stringify({
                contents: [{ role: "user", parts }],
                generationConfig: { responseModalities: ["IMAGE", "TEXT"] }
              }),
              signal: AbortSignal.timeout(attemptMs)
            });
          } catch (fetchErr) {
            const isTo = fetchErr && (fetchErr.name === "TimeoutError" || fetchErr.name === "AbortError");
            lastStatus = isTo ? 504 : 502;
            lastErr = isTo
              ? ("Превышено время ожидания ответа Google Gemini (" + Math.round(attemptMs / 1000) + "с)")
              : "Нет ответа от Google Gemini при генерации изображения";
            if (trace) {
              trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "gemini", model: gModel, status: "error", duration_ms: Date.now() - tCand, reason: lastErr });
            }
            continue;
          }
          if (!up.ok) {
            lastStatus = up.status;
            lastErr = await readUpstreamError(up, "Ошибка Gemini Image (" + up.status + ")");
            if (trace) {
              trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "gemini", model: gModel, status: "error", duration_ms: Date.now() - tCand, reason: `HTTP ${up.status}: ${lastErr}` });
            }
            continue;
          }
          let j = null;
          try { j = await up.json(); } catch { j = null; }
          const ex = extractGeneratedImages("gemini", j);
          if (ex.images.length) {
            usedProv = "gemini";
            usedModel = gModel;
            extracted = ex;
            if (trace) {
              trace.addEvent({ stage: "provider_response", operation: imgOp, provider: "gemini", model: gModel, status: "ok", duration_ms: Date.now() - tCand, meta: { images_count: ex.images.length } });
            }
            break;
          }
          lastStatus = 502;
          lastErr = "Модель " + gModel + " не вернула изображение";
          if (trace) {
            trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "gemini", model: gModel, status: "error", duration_ms: Date.now() - tCand, reason: lastErr });
          }
        } else if (prov === "openai" && oaiKey) {
          const oModel = /^gpt-image|dall-e/i.test(mdl) ? mdl : "gpt-image-1";
          const canEditApi = !!(refImg && !/^dall-e-3/i.test(oModel));
          const attemptMs = getImgAttemptTimeoutMs(tImgStart, hasMore);
          if (trace) {
            trace.addEvent({ stage: "provider_request", operation: imgOp, provider: "openai", model: oModel, status: "ok", meta: { timeout_ms: attemptMs } });
          }
          let up;
          try {
            if (canEditApi) {
              const bin = atob(refImg.data);
              const bytes = new Uint8Array(bin.length);
              for (let bi = 0; bi < bin.length; bi++) bytes[bi] = bin.charCodeAt(bi);
              const ext = refImg.mime === "image/png" ? "png" : (refImg.mime === "image/webp" ? "webp" : "jpg");
              const fd = new FormData();
              fd.append("model", oModel);
              fd.append("prompt", multimodalPrompt);
              fd.append("size", "1024x1024");
              fd.append("image", new Blob([bytes], { type: refImg.mime }), "source." + ext);
              up = await fetch("https://api.openai.com/v1/images/edits", {
                method: "POST",
                headers: { Authorization: "Bearer " + oaiKey },
                body: fd,
                signal: AbortSignal.timeout(attemptMs)
              });
            } else {
              up = await fetch("https://api.openai.com/v1/images/generations", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: "Bearer " + oaiKey },
                body: JSON.stringify({ model: oModel, prompt, n: 1, size: "1024x1024" }),
                signal: AbortSignal.timeout(attemptMs)
              });
            }
          } catch (fetchErr) {
            const isTo = fetchErr && (fetchErr.name === "TimeoutError" || fetchErr.name === "AbortError");
            lastStatus = isTo ? 504 : 502;
            lastErr = isTo
              ? ("Превышено время ожидания ответа OpenAI (" + Math.round(attemptMs / 1000) + "с)")
              : "Нет ответа от OpenAI при генерации изображения";
            if (trace) {
              trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "openai", model: oModel, status: "error", duration_ms: Date.now() - tCand, reason: lastErr });
            }
            continue;
          }
          if (!up.ok) {
            lastStatus = up.status;
            lastErr = await readUpstreamError(up, "Ошибка OpenAI Image (" + up.status + ")");
            if (trace) {
              trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "openai", model: oModel, status: "error", duration_ms: Date.now() - tCand, reason: `HTTP ${up.status}: ${lastErr}` });
            }
            continue;
          }
          let j = null;
          try { j = await up.json(); } catch {}
          const rawEx = extractGeneratedImages("openai", j);
          const images = await materializeGeneratedImages(rawEx.images, IMG_TOTAL_BUDGET_MS - (Date.now() - tImgStart));
          if (images.length) {
            usedProv = "openai";
            usedModel = oModel;
            extracted = { images, text: rawEx.text };
            if (trace) {
              trace.addEvent({ stage: "provider_response", operation: imgOp, provider: "openai", model: oModel, status: "ok", duration_ms: Date.now() - tCand, meta: { images_count: images.length } });
            }
            break;
          }
          lastStatus = 502;
          lastErr = "Модель " + oModel + " не вернула изображение";
          if (trace) {
            trace.addEvent({ stage: "provider_error", operation: imgOp, provider: "openai", model: oModel, status: "error", duration_ms: Date.now() - tCand, reason: lastErr });
          }
        }
      }

      if (!usedProv || !extracted.images.length) {
        if (trace) {
          trace.setSummary({
            final_model: lastModel,
            status: "error",
            total_ms: Date.now() - tImgStart,
            error_reason: lastErr
          });
          await trace.flush(ctx);
        }
        return response({
          error: lastErr + (lastModel ? " (" + lastModel + ")" : ""),
          code: lastStatus === 429 ? "rate" : "upstream",
          model: lastModel
        }, lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502);
      }

      let billed = { ok: true, charged: 0 };
      if (imgCost > 0) {
        billed = await chargeFixedCredits(env, a.userId, managed, imgCost, {
          kind: isEdit ? "image_edit" : "image_generation",
          turn_id: typeof body.turn_id === "string" ? body.turn_id.trim() : "",
          chat_id: typeof body.chat_id === "string" ? body.chat_id.trim().slice(0, 80) : "",
          chat_title: typeof body.chat_title === "string" ? body.chat_title.trim().slice(0, 80) : "",
          slot: imgSlotId,
          decision_model: typeof body.decision_model === "string" ? body.decision_model.trim() : "",
          decision_engine: typeof body.decision_engine === "string" ? body.decision_engine.trim() : "",
          provider: usedProv,
          model: usedModel
        }, a.isAdmin);
        if (!billed.ok) {
          return response({ error: "Недостаточно токенов на балансе.", code: "no_credits", balance: billed.balance }, 402);
        }
      }
      if (isEdit && !a.isAdmin) {
        await incrementImageEditDailyUsage(env, a.userId);
      }

      if (trace) {
        trace.setSummary({
          final_provider: usedProv,
          final_model: usedModel,
          status: "ok",
          total_ms: Date.now() - tImgStart,
          error_reason: ""
        });
        await trace.flush(ctx);
      }

      const outPayload = {
        ok: true,
        provider: usedProv,
        model: usedModel,
        images: extracted.images,
        text: extracted.text,
        credits_charged: billed.charged || 0
      };
      if (isEdit && !editQuota.unlimited) {
        const usedAfter = editQuota.used + 1;
        outPayload.edit_quota = {
          limit: editQuota.limit,
          used: usedAfter,
          remaining: Math.max(0, editQuota.limit - usedAfter),
          reset_at: editQuota.resetAt,
          reset_in: editQuota.resetIn
        };
      }
      return response(outPayload);
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("routing", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
