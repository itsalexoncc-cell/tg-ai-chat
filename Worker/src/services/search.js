/* Единый системный поисковый шлюз (Web Search Gateway):
   любая AI-модель -> Worker -> интернет (Exa / Tavily / Brave / Serper) -> сжатые результаты со ссылками -> AI-модель.
   Встроенные платные search-инструменты отдельных AI-провайдеров не используются. */

export const SEARCH_PROVIDERS = ["serper", "tavily", "brave", "exa"];
const SEARCH_TIMEOUT_MS = 9000;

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

async function searchSerper(query, apiKey, maxResults) {
  const r = await fetchWithTimeout("https://google.serper.dev/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ q: query, num: maxResults, hl: "ru" })
  });
  if (!r.ok) {
    const err = new Error("Serper HTTP " + r.status);
    err.status = r.status;
    throw err;
  }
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
  const org = Array.isArray(j && j.organic) ? j.organic : [];
  for (const item of org) {
    const u = normUrl(item && item.link);
    if (!u) continue;
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText(item.snippet || item.description || "", 500)
    });
  }
  return out;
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
  if (!r.ok) {
    const err = new Error("Tavily HTTP " + r.status);
    err.status = r.status;
    throw err;
  }
  const j = await r.json();
  const arr = Array.isArray(j && j.results) ? j.results : [];
  const out = [];
  for (const item of arr) {
    const u = normUrl(item && item.url);
    if (!u) continue;
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText(item.content || item.snippet || "", 500)
    });
  }
  return out;
}

async function searchBrave(query, apiKey, maxResults) {
  const qs = new URLSearchParams({ q: query, count: String(maxResults), text_decorations: "0" });
  const r = await fetchWithTimeout("https://api.search.brave.com/res/v1/web/search?" + qs.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": apiKey
    }
  });
  if (!r.ok) {
    const err = new Error("Brave HTTP " + r.status);
    err.status = r.status;
    throw err;
  }
  const j = await r.json();
  const arr = Array.isArray(j && j.web && j.web.results) ? j.web.results : [];
  const out = [];
  for (const item of arr) {
    const u = normUrl(item && item.url);
    if (!u) continue;
    const extra = Array.isArray(item.extra_snippets) ? item.extra_snippets.join(" ") : "";
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText((item.description || "") + (extra ? " " + extra : ""), 500)
    });
  }
  return out;
}

async function searchExa(query, apiKey, maxResults) {
  const r = await fetchWithTimeout("https://api.exa.ai/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey
    },
    body: JSON.stringify({
      query,
      numResults: maxResults,
      type: "auto",
      contents: {
        highlights: { numSentences: 3, highlightsPerUrl: 2 }
      }
    })
  });
  if (!r.ok) {
    const err = new Error("Exa HTTP " + r.status);
    err.status = r.status;
    throw err;
  }
  const j = await r.json();
  const arr = Array.isArray(j && j.results) ? j.results : [];
  const out = [];
  for (const item of arr) {
    const u = normUrl(item && item.url);
    if (!u) continue;
    const hl = Array.isArray(item.highlights) ? item.highlights.join(" ") : "";
    out.push({
      title: cleanText(item.title || u, 160),
      url: u,
      snippet: cleanText(hl || item.text || item.summary || "", 500)
    });
  }
  return out;
}

const ADAPTERS = {
  serper: searchSerper,
  tavily: searchTavily,
  brave: searchBrave,
  exa: searchExa
};

/* Сжимает результаты поиска в лимит количества и токенов и формирует контекст для LLM */
export function compressSearchResults(rawResults, maxResults = 6, maxTokens = 2400) {
  const lim = Math.max(1, Math.min(15, Math.round(Number(maxResults) || 6)));
  const tokBudget = Math.max(400, Math.min(12000, Math.round(Number(maxTokens) || 2400)));
  const charBudget = Math.round(tokBudget * 3.5);
  const seen = new Set();
  const results = [];
  let usedChars = 0;

  for (const item of (rawResults || [])) {
    if (results.length >= lim) break;
    const url = normUrl(item && item.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = cleanText(item.title || url, 160);
    const maxSnip = Math.max(80, Math.min(480, charBudget - usedChars - title.length - url.length - 24));
    if (usedChars > 0 && maxSnip < 90) break;
    const snippet = cleanText(item.snippet || "", maxSnip);
    const entry = { title, url, snippet };
    results.push(entry);
    usedChars += title.length + url.length + snippet.length + 20;
    if (usedChars >= charBudget) break;
  }

  const lines = results.map((r, i) =>
    `[${i + 1}] ${r.title}\nURL: ${r.url}${r.snippet ? "\n" + r.snippet : ""}`
  );
  return {
    results,
    context_text: lines.join("\n\n")
  };
}

export function buildSearchOrder({ keys = {}, mode = "auto", provider = "auto", fallback = "" }) {
  const norm = (s) => String(s || "").trim().toLowerCase();
  const hasKey = (p) => !!(ADAPTERS[p] && typeof keys[p] === "string" && keys[p].trim());
  const order = [];
  const pushIf = (p) => {
    const id = norm(p);
    if (id && hasKey(id) && !order.includes(id)) order.push(id);
  };

  if (mode === "manual" && provider && provider !== "auto") {
    pushIf(provider);
    pushIf(fallback);
  } else {
    if (provider && provider !== "auto") pushIf(provider);
    for (const p of SEARCH_PROVIDERS) pushIf(p);
    pushIf(fallback);
  }
  return order;
}

/* Выполняет поиск через выбранный провайдер или каскад в режиме «Авто»
   с автоматическим переключением при ошибке, таймауте, 429 или исчерпании квоты. */
export async function runWebSearchGateway({ query, keys = {}, mode = "auto", provider = "auto", fallback = "", maxResults = 6, maxTokens = 2400 }) {
  const q = String(query || "").trim().slice(0, 500);
  if (!q) return { ok: false, status: 400, code: "bad_request", error: "Пустой поисковый запрос" };

  const order = buildSearchOrder({ keys, mode, provider, fallback });
  if (!order.length) {
    return {
      ok: false,
      status: 503,
      code: "search_not_configured",
      error: "Поисковый провайдер не настроен (добавьте ключ Exa, Tavily, Brave или Serper)."
    };
  }

  const lim = Math.max(1, Math.min(15, Math.round(Number(maxResults) || 6)));
  const errors = [];

  for (const prov of order) {
    const fn = ADAPTERS[prov];
    const key = String(keys[prov] || "").trim();
    if (!fn || !key) continue;
    try {
      const raw = await fn(q, key, lim);
      const compressed = compressSearchResults(raw, lim, maxTokens);
      return {
        ok: true,
        provider: prov,
        query: q,
        results: compressed.results,
        context_text: compressed.context_text,
        tried: order.slice(0, order.indexOf(prov) + 1)
      };
    } catch (e) {
      errors.push({ provider: prov, status: e && e.status ? e.status : 0, message: e && e.message ? e.message : "error" });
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
