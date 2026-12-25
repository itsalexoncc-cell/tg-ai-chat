import { getProviderSecret, hasProviderSecret } from "../config/secrets.js";
import { logErr } from "../core/http.js";
import { getCoefficientsConfig, listCatalogModels } from "./catalog.js";
import { getUserCredits, normTierId } from "./credits.js";
import { runPreflightGuardrails } from "./guardrails.js";
import { loadManaged } from "./managed.js";

/* Тарифы, которым доступны генерация изображений, документов и системный веб-поиск на мастер-ключах */
export const PRO_FEATURE_TIERS = new Set(["pro", "ultra", "infinity"]);
export const TASK_TYPES = new Set(["simple_chat", "coding", "deep_reasoning"]);
export const INTENT_TYPES = new Set(["generate_image", "generate_document", "web_search"]);

const IMG_INTENT_RE = /(?:^|[\s,.;:!?])(нарисуй|сгенерируй\s+(?:мне\s+)?(?:картинк|изображен|фото|арт|логотип|иллюстрац|обложк|аватар)|создай\s+(?:мне\s+)?(?:картинк|изображен|логотип|арт|иллюстрац|обложк)|сделай\s+(?:мне\s+)?(?:картинк|изображен|логотип|арт|иллюстрац)|generate\s+(?:an?\s+)?(?:image|picture|photo|illustration|logo|art)|draw\s+(?:me\s+)?(?:an?\s+)?|render\s+(?:an?\s+)?image)/i;
const DOC_INTENT_RE = /(?:^|[\s,.;:!?])((?:составь|напиши|подготовь|сделай|оформи|сгенерируй|создай)\s+(?:мне\s+)?(?:заявлени|жалоб|претензи|договор|акт|доверенност|резюме|коммерческ\w+\s+предложени|приказ|докладн|объяснительн|характеристик|ходатайств|исков\w+\s+заявлени|документ|отч[её]т|файл|таблиц|презентац|pdf|docx|xlsx|csv|pages)|сохрани\s+(?:в|как)\s+(?:pdf|docx|txt|pages|файл)|export\s+(?:as|to)\s+(?:pdf|docx|txt|pages)|generate\s+(?:a\s+)?(?:document|report|contract|complaint|application|pdf|docx|pages))/i;
const WEB_INTENT_RE = /(?:^|[\s,.;:!?])(найди\s+в\s+интернет|найди\s+в\s+сет|погугли|поищи\s+в\s+(?:сет|интернет)|свежие\s+новости|последние\s+новости|курс\s+(?:доллар|евро|рубл|биткоин|btc|usd|eur)|погода\s+(?:в|на|сегодня|завтра)|что\s+произошло\s+сегодня|актуальн(?:ая|ые|ый)\s+(?:цен|курс|новост|верси)|search\s+the\s+web|latest\s+news|current\s+price)/i;

const CODE_RE = /(```|\b(?:function|const|let|var|class|import|export|async|await|SELECT\s+.+\s+FROM|CREATE\s+TABLE|def\s+\w+|public\s+static|console\.log|docker|kubernetes|nginx|git\s+|npm\s+|pip\s+|regex|typescript|javascript|python|golang|rust|kotlin|swift|solidity|graphql)\b|напиши\s+(?:код|скрипт|функци|запрос\s+sql|программ)|исправь\s+(?:баг|ошибк|код)|рефакторинг|отладк)/i;
const REASON_RE = /(докажи|теорем|пошагов(?:ый|ое)\s+(?:анализ|разбор|план)|глубок(?:ий|ое)\s+анализ|сравни\s+подробно|архитектур(?:а|у|ное)|бизнес-?план|стратеги(?:я|ю)|математическ|дифференциальн|интеграл|сложн(?:ая|ый)\s+задач|analyze\s+in\s+depth|step[- ]by[- ]step\s+proof|architecture\s+design|trade-?offs)/i;

/* Быстрый локальный классификатор (0 токенов, 0 мс, уровень DeBERTa/SetFit по эвристикам и ключевым признакам) */
export function classifyLocal(text) {
  const s = String(text || "").trim();
  const intents = [];
  if (IMG_INTENT_RE.test(s) && !/\b(?:css|svg|canvas|html|matplotlib|chart\.js)\b/i.test(s)) {
    intents.push("generate_image");
  }
  if (DOC_INTENT_RE.test(s)) {
    intents.push("generate_document");
  }
  if (WEB_INTENT_RE.test(s)) {
    intents.push("web_search");
  }

  let task = "simple_chat";
  if (CODE_RE.test(s)) {
    task = "coding";
  } else if (REASON_RE.test(s) || s.length >= 480) {
    task = "deep_reasoning";
  }

  return { task, intents, engine: "local" };
}

export function isDynamicPriceModel(m) {
  if (!m) return false;
  if (m.id === "openrouter/auto") return true;
  if (Number(m.price_input) < 0 || Number(m.price_output) < 0) return true;
  return !!(m.meta && m.meta.dynamic_price);
}

export function isModelWithinMaxPrice(m, maxPrice) {
  if (maxPrice == null || !Number.isFinite(Number(maxPrice)) || Number(maxPrice) <= 0) return true;
  if (!m) return false;
  if (m.is_free) return true;
  if (isDynamicPriceModel(m)) return false;
  const lim = Number(maxPrice);
  const pi = Number(m.price_input) || 0;
  const po = Number(m.price_output) || 0;
  if (m.price_unit === "1m_tokens") {
    if (pi <= 0 && po <= 0) return false; // неизвестная платная цена — не допускаем при строгом лимите
    return pi <= lim && po <= lim;
  }
  if (pi <= 0) return false;
  return pi <= lim;
}

function parseDecisionJson(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const task = TASK_TYPES.has(j.task) ? j.task : "simple_chat";
    const intents = Array.isArray(j.intents)
      ? Array.from(new Set(j.intents.map(x => String(x || "").trim()).filter(x => INTENT_TYPES.has(x))))
      : [];
    return { task, intents, engine: "cloud" };
  } catch {
    return null;
  }
}

/* Вызов облачной Decisions-модели СТРОГО для системных запросов (подписка / админ) */
async function classifyWithCloudDecision(env, cfg, text) {
  const sl = (cfg.slots && cfg.slots.decisions) || { mode: "auto", model: "auto", fallback: "google/gemini-2.5-flash-lite", max_price: null };
  const orKey = getProviderSecret(env, "openrouter");
  const groqKey = getProviderSecret(env, "groq");
  const gemKey = getProviderSecret(env, "gemini");

  let model = (sl.mode === "manual" && sl.model && sl.model !== "auto") ? sl.model : (sl.fallback || "google/gemini-2.5-flash-lite");
  if (model === "auto") model = "google/gemini-2.5-flash-lite";
  const maxPrice = sl.max_price != null && Number(sl.max_price) > 0 ? Number(sl.max_price) : null;

  const sysMsg = "Classify the user message strictly as JSON: {\"task\":\"simple_chat|coding|deep_reasoning\",\"intents\":[]}. Allowed intents: \"generate_image\", \"generate_document\", \"web_search\". Reply with JSON only.";
  const userSnippet = String(text || "").slice(0, 1200);

  try {
    if (orKey && (model.includes("/") || !gemKey)) {
      const headers = { "Content-Type": "application/json", Authorization: "Bearer " + orKey };
      if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
      const targetModel = model.includes("/") ? model : "google/gemini-2.5-flash-lite";
      const body = {
        model: targetModel,
        temperature: 0,
        max_tokens: 70,
        messages: [{ role: "system", content: sysMsg }, { role: "user", content: userSnippet }]
      };
      if (maxPrice) body.provider = { max_price: { prompt: maxPrice, completion: maxPrice } };
      if (targetModel === "openrouter/auto") body.cost_tier = "low";
      const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(4500),
        body: JSON.stringify(body)
      });
      if (r.ok) {
        const j = await r.json();
        const txt = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        const parsed = parseDecisionJson(txt);
        if (parsed) return Object.assign(parsed, { decision_model: targetModel });
      }
    } else if (groqKey) {
      const gm = /llama|qwen|gemma/i.test(model) ? model : "llama-3.3-70b-versatile";
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + groqKey },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({
          model: gm,
          temperature: 0,
          max_tokens: 70,
          messages: [{ role: "system", content: sysMsg }, { role: "user", content: userSnippet }]
        })
      });
      if (r.ok) {
        const j = await r.json();
        const txt = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        const parsed = parseDecisionJson(txt);
        if (parsed) return Object.assign(parsed, { decision_model: gm });
      }
    } else if (gemKey) {
      const gm = /^gemini/i.test(model) ? model : "gemini-2.5-flash-lite";
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(gm) + ":generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": gemKey },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sysMsg }] },
          contents: [{ role: "user", parts: [{ text: userSnippet }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 70 }
        })
      });
      if (r.ok) {
        const j = await r.json();
        const txt = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts && j.candidates[0].content.parts[0] && j.candidates[0].content.parts[0].text;
        const parsed = parseDecisionJson(txt);
        if (parsed) return Object.assign(parsed, { decision_model: gm });
      }
    }
  } catch (e) {
    logErr("routing_decision", e);
  }
  return null;
}

export function pickModelForSlot(env, cfg, models, slotId, tier) {
  const sl = (cfg.slots && cfg.slots[slotId]) || { mode: "auto", model: "auto", fallback: "", max_price: null };
  const maxPrice = sl.max_price != null && Number(sl.max_price) > 0 ? Number(sl.max_price) : null;
  const allowFreeFallback = !cfg.routing || cfg.routing.allow_free_fallback !== false;
  const byId = new Map();
  for (const m of (models || [])) byId.set(m.id, m);

  const usable = (mid, enforcePrice = false) => {
    if (!mid || mid === "auto") return null;
    const hit = byId.get(mid);
    if (!hit || hit.status === "deprecated") return null;
    if (!hasProviderSecret(env, hit.provider)) return null;
    if (enforcePrice && !isModelWithinMaxPrice(hit, maxPrice)) return null;
    return hit;
  };

  // 1. Ручной выбор админа в слоте
  if (sl.mode === "manual") {
    const primary = usable(sl.model, false);
    if (primary) return { provider: primary.provider, model: primary.id, fallback_used: false, max_price: maxPrice };
    const fb = usable(sl.fallback, false);
    if (fb) return { provider: fb.provider, model: fb.id, fallback_used: true, max_price: maxPrice };
  }

  // 2. Режим «Авто»: отфильтровываем модели, превышающие max_price, и исключаем динамические роутеры (-1) из сортировки по цене
  const wantTypes = slotId === "image" ? ["image"] : (slotId === "decisions" ? ["decision", "text"] : ["text"]);
  const activePool = (models || [])
    .filter(m =>
      wantTypes.includes(m.type) &&
      m.status !== "deprecated" &&
      !isDynamicPriceModel(m) &&
      hasProviderSecret(env, m.provider) &&
      isModelWithinMaxPrice(m, maxPrice)
    )
    .sort((a, b) => (Number(a.price_sort) || 0) - (Number(b.price_sort) || 0) || a.id.localeCompare(b.id));

  const paidPool = activePool.filter(m => !m.is_free);
  const freePool = activePool.filter(m => !!m.is_free);

  // Предпочтительные модели по слотам
  const prefBySlot = {
    simple_chat:    tier === "free" ? ["openrouter/free", "meta-llama/llama-3.3-70b-instruct:free", "google/gemini-2.5-flash-lite", "openai/gpt-4o-mini"] : ["google/gemini-2.5-flash", "openai/gpt-4o-mini", "google/gemini-2.5-flash-lite", "gemini-2.5-flash"],
    coding:         tier === "free" ? ["qwen/qwen3-coder:free", "openrouter/free", "deepseek/deepseek-chat-v3-0324"] : ["anthropic/claude-sonnet-4", "openai/gpt-4.1", "deepseek/deepseek-chat-v3-0324", "gemini-2.5-pro"],
    deep_reasoning: tier === "free" ? ["openrouter/free", "deepseek/deepseek-r1", "google/gemini-2.5-flash"] : ["deepseek/deepseek-r1", "google/gemini-2.5-pro", "anthropic/claude-sonnet-4", "gemini-2.5-pro"],
    image:          ["google/gemini-2.5-flash-image", "google/gemini-3.1-flash-image", "openai/gpt-image-1", "gemini-2.5-flash-image", "gpt-image-1-mini"]
  };
  const prefs = prefBySlot[slotId] || [];
  for (const id of prefs) {
    const hit = usable(id, true);
    if (hit && !isDynamicPriceModel(hit)) {
      return { provider: hit.provider, model: hit.id, fallback_used: false, max_price: maxPrice };
    }
  }

  const fb = usable(sl.fallback, true);
  if (fb && !isDynamicPriceModel(fb)) {
    return { provider: fb.provider, model: fb.id, fallback_used: true, max_price: maxPrice };
  }

  // Если есть платные модели, укладывающиеся в лимит max_price
  if (paidPool.length && tier !== "free") {
    const pick = slotId === "simple_chat"
      ? paidPool[0]
      : paidPool[Math.min(paidPool.length - 1, Math.floor(paidPool.length / 2))];
    return { provider: pick.provider, model: pick.id, fallback_used: false, max_price: maxPrice };
  }

  // Ни одна платная модель не попала в заданный лимит (или тариф Free):
  if (maxPrice != null && !allowFreeFallback) {
    return {
      error: "Ни одна платная модель в слоте не укладывается в лимит макс. цены ($" + maxPrice + "). Увеличьте лимит в «Коэффициентах» или включите бесплатный fallback.",
      code: "no_model_within_price_limit"
    };
  }

  // Резервная бесплатная модель (openrouter/free в приоритете для текста)
  if (slotId !== "image" && hasProviderSecret(env, "openrouter")) {
    const orFree = usable("openrouter/free", false);
    if (orFree) {
      return { provider: "openrouter", model: "openrouter/free", fallback_used: true, free_fallback: true, max_price: maxPrice };
    }
  }
  if (freePool.length) {
    return { provider: freePool[0].provider, model: freePool[0].id, fallback_used: true, free_fallback: true, max_price: maxPrice };
  }

  if (maxPrice != null) {
    return {
      error: "В каталоге нет моделей, укладывающихся в лимит макс. цены ($" + maxPrice + ").",
      code: "no_model_within_price_limit"
    };
  }

  return null;
}

export function checkProFeatureAccess({ isAdmin, hasManaged, tier, intent }) {
  if (!INTENT_TYPES.has(intent)) return { allowed: true };
  if (isAdmin) return { allowed: true };
  if (!hasManaged) {
    return {
      allowed: false,
      code: "byok_key_required",
      message: intent === "generate_image"
        ? "Для генерации изображений подключите API-ключ OpenRouter, Google Gemini или OpenAI в настройках либо перейдите на тариф Pro / Ultra."
        : (intent === "web_search"
          ? "Для поиска в сети добавьте API-ключ Exa, Tavily, Brave или Serper в настройках либо перейдите на тариф Pro / Ultra."
          : "Для генерации документов подключите свой API-ключ в настройках или перейдите на тариф Pro / Ultra.")
    };
  }
  const t = normTierId(tier, "basic");
  if (PRO_FEATURE_TIERS.has(t)) return { allowed: true };
  return {
    allowed: false,
    code: "tier_required",
    required_tiers: ["pro", "ultra"],
    message: intent === "generate_image"
      ? "Генерация изображений на системных ключах доступна на тарифах Pro и Ultra (или при подключении своего API-ключа)."
      : (intent === "web_search"
        ? "Поиск в сети на системных ключах доступен на тарифах Pro и Ultra (или при подключении своего ключа Exa / Tavily / Brave / Serper)."
        : "Генерация документов на системных ключах доступна на тарифах Pro и Ultra (или при подключении своего API-ключа).")
  };
}

export async function decideSystemRoute(env, { userId, isAdmin, text }) {
  const managed = isAdmin ? null : await loadManaged(env, userId);
  const hasManaged = !!managed;

  // Строгая защита баланса: системная Decisions-модель НЕ вызывается за счёт админа для BYOK-запросов
  if (!isAdmin && !hasManaged) {
    return {
      ok: false,
      status: 403,
      code: "byok_no_system_decision",
      error: "Системная маршрутизация Decisions недоступна для BYOK-запросов. Используйте Smart Auto-Routing в настройках профиля."
    };
  }

  const [cfg, credits, models] = await Promise.all([
    getCoefficientsConfig(env),
    getUserCredits(env, userId, managed, isAdmin),
    listCatalogModels(env)
  ]);

  // Pre-flight Guardrails до обращения к мастер-ключам
  const guard = runPreflightGuardrails(text, cfg.guardrails);
  if (!guard.allowed) {
    return {
      ok: false,
      status: 400,
      code: guard.code,
      error: guard.reason
    };
  }

  const tier = isAdmin ? "infinity" : normTierId(credits && credits.tier, "basic");
  const mode = (cfg.routing && cfg.routing.classifier_mode) || "hybrid";

  let decision = null;
  if (mode !== "local") {
    decision = await classifyWithCloudDecision(env, cfg, text);
  }
  if (!decision) {
    decision = classifyLocal(text);
  }

  // Проверяем доступность премиум-интентов на системных ключах (жёсткое разделение без free fallback)
  const blockedIntents = [];
  for (const intent of decision.intents) {
    const chk = checkProFeatureAccess({ isAdmin, hasManaged, tier, intent });
    if (!chk.allowed) blockedIntents.push({ intent, code: chk.code, message: chk.message });
  }

  const targetSlot = decision.intents.includes("generate_image") && !blockedIntents.some(x => x.intent === "generate_image")
    ? "image"
    : decision.task;

  const picked = pickModelForSlot(env, cfg, models, targetSlot, tier);
  if (picked && picked.error) {
    return {
      ok: false,
      status: 400,
      code: picked.code || "no_model_within_price_limit",
      error: picked.error
    };
  }

  return {
    ok: true,
    task: decision.task,
    intents: decision.intents,
    engine: decision.engine,
    decision_model: decision.decision_model || "",
    slot: targetSlot,
    route: picked,
    tier,
    blocked_intents: blockedIntents
  };
}
