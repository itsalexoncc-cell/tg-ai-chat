/* Единый системный поисковый шлюз (Web Search Gateway):
   любая AI-модель -> Worker -> интернет (Serper / Tavily / Brave / Exa / OpenRouter / Google Gemini / OpenAI / Perplexity / xAI / Anthropic) -> сжатые результаты со ссылками -> AI-модель. */

export const SEARCH_PROVIDERS = [
  "serper",
  "tavily",
  "brave",
  "exa",
  "openrouter",
  "gemini",
  "openai",
  "perplexity",
  "xai",
  "anthropic"
];

const SEARCH_TIMEOUT_MS = 18000;
const OPENROUTER_AUTO_SEARCH_MODELS = [
  "openai/gpt-4o-mini:online",
  "perplexity/sonar",
  "google/gemini-2.5-flash:online"
];

function cleanText(s, maxLen = 600) {
  const out = String(s || "").replace(/\s+/g, " ").trim();
  if (out.length <= maxLen) return out;
  return out.slice(0, Math.max(20, maxLen - 1)).trimEnd() + "…";
}

function normUrl(u) {
  const s = String(u || "").trim();
  return /^https?:\/\//i.test(s) ? s : "";
}

async function fetchWithTimeout(url, init, timeoutMs = SEARCH_TIMEOUT_MS) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, init, { signal: ac.signal }));
  } finally {
    clearTimeout(t);
  }
}

/* Разбирает идентификатор из каталога моделей (например: "serper:google", "openrouter:perplexity/sonar",
   "gemini:gemini-2.5-flash", "openai:gpt-4o-mini", "perplexity/sonar", "openrouter") в { provider, model }. */
export function parseSearchSpec(spec) {
  const raw = String(spec || "").trim();
  if (!raw || raw.toLowerCase() === "auto") return null;
  const lower = raw.toLowerCase();
  if (ADAPTERS[lower]) return { provider: lower, model: "" };
  const idx = raw.indexOf(":");
  if (idx > 0) {
    const p = raw.slice(0, idx).trim().toLowerCase();
    const m = raw.slice(idx + 1).trim();
    if (ADAPTERS[p]) return { provider: p, model: m };
  }
  if (raw.includes("/")) return { provider: "openrouter", model: raw };
  if (/^gemini/i.test(raw)) return { provider: "gemini", model: raw };
  if (/^(gpt-|o1|o3|o4)/i.test(raw)) return { provider: "openai", model: raw };
  if (/^sonar/i.test(raw)) return { provider: "perplexity", model: raw };
  if (/^grok/i.test(raw)) return { provider: "xai", model: raw };
  if (/^claude/i.test(raw)) return { provider: "anthropic", model: raw };
  return null;
}

function normHttpsImg(u) {
  const s = String(u || "").trim();
  return /^https:\/\/[^\s"'<>]{6,600}$/i.test(s) ? s : "";
}

/* ---------- Dedicated Search APIs ---------- */

async function searchSerper(query, apiKey, maxResults) {
  const r = await fetchWithTimeout("https://google.serper.dev/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ q: query, num: maxResults, hl: "ru" })
  });
  if (!r.ok) { const e = new Error("Serper HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const out = [];
  const summaryParts = [];
  const images = [];
  const pushImg = (u) => {
    const clean = normHttpsImg(u);
    if (clean && !images.includes(clean) && images.length < 6) images.push(clean);
  };

  if (j && j.answerBox && typeof j.answerBox === "object") {
    const ab = j.answerBox;
    const abText = [ab.title, ab.answer, ab.snippet, ab.weather, ab.temperature, ab.unit, ab.date, ab.Forecast]
      .filter(v => typeof v === "string" || typeof v === "number")
      .join(" · ");
    if (abText) summaryParts.push("Быстрый ответ: " + cleanText(abText, 480));
    const u = normUrl(ab.link || "");
    if (u && (ab.answer || ab.snippet)) {
      out.push({
        title: cleanText(ab.title || "Быстрый ответ", 160),
        url: u,
        snippet: cleanText(ab.answer || ab.snippet, 500)
      });
    }
  }

  if (j && j.knowledgeGraph && typeof j.knowledgeGraph === "object") {
    const kg = j.knowledgeGraph;
    pushImg(kg.imageUrl);
    const attrs = (kg.attributes && typeof kg.attributes === "object")
      ? Object.entries(kg.attributes).slice(0, 8).map(([k, v]) => `${k}: ${v}`).join("; ")
      : "";
    const metaBits = [
      kg.title,
      kg.type,
      kg.rating != null ? `Рейтинг: ${kg.rating}${kg.ratingCount ? ` (${kg.ratingCount})` : ""}` : "",
      kg.description,
      attrs
    ].filter(Boolean).join(" · ");
    if (metaBits) summaryParts.push("Карточка объекта: " + cleanText(metaBits, 650));
    const kgUrl = normUrl(kg.website || kg.descriptionLink || "");
    if (kgUrl) {
      out.push({
        title: cleanText(kg.title || kgUrl, 160),
        url: kgUrl,
        snippet: cleanText(metaBits, 500)
      });
    }
  }

  if (Array.isArray(j && j.places)) {
    for (const pl of j.places.slice(0, 3)) {
      if (!pl || !pl.title) continue;
      const plBits = [
        pl.title,
        pl.category,
        pl.address ? `Адрес: ${pl.address}` : "",
        pl.rating != null ? `Рейтинг: ${pl.rating}${pl.ratingCount ? ` (${pl.ratingCount})` : ""}` : "",
        pl.openingHours ? `Часы: ${pl.openingHours}` : "",
        pl.phoneNumber ? `Тел: ${pl.phoneNumber}` : ""
      ].filter(Boolean).join(" · ");
      summaryParts.push("Место: " + cleanText(plBits, 420));
    }
  }

  for (const item of (Array.isArray(j && j.organic) ? j.organic : [])) {
    const u = normUrl(item && item.link);
    if (!u) continue;
    pushImg(item.imageUrl || item.thumbnailUrl);
    const extraMeta = [
      item.price != null ? `Цена: ${item.price}${item.currency ? " " + item.currency : ""}` : "",
      item.rating != null ? `Рейтинг: ${item.rating}${item.ratingCount ? ` (${item.ratingCount})` : ""}` : "",
      (item.attributes && typeof item.attributes === "object")
        ? Object.entries(item.attributes).slice(0, 4).map(([k, v]) => `${k}: ${v}`).join("; ")
        : ""
    ].filter(Boolean).join(" · ");
    const baseSnip = item.snippet || item.description || "";
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText((extraMeta ? extraMeta + " — " : "") + baseSnip, 520),
      image_url: normHttpsImg(item.imageUrl || item.thumbnailUrl) || undefined
    });
  }
  return { results: out, summary: summaryParts.join("\n"), images };
}

async function searchTavily(query, apiKey, maxResults, _model, opts = {}) {
  const body = {
    api_key: apiKey,
    query,
    search_depth: "basic",
    max_results: maxResults,
    include_answer: true,
    include_images: true
  };
  if (opts && (opts.route === "weather" || opts.route === "finance" || opts.route === "schedule")) {
    body.time_range = "week";
  }
  const r = await fetchWithTimeout("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!r.ok) { const e = new Error("Tavily HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const out = [];
  const images = [];
  for (const im of (Array.isArray(j && j.images) ? j.images : [])) {
    const u = normHttpsImg(typeof im === "string" ? im : (im && im.url));
    if (u && !images.includes(u) && images.length < 6) images.push(u);
  }
  for (const item of (Array.isArray(j && j.results) ? j.results : [])) {
    const u = normUrl(item && item.url);
    if (!u) continue;
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText(item.content || item.snippet || "", 500)
    });
  }
  return { results: out, summary: cleanText((j && j.answer) || "", 1000), images };
}

async function searchBrave(query, apiKey, maxResults) {
  const qs = new URLSearchParams({ q: query, count: String(maxResults), text_decorations: "0" });
  const r = await fetchWithTimeout("https://api.search.brave.com/res/v1/web/search?" + qs.toString(), {
    method: "GET",
    headers: { Accept: "application/json", "X-Subscription-Token": apiKey }
  });
  if (!r.ok) { const e = new Error("Brave HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const out = [];
  const images = [];
  const summaryParts = [];
  const ib = j && j.infobox && Array.isArray(j.infobox.results) ? j.infobox.results[0] : null;
  if (ib && (ib.title || ib.description || ib.long_desc)) {
    const attrs = Array.isArray(ib.attributes)
      ? ib.attributes.slice(0, 6).filter(a => Array.isArray(a) && a.length >= 2).map(a => `${a[0]}: ${a[1]}`).join("; ")
      : "";
    summaryParts.push(cleanText([ib.title, ib.description || ib.long_desc, attrs].filter(Boolean).join(" · "), 650));
  }
  for (const item of (Array.isArray(j && j.web && j.web.results) ? j.web.results : [])) {
    const u = normUrl(item && item.url);
    if (!u) continue;
    const thumb = normHttpsImg(item && item.thumbnail && item.thumbnail.src);
    if (thumb && !images.includes(thumb) && images.length < 6) images.push(thumb);
    const extra = Array.isArray(item.extra_snippets) ? item.extra_snippets.join(" ") : "";
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText((item.description || "") + (extra ? " " + extra : ""), 500),
      image_url: thumb || undefined
    });
  }
  return { results: out, summary: summaryParts.join("\n"), images };
}

async function searchExa(query, apiKey, maxResults) {
  const r = await fetchWithTimeout("https://api.exa.ai/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({
      query,
      numResults: maxResults,
      type: "auto",
      contents: { highlights: { numSentences: 3, highlightsPerUrl: 2 } }
    })
  });
  if (!r.ok) { const e = new Error("Exa HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const out = [];
  const images = [];
  for (const item of (Array.isArray(j && j.results) ? j.results : [])) {
    const u = normUrl(item && item.url);
    if (!u) continue;
    const img = normHttpsImg(item && item.image);
    if (img && !images.includes(img) && images.length < 6) images.push(img);
    const hl = Array.isArray(item.highlights) ? item.highlights.join(" ") : "";
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText(hl || item.text || item.summary || "", 500),
      image_url: img || undefined
    });
  }
  return { results: out, summary: "", images };
}

/* ---------- AI-Provider Web Search Adapters (OpenRouter, Gemini, OpenAI, Perplexity, xAI, Anthropic) ---------- */

const AI_SEARCH_SYS = "Найди актуальную информацию в интернете по запросу пользователя. Дай краткую фактическую сводку (до 1200 символов) с датами, цифрами и ключевыми фактами, без лишней воды.";

async function searchOpenRouter(query, apiKey, maxResults, modelId, opts) {
  const rawModel = String(modelId || "").trim() || OPENROUTER_AUTO_SEARCH_MODELS[0];
  const hasNativeOnline = /:online$/i.test(rawModel) || /^perplexity\/sonar/i.test(rawModel);
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + apiKey };
  if (opts && opts.appUrl) { headers["HTTP-Referer"] = opts.appUrl; headers["X-Title"] = "AI Chat"; }
  const isThinkingModel = /gemini-2\.5|gemini-3|deepseek-r1|qwq|qwen3|o1|o3|o4/i.test(rawModel);
  const makeBody = (withReasoning) => {
    const body = {
      model: rawModel,
      messages: [
        { role: "system", content: AI_SEARCH_SYS },
        { role: "user", content: query }
      ],
      max_tokens: 1400,
      temperature: 0.1
    };
    if (!hasNativeOnline) {
      body.plugins = [{ id: "web", max_results: maxResults }];
    }
    if (withReasoning && isThinkingModel) {
      body.reasoning = { effort: "none", exclude: true };
    }
    return body;
  };
  let r = await fetchWithTimeout("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers,
    body: JSON.stringify(makeBody(true))
  });
  if (r.status === 400 && isThinkingModel) {
    r = await fetchWithTimeout("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers,
      body: JSON.stringify(makeBody(false))
    });
  }
  if (!r.ok) { const e = new Error("OpenRouter Search HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const msg = (j && j.choices && j.choices[0] && j.choices[0].message) || {};
  const summary = typeof msg.content === "string"
    ? cleanText(msg.content, 1800)
    : (Array.isArray(msg.content) ? cleanText(msg.content.map(x => (x && x.text) || "").join(" "), 1800) : "");
  const out = [];
  for (const a of (Array.isArray(msg.annotations) ? msg.annotations : [])) {
    const uc = a && (a.url_citation || a);
    const u = normUrl(uc && uc.url);
    if (!u) continue;
    out.push({ title: cleanText(uc.title || u, 160), url: u, snippet: cleanText(uc.content || uc.snippet || "", 400) });
  }
  for (const c of (Array.isArray(j && j.citations) ? j.citations : [])) {
    const u = normUrl(typeof c === "string" ? c : (c && c.url));
    if (!u) continue;
    out.push({ title: cleanText((typeof c === "object" && c && c.title) || u, 160), url: u, snippet: "" });
  }
  return { results: out, summary };
}

async function searchGemini(query, apiKey, maxResults, modelId) {
  const m = String(modelId || "").trim() || "gemini-2.5-flash";
  const genCfg = { maxOutputTokens: 1400, temperature: 0.1 };
  if (/gemini-2\.5|gemini-3/i.test(m)) {
    genCfg.thinkingConfig = { thinkingBudget: /pro/i.test(m) ? 128 : 0 };
  }
  const r = await fetchWithTimeout("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(m) + ":generateContent", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: AI_SEARCH_SYS }] },
      contents: [{ role: "user", parts: [{ text: query }] }],
      tools: [{ googleSearch: {} }],
      generationConfig: genCfg
    })
  });
  if (!r.ok) { const e = new Error("Gemini Search HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const cand = j && j.candidates && j.candidates[0];
  const parts = (cand && cand.content && cand.content.parts) || [];
  const summary = cleanText(parts.filter(p => p && p.text && !p.thought).map(p => p.text).join(" "), 1800);
  const gm = cand && cand.groundingMetadata;
  const out = [];
  for (const ch of (Array.isArray(gm && gm.groundingChunks) ? gm.groundingChunks : [])) {
    const w = ch && ch.web;
    const u = normUrl(w && w.uri);
    if (!u) continue;
    out.push({ title: cleanText(w.title || u, 160), url: u, snippet: "" });
  }
  return { results: out, summary };
}

async function searchResponsesApi(baseUrl, label, query, apiKey, modelId) {
  const r = await fetchWithTimeout(baseUrl + "/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({
      model: modelId,
      instructions: AI_SEARCH_SYS,
      input: query,
      tools: [{ type: "web_search" }],
      max_output_tokens: 900
    })
  });
  if (!r.ok) { const e = new Error(label + " Search HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const texts = [];
  const out = [];
  for (const item of (Array.isArray(j && j.output) ? j.output : [])) {
    for (const ct of (Array.isArray(item && item.content) ? item.content : [])) {
      if (ct && typeof ct.text === "string" && ct.text) texts.push(ct.text);
      for (const a of (Array.isArray(ct && ct.annotations) ? ct.annotations : [])) {
        const u = normUrl(a && a.url);
        if (!u) continue;
        out.push({ title: cleanText(a.title || u, 160), url: u, snippet: "" });
      }
    }
  }
  const summary = cleanText(j.output_text || texts.join(" "), 1800);
  return { results: out, summary };
}

async function searchOpenAI(query, apiKey, maxResults, modelId) {
  return searchResponsesApi("https://api.openai.com/v1", "OpenAI", query, apiKey, String(modelId || "").trim() || "gpt-4o-mini");
}

async function searchXai(query, apiKey, maxResults, modelId) {
  return searchResponsesApi("https://api.x.ai/v1", "xAI", query, apiKey, String(modelId || "").trim() || "grok-4");
}

async function searchPerplexity(query, apiKey, maxResults, modelId) {
  const m = String(modelId || "").trim() || "sonar";
  const r = await fetchWithTimeout("https://api.perplexity.ai/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({
      model: m,
      messages: [
        { role: "system", content: AI_SEARCH_SYS },
        { role: "user", content: query }
      ],
      max_tokens: 900
    })
  });
  if (!r.ok) { const e = new Error("Perplexity HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const msg = (j && j.choices && j.choices[0] && j.choices[0].message) || {};
  const summary = cleanText(msg.content || "", 1800);
  const out = [];
  for (const sr of (Array.isArray(j && j.search_results) ? j.search_results : [])) {
    const u = normUrl(sr && sr.url);
    if (!u) continue;
    out.push({ title: cleanText(sr.title || u, 160), url: u, snippet: cleanText(sr.snippet || "", 400) });
  }
  for (const c of (Array.isArray(j && j.citations) ? j.citations : [])) {
    const u = normUrl(typeof c === "string" ? c : (c && c.url));
    if (!u) continue;
    out.push({ title: cleanText((typeof c === "object" && c && c.title) || u, 160), url: u, snippet: "" });
  }
  return { results: out, summary };
}

async function searchAnthropic(query, apiKey, maxResults, modelId) {
  const m = String(modelId || "").trim() || "claude-haiku-4-5";
  const r = await fetchWithTimeout("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: m,
      max_tokens: 900,
      system: AI_SEARCH_SYS,
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }],
      messages: [{ role: "user", content: query }]
    })
  });
  if (!r.ok) { const e = new Error("Anthropic Search HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const texts = [];
  const out = [];
  for (const blk of (Array.isArray(j && j.content) ? j.content : [])) {
    if (!blk) continue;
    if (blk.type === "text" && blk.text) texts.push(blk.text);
    if (Array.isArray(blk.citations)) {
      for (const c of blk.citations) {
        const u = normUrl(c && c.url);
        if (u) out.push({ title: cleanText(c.title || u, 160), url: u, snippet: cleanText(c.cited_text || "", 320) });
      }
    }
    if (blk.type === "web_search_tool_result" && Array.isArray(blk.content)) {
      for (const x of blk.content) {
        const u = normUrl(x && x.url);
        if (u) out.push({ title: cleanText(x.title || u, 160), url: u, snippet: "" });
      }
    }
  }
  return { results: out, summary: cleanText(texts.join(" "), 1800) };
}

const ADAPTERS = {
  serper: searchSerper,
  tavily: searchTavily,
  brave: searchBrave,
  exa: searchExa,
  openrouter: searchOpenRouter,
  gemini: searchGemini,
  openai: searchOpenAI,
  perplexity: searchPerplexity,
  xai: searchXai,
  anthropic: searchAnthropic
};

/* Сжимает результаты поиска в лимит количества и токенов и формирует контекст для LLM */
export function compressSearchResults(rawResults, maxResults = 6, maxTokens = 2400, summary = "", rawImages = []) {
  const lim = Math.max(1, Math.min(15, Math.round(Number(maxResults) || 6)));
  const tokBudget = Math.max(400, Math.min(12000, Math.round(Number(maxTokens) || 2400)));
  const charBudget = Math.round(tokBudget * 3.5);
  const seen = new Set();
  const results = [];
  const images = [];
  let usedChars = 0;

  for (const im of (Array.isArray(rawImages) ? rawImages : [])) {
    const u = normHttpsImg(im);
    if (u && !images.includes(u) && images.length < 6) images.push(u);
  }

  const cleanSum = cleanText(summary, Math.min(1800, Math.round(charBudget * 0.55)));
  if (cleanSum) usedChars += cleanSum.length + 24;

  for (const item of (rawResults || [])) {
    if (results.length >= lim) break;
    const url = normUrl(item && item.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const img = normHttpsImg(item && item.image_url);
    if (img && !images.includes(img) && images.length < 6) images.push(img);
    const title = cleanText(item.title || url, 160);
    const maxSnip = Math.max(80, Math.min(480, charBudget - usedChars - title.length - url.length - 24));
    if (usedChars > 0 && maxSnip < 90 && results.length > 0) break;
    const snippet = cleanText(item.snippet || "", maxSnip);
    const entry = { title, url, snippet };
    if (img) entry.image_url = img;
    results.push(entry);
    usedChars += title.length + url.length + snippet.length + 20;
    if (usedChars >= charBudget && results.length >= 2) break;
  }

  const parts = [];
  if (cleanSum) parts.push("Сводка поиска:\n" + cleanSum);
  if (results.length) {
    parts.push(results.map((r, i) =>
      `[${i + 1}] ${r.title}\nURL: ${r.url}${r.image_url ? "\nImage: " + r.image_url : ""}${r.snippet ? "\n" + r.snippet : ""}`
    ).join("\n\n"));
  }
  if (images.length) {
    parts.push("Проверенные фото из поиска:\n" + images.slice(0, 4).join("\n"));
  }
  return {
    results,
    images,
    summary: cleanSum,
    context_text: parts.join("\n\n")
  };
}

/* Возвращает массив попыток [{ provider, model }] с учётом режима и доступных ключей */
export function buildSearchOrder({ keys = {}, mode = "auto", provider = "auto", fallback = "" }) {
  const hasKey = (p) => !!(ADAPTERS[p] && typeof keys[p] === "string" && keys[p].trim());
  const order = [];
  const seen = new Set();
  const pushTarget = (p, m) => {
    if (!hasKey(p)) return;
    const mdl = String(m || "").trim();
    const key = p + "|" + mdl;
    if (seen.has(key)) return;
    seen.add(key);
    order.push({ provider: p, model: mdl });
  };
  const pushSpec = (spec) => {
    const parsed = parseSearchSpec(spec);
    if (!parsed || !hasKey(parsed.provider)) return;
    if (parsed.provider === "openrouter" && !parsed.model) {
      for (const m of OPENROUTER_AUTO_SEARCH_MODELS) pushTarget("openrouter", m);
      return;
    }
    pushTarget(parsed.provider, parsed.model);
  };
  const pushProv = (p) => {
    if (!hasKey(p)) return;
    if (p === "openrouter") {
      for (const m of OPENROUTER_AUTO_SEARCH_MODELS) pushTarget("openrouter", m);
      return;
    }
    if (order.some(x => x.provider === p)) return;
    pushTarget(p, "");
  };

  if (mode === "manual" && provider && provider !== "auto") {
    pushSpec(provider);
    if (fallback) pushSpec(fallback);
  } else {
    if (provider && provider !== "auto") pushSpec(provider);
    if (fallback && fallback !== "auto") pushSpec(fallback);
    for (const p of SEARCH_PROVIDERS) pushProv(p);
  }
  return order;
}

/* Выполняет поиск через выбранный провайдер/модель или каскад в режиме «Авто»
   с автоматическим переключением при ошибке, таймауте, 429 или исчерпании квоты. */
export async function runWebSearchGateway({ query, keys = {}, mode = "auto", provider = "auto", fallback = "", maxResults = 6, maxTokens = 2400, appUrl = "", route = "", trace = null }) {
  const q = String(query || "").trim().slice(0, 500);
  if (!q) return { ok: false, status: 400, code: "bad_request", error: "Пустой поисковый запрос" };

  const order = buildSearchOrder({ keys, mode, provider, fallback });
  if (!order.length) {
    if (trace) {
      trace.addEvent({
        stage: "provider_error",
        operation: "web_search",
        status: "error",
        reason: "Поисковый провайдер не настроен"
      });
    }
    return {
      ok: false,
      status: 503,
      code: "search_not_configured",
      error: "Поисковый провайдер не настроен (добавьте ключ Serper, Tavily, Brave, Exa, OpenRouter, Google Gemini или OpenAI)."
    };
  }

  const lim = Math.max(1, Math.min(15, Math.round(Number(maxResults) || 6)));
  const errors = [];

  for (let i = 0; i < order.length; i++) {
    const target = order[i];
    const fn = ADAPTERS[target.provider];
    const key = String(keys[target.provider] || "").trim();
    if (!fn || !key) continue;
    const t0 = Date.now();
    if (trace && i > 0) {
      trace.addEvent({
        stage: "model_switch",
        operation: "web_search",
        provider: target.provider,
        model: target.model || target.provider,
        status: "fallback",
        reason: `Переключение поискового провайдера после сбоя ${errors[errors.length - 1] ? errors[errors.length - 1].provider : "предыдущего"}`
      });
    }
    try {
      const res = await fn(q, key, lim, target.model, { appUrl, route });
      const rawArr = Array.isArray(res) ? res : ((res && res.results) || []);
      const sum = (res && !Array.isArray(res) && res.summary) ? res.summary : "";
      const imgs = (res && !Array.isArray(res) && Array.isArray(res.images)) ? res.images : [];
      const compressed = compressSearchResults(rawArr, lim, maxTokens, sum, imgs);
      if (!compressed.results.length && !compressed.context_text) {
        throw new Error("Empty search results");
      }
      if (trace) {
        trace.addEvent({
          stage: "provider_response",
          operation: "web_search",
          provider: target.provider,
          model: target.model || target.provider,
          status: "ok",
          duration_ms: Date.now() - t0,
          meta: { results_count: compressed.results.length, route: route || "default" }
        });
      }
      return {
        ok: true,
        provider: target.provider,
        model: target.model || target.provider,
        query: q,
        results: compressed.results,
        images: compressed.images,
        raw_summary: compressed.summary,
        context_text: compressed.context_text,
        tried: order.slice(0, i + 1).map(x => x.model ? (x.provider + ":" + x.model) : x.provider)
      };
    } catch (e) {
      const errMsg = e && e.message ? e.message : "error";
      errors.push({ provider: target.provider, model: target.model, status: e && e.status ? e.status : 0, message: errMsg });
      if (trace) {
        trace.addEvent({
          stage: "provider_error",
          operation: "web_search",
          provider: target.provider,
          model: target.model || target.provider,
          status: "error",
          duration_ms: Date.now() - t0,
          reason: errMsg
        });
      }
    }
  }

  const allRate = errors.length > 0 && errors.every(e => e.status === 429 || e.status === 402);
  return {
    ok: false,
    status: allRate ? 429 : 502,
    code: allRate ? "rate" : "upstream",
    error: allRate
      ? "Поисковые провайдеры временно исчерпали лимит запросов. Попробуйте позже."
      : "Не удалось выполнить поиск в сети ни через один доступный провайдер.",
    errors
  };
}

/* ---------- Живые метеоданные Open-Meteo (защита от устаревших летних/архивных сниппетов поисковиков) ---------- */

const RU_CITY_ALIASES = {
  "москве": "Москва", "москву": "Москва", "москвы": "Москва",
  "питере": "Санкт-Петербург", "питер": "Санкт-Петербург", "спб": "Санкт-Петербург", "санкт-петербурге": "Санкт-Петербург", "петербурге": "Санкт-Петербург",
  "анапе": "Анапа", "анапу": "Анапа", "анапы": "Анапа",
  "краснодаре": "Краснодар", "сочи": "Сочи", "адлере": "Адлер", "геленджике": "Геленджик", "новороссийске": "Новороссийск",
  "казани": "Казань", "екатеринбурге": "Екатеринбург", "новосибирске": "Новосибирск",
  "нижнем новгороде": "Нижний Новгород", "ростове-на-дону": "Ростов-на-Дону", "ростове": "Ростов-на-Дону",
  "самаре": "Самара", "уфе": "Уфа", "красноярске": "Красноярск", "перми": "Пермь", "воронеже": "Воронеж",
  "волгограде": "Волгоград", "омске": "Омск", "челябинске": "Челябинск", "тюмени": "Тюмень",
  "калининграде": "Калининград", "владивостоке": "Владивосток", "хабаровске": "Хабаровск", "иркутске": "Иркутск",
  "мурманске": "Мурманск", "ярославле": "Ярославль", "туле": "Тула", "рязани": "Рязань", "саратове": "Саратов",
  "минске": "Минск", "алматы": "Алматы", "астане": "Астана", "ташкенте": "Ташкент", "тбилиси": "Тбилиси",
  "ереване": "Ереван", "баку": "Баку", "бишкеке": "Бишкек",
  "дубае": "Дубай", "стамбуле": "Стамбул", "анталье": "Анталья", "анталии": "Анталья", "пхукете": "Пхукет",
  "лондоне": "Лондон", "париже": "Париж", "берлине": "Берлин", "праге": "Прага", "риме": "Рим",
  "мадриде": "Мадрид", "барселоне": "Барселона", "амстердаме": "Амстердам", "вене": "Вена",
  "варшаве": "Варшава", "токио": "Токио", "сеуле": "Сеул", "нью-йорке": "Нью-Йорк", "майами": "Майами",
  "кипре": "Никосия", "бали": "Денпасар"
};

const WEATHER_TAIL_RE = /(?:^|[\s,.;:!?])(?:сейчас|сегодня|завтра|послезавтра|утром|дн[её]м|вечером|ночью|на\s+недел[юеи]|на\s+\d+\s+дн[яей]|на\s+выходных|в\s+этом\s+месяце|по\s+часам|currently|today|tomorrow|now|forecast|this\s+week)(?=$|[\s,.;:!?])/gi;

export function extractWeatherLocation(query) {
  const s = String(query || "").trim();
  if (!s) return [];
  const candidates = [];
  const pushCand = (raw) => {
    const cleaned = String(raw || "")
      .replace(/[?!.,;:«»"()]/g, " ")
      .replace(WEATHER_TAIL_RE, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned || cleaned.length < 2 || cleaned.length > 60) return;
    if (/^(?:какая|какой|сколько|будет|погода|погоду|прогноз|температура|weather|forecast|temperature)$/i.test(cleaned)) return;
    const lower = cleaned.toLowerCase();
    if (RU_CITY_ALIASES[lower] && !candidates.includes(RU_CITY_ALIASES[lower])) {
      candidates.push(RU_CITY_ALIASES[lower]);
    }
    if (!candidates.includes(cleaned)) candidates.push(cleaned);
    // Нормализация предложного падежа для русских городов (например: "Туапсе" не ломаем — добавляем варианты после исходного)
    if (/[а-яё]{4,}/i.test(cleaned) && !RU_CITY_ALIASES[lower]) {
      if (/е$/i.test(cleaned)) {
        const stem = cleaned.slice(0, -1);
        for (const v of [stem + "а", stem, stem + "ь"]) {
          if (v.length >= 3 && !candidates.includes(v)) candidates.push(v);
        }
      } else if (/ии$/i.test(cleaned)) {
        const v = cleaned.slice(0, -1) + "я";
        if (!candidates.includes(v)) candidates.push(v);
      } else if (/и$/i.test(cleaned)) {
        const stem = cleaned.slice(0, -1);
        for (const v of [stem + "ь", stem + "я"]) {
          if (v.length >= 3 && !candidates.includes(v)) candidates.push(v);
        }
      }
    }
  };

  // Паттерн 1: "... в/во <Город> ..." или "... in/for <City> ..."
  const prepRe = /(?:погод[ауеы]|прогноз[а-яё]*|температур[ауы]|градус[а-яё]*|weather|forecast|temperature)[^?!.]{0,28}?\s+(?:в|во|in|for)\s+([а-яёa-z][а-яёa-z0-9\s-]{1,42})/i;
  const m1 = s.match(prepRe);
  if (m1 && m1[1]) pushCand(m1[1]);

  // Паттерн 2: "в <Городе> какая погода"
  const leadPrepRe = /(?:^|[\s,.;:!?])(?:в|во)\s+([а-яёa-z][а-яёa-z0-9-]{2,32}(?:\s+[а-яёa-z][а-яёa-z0-9-]{2,24})??)\s+(?:какая|какой|сейчас|сегодня|завтра|погод|температур)/i;
  const m2 = s.match(leadPrepRe);
  if (m2 && m2[1]) pushCand(m2[1]);

  // Паттерн 3: "погода <Город>" без предлога
  const bareRe = /(?:погод[ауеы]|weather)\s+([а-яёa-z][а-яёa-z0-9\s-]{1,36})/i;
  const m3 = s.match(bareRe);
  if (m3 && m3[1]) pushCand(m3[1].replace(/^(?:в|во|на|in|for)\s+/i, ""));

  return candidates.slice(0, 5);
}

function mapWmoWeather(code) {
  const c = Number(code);
  if (c === 0) return { condition: "Ясно", icon: "sun" };
  if (c === 1) return { condition: "Преимущественно ясно", icon: "partly_cloudy" };
  if (c === 2) return { condition: "Переменная облачность", icon: "partly_cloudy" };
  if (c === 3) return { condition: "Пасмурно", icon: "cloud" };
  if (c === 45 || c === 48) return { condition: "Туман", icon: "fog" };
  if (c >= 51 && c <= 57) return { condition: "Морось", icon: "rain" };
  if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return { condition: c >= 65 || c === 82 ? "Сильный дождь" : "Дождь", icon: "rain" };
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return { condition: "Снег", icon: "snow" };
  if (c >= 95 && c <= 99) return { condition: "Гроза", icon: "storm" };
  return { condition: "Облачно", icon: "cloud" };
}

function formatRuWeekday(isoDate, idx) {
  if (idx === 0) return "Сегодня";
  if (idx === 1) return "Завтра";
  try {
    const dt = new Date(isoDate + "T12:00:00Z");
    const days = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
    return days[dt.getUTCDay()] || isoDate.slice(5);
  } catch {
    return String(isoDate || "").slice(5);
  }
}

export async function fetchLiveWeatherFromOpenMeteo(query) {
  const candidates = extractWeatherLocation(query);
  if (!candidates.length) return null;

  let place = null;
  for (const name of candidates.slice(0, 3)) {
    try {
      const geoUrl = "https://geocoding-api.open-meteo.com/v1/search?name=" + encodeURIComponent(name) + "&count=3&language=ru&format=json";
      const gr = await fetchWithTimeout(geoUrl, { method: "GET" }, 3500);
      if (!gr.ok) continue;
      const gj = await gr.json();
      const hit = Array.isArray(gj && gj.results) && gj.results[0];
      if (hit && Number.isFinite(Number(hit.latitude)) && Number.isFinite(Number(hit.longitude))) {
        place = hit;
        break;
      }
    } catch {}
  }
  if (!place) return null;

  try {
    const fcUrl =
      "https://api.open-meteo.com/v1/forecast?latitude=" + encodeURIComponent(place.latitude) +
      "&longitude=" + encodeURIComponent(place.longitude) +
      "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min" +
      "&wind_speed_unit=ms&timezone=auto&forecast_days=5";
    const fr = await fetchWithTimeout(fcUrl, { method: "GET" }, 4000);
    if (!fr.ok) return null;
    const fj = await fr.json();
    const cur = fj && fj.current;
    if (!cur || !Number.isFinite(Number(cur.temperature_2m))) return null;

    const temp = Math.round(Number(cur.temperature_2m));
    const feels = Number.isFinite(Number(cur.apparent_temperature)) ? Math.round(Number(cur.apparent_temperature)) : null;
    const hum = Number.isFinite(Number(cur.relative_humidity_2m)) ? Math.round(Number(cur.relative_humidity_2m)) : null;
    const wind = Number.isFinite(Number(cur.wind_speed_10m)) ? Math.round(Number(cur.wind_speed_10m) * 10) / 10 : null;
    const wmo = mapWmoWeather(cur.weather_code);

    const forecast = [];
    const daily = fj && fj.daily;
    if (daily && Array.isArray(daily.time)) {
      for (let i = 0; i < Math.min(5, daily.time.length); i++) {
        const tMin = Number(daily.temperature_2m_min && daily.temperature_2m_min[i]);
        const tMax = Number(daily.temperature_2m_max && daily.temperature_2m_max[i]);
        if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) continue;
        const dw = mapWmoWeather(daily.weather_code && daily.weather_code[i]);
        forecast.push({
          label: formatRuWeekday(daily.time[i], i),
          min: Math.round(tMin),
          max: Math.round(tMax),
          icon: dw.icon
        });
      }
    }

    const locName = cleanText(place.name || candidates[0], 100);
    const signT = temp > 0 ? ("+" + temp) : String(temp);
    const signF = feels != null ? (feels > 0 ? ("+" + feels) : String(feels)) : "";
    const parts = [
      `В ${locName} сейчас ${wmo.condition.toLowerCase()}, ${signT}°C` + (signF ? ` (ощущается как ${signF}°C)` : "") + "."
    ];
    const details = [];
    if (hum != null) details.push(`влажность ${hum}%`);
    if (wind != null) details.push(`ветер ${String(wind).replace(".", ",")} м/с`);
    if (details.length) parts.push(details[0][0].toUpperCase() + details[0].slice(1) + (details[1] ? ", " + details[1] : "") + ".");

    return {
      ok: true,
      data: {
        location: locName,
        temperature: temp,
        unit: "C",
        condition: wmo.condition,
        icon: wmo.icon,
        feels_like: feels,
        humidity: hum,
        wind_speed: wind,
        forecast
      },
      summary: parts.join(" "),
      source: { title: "Open-Meteo", url: "https://open-meteo.com/" }
    };
  } catch {
    return null;
  }
}
