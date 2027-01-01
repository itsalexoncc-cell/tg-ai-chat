/* =====================================================================
   Серверный модуль подсчёта токенов, санитизации и изоляции контекста
   для Decision-роутера и фоновой суммаризации.
   ===================================================================== */

const THINK_BLOCK_RE = /<(think|thinking|thought|reasoning)>[\s\S]*?<\/\1>/gi;
const DATA_URL_RE = /data:[a-z0-9.+\/-]{3,40};base64,[A-Za-z0-9+\/=\r\n]{80,}/gi;
const RAW_B64_RE = /[A-Za-z0-9+\/=]{260,}/g;
const SEARCH_BLOCK_RE = /\[Актуальные результаты поиска[^\]]*\][\s\S]*?(?=\n\n\[Инструкция|\n\n|$)/gi;
const ATTACHED_FILE_RE = /<attached_file\b[^>]*>[\s\S]*?<\/attached_file>/gi;
const CODE_FENCE_RE = /```[\w+#.-]*\s*\n?([\s\S]*?)```/g;
const LARGE_JSON_RE = /(?:\{[\s\S]{450,}\}|\[[\s\S]{450,}\])/g;

/* Быстрый O(N) эвристический подсчёт токенов с учётом плотности алфавитов:
   - кириллица: ~2.2 символа/токен
   - латиница и цифры: ~4.0 символа/токен
   - CJK / эмодзи / высокий Unicode: ~0.85 токена/символ
   - пробелы / переносы: ~0.22; пунктуация и спецсимволы: ~0.35 */
export function estimateTextTokens(text) {
  const s = typeof text === "string" ? text : String(text || "");
  const len = s.length;
  if (!len) return 0;
  let tok = 0;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x0400 && c <= 0x052f) {
      tok += 1 / 2.2;
    } else if (c > 0x2e7f) {
      tok += 0.85;
    } else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)) {
      tok += 0.25;
    } else if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
      tok += 0.22;
    } else {
      tok += 0.35;
    }
  }
  return Math.ceil(tok);
}

/* Удаляет тяжёлые артефакты, дампы, base64, блоки <think> и сырой поиск перед передачей в роутер / суммаризатор */
export function sanitizeSnippetText(raw, maxLen = 900) {
  let s = typeof raw === "string" ? raw : String(raw || "");
  if (!s) return "";
  s = s.replace(THINK_BLOCK_RE, " ");
  s = s.replace(ATTACHED_FILE_RE, " [вложенный файл] ");
  s = s.replace(SEARCH_BLOCK_RE, " ");
  s = s.replace(DATA_URL_RE, " [изображение] ");
  s = s.replace(RAW_B64_RE, " [данные] ");
  s = s.replace(CODE_FENCE_RE, (full, body) => {
    if (full.length > 300 || (body && body.length > 260)) return " [фрагмент кода] ";
    return full;
  });
  s = s.replace(LARGE_JSON_RE, (full) => {
    // Оставляем только компактную метку вместо тяжёлого JSON-дампа
    if (full.length > 450 && (/"[\w.-]+"\s*:/.test(full) || /^\s*\[/.test(full))) {
      return " [структурированные данные] ";
    }
    return full;
  });
  s = s.replace(/[\r\t]+/g, " ").replace(/\n{3,}/g, "\n\n").replace(/[ ]{2,}/g, " ").trim();
  const lim = Math.max(40, Math.round(Number(maxLen) || 900));
  if (s.length > lim) s = s.slice(0, lim - 1).trimEnd() + "…";
  return s;
}

/* Изолированный контекст для Decision-модели: только краткое саммари + последние 2–3 реплики + текущее сообщение */
export function sanitizeRouterContext(rawCtx, currentText) {
  const src = rawCtx && typeof rawCtx === "object" ? rawCtx : {};
  const summary = sanitizeSnippetText(typeof src.summary === "string" ? src.summary : "", 420);
  const rawRecent = Array.isArray(src.recent_messages) ? src.recent_messages : [];
  const recent_messages = [];
  for (let i = Math.max(0, rawRecent.length - 3); i < rawRecent.length; i++) {
    const m = rawRecent[i];
    if (!m || typeof m !== "object") continue;
    const role = m.role === "assistant" ? "assistant" : "user";
    const content = sanitizeSnippetText(m.content || "", 260);
    if (!content) continue;
    recent_messages.push({ role, content });
  }
  const current_text = sanitizeSnippetText(currentText || "", 900);
  return {
    summary,
    recent_messages,
    current_text
  };
}

/* Формирует компактную строку состояния для OpenRouter Decisions API и LLM-классификатора */
export function formatRouterInput(routerCtx) {
  const ctx = routerCtx && typeof routerCtx === "object" ? routerCtx : { summary: "", recent_messages: [], current_text: "" };
  const parts = [];
  if (ctx.summary) {
    parts.push("[Диалог — краткое саммари]: " + ctx.summary);
  }
  if (Array.isArray(ctx.recent_messages) && ctx.recent_messages.length) {
    const lines = ctx.recent_messages.map(m => (m.role === "assistant" ? "Assistant: " : "User: ") + m.content);
    parts.push("[Последние сообщения]:\n" + lines.join("\n"));
  }
  if (!parts.length) return ctx.current_text || "";
  parts.push("[ТЕКУЩЕЕ СООБЩЕНИЕ ПОЛЬЗОВАТЕЛЯ (классифицируй именно его с учётом контекста выше)]:\n" + (ctx.current_text || ""));
  return parts.join("\n\n");
}
