import { PROVIDER_META } from "../config/providers.js";
import { logErr } from "../core/http.js";
import { CARD_SEARCH_ROUTES, SEARCH_ROUTES, normSearchRoute } from "./routing.js";

/* =====================================================================
   СИСТЕМА СТРУКТУРИРОВАННЫХ КАРТОЧЕК (ВИДЖЕТОВ) ДЛЯ ОТВЕТОВ ВЕБ-ПОИСКА
   Строгие схемы, валидация, анти-галлюцинации и мягкий fallback в текст.
   ===================================================================== */

export const WIDGET_TYPES = new Set(["weather", "finance", "schedule", "product", "place"]);
export const WEATHER_ICONS = new Set(["sun", "cloud", "rain", "snow", "storm", "fog", "partly_cloudy"]);
export const FINANCE_TRENDS = new Set(["up", "down", "flat"]);

const WEATHER_ICON_FALLBACK_LABELS = {
  sun: "Ясно",
  partly_cloudy: "Переменная облачность",
  cloud: "Облачно",
  rain: "Дождь",
  snow: "Снег",
  storm: "Гроза",
  fog: "Туман"
};

function cleanStr(v, maxLen = 200) {
  if (typeof v !== "string" && typeof v !== "number") return "";
  const s = String(v).replace(/\s+/g, " ").trim();
  if (!s || s === "null" || s === "undefined" || s === "N/A") return "";
  return s.length > maxLen ? s.slice(0, maxLen - 1).trimEnd() + "…" : s;
}

function optStr(v, maxLen = 200) {
  const s = cleanStr(v, maxLen);
  return s || null;
}

function toFiniteNum(v) {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const cleaned = v.replace(/[\u00a0\s]/g, "").replace(/,/g, ".").replace(/^[+]/, "").replace(/[°%$€₽£]+$/g, "");
    if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function normHttpUrl(v, maxLen = 600) {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > maxLen || !/^https?:\/\/[^\s"'<>]+$/i.test(s)) return null;
  if (/^https?:\/\/(?:www\.)?example\.(?:com|org|net)\b/i.test(s)) return null;
  return s;
}

function normHttpsUrl(v, maxLen = 600) {
  const u = normHttpUrl(v, maxLen);
  return u && /^https:\/\//i.test(u) ? u : null;
}

function inferWeatherIcon(iconRaw, conditionRaw) {
  const ic = String(iconRaw || "").trim().toLowerCase();
  if (WEATHER_ICONS.has(ic)) return ic;
  const c = String(conditionRaw || "").toLowerCase();
  if (/гроз|шторм|thunder|storm/.test(c)) return "storm";
  if (/снег|снеж|метел|пург|snow|blizzard/.test(c)) return "snow";
  if (/дожд|ливен|морос|осадк|rain|shower|drizzle/.test(c)) return "rain";
  if (/туман|дымк|мгла|fog|mist|haze/.test(c)) return "fog";
  if (/перемен|прояснен|малооблач|partly/.test(c)) return "partly_cloudy";
  if (/облач|пасмур|cloud|overcast/.test(c)) return "cloud";
  if (/ясно|солн|безоблач|clear|sunny/.test(c)) return "sun";
  return "partly_cloudy";
}

export function normalizeSources(rawSources, fallbackSources = []) {
  const out = [];
  const seen = new Set();
  const allowedSet = new Set();
  for (const fs of (Array.isArray(fallbackSources) ? fallbackSources : [])) {
    const u = normHttpUrl(fs && fs.url);
    if (u) allowedSet.add(u);
  }
  const push = (title, url, mustBeAllowed) => {
    const u = normHttpUrl(url);
    if (!u || seen.has(u)) return;
    if (mustBeAllowed && allowedSet.size > 0 && !allowedSet.has(u)) return;
    seen.add(u);
    let t = cleanStr(title, 120);
    if (!t) {
      try { t = new URL(u).hostname.replace(/^www\./, ""); } catch { t = u; }
    }
    out.push({ title: t, url: u });
  };

  for (const s of (Array.isArray(rawSources) ? rawSources : [])) {
    if (out.length >= 8) break;
    if (s && typeof s === "object") push(s.title, s.url, true);
  }
  for (const fs of (Array.isArray(fallbackSources) ? fallbackSources : [])) {
    if (out.length >= 8) break;
    if (fs && typeof fs === "object") push(fs.title, fs.url, false);
  }
  return out;
}

/* Валидация поля `data` под конкретный `widget_type`. Возвращает строго типизированный объект либо `null`. */
export function validateWidgetData(widgetType, rawData, opts = {}) {
  if (!WIDGET_TYPES.has(widgetType) || !rawData || typeof rawData !== "object" || Array.isArray(rawData)) {
    return null;
  }
  const trustUrls = !!opts.trustUrls;
  const allowedImages = new Set(Array.isArray(opts.allowedImages) ? opts.allowedImages.map(x => String(x || "").trim()).filter(Boolean) : []);
  const allowedUrls = Array.isArray(opts.allowedUrls) ? opts.allowedUrls.map(x => String(x || "").trim()).filter(Boolean) : [];
  const allowedHosts = new Set();
  for (const u of allowedUrls) {
    try { allowedHosts.add(new URL(u).hostname.replace(/^www\./, "").toLowerCase()); } catch {}
  }

  const verifyUrl = (u) => {
    const clean = normHttpUrl(u);
    if (!clean) return null;
    if (trustUrls) return clean;
    if (!allowedUrls.length) return null;
    if (allowedUrls.includes(clean)) return clean;
    try {
      const h = new URL(clean).hostname.replace(/^www\./, "").toLowerCase();
      if (allowedHosts.has(h)) return clean;
    } catch {}
    return null;
  };

  if (widgetType === "weather") {
    const location = cleanStr(rawData.location, 140);
    const temperature = toFiniteNum(rawData.temperature);
    if (!location || temperature === null || temperature < -100 || temperature > 85) return null;

    const rawUnit = String(rawData.unit || "C").trim().toUpperCase().replace("°", "");
    const unit = rawUnit === "F" ? "F" : "C";
    const icon = inferWeatherIcon(rawData.icon, rawData.condition);
    const condition = cleanStr(rawData.condition, 100) || WEATHER_ICON_FALLBACK_LABELS[icon] || "Облачно";

    const feelsRaw = toFiniteNum(rawData.feels_like);
    const feels_like = (feelsRaw !== null && feelsRaw >= -110 && feelsRaw <= 95) ? Math.round(feelsRaw * 10) / 10 : null;

    const humRaw = toFiniteNum(rawData.humidity);
    const humidity = (humRaw !== null && humRaw >= 0 && humRaw <= 100) ? Math.round(humRaw) : null;

    const windRaw = toFiniteNum(rawData.wind_speed);
    const wind_speed = (windRaw !== null && windRaw >= 0 && windRaw <= 120) ? Math.round(windRaw * 10) / 10 : null;

    const forecast = [];
    if (Array.isArray(rawData.forecast)) {
      for (const item of rawData.forecast.slice(0, 7)) {
        if (!item || typeof item !== "object") continue;
        const label = cleanStr(item.label, 40);
        let fMin = toFiniteNum(item.min);
        let fMax = toFiniteNum(item.max);
        if (!label || (fMin === null && fMax === null)) continue;
        if (fMin === null) fMin = fMax;
        if (fMax === null) fMax = fMin;
        if (fMin > fMax) { const t = fMin; fMin = fMax; fMax = t; }
        if (fMin < -100 || fMax > 85) continue;
        forecast.push({
          label,
          min: Math.round(fMin),
          max: Math.round(fMax),
          icon: inferWeatherIcon(item.icon, item.condition || "")
        });
      }
    }

    const out = {
      location,
      temperature: Math.round(temperature * 10) / 10,
      unit,
      condition,
      icon,
      feels_like,
      humidity,
      wind_speed
    };
    if (forecast.length) out.forecast = forecast;
    return out;
  }

  if (widgetType === "finance") {
    const symbol = cleanStr(rawData.symbol, 32).toUpperCase();
    const name = cleanStr(rawData.name, 120);
    const price = toFiniteNum(rawData.price);
    const currency = cleanStr(rawData.currency, 16);
    if (!symbol || !name || price === null || !currency) return null;

    const change_value = toFiniteNum(rawData.change_value);
    const change_percent = toFiniteNum(rawData.change_percent);
    const rawTrend = String(rawData.trend || "").trim().toLowerCase();
    let trend = FINANCE_TRENDS.has(rawTrend) ? rawTrend : "";
    if (!trend) {
      const ref = change_percent !== null ? change_percent : change_value;
      trend = ref === null || ref === 0 ? "flat" : (ref > 0 ? "up" : "down");
    }
    const updated_at = optStr(rawData.updated_at, 80);

    let chart_points = null;
    if (Array.isArray(rawData.chart_points)) {
      const pts = rawData.chart_points.map(toFiniteNum).filter(n => n !== null).slice(0, 60);
      if (pts.length >= 2) chart_points = pts;
    }

    return {
      symbol,
      name,
      price,
      currency,
      change_value,
      change_percent,
      trend,
      updated_at,
      chart_points
    };
  }

  if (widgetType === "schedule") {
    const title = cleanStr(rawData.title, 160);
    const start_time = cleanStr(rawData.start_time, 64);
    if (!title || !start_time) return null;

    return {
      title,
      status: optStr(rawData.status, 64),
      start_time,
      end_time: optStr(rawData.end_time, 64),
      date: optStr(rawData.date, 64),
      location_from: optStr(rawData.location_from, 120),
      location_to: optStr(rawData.location_to, 120),
      extra: optStr(rawData.extra, 180)
    };
  }

  if (widgetType === "product") {
    const name = cleanStr(rawData.name, 180);
    if (!name) return null;

    const rawPrice = toFiniteNum(rawData.price);
    const price = rawPrice !== null && rawPrice > 0 ? rawPrice : null;
    const currency = price !== null ? (optStr(rawData.currency, 16) || "₽") : optStr(rawData.currency, 16);

    const rawRating = toFiniteNum(rawData.rating);
    const rating = (rawRating !== null && rawRating > 0 && rawRating <= 10) ? Math.round(rawRating * 10) / 10 : null;

    const rawRev = toFiniteNum(rawData.reviews_count);
    const reviews_count = (rawRev !== null && rawRev >= 0) ? Math.round(rawRev) : null;

    let image_url = normHttpsUrl(rawData.image_url);
    if (image_url && !trustUrls) {
      if (!allowedImages.has(image_url)) {
        image_url = allowedImages.size ? Array.from(allowedImages)[0] : null;
      }
    } else if (!image_url && !trustUrls && allowedImages.size) {
      image_url = Array.from(allowedImages)[0];
    }

    const store = optStr(rawData.store, 80);
    let buy_url = verifyUrl(rawData.buy_url);
    if (!buy_url && !trustUrls && allowedUrls.length) {
      buy_url = normHttpUrl(allowedUrls[0]);
    }

    const highlights = Array.isArray(rawData.highlights)
      ? rawData.highlights.map(x => cleanStr(x, 90)).filter(Boolean).slice(0, 3)
      : [];

    if (price === null && rating === null && !highlights.length && !buy_url && !store) {
      return null;
    }

    return {
      name,
      price,
      currency,
      rating,
      reviews_count,
      image_url,
      store,
      buy_url,
      highlights
    };
  }

  if (widgetType === "place") {
    const name = cleanStr(rawData.name, 160);
    if (!name) return null;

    const category = optStr(rawData.category, 80);
    const address = optStr(rawData.address, 200);
    const rawRating = toFiniteNum(rawData.rating);
    const rating = (rawRating !== null && rawRating > 0 && rawRating <= 10) ? Math.round(rawRating * 10) / 10 : null;
    const rawRev = toFiniteNum(rawData.reviews_count);
    const reviews_count = (rawRev !== null && rawRev >= 0) ? Math.round(rawRev) : null;
    const hours = optStr(rawData.hours, 120);
    const phone = optStr(rawData.phone, 48);

    let map_url = verifyUrl(rawData.map_url);
    if (!map_url && !trustUrls) {
      const mapHit = allowedUrls.find(u => /(?:yandex\.[a-z]+\/maps|2gis\.|google\.[a-z.]+\/maps|maps\.google\.|openstreetmap\.org)/i.test(u));
      if (mapHit) map_url = normHttpUrl(mapHit);
      else if (address) {
        map_url = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(name + " " + address);
      }
    }

    if (!address && !hours && rating === null && !phone && !category && !map_url) {
      return null;
    }

    return {
      name,
      category,
      address,
      rating,
      reviews_count,
      hours,
      phone,
      map_url
    };
  }

  return null;
}

/* Полная валидация ответа модели по единому контракту с гарантированным fallback при неполных данных или ошибке парсинга */
export function validateWidgetResponse(rawObj, expectedRoute, fallbackSources = [], allowedImages = [], fallbackSummary = "") {
  const route = normSearchRoute((rawObj && rawObj.route) || expectedRoute);
  const allowedUrls = (Array.isArray(fallbackSources) ? fallbackSources : []).map(s => s && s.url).filter(Boolean);
  const sources = normalizeSources(rawObj && rawObj.sources, fallbackSources);

  let summary = cleanStr(rawObj && rawObj.summary, 4000) || cleanStr(fallbackSummary, 4000);
  if (!summary) {
    summary = "По вашему запросу найдены результаты в сети, но точных структурированных данных для карточки недостаточно.";
  }

  if (expectedRoute === "default" || !CARD_SEARCH_ROUTES.has(expectedRoute)) {
    return {
      route: "default",
      widget_type: null,
      summary,
      data: null,
      sources
    };
  }

  const rawWt = rawObj && rawObj.widget_type ? String(rawObj.widget_type).trim().toLowerCase() : "";
  const candidateType = WIDGET_TYPES.has(rawWt) ? rawWt : expectedRoute;
  if (!rawObj || rawObj.widget_type === null) {
    return {
      route: SEARCH_ROUTES.has(expectedRoute) ? expectedRoute : route,
      widget_type: null,
      summary,
      data: null,
      sources
    };
  }

  const validData = validateWidgetData(candidateType, rawObj.data, {
    allowedImages,
    allowedUrls,
    trustUrls: false
  });

  if (!validData) {
    return {
      route: SEARCH_ROUTES.has(expectedRoute) ? expectedRoute : route,
      widget_type: null,
      summary,
      data: null,
      sources
    };
  }

  return {
    route: candidateType,
    widget_type: candidateType,
    summary,
    data: validData,
    sources
  };
}

/* Санитизация сохранённого виджета при облачной синхронизации чатов (/sync/chats) */
export function sanitizeStoredWidget(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const wt = String(raw.widget_type || "").trim().toLowerCase();
  if (!WIDGET_TYPES.has(wt)) return null;
  const data = validateWidgetData(wt, raw.data, { trustUrls: true });
  if (!data) return null;
  const route = normSearchRoute(raw.route || wt);
  const summary = cleanStr(raw.summary, 2400);
  const sources = normalizeSources(raw.sources, []);
  return { route, widget_type: wt, summary, data, sources };
}

function extractJsonObject(rawText) {
  const s = String(rawText || "").trim();
  if (!s) return null;
  const unfenced = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try { return JSON.parse(unfenced); } catch {}
  const first = unfenced.indexOf("{");
  const last = unfenced.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try { return JSON.parse(unfenced.slice(first, last + 1)); } catch {}
  }
  return null;
}

function formatCurrentDateRu(now = new Date()) {
  const months = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const m = now.getUTCMonth();
  const season = (m === 11 || m <= 1) ? "зима" : (m <= 4 ? "весна" : (m <= 7 ? "лето" : "осень"));
  return `${now.getUTCDate()} ${months[m]} ${now.getUTCFullYear()} года (${season})`;
}

function buildRouteSchemaPrompt(route) {
  const todayRu = formatCurrentDateRu();
  const schemas = {
    weather:
      `"data": {\n` +
      `  "location": "string (обязательно, город/локация из поиска)",\n` +
      `  "temperature": number (обязательно, текущая температура числом),\n` +
      `  "unit": "C" | "F",\n` +
      `  "condition": "string (например: Ясно, Облачно, Дождь)",\n` +
      `  "icon": "sun" | "cloud" | "rain" | "snow" | "storm" | "fog" | "partly_cloudy",\n` +
      `  "feels_like": number | null,\n` +
      `  "humidity": number | null (в %),\n` +
      `  "wind_speed": number | null (в м/с),\n` +
      `  "forecast": [{ "label": "Завтра", "min": number, "max": number, "icon": "sun|cloud|rain|snow|storm|fog|partly_cloudy" }] (опционально, только если есть в поиске)\n` +
      `}`,
    finance:
      `"data": {\n` +
      `  "symbol": "string (обязательно, например USD/RUB, AAPL, BTC)",\n` +
      `  "name": "string (обязательно, название актива/валюты)",\n` +
      `  "price": number (обязательно, текущая цена/курс числом),\n` +
      `  "currency": "string (обязательно, например RUB, USD)",\n` +
      `  "change_value": number | null,\n` +
      `  "change_percent": number | null,\n` +
      `  "trend": "up" | "down" | "flat",\n` +
      `  "updated_at": "string | null",\n` +
      `  "chart_points": [number, ...] | null (ТОЛЬКО если реальные точки динамики есть в результатах поиска, иначе строго null)\n` +
      `}`,
    schedule:
      `"data": {\n` +
      `  "title": "string (обязательно, название рейса/поезда/события)",\n` +
      `  "status": "string | null (например: По расписанию, Задержан, Отменён)",\n` +
      `  "start_time": "string (обязательно, время отправления/начала)",\n` +
      `  "end_time": "string | null",\n` +
      `  "date": "string | null",\n` +
      `  "location_from": "string | null",\n` +
      `  "location_to": "string | null",\n` +
      `  "extra": "string | null (номер рейса, терминал, платформа, зал)"\n` +
      `}`,
    product:
      `"data": {\n` +
      `  "name": "string (обязательно, точное название товара)",\n` +
      `  "price": number | null,\n` +
      `  "currency": "string | null (например ₽, $, RUB, USD)",\n` +
      `  "rating": number | null,\n` +
      `  "reviews_count": number | null,\n` +
      `  "image_url": "string | null (ТОЛЬКО реальный Image URL из результатов поиска, иначе null)",\n` +
      `  "store": "string | null",\n` +
      `  "buy_url": "string | null (ТОЛЬКО реальный URL из результатов поиска)",\n` +
      `  "highlights": ["до 3 коротких характеристик из результатов поиска"]\n` +
      `}`,
    place:
      `"data": {\n` +
      `  "name": "string (обязательно, название места/заведения)",\n` +
      `  "category": "string | null (например: Кофейня, Ресторан, Магазин)",\n` +
      `  "address": "string | null",\n` +
      `  "rating": number | null,\n` +
      `  "reviews_count": number | null,\n` +
      `  "hours": "string | null (например: Открыто до 22:00, 09:00–22:00)",\n` +
      `  "phone": "string | null",\n` +
      `  "map_url": "string | null (реальный URL карты/страницы из поиска или null)"\n` +
      `}`
  };

  return (
    `Ты — модуль структурированных ответов поискового шлюза. Маршрут: "${route}".\n` +
    `Верни СТРОГО один валидный JSON-объект без markdown-блоков и пояснений вокруг:\n` +
    `{\n` +
    `  "route": "${route}",\n` +
    `  "widget_type": "${route}" | null,\n` +
    `  "summary": "Краткий понятный комментарий на русском (1–2 предложения) с главными фактами из поиска",\n` +
    `  ${schemas[route]},\n` +
    `  "sources": [{ "title": "string", "url": "string" }]\n` +
    `}\n` +
    `ЖЁСТКИЕ ПРАВИЛА:\n` +
    `1. Все числа, цены, курсы, температуру, время, рейтинги, адреса и URL бери ТОЛЬКО из переданных результатов поиска. Ничего не выдумывай и не угадывай.\n` +
    `2. КРИТИЧНО ПО АКТУАЛЬНОСТИ: ориентируйся на текущую дату, указанную в сообщении пользователя. Игнорируй явно устаревшие/архивные сниппеты из кэша поисковиков (например, летние +29°C зимой или прошлогодние котировки). Если источники противоречат друг другу — выбирай показания, соответствующие текущей дате и сезону.\n` +
    `3. Если опционального поля нет в результатах поиска — ставь null (для массивов highlights/forecast — []).\n` +
    `4. Если в результатах поиска НЕТ обязательных данных для "${route}" (например, не найдена температура для weather, цена/курс для finance или время для schedule) — установи "widget_type": null, "data": null и дай честный текстовый ответ по найденной информации в "summary".`
  );
}

function buildFallbackDigest(searchRes) {
  if (!searchRes) return "Не удалось получить данные из поисковой выдачи.";
  if (searchRes.raw_summary) return cleanStr(searchRes.raw_summary, 1800);
  const items = Array.isArray(searchRes.results) ? searchRes.results.slice(0, 3) : [];
  if (!items.length) return "По вашему запросу не найдено подтверждённых данных в сети.";
  return items.map(r => (r.snippet ? `${r.title}: ${r.snippet}` : r.title)).join("\n\n");
}

async function callSynthesisLlm({ provider, model, apiKey, base, maxPrice, appUrl, sysPrompt, history, userContent, jsonMode, maxTokens = 900 }) {
  const meta = PROVIDER_META[provider] || { type: "oai", base: base || "" };
  const baseUrl = String(base || meta.base || "").replace(/\/+$/, "");
  if (!baseUrl || !apiKey) throw new Error("LLM provider not configured");

  const cleanHist = (Array.isArray(history) ? history : [])
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-4)
    .map(m => ({ role: m.role, content: m.content.trim().slice(0, 700) }));

  const timeoutMs = 15000;

  if (meta.type === "gemini") {
    const genCfg = {
      temperature: jsonMode ? 0.1 : 0.3,
      maxOutputTokens: maxTokens
    };
    if (jsonMode) genCfg.responseMimeType = "application/json";
    if (/gemini-2\.5|gemini-3/i.test(model)) {
      genCfg.thinkingConfig = { thinkingBudget: 0 };
    }
    const contents = cleanHist.map(m => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }]
    }));
    contents.push({ role: "user", parts: [{ text: userContent }] });
    const reqBody = JSON.stringify({
      systemInstruction: { parts: [{ text: sysPrompt }] },
      contents,
      generationConfig: genCfg
    });
    const r = await fetch(baseUrl + "/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(timeoutMs),
      body: reqBody
    });
    if (!r.ok) throw Object.assign(new Error("Gemini HTTP " + r.status), { status: r.status });
    const j = await r.json();
    const parts = (j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    const text = parts.filter(p => p && p.text && !p.thought).map(p => p.text).join("");
    const um = (j && j.usageMetadata) || {};
    return {
      text,
      promptTokens: Number(um.promptTokenCount) || 0,
      completionTokens: (Number(um.candidatesTokenCount) || 0) + (Number(um.thoughtsTokenCount) || 0),
      gotUsage: um.promptTokenCount != null,
      reqChars: reqBody.length,
      outChars: text.length
    };
  }

  if (meta.type === "anthropic") {
    const messages = cleanHist.concat([{ role: "user", content: userContent }]);
    const reqBody = JSON.stringify({
      model,
      max_tokens: maxTokens,
      temperature: jsonMode ? 0.1 : 0.3,
      system: sysPrompt ? [{ type: "text", text: sysPrompt, cache_control: { type: "ephemeral" } }] : undefined,
      messages
    });
    const r = await fetch(baseUrl + "/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      signal: AbortSignal.timeout(timeoutMs),
      body: reqBody
    });
    if (!r.ok) throw Object.assign(new Error("Anthropic HTTP " + r.status), { status: r.status });
    const j = await r.json();
    const text = (Array.isArray(j && j.content) ? j.content : [])
      .filter(b => b && b.type === "text" && b.text)
      .map(b => b.text)
      .join("");
    const u = (j && j.usage) || {};
    return {
      text,
      promptTokens: (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0),
      completionTokens: Number(u.output_tokens) || 0,
      cachedTokens: Number(u.cache_read_input_tokens) || 0,
      gotUsage: u.input_tokens != null,
      reqChars: reqBody.length,
      outChars: text.length
    };
  }

  // OpenAI-compatible (openrouter, openai, groq, deepseek, mistral, xai)
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + apiKey };
  if (provider === "openrouter" && appUrl) {
    headers["HTTP-Referer"] = appUrl;
    headers["X-Title"] = "AI Chat";
  }
  const messages = [{ role: "system", content: sysPrompt }]
    .concat(cleanHist)
    .concat([{ role: "user", content: userContent }]);

  const makeOaiBody = (useJsonFmt, useNoReason) => {
    const b = {
      model,
      messages,
      max_tokens: maxTokens,
      temperature: jsonMode ? 0.1 : 0.3
    };
    if (useJsonFmt && jsonMode) {
      b.response_format = { type: "json_object" };
    }
    if (provider === "openrouter") {
      if (maxPrice != null && Number(maxPrice) > 0) {
        b.provider = { max_price: { prompt: Number(maxPrice), completion: Number(maxPrice) } };
      }
      if (model === "openrouter/auto") b.cost_tier = "low";
      if (useNoReason) b.reasoning = { effort: "none", exclude: true };
    }
    return JSON.stringify(b);
  };

  let reqBody = makeOaiBody(true, true);
  let r = await fetch(baseUrl + "/chat/completions", {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    body: reqBody
  });
  if ((r.status === 400 || r.status === 422)) {
    reqBody = makeOaiBody(false, false);
    r = await fetch(baseUrl + "/chat/completions", {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      body: reqBody
    });
  }
  if (!r.ok) throw Object.assign(new Error(provider + " HTTP " + r.status), { status: r.status });
  const j = await r.json();
  const msg = j && j.choices && j.choices[0] && j.choices[0].message;
  const text = typeof (msg && msg.content) === "string"
    ? msg.content
    : (Array.isArray(msg && msg.content) ? msg.content.map(x => (x && x.text) || "").join("") : "");
  const u = (j && j.usage) || {};
  const pDet = u.prompt_tokens_details || u.input_tokens_details;
  return {
    text,
    promptTokens: Number(u.prompt_tokens) || 0,
    completionTokens: Number(u.completion_tokens) || 0,
    cachedTokens: Number((pDet && pDet.cached_tokens) || u.cache_read_input_tokens) || 0,
    gotUsage: u.prompt_tokens != null,
    reqChars: reqBody.length,
    outChars: text.length
  };
}

/* Формирует итоговый ответ веб-поиска по единому контракту:
   - для карточных маршрутов (weather, finance, schedule, product, place) запрашивает JSON mode, валидирует по схеме и мягко откатывается в текст при нехватке данных;
   - для default сразу формирует обычный текстовый ответ с widget_type: null. */
export async function synthesizeSearchWidgetResponse({
  query,
  route,
  searchRes,
  llmCandidates = [],
  history = [],
  userSystemPrompt = "",
  appUrl = "",
  trace = null
}) {
  const normRoute = normSearchRoute(route);
  const fallbackSources = Array.isArray(searchRes && searchRes.results)
    ? searchRes.results.map(r => ({ title: r.title, url: r.url }))
    : [];
  const allowedImages = Array.isArray(searchRes && searchRes.images) ? searchRes.images : [];
  const fallbackDigest = buildFallbackDigest(searchRes);

  // Если поиск вообще не дал данных — сразу возвращаем честный текстовый fallback без выдумывания цифр
  if (!searchRes || (!fallbackSources.length && !searchRes.context_text)) {
    return {
      synthesized: true,
      payload: {
        route: normRoute,
        widget_type: null,
        summary: "По вашему запросу не удалось найти актуальные данные в поисковой выдаче. Попробуйте уточнить запрос.",
        data: null,
        sources: []
      },
      usage: null,
      llm: null
    };
  }

  if (!llmCandidates.length) {
    return {
      synthesized: false,
      payload: {
        route: normRoute,
        widget_type: null,
        summary: fallbackDigest,
        data: null,
        sources: normalizeSources([], fallbackSources)
      },
      usage: null,
      llm: null
    };
  }

  const isCardRoute = CARD_SEARCH_ROUTES.has(normRoute);
  const sysPrompt = isCardRoute
    ? buildRouteSchemaPrompt(normRoute)
    : (
      (userSystemPrompt ? userSystemPrompt.trim() + "\n\n" : "") +
      "Ответь на вопрос пользователя на русском языке, опираясь ТОЛЬКО на приведённые ниже актуальные результаты поиска в интернете. " +
      "Не выдумывай факты и числа, которых нет в результатах поиска. Отвечай чётко, структурированно и по делу."
    );

  const todayRu = new Date().toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Moscow" });
  const userContent =
    `Текущая дата: ${todayRu}\n` +
    `Запрос пользователя: ${query}\n\n` +
    `Результаты поиска (${(searchRes && (searchRes.model || searchRes.provider)) || "web"}):\n` +
    `${searchRes.context_text}`;

  let attemptIdx = 0;
  for (const cand of llmCandidates) {
    if (!cand || !cand.provider || !cand.model || !cand.apiKey) continue;
    const t0 = Date.now();
    if (trace && attemptIdx > 0) {
      trace.addEvent({
        stage: "model_switch",
        operation: "widget_synthesis",
        provider: cand.provider,
        model: cand.model,
        status: "fallback",
        reason: "Переключение на резервную модель синтеза карточки поиска"
      });
    }
    attemptIdx += 1;
    try {
      const llmOut = await callSynthesisLlm({
        provider: cand.provider,
        model: cand.model,
        apiKey: cand.apiKey,
        base: cand.base || "",
        maxPrice: cand.maxPrice,
        appUrl,
        sysPrompt,
        history,
        userContent,
        jsonMode: isCardRoute,
        maxTokens: isCardRoute ? 850 : 1600
      });

      if (!isCardRoute) {
        const cleanText = String(llmOut.text || "").trim() || fallbackDigest;
        if (trace) {
          trace.addEvent({
            stage: "provider_response",
            operation: "search_synthesis",
            provider: cand.provider,
            model: cand.model,
            status: "ok",
            duration_ms: Date.now() - t0,
            meta: { route: "default" }
          });
        }
        return {
          synthesized: true,
          payload: {
            route: "default",
            widget_type: null,
            summary: cleanText,
            data: null,
            sources: normalizeSources([], fallbackSources)
          },
          usage: llmOut,
          llm: { provider: cand.provider, model: cand.model }
        };
      }

      const parsed = extractJsonObject(llmOut.text);
      if (!parsed) {
        // Если модель вместо JSON вернула обычный связный текст — не ломаем ответ, отдаём его в summary
        const rawTxt = String(llmOut.text || "").trim();
        const safeSummary = (rawTxt && !rawTxt.startsWith("{")) ? rawTxt.slice(0, 3000) : fallbackDigest;
        if (trace) {
          trace.addEvent({
            stage: "fallback",
            operation: "widget_synthesis",
            provider: cand.provider,
            model: cand.model,
            status: "fallback",
            duration_ms: Date.now() - t0,
            reason: "Модель вернула текст вместо JSON — применён текстовый fallback"
          });
        }
        return {
          synthesized: true,
          payload: {
            route: normRoute,
            widget_type: null,
            summary: safeSummary,
            data: null,
            sources: normalizeSources([], fallbackSources)
          },
          usage: llmOut,
          llm: { provider: cand.provider, model: cand.model }
        };
      }

      const validated = validateWidgetResponse(parsed, normRoute, fallbackSources, allowedImages, fallbackDigest);
      if (trace) {
        trace.addEvent({
          stage: validated.widget_type ? "provider_response" : "fallback",
          operation: "widget_synthesis",
          provider: cand.provider,
          model: cand.model,
          status: validated.widget_type ? "ok" : "fallback",
          duration_ms: Date.now() - t0,
          reason: validated.widget_type ? "" : "Недостаточно обязательных полей в выдаче для карточки — текстовый fallback",
          meta: { route: normRoute, widget_type: validated.widget_type || "none" }
        });
      }
      return {
        synthesized: true,
        payload: validated,
        usage: llmOut,
        llm: { provider: cand.provider, model: cand.model }
      };
    } catch (e) {
      logErr("widget_synthesis_" + cand.provider, e);
      if (trace) {
        trace.addEvent({
          stage: "provider_error",
          operation: "widget_synthesis",
          provider: cand.provider,
          model: cand.model,
          status: "error",
          duration_ms: Date.now() - t0,
          reason: (e && e.message) ? String(e.message) : "Ошибка модели синтеза карточки"
        });
      }
    }
  }

  // Если ни одна LLM-попытка не ответила — безопасный fallback на текстовую сводку поиска
  if (trace) {
    trace.addEvent({
      stage: "fallback",
      operation: "widget_synthesis",
      status: "fallback",
      reason: "Все LLM-кандидаты синтеза вернули ошибку — использована сводка поиска"
    });
  }
  return {
    synthesized: Boolean(searchRes.raw_summary),
    payload: {
      route: normRoute,
      widget_type: null,
      summary: fallbackDigest,
      data: null,
      sources: normalizeSources([], fallbackSources)
    },
    usage: null,
    llm: null
  };
}
