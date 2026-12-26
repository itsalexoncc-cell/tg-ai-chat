import { getProviderSecret, hasProviderSecret } from "../config/secrets.js";
import { logErr } from "../core/http.js";
import { getCoefficientsConfig, knownImagePriceFloor, listCatalogModels } from "./catalog.js";
import { getUserCredits, normTierId } from "./credits.js";
import { runPreflightGuardrails } from "./guardrails.js";
import { loadManaged } from "./managed.js";

/* Тарифы, которым доступны генерация изображений, документов и системный веб-поиск на мастер-ключах */
export const PRO_FEATURE_TIERS = new Set(["pro", "ultra", "infinity"]);
export const TASK_TYPES = new Set(["simple_chat", "coding", "deep_reasoning"]);
export const INTENT_TYPES = new Set(["generate_image", "generate_document", "web_search"]);

const RUW = "[а-яёa-z0-9]";
const IMG_NOUNS = "(?:картинк" + RUW + "*|изображен" + RUW + "*|фото(?:графи" + RUW + "*)?|фотк" + RUW + "*|арт" + RUW + "*|логотип" + RUW + "*|иллюстрац" + RUW + "*|обложк" + RUW + "*|аватар" + RUW + "*|рисун" + RUW + "*|портрет" + RUW + "*|постер" + RUW + "*|баннер" + RUW + "*|обо[ий]" + RUW + "*|эскиз" + RUW + "*|открытк" + RUW + "*|стикер" + RUW + "*|мем" + RUW + "*)";
const IMG_INTENT_RE = new RegExp(
  "(?:^|[\\s,.;:!?])(" +
  "(?:нарисуй(?:те)?|нарисовать|отрисуй(?:те)?|изобрази(?:те)?|визуализируй(?:те)?)" +
  "|(?:сгенерируй(?:те)?|сгенерировать|создай(?:те)?|создать|сделай(?:те)?|сделать|покажи(?:те)?|выдай(?:те)?|придумай(?:те)?\\s+и\\s+(?:нарисуй|сделай|создай))\\s+(?:[а-яёa-z0-9-]+\\s+){0,3}" + IMG_NOUNS +
  "|(?:generate|create|make|render|paint|draw)\\s+(?:[a-z0-9-]+\\s+){0,3}(?:image|picture|photo|photograph|illustration|logo|art|artwork|portrait|poster|banner|avatar|wallpaper|sketch)" +
  "|draw\\s+(?:me\\s+)?(?:an?\\s+)?" +
  ")",
  "i"
);
const IMG_EXCLUDE_RE = /(\b(?:css|svg|canvas|html|matplotlib|chart\.js|echarts|plotly|mermaid|graphviz|react|three\.js)\b|(?:^|[\s,.;:!?])как\s+(?:нарисовать|сделать|создать|сгенерировать|отрисовать)|промпт[а-яё]*\s+(?:для|на)\s+(?:генерац|картин|изображ|фото|midjourney|flux|dall)|prompt\s+for\s+(?:image|midjourney|flux|dall))/i;
const DOC_NOUNS = "(?:заявлен" + RUW + "*|жалоб" + RUW + "*|претензи" + RUW + "*|договор" + RUW + "*|соглашен" + RUW + "*|акт" + RUW + "*|доверенност" + RUW + "*|резюме|коммерческ" + RUW + "*\\s+предложен" + RUW + "*|приказ" + RUW + "*|докладн" + RUW + "*|объяснительн" + RUW + "*|характеристик" + RUW + "*|ходатайств" + RUW + "*|иск(?:ов" + RUW + "*\\s+заявлен" + RUW + "*|а|у|ом)?|расписк" + RUW + "*|уведомлен" + RUW + "*|обращен" + RUW + "*|справк" + RUW + "*|протокол" + RUW + "*|служебн" + RUW + "*\\s+записк" + RUW + "*|официальн" + RUW + "*\\s+письм" + RUW + "*|документ" + RUW + "*|отч[её]т" + RUW + "*|файл" + RUW + "*\\s+(?:pdf|docx|txt|pages|ворд|word)|pdf|docx|pages|ворд" + RUW + "*|word)";
const DOC_INTENT_RE = new RegExp(
  "(?:^|[\\s,.;:!?])(" +
  "(?:составь(?:те)?|составить|напиши(?:те)?|написать|подготовь(?:те)?|подготовить|сделай(?:те)?|сделать|оформи(?:те)?|оформить|сгенерируй(?:те)?|сгенерировать|создай(?:те)?|создать|сформируй(?:те)?|сформировать|выпиши(?:те)?)\\s+(?:[а-яёa-z0-9-]+\\s+){0,3}" + DOC_NOUNS +
  "|(?:нужн[оаы]?|нужен|требуется)\\s+(?:[а-яёa-z0-9-]+\\s+){0,2}(?:заявлен" + RUW + "*|жалоб" + RUW + "*|претензи" + RUW + "*|договор" + RUW + "*|доверенност" + RUW + "*|расписк" + RUW + "*|резюме|ходатайств" + RUW + "*|акт\\s+|документ" + RUW + "*)" +
  "|(?:сохрани(?:те)?|экспортируй(?:те)?|выгрузи(?:те)?)\\s+(?:в|как)\\s+(?:pdf|docx|txt|pages|файл|документ)" +
  "|в\\s+формате\\s+(?:pdf|docx|txt|pages)" +
  "|(?:export|save)\\s+(?:as|to)\\s+(?:pdf|docx|txt|pages)" +
  "|(?:generate|create|draft|write|prepare)\\s+(?:[a-z0-9-]+\\s+){0,3}(?:document|report|contract|agreement|complaint|application|letter|resume|cv|pdf|docx|pages)" +
  ")",
  "i"
);
const DOC_EXCLUDE_RE = /(?:^|[\s,.;:!?])(?:как\s+(?:написать|составить|оформить|подготовить|сделать|подать)|что\s+такое\s+(?:договор|акт|заявлен|жалоб|претензи|доверенност)|проверь(?:те)?\s+(?:договор|документ|заявлен)|разбери(?:те)?\s+(?:договор|документ))/i;

const WEB_INTENT_RE = new RegExp(
  "(?:^|[\\s,.;:!?])(" +
  "(?:погугли(?:те)?|загугли(?:те)?|в\\s+интернет[еа]?|в\\s+сети|в\\s+гугл[еа]?|в\\s+яндекс[еа]?)" +
  "|(?:найди(?:те)?|найти|поищи(?:те)?|поискать|посмотри(?:те)?|проверь(?:те)?|узнай(?:те)?)\\s+(?:[а-яёa-z0-9-]+\\s+){0,3}(?:в\\s+(?:интернет|сет[иь]|гугл|яндекс|веб)|информац" + RUW + "*|новост" + RUW + "*|цен[ауы]?|курс" + RUW + "*|погод" + RUW + "*|отзыв" + RUW + "*|сайт" + RUW + "*|расписан" + RUW + "*|контакт" + RUW + "*|адрес" + RUW + "*|телефон" + RUW + "*)" +
  "|(?:свеж" + RUW + "*|последн" + RUW + "*|главн" + RUW + "*|актуальн" + RUW + "*|сегодняшн" + RUW + "*)\\s+новост" + RUW + "*" +
  "|новост" + RUW + "*\\s+(?:за\\s+)?(?:сегодня|вчера|мир" + RUW + "*|росси" + RUW + "*|недел" + RUW + "*)" +
  "|что\\s+(?:произошло|случилось|нового)\\s+(?:сегодня|вчера|в\\s+мире|сейчас)" +
  "|(?:прогноз\\s+погод" + RUW + "*|(?:какая|какой|будет|сколько)\\s+(?:[а-яё-]+\\s+){0,2}погод" + RUW + "*|погод[ауеы]\\s+(?:в|на|сейчас|сегодня|завтра|утром|вечером|[а-яё]{3,}))" +
  "|(?:курс\\s+(?:[а-яёa-z0-9-]+\\s+){0,2}(?:доллар" + RUW + "*|евро|рубл" + RUW + "*|юан" + RUW + "*|фунт" + RUW + "*|биткоин" + RUW + "*|эфир" + RUW + "*|btc|eth|usdt|usd|eur|валют" + RUW + "*|крипт" + RUW + "*)|какой\\s+(?:сейчас|сегодня)\\s+курс)" +
  "|сколько\\s+(?:сейчас\\s+|сегодня\\s+)?сто[ия]т\\s+(?:доллар|евро|биткоин|btc|eth|акци|золот|нефт|iphone|айфон|macbook|ps5|квадратн|билет|[а-яёa-z0-9-]+)" +
  "|актуальн" + RUW + "*\\s+(?:цен" + RUW + "*|тариф" + RUW + "*|верси" + RUW + "*|расписан" + RUW + "*|курс" + RUW + "*|ставк" + RUW + "*|данн" + RUW + "*|информац" + RUW + "*)" +
  "|кто\\s+(?:сейчас|ныне|сегодня)\\s+(?:президент|премьер|мэр|глава|тренер|чемпион)" +
  "|(?:какой\\s+)?сч[её]т\\s+матча|результат" + RUW + "*\\s+(?:матч" + RUW + "*|игр" + RUW + "*|выбор" + RUW + "*)" +
  "|когда\\s+(?:выйдет|выходит|вышел|состоится|начн[её]тся)\\s+" +
  "|search\\s+(?:the\\s+)?web|google\\s+(?:it|this)|look\\s+up|latest\\s+news|current\\s+(?:price|weather|rate)|weather\\s+in|exchange\\s+rate|what\\s+happened\\s+today" +
  ")",
  "i"
);

const CODE_RE = /(```|\b(?:function|const|let|var|class|import|export|async|await|SELECT\s+.+\s+FROM|CREATE\s+TABLE|def\s+\w+|public\s+static|console\.log|docker|kubernetes|nginx|git\s+|npm\s+|pip\s+|regex|typescript|javascript|python|golang|rust|kotlin|swift|solidity|graphql)\b|напиши\s+(?:код|скрипт|функци|запрос\s+sql|программ)|исправь\s+(?:баг|ошибк|код)|рефакторинг|отладк)/i;
const REASON_RE = /(докажи|теорем|пошагов(?:ый|ое)\s+(?:анализ|разбор|план)|глубок(?:ий|ое)\s+анализ|сравни\s+подробно|архитектур(?:а|у|ное)|бизнес-?план|стратеги(?:я|ю)|математическ|дифференциальн|интеграл|сложн(?:ая|ый)\s+задач|analyze\s+in\s+depth|step[- ]by[- ]step\s+proof|architecture\s+design|trade-?offs)/i;

/* Быстрый локальный классификатор (0 токенов, 0 мс, уровень DeBERTa/SetFit по эвристикам и ключевым признакам) */
export function classifyLocal(text) {
  const s = String(text || "").trim();
  const intents = [];
  if (IMG_INTENT_RE.test(s) && !IMG_EXCLUDE_RE.test(s)) {
    intents.push("generate_image");
  }
  if (DOC_INTENT_RE.test(s) && !DOC_EXCLUDE_RE.test(s) && !intents.includes("generate_image")) {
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

export function effectiveImagePrice(m) {
  if (!m) return 0;
  if (m.is_free && /:free$/i.test(String(m.id || ""))) return 0;
  if (m.meta && m.meta.image_price_unknown) return Infinity;
  const pi = Number(m.price_input) || 0;
  const po = Number(m.price_output) || 0;
  const floor = m.price_manual ? 0 : knownImagePriceFloor(m.id);
  let est = 0;
  if (m.price_unit === "per_image") {
    est = pi;
  } else if (m.price_unit === "1m_tokens") {
    if (po >= 15) {
      est = (pi * 500 + po * 1290) / 1e6;
    } else if (floor > 0) {
      est = floor;
    } else {
      return Infinity;
    }
  } else {
    est = pi;
  }
  if (floor > 0) est = Math.max(est, floor);
  return est > 0 ? est : Infinity;
}

export function isModelWithinMaxPrice(m, maxPrice, slotId = "") {
  if (maxPrice == null || !Number.isFinite(Number(maxPrice)) || Number(maxPrice) <= 0) return true;
  if (!m) return false;
  if (isDynamicPriceModel(m)) return false;
  const lim = Number(maxPrice);
  const pi = Number(m.price_input) || 0;
  const po = Number(m.price_output) || 0;
  const isImg = slotId === "image" || m.type === "image";

  if (isImg) {
    // Для изображений бесплатной считается ТОЛЬКО модель с явным суффиксом :free
    if (m.is_free && /:free$/i.test(String(m.id || ""))) return true;
    const est = effectiveImagePrice(m);
    if (!Number.isFinite(est) || est <= 0) return false;
    return est <= lim;
  }

  if (m.is_free) return true;
  if (m.price_unit === "1m_tokens") {
    // Для платных текстовых моделей при строгом лимите обе цены (вход и выход) должны быть известны
    if (pi <= 0 || po <= 0) return false;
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

function isSlowThinkingModel(m) {
  const id = String((m && m.id) || "").toLowerCase();
  if (!id) return false;
  return /(?:deepseek-r1|\bqwq\b|thinking|reasoner|(^|\/)(?:o1|o3|o4)(?:$|-|:)|-r1(?:$|-|:))/.test(id);
}

/* Вызов облачной Decisions-модели СТРОГО для системных запросов (подписка / админ) с соблюдением max_price и быстрым каскадом */
async function classifyWithCloudDecision(env, cfg, models, text, tier) {
  const sl = (cfg.slots && cfg.slots.decisions) || { mode: "auto", model: "auto", fallback: "", max_price: null };
  const maxPrice = sl.mode === "manual" ? null : (sl.max_price != null && Number(sl.max_price) > 0 ? Number(sl.max_price) : null);
  const picked = pickModelForSlot(env, cfg, models, "decisions", tier);
  if (!picked || picked.error || !picked.model) return null;

  const orKey = getProviderSecret(env, "openrouter");
  const groqKey = getProviderSecret(env, "groq");
  const gemKey = getProviderSecret(env, "gemini");

  // Формируем до 2 быстрых кандидатов (primary + быстрый резерв в пределах max_price),
  // чтобы сбой/404 одной модели не отключал облачную Decisions
  const attempts = [];
  const seen = new Set();
  const pushAttempt = (prov, mdl, mp) => {
    if (!prov || !mdl || mdl === "auto") return;
    const key = prov + "|" + mdl;
    if (seen.has(key)) return;
    seen.add(key);
    attempts.push({ provider: prov, model: mdl, maxPrice: mp });
  };

  const p0 = picked.provider || (picked.model.includes("/") ? "openrouter" : (/^gemini/i.test(picked.model) ? "gemini" : "groq"));
  pushAttempt(p0, picked.model, picked.max_price != null && Number(picked.max_price) > 0 ? Number(picked.max_price) : null);

  if (sl.mode !== "manual" && orKey) {
    const fastOr = (models || [])
      .filter(m =>
        m.provider === "openrouter" &&
        m.type === "text" &&
        m.status !== "deprecated" &&
        !isDynamicPriceModel(m) &&
        !isSlowThinkingModel(m) &&
        isModelWithinMaxPrice(m, maxPrice, "decisions")
      )
      .sort((a, b) => (Number(a.price_sort) || 0) - (Number(b.price_sort) || 0));
    const prefFast = ["openai/gpt-4o-mini", "openai/gpt-4.1-nano", "google/gemini-2.5-flash-lite", "meta-llama/llama-3.3-70b-instruct"];
    for (const id of prefFast) {
      if (attempts.length >= 2) break;
      const hit = fastOr.find(x => x.id === id);
      if (hit) pushAttempt("openrouter", hit.id, maxPrice);
    }
    if (attempts.length < 2 && fastOr.length) {
      pushAttempt("openrouter", fastOr[0].id, maxPrice);
    }
  }

  const sysMsg = "Classify the user message strictly as JSON: {\"task\":\"simple_chat|coding|deep_reasoning\",\"intents\":[]}. Allowed intents: \"generate_image\" (any request to draw/create/generate a picture, photo, logo, art, e.g. нарисуй, сделай картинку/фото, создай изображение), \"generate_document\" (e.g. составь заявление/договор/жалобу/pdf/docx), \"web_search\" (current news, prices, weather, search web). Reply with JSON only.";
  const userSnippet = String(text || "").slice(0, 1200);

  for (let ai = 0; ai < attempts.length; ai++) {
    const { provider: prov, model, maxPrice: mp } = attempts[ai];
    const timeoutMs = ai === 0 ? 3400 : 2400;
    try {
      if (prov === "openrouter" && orKey) {
        const headers = { "Content-Type": "application/json", Authorization: "Bearer " + orKey };
        if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
        const makeBody = (withReason) => {
          const body = {
            model,
            temperature: 0,
            max_tokens: 120,
            messages: [{ role: "system", content: sysMsg }, { role: "user", content: userSnippet }]
          };
          if (mp) body.provider = { max_price: { prompt: mp, completion: mp } };
          if (model === "openrouter/auto") body.cost_tier = "low";
          if (withReason) body.reasoning = { effort: "none", exclude: true };
          return body;
        };
        let r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers,
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify(makeBody(true))
        });
        if (r.status === 400) {
          r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers,
            signal: AbortSignal.timeout(timeoutMs),
            body: JSON.stringify(makeBody(false))
          });
        }
        if (r.ok) {
          const j = await r.json();
          const txt = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          const parsed = parseDecisionJson(txt);
          if (parsed) return Object.assign(parsed, { decision_model: model });
        }
      } else if (prov === "groq" && groqKey) {
        const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + groqKey },
          signal: AbortSignal.timeout(2500),
          body: JSON.stringify({
            model,
            temperature: 0,
            max_tokens: 120,
            messages: [{ role: "system", content: sysMsg }, { role: "user", content: userSnippet }]
          })
        });
        if (r.ok) {
          const j = await r.json();
          const txt = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          const parsed = parseDecisionJson(txt);
          if (parsed) return Object.assign(parsed, { decision_model: model });
        }
      } else if (prov === "gemini" && gemKey) {
        const genCfg = { temperature: 0, maxOutputTokens: 120 };
        if (/gemini-2\.5|gemini-3/i.test(model)) {
          genCfg.thinkingConfig = { thinkingBudget: 0 };
        }
        const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": gemKey },
          signal: AbortSignal.timeout(2500),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: sysMsg }] },
            contents: [{ role: "user", parts: [{ text: userSnippet }] }],
            generationConfig: genCfg
          })
        });
        if (r.ok) {
          const j = await r.json();
          const parts = (j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
          const txt = parts.filter(p => p && p.text && !p.thought).map(p => p.text).join(" ");
          const parsed = parseDecisionJson(txt);
          if (parsed) return Object.assign(parsed, { decision_model: model });
        }
      }
    } catch (e) {
      logErr("routing_decision", e);
    }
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
    if (enforcePrice && !isModelWithinMaxPrice(hit, maxPrice, slotId)) return null;
    return hit;
  };

  // 1. Ручной выбор админа в слоте (лимит «Макс. цена в Авто» на ручной выбор НЕ накладываем)
  if (sl.mode === "manual") {
    const primary = usable(sl.model, false);
    if (primary) return { provider: primary.provider, model: primary.id, fallback_used: false, max_price: null, meta: primary.meta || {} };
    // Если админ ввёл валидный model ID (например новый slug OpenRouter), которого ещё нет в каталоге
    if (sl.model && sl.model !== "auto") {
      const inferProv = sl.model.includes("/") ? "openrouter" : (/^gemini/i.test(sl.model) ? "gemini" : (/^(gpt-|dall-e|o1|o3|o4)/i.test(sl.model) ? "openai" : ""));
      if (inferProv && hasProviderSecret(env, inferProv)) {
        return { provider: inferProv, model: sl.model, fallback_used: false, max_price: null, meta: {} };
      }
    }
    const fb = usable(sl.fallback, false);
    if (fb) return { provider: fb.provider, model: fb.id, fallback_used: true, max_price: null, meta: fb.meta || {} };
  }

  // 2. Режим «Авто»: отфильтровываем модели, превышающие max_price, и исключаем динамические роутеры (-1) из сортировки по цене
  // Для decisions в «Авто» берём только chat-совместимые text-модели (спец. decision-модели не поддерживают /chat/completions)
  const wantTypes = slotId === "image" ? ["image"] : ["text"];
  const activePool = (models || [])
    .filter(m =>
      wantTypes.includes(m.type) &&
      m.status !== "deprecated" &&
      !isDynamicPriceModel(m) &&
      hasProviderSecret(env, m.provider) &&
      isModelWithinMaxPrice(m, maxPrice, slotId)
    )
    .sort((a, b) => {
      // Для слота изображений живые модели из API/manual всегда приоритетнее статических seed-заглушек
      if (slotId === "image") {
        const aLive = a.source && a.source !== "seed" ? 0 : 1;
        const bLive = b.source && b.source !== "seed" ? 0 : 1;
        if (aLive !== bLive) return aLive - bLive;
        const ap = effectiveImagePrice(a);
        const bp = effectiveImagePrice(b);
        if (ap !== bp) return ap - bp;
        return a.id.localeCompare(b.id);
      }
      return (Number(a.price_sort) || 0) - (Number(b.price_sort) || 0) || a.id.localeCompare(b.id);
    });

  const isRealFree = (m) => slotId === "image"
    ? (!!m.is_free && /:free$/i.test(String(m.id || "")))
    : !!m.is_free;
  const paidPool = activePool.filter(m => !isRealFree(m));
  const freePool = activePool.filter(m => isRealFree(m));
  // Для быстрого чата, кода/документов и Decisions избегаем медленных thinking-моделей (deepseek-r1, qwq, o1/o3 и т.п.)
  const fastPaidPool = (slotId === "simple_chat" || slotId === "coding" || slotId === "decisions")
    ? paidPool.filter(m => !isSlowThinkingModel(m))
    : paidPool;
  const effectivePaidPool = fastPaidPool.length ? fastPaidPool : paidPool;

  // Предпочтительные модели по слотам (для simple_chat и decisions — быстрые не-thinking модели в приоритете!)
  const prefBySlot = {
    simple_chat:    tier === "free"
      ? ["openrouter/free", "meta-llama/llama-3.3-70b-instruct:free", "openai/gpt-4o-mini", "google/gemini-2.5-flash-lite"]
      : ["openai/gpt-4o-mini", "openai/gpt-4.1-mini", "openai/gpt-4.1-nano", "deepseek/deepseek-chat-v3-0324", "anthropic/claude-haiku-4.5", "google/gemini-2.5-flash-lite", "google/gemini-2.5-flash", "gemini-2.5-flash"],
    coding:         tier === "free"
      ? ["qwen/qwen3-coder:free", "openrouter/free", "deepseek/deepseek-chat-v3-0324"]
      : ["anthropic/claude-sonnet-4", "openai/gpt-4.1", "deepseek/deepseek-chat-v3-0324", "openai/gpt-4.1-mini", "openai/gpt-4o-mini", "gemini-2.5-pro"],
    deep_reasoning: tier === "free"
      ? ["openrouter/free", "deepseek/deepseek-r1", "google/gemini-2.5-flash"]
      : ["deepseek/deepseek-r1", "google/gemini-2.5-pro", "anthropic/claude-sonnet-4", "gemini-2.5-pro"],
    decisions:      ["openai/gpt-4o-mini", "openai/gpt-4.1-nano", "google/gemini-2.5-flash-lite", "meta-llama/llama-3.3-70b-instruct", "deepseek/deepseek-chat-v3-0324", "llama-3.3-70b-versatile", "openrouter/free"],
    image:          ["openai/gpt-image-2", "black-forest-labs/flux.2-klein-4b", "google/gemini-2.5-flash-image", "google/gemini-2.5-flash-image-preview", "google/gemini-3.1-flash-image-preview", "black-forest-labs/flux.2-flex", "openai/gpt-5-image-mini", "openai/gpt-image-1", "gemini-2.5-flash-image", "gpt-image-1-mini"]
  };
  const prefs = prefBySlot[slotId] || [];
  // Для слота изображений:
  // - если задан лимит max_price, выбираем самую дешёвую живую модель в пределах лимита;
  // - иначе ищем среди предпочтительных живых моделей, затем среди seed.
  if (slotId === "image") {
    const livePaid = paidPool.filter(m => m.source && m.source !== "seed");
    if (maxPrice != null && livePaid.length) {
      return { provider: livePaid[0].provider, model: livePaid[0].id, fallback_used: false, max_price: maxPrice, meta: livePaid[0].meta || {} };
    }
    const hasLiveImg = activePool.some(m => m.source && m.source !== "seed");
    if (hasLiveImg) {
      for (const id of prefs) {
        const hit = usable(id, true);
        if (hit && hit.source && hit.source !== "seed" && !isDynamicPriceModel(hit)) {
          return { provider: hit.provider, model: hit.id, fallback_used: false, max_price: maxPrice, meta: hit.meta || {} };
        }
      }
      if (livePaid.length) {
        return { provider: livePaid[0].provider, model: livePaid[0].id, fallback_used: false, max_price: maxPrice, meta: livePaid[0].meta || {} };
      }
    }
  }
  for (const id of prefs) {
    const hit = usable(id, true);
    if (hit && !isDynamicPriceModel(hit)) {
      return { provider: hit.provider, model: hit.id, fallback_used: false, max_price: maxPrice, meta: hit.meta || {} };
    }
  }

  const fb = usable(sl.fallback, true);
  if (fb && !isDynamicPriceModel(fb) && !((slotId === "simple_chat" || slotId === "decisions") && isSlowThinkingModel(fb) && fastPaidPool.length)) {
    return { provider: fb.provider, model: fb.id, fallback_used: true, max_price: maxPrice, meta: fb.meta || {} };
  }

  // Если есть платные модели, укладывающиеся в лимит max_price
  if (effectivePaidPool.length && tier !== "free") {
    const pick = (slotId === "simple_chat" || slotId === "image" || slotId === "decisions")
      ? effectivePaidPool[0]
      : effectivePaidPool[Math.min(effectivePaidPool.length - 1, Math.floor(effectivePaidPool.length / 2))];
    return { provider: pick.provider, model: pick.id, fallback_used: false, max_price: maxPrice, meta: pick.meta || {} };
  }

  // Ни одна платная модель не попала в заданный лимит (или тариф Free):
  if (maxPrice != null && !allowFreeFallback) {
    return {
      error: "Ни одна платная модель в слоте не укладывается в лимит макс. цены ($" + maxPrice + "). Увеличьте лимит в «Коэффициентах» или включите бесплатный fallback.",
      code: "no_model_within_price_limit"
    };
  }

  // Резервная бесплатная модель (openrouter/free в приоритете ТОЛЬКО для текста, никогда для image)
  if (slotId !== "image" && hasProviderSecret(env, "openrouter")) {
    const orFree = usable("openrouter/free", false);
    if (orFree) {
      return { provider: "openrouter", model: "openrouter/free", fallback_used: true, free_fallback: true, max_price: maxPrice, meta: orFree.meta || {} };
    }
  }
  if (freePool.length) {
    const fastFree = (slotId === "simple_chat" || slotId === "decisions") ? freePool.filter(m => !isSlowThinkingModel(m)) : freePool;
    const fp = fastFree.length ? fastFree[0] : freePool[0];
    return { provider: fp.provider, model: fp.id, fallback_used: true, free_fallback: true, max_price: maxPrice, meta: fp.meta || {} };
  }

  if (maxPrice != null) {
    return {
      error: "В каталоге нет моделей, укладывающихся в лимит макс. цены ($" + maxPrice + "). Увеличьте лимит в разделе «Коэффициенты» или выберите модель вручную.",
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

/* Собирает дедуплицированный каскад кандидатов для генерации изображений:
   primary (из pickModelForSlot) -> slot.fallback (в режиме auto СТРОГО с проверкой max_price!) -> остальные модели каталога в пределах max_price. */
export function buildImageCandidates(env, cfg, models, tier) {
  const sl = (cfg && cfg.slots && cfg.slots.image) || { mode: "auto", model: "auto", fallback: "", max_price: null };
  const maxPrice = sl.max_price != null && Number(sl.max_price) > 0 ? Number(sl.max_price) : null;
  const isManual = sl.mode === "manual";
  const byId = new Map();
  for (const m of (models || [])) byId.set(m.id, m);

  const out = [];
  const seen = new Set();
  const push = (provider, model, meta) => {
    if (!provider || !model || model === "auto" || model === "openrouter/free") return;
    if (!hasProviderSecret(env, provider)) return;
    const key = provider + "|" + model;
    if (seen.has(key)) return;
    seen.add(key);
    const cat = byId.get(model);
    const mergedMeta = (meta && Object.keys(meta).length) ? meta : ((cat && cat.meta) || {});
    const outMod = Array.isArray(mergedMeta.output_modalities) ? mergedMeta.output_modalities : null;
    out.push({ provider, model, output_modalities: outMod });
  };

  const primary = pickModelForSlot(env, cfg, models, "image", tier);
  if (primary && primary.error) return { error: primary.error, code: primary.code || "no_model_within_price_limit", candidates: [] };
  if (primary && primary.model) push(primary.provider, primary.model, primary.meta);

  if (sl.fallback && sl.fallback !== "auto") {
    const fb = byId.get(sl.fallback);
    if (fb && fb.status !== "deprecated") {
      // В режиме «Авто» резервная модель НЕ должна обходить заданный лимит max_price!
      if (isManual || isModelWithinMaxPrice(fb, maxPrice, "image")) {
        push(fb.provider, fb.id, fb.meta);
      }
    } else if (sl.fallback.includes("/") && (isManual || maxPrice == null)) {
      push("openrouter", sl.fallback, {});
    }
  }

  // В режиме «Авто» добавляем остальные подходящие модели из каталога как резервный каскад
  if (!isManual) {
    const pool = (models || [])
      .filter(m =>
        m.type === "image" &&
        m.status !== "deprecated" &&
        !isDynamicPriceModel(m) &&
        hasProviderSecret(env, m.provider) &&
        isModelWithinMaxPrice(m, maxPrice, "image")
      )
      .sort((a, b) => {
        const aLive = a.source && a.source !== "seed" ? 0 : 1;
        const bLive = b.source && b.source !== "seed" ? 0 : 1;
        if (aLive !== bLive) return aLive - bLive;
        const ap = effectiveImagePrice(a);
        const bp = effectiveImagePrice(b);
        if (ap !== bp) return ap - bp;
        return a.id.localeCompare(b.id);
      });
    for (const m of pool) {
      if (out.length >= 5) break;
      push(m.provider, m.id, m.meta);
    }
  }

  if (!isManual && maxPrice != null && !out.length) {
    return {
      error: "В каталоге нет моделей изображений дешевле $" + maxPrice + " за картинку. Увеличьте лимит «Макс. цена» в разделе «Коэффициенты» или выберите модель вручную.",
      code: "no_model_within_price_limit",
      candidates: []
    };
  }

  return { candidates: out, max_price: maxPrice };
}

export async function decideSystemRoute(env, { userId, isAdmin, text, forceIntent = "" }) {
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
  const forced = INTENT_TYPES.has(forceIntent) ? forceIntent : "";

  let decision = null;
  if (forced === "generate_image") {
    decision = { task: "simple_chat", intents: ["generate_image"], engine: "explicit" };
  } else if (forced === "generate_document") {
    decision = { task: "coding", intents: ["generate_document"], engine: "explicit" };
  } else if (forced === "web_search") {
    const localDec = classifyLocal(text);
    const baseTask = localDec.task === "coding" ? "coding" : (REASON_RE.test(String(text || "")) ? "deep_reasoning" : "simple_chat");
    const intents = Array.from(new Set((localDec.intents || []).concat(["web_search"])));
    decision = { task: baseTask, intents, engine: "explicit" };
  } else {
    const localDec = classifyLocal(text);
    if (mode !== "local") {
      decision = await classifyWithCloudDecision(env, cfg, models, text, tier);
    }
    if (!decision) {
      decision = localDec;
    } else if (localDec && Array.isArray(localDec.intents) && localDec.intents.length) {
      // Подстраховка: если локальный классификатор уверенно нашёл интент (например generate_image),
      // не позволяем слабой облачной Decisions-модели потерять его и отправить запрос в обычный текст
      decision.intents = Array.from(new Set(decision.intents.concat(localDec.intents)));
    }
    if (forced && !decision.intents.includes(forced)) {
      decision.intents = decision.intents.concat([forced]);
    }
  }

  // Проверяем доступность премиум-интентов на системных ключах (жёсткое разделение без free fallback)
  const blockedIntents = [];
  for (const intent of decision.intents) {
    const chk = checkProFeatureAccess({ isAdmin, hasManaged, tier, intent });
    if (!chk.allowed) blockedIntents.push({ intent, code: chk.code, message: chk.message });
  }

  const wantImgAllowed = decision.intents.includes("generate_image") && !blockedIntents.some(x => x.intent === "generate_image");
  const wantDocAllowed = decision.intents.includes("generate_document") && !blockedIntents.some(x => x.intent === "generate_document");
  const wantWebAllowed = decision.intents.includes("web_search") && !blockedIntents.some(x => x.intent === "web_search");

  // Для документов используем слот coding (сильные и БЫСТРЫЕ модели для структурированного JSON без 30с размышлений deep_reasoning),
  // для обычных поисковых запросов — быстрый simple_chat, чтобы после поиска ответ приходил сразу.
  const targetSlot = wantImgAllowed
    ? "image"
    : (wantDocAllowed
      ? "coding"
      : (wantWebAllowed && decision.task === "deep_reasoning" && !REASON_RE.test(String(text || "")) ? "simple_chat" : decision.task));

  let picked = pickModelForSlot(env, cfg, models, targetSlot, tier);
  if (wantDocAllowed && (!picked || picked.error)) {
    const fbSimple = pickModelForSlot(env, cfg, models, "simple_chat", tier);
    if (fbSimple && !fbSimple.error) picked = fbSimple;
  }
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
