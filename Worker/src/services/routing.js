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

const IMG_INTENT_RE = /(?:^|[\s,.;:!?])(нарисуй|сгенерируй\s+(?:мне\s+)?(?:картинк|изображен|фото|арт|логотип|иллюстрац|обложк|аватар)|создай\s+(?:мне\s+)?(?:картинк|изображен|логотип|арт|иллюстрац|обложк)|generate\s+(?:an?\s+)?(?:image|picture|photo|illustration|logo|art)|draw\s+(?:me\s+)?(?:an?\s+)?|render\s+(?:an?\s+)?image)/i;
const DOC_INTENT_RE = /(?:^|[\s,.;:!?])(сгенерируй\s+(?:мне\s+)?(?:документ|файл|отч[её]т|резюме|таблиц|презентац|pdf|docx|xlsx|csv|pptx)|создай\s+(?:мне\s+)?(?:документ|файл|pdf|docx|xlsx|csv|pptx|презентац|таблиц)|сохрани\s+(?:в|как)\s+(?:pdf|docx|xlsx|csv|файл)|export\s+(?:as|to)\s+(?:pdf|docx|xlsx|csv)|generate\s+(?:a\s+)?(?:document|report|spreadsheet|pdf|docx|xlsx))/i;
const WEB_INTENT_RE = /(?:^|[\s,.;:!?])(найди\s+в\s+интернет|погугли|поищи\s+в\s+сет|свежие\s+новости|последние\s+новости|курс\s+(?:доллар|евро|рубл|биткоин|btc|usd|eur)|погода\s+(?:в|на|сегодня|завтра)|что\s+произошло\s+сегодня|актуальн(?:ая|ые|ый)\s+(?:цен|курс|новост|верси)|search\s+the\s+web|latest\s+news|current\s+price)/i;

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
  const sl = (cfg.slots && cfg.slots.decisions) || { mode: "auto", model: "auto", fallback: "google/gemini-2.5-flash-lite" };
  const orKey = getProviderSecret(env, "openrouter");
  const groqKey = getProviderSecret(env, "groq");
  const gemKey = getProviderSecret(env, "gemini");

  let model = (sl.mode === "manual" && sl.model && sl.model !== "auto") ? sl.model : (sl.fallback || "google/gemini-2.5-flash-lite");
  if (model === "openrouter/auto" || model === "auto") model = "google/gemini-2.5-flash-lite";

  const sysMsg = "Classify the user message strictly as JSON: {\"task\":\"simple_chat|coding|deep_reasoning\",\"intents\":[]}. Allowed intents: \"generate_image\", \"generate_document\", \"web_search\". Reply with JSON only.";
  const userSnippet = String(text || "").slice(0, 1200);

  try {
    if (orKey && (model.includes("/") || !gemKey)) {
      const headers = { "Content-Type": "application/json", Authorization: "Bearer " + orKey };
      if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
      const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(4500),
        body: JSON.stringify({
          model: model.includes("/") ? model : "google/gemini-2.5-flash-lite",
          temperature: 0,
          max_tokens: 70,
          messages: [{ role: "system", content: sysMsg }, { role: "user", content: userSnippet }]
        })
      });
      if (r.ok) {
        const j = await r.json();
        const txt = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        const parsed = parseDecisionJson(txt);
        if (parsed) return Object.assign(parsed, { decision_model: model });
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

function pickModelForSlot(env, cfg, models, slotId, tier) {
  const sl = (cfg.slots && cfg.slots[slotId]) || { mode: "auto", model: "auto", fallback: "" };
  const byId = new Map();
  for (const m of (models || [])) byId.set(m.id, m);

  const usable = (mid) => {
    if (!mid || mid === "auto") return null;
    const hit = byId.get(mid);
    if (!hit || hit.status === "deprecated") return null;
    if (!hasProviderSecret(env, hit.provider)) return null;
    return hit;
  };

  // 1. Ручной выбор админа в слоте
  if (sl.mode === "manual") {
    const primary = usable(sl.model);
    if (primary) return { provider: primary.provider, model: primary.id, fallback_used: false };
    const fb = usable(sl.fallback);
    if (fb) return { provider: fb.provider, model: fb.id, fallback_used: true };
  }

  // 2. Режим «Авто»: подбираем по типу задачи, тарифу и доступным ключам Worker
  const wantTypes = slotId === "image" ? ["image"] : (slotId === "decisions" ? ["decision", "text"] : ["text"]);
  const activePool = (models || []).filter(m =>
    wantTypes.includes(m.type) &&
    m.status !== "deprecated" &&
    hasProviderSecret(env, m.provider)
  );

  // Предпочтительные модели по слотам
  const prefBySlot = {
    simple_chat:    tier === "free" ? ["openrouter/free", "meta-llama/llama-3.3-70b-instruct:free", "google/gemini-2.5-flash-lite", "openai/gpt-4o-mini"] : ["google/gemini-2.5-flash", "openai/gpt-4o-mini", "google/gemini-2.5-flash-lite", "gemini-2.5-flash"],
    coding:         tier === "free" ? ["qwen/qwen3-coder:free", "openrouter/free", "deepseek/deepseek-chat-v3-0324"] : ["anthropic/claude-sonnet-4", "openai/gpt-4.1", "deepseek/deepseek-chat-v3-0324", "gemini-2.5-pro"],
    deep_reasoning: tier === "free" ? ["openrouter/free", "deepseek/deepseek-r1", "google/gemini-2.5-flash"] : ["deepseek/deepseek-r1", "google/gemini-2.5-pro", "anthropic/claude-sonnet-4", "gemini-2.5-pro"],
    image:          ["google/gemini-2.5-flash-image", "google/gemini-3.1-flash-image", "openai/gpt-image-1", "gemini-2.5-flash-image", "gpt-image-1-mini"]
  };
  const prefs = prefBySlot[slotId] || [];
  for (const id of prefs) {
    const hit = usable(id);
    if (hit) return { provider: hit.provider, model: hit.id, fallback_used: false };
  }

  const fb = usable(sl.fallback);
  if (fb) return { provider: fb.provider, model: fb.id, fallback_used: true };

  if (activePool.length) {
    // Для simple_chat / free — берём самую дешёвую; для coding / deep_reasoning — из середины/верхней части
    const pick = (slotId === "simple_chat" || tier === "free")
      ? activePool[0]
      : activePool[Math.min(activePool.length - 1, Math.floor(activePool.length / 2))];
    return { provider: pick.provider, model: pick.id, fallback_used: false };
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
          ? "Для веб-поиска используйте модель с поддержкой поиска на своём ключе или перейдите на тариф Pro / Ultra."
          : "Для генерации документов подключите подходящий API-ключ или перейдите на тариф Pro / Ultra.")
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
        ? "Системный веб-поиск доступен на тарифах Pro и Ultra (или при подключении своего API-ключа)."
        : "Генерация документов доступна на тарифах Pro и Ultra (или при подключении своего API-ключа).")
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
