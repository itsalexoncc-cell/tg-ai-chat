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
  if (j && j.answerBox && (j.answerBox.answer || j.answerBox.snippet)) {
    const u = normUrl(j.answerBox.link || "");
    if (u) {
      out.push({
        title: cleanText(j.answerBox.title || "Быстрый ответ", 160),
        url: u,
        snippet: cleanText(j.answerBox.answer || j.answerBox.snippet, 500)
      });
    }
  }
  for (const item of (Array.isArray(j && j.organic) ? j.organic : [])) {
    const u = normUrl(item && item.link);
    if (!u) continue;
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText(item.snippet || item.description || "", 500)
    });
  }
  return { results: out, summary: "" };
}

async function searchTavily(query, apiKey, maxResults) {
  const r = await fetchWithTimeout("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: "basic",
      max_results: maxResults,
      include_answer: false
    })
  });
  if (!r.ok) { const e = new Error("Tavily HTTP " + r.status); e.status = r.status; throw e; }
  const j = await r.json();
  const out = [];
  for (const item of (Array.isArray(j && j.results) ? j.results : [])) {
    const u = normUrl(item && item.url);
    if (!u) continue;
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText(item.content || item.snippet || "", 500)
    });
  }
  return { results: out, summary: "" };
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
  for (const item of (Array.isArray(j && j.web && j.web.results) ? j.web.results : [])) {
    const u = normUrl(item && item.url);
    if (!u) continue;
    const extra = Array.isArray(item.extra_snippets) ? item.extra_snippets.join(" ") : "";
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText((item.description || "") + (extra ? " " + extra : ""), 500)
    });
  }
  return { results: out, summary: "" };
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
  for (const item of (Array.isArray(j && j.results) ? j.results : [])) {
    const u = normUrl(item && item.url);
    if (!u) continue;
    const hl = Array.isArray(item.highlights) ? item.highlights.join(" ") : "";
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText(hl || item.text || item.summary || "", 500)
    });
  }
  return { results: out, summary: "" };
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
export function compressSearchResults(rawResults, maxResults = 6, maxTokens = 2400, summary = "") {
  const lim = Math.max(1, Math.min(15, Math.round(Number(maxResults) || 6)));
  const tokBudget = Math.max(400, Math.min(12000, Math.round(Number(maxTokens) || 2400)));
  const charBudget = Math.round(tokBudget * 3.5);
  const seen = new Set();
  const results = [];
  let usedChars = 0;

  const cleanSum = cleanText(summary, Math.min(1800, Math.round(charBudget * 0.55)));
  if (cleanSum) usedChars += cleanSum.length + 24;

  for (const item of (rawResults || [])) {
    if (results.length >= lim) break;
    const url = normUrl(item && item.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = cleanText(item.title || url, 160);
    const maxSnip = Math.max(80, Math.min(480, charBudget - usedChars - title.length - url.length - 24));
    if (usedChars > 0 && maxSnip < 90 && results.length > 0) break;
    const snippet = cleanText(item.snippet || "", maxSnip);
    results.push({ title, url, snippet });
    usedChars += title.length + url.length + snippet.length + 20;
    if (usedChars >= charBudget && results.length >= 2) break;
  }

  const parts = [];
  if (cleanSum) parts.push("Сводка поиска:\n" + cleanSum);
  if (results.length) {
    parts.push(results.map((r, i) =>
      `[${i + 1}] ${r.title}\nURL: ${r.url}${r.snippet ? "\n" + r.snippet : ""}`
    ).join("\n\n"));
  }
  return {
    results,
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
export async function runWebSearchGateway({ query, keys = {}, mode = "auto", provider = "auto", fallback = "", maxResults = 6, maxTokens = 2400, appUrl = "" }) {
  const q = String(query || "").trim().slice(0, 500);
  if (!q) return { ok: false, status: 400, code: "bad_request", error: "Пустой поисковый запрос" };

  const order = buildSearchOrder({ keys, mode, provider, fallback });
  if (!order.length) {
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
    try {
      const res = await fn(q, key, lim, target.model, { appUrl });
      const rawArr = Array.isArray(res) ? res : ((res && res.results) || []);
      const sum = (res && !Array.isArray(res) && res.summary) ? res.summary : "";
      const compressed = compressSearchResults(rawArr, lim, maxTokens, sum);
      if (!compressed.results.length && !compressed.context_text) {
        throw new Error("Empty search results");
      }
      return {
        ok: true,
        provider: target.provider,
        model: target.model || target.provider,
        query: q,
        results: compressed.results,
        context_text: compressed.context_text,
        tried: order.slice(0, i + 1).map(x => x.model ? (x.provider + ":" + x.model) : x.provider)
      };
    } catch (e) {
      errors.push({ provider: target.provider, model: target.model, status: e && e.status ? e.status : 0, message: e && e.message ? e.message : "error" });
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
