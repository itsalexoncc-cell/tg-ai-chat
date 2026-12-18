export function parsePatchInput(raw) {
  if (raw && typeof raw === "object") return raw;
  let txt = String(raw || "").trim();
  const fence = txt.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) txt = fence[1].trim();
  if (!txt) throw new Error("Патч пустой");
  let obj;
  try { obj = JSON.parse(txt); } catch (e) { throw new Error("Некорректный JSON: " + ((e && e.message) || "синтаксическая ошибка")); }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("Корнем патча должен быть JSON-объект");
  return obj;
}

export function validateJsSyntax(filePath, src) {
  const errs = [];
  if (/^```/m.test(src)) errs.push(`${filePath}: найдены маркеры Markdown \`\`\` внутри JS-кода`);
  let i = 0;
  const n = src.length;
  const stack = [];
  const pairs = { "{": "}", "(": ")", "[": "]" };
  const regexPrev = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "/", "%", "~", "^", "<", ">"]);
  let inLc = false, inBc = false, inS = null, inRx = false, inCc = false, prev = "";
  let line = 1;
  while (i < n) {
    const ch = src[i];
    const nxt = i + 1 < n ? src[i + 1] : "";
    if (ch === "\n") line++;
    if (inLc) {
      if (ch === "\n") inLc = false;
      i++; continue;
    }
    if (inBc) {
      if (ch === "*" && nxt === "/") { inBc = false; i += 2; continue; }
      i++; continue;
    }
    if (inS) {
      if (ch === "\\") { if (nxt === "\n") line++; i += 2; continue; }
      if (ch === inS) { inS = null; prev = '"'; }
      i++; continue;
    }
    if (inRx) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === "[") { inCc = true; i++; continue; }
      if (ch === "]" && inCc) { inCc = false; i++; continue; }
      if (ch === "/" && !inCc) { inRx = false; prev = "r"; i++; continue; }
      if (ch === "\n") { inRx = false; inCc = false; }
      i++; continue;
    }
    if (ch === "/" && nxt === "/") { inLc = true; i += 2; continue; }
    if (ch === "/" && nxt === "*") { inBc = true; i += 2; continue; }
    if (ch === "/" && (prev === "" || regexPrev.has(prev))) { inRx = true; inCc = false; i++; continue; }
    if (ch === "'" || ch === '"' || ch === "`") { inS = ch; i++; continue; }
    if (pairs[ch]) {
      stack.push({ exp: pairs[ch], line });
      prev = ch;
    } else if (ch === "}" || ch === ")" || ch === "]") {
      const top = stack.pop();
      if (!top || top.exp !== ch) {
        errs.push(`${filePath}: лишняя или непарная скобка «${ch}» в строке ${line}`);
        break;
      }
      prev = ch;
    } else if (!/\s/.test(ch)) {
      if (/[a-zA-Z_$]/.test(ch)) {
        let j = i;
        while (j < n && /[a-zA-Z0-9_$]/.test(src[j])) j++;
        const kw = src.slice(i, j);
        prev = (kw === "return" || kw === "case" || kw === "throw" || kw === "typeof" || kw === "void" || kw === "delete" || kw === "in" || kw === "of" || kw === "else" || kw === "do") ? "=" : "id";
        i = j; continue;
      }
      prev = ch;
    }
    i++;
  }
  if (!errs.length) {
    if (inBc) errs.push(`${filePath}: незакрытый комментарий /* ... */`);
    else if (inS) errs.push(`${filePath}: незакрытая строка (${inS})`);
    else if (stack.length) {
      const last = stack[stack.length - 1];
      errs.push(`${filePath}: не закрыта скобка (ожидается «${last.exp}», открыта в строке ${last.line})`);
    }
  }
  return errs;
}

export function validateCssSyntax(filePath, src) {
  const errs = [];
  let i = 0, d = 0, line = 1, inC = false, inS = null;
  const n = src.length;
  while (i < n) {
    const ch = src[i], nxt = i + 1 < n ? src[i + 1] : "";
    if (ch === "\n") line++;
    if (inC) { if (ch === "*" && nxt === "/") { inC = false; i += 2; continue; } i++; continue; }
    if (inS) { if (ch === "\\") { i += 2; continue; } if (ch === inS) inS = null; i++; continue; }
    if (ch === "/" && nxt === "*") { inC = true; i += 2; continue; }
    if (ch === "'" || ch === '"') { inS = ch; i++; continue; }
    if (ch === "{") d++;
    else if (ch === "}") {
      d--;
      if (d < 0) { errs.push(`${filePath}: лишняя закрывающая «}» в строке ${line}`); break; }
    }
    i++;
  }
  if (!errs.length) {
    if (inC) errs.push(`${filePath}: незакрытый CSS-комментарий`);
    else if (inS) errs.push(`${filePath}: незакрытая строка в CSS`);
    else if (d !== 0) errs.push(`${filePath}: не закрыто блоков «{»: ${d}`);
  }
  const svgRe = /url\((['"]?)data:image\/svg\+xml,([^)'"]+)\1\)/gi;
  let m;
  while ((m = svgRe.exec(src)) !== null) {
    const rawUri = m[2];
    if (rawUri.indexOf("#") >= 0) {
      errs.push(`${filePath}: неэкранированный символ «#» внутри data:image/svg+xml (нужно %23)`);
      break;
    }
    try {
      const dec = decodeURIComponent(rawUri);
      if (!/<svg[\s>]/i.test(dec) || !/<\/svg>/i.test(dec)) {
        errs.push(`${filePath}: повреждённый встроенный SVG (нет <svg>...</svg>)`);
        break;
      }
    } catch {
      errs.push(`${filePath}: некорректная URL-кодировка data:image/svg+xml`);
      break;
    }
  }
  return errs;
}

export function validateHtmlSyntax(filePath, src) {
  const errs = [];
  if (!/<!doctype\s+html>/i.test(src)) errs.push(`${filePath}: отсутствует <!doctype html>`);
  if (!/<html[\s>]/i.test(src) || !/<\/html>/i.test(src)) errs.push(`${filePath}: нарушена структура <html>...</html>`);
  if (!/<body[\s>]/i.test(src) || !/<\/body>/i.test(src)) errs.push(`${filePath}: нарушена структура <body>...</body>`);
  const scOpen = (src.match(/<script\b/gi) || []).length;
  const scClose = (src.match(/<\/script>/gi) || []).length;
  if (scOpen !== scClose) errs.push(`${filePath}: несовпадение тегов <script> (${scOpen}) и </script> (${scClose})`);
  return errs;
}

export function computeLineStatsAndDiff(oldText, newText) {
  const a = oldText ? oldText.split("\n") : [];
  const b = newText ? newText.split("\n") : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1, endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
  const remSlice = a.slice(start, endA + 1);
  const addSlice = b.slice(start, endB + 1);
  const lines = [];
  if (start > 0) lines.push("  " + a[start - 1]);
  const maxShow = 14;
  remSlice.slice(0, maxShow).forEach(l => lines.push("- " + l));
  if (remSlice.length > maxShow) lines.push(`- … ещё ${remSlice.length - maxShow} строк`);
  addSlice.slice(0, maxShow).forEach(l => lines.push("+ " + l));
  if (addSlice.length > maxShow) lines.push(`+ … ещё ${addSlice.length - maxShow} строк`);
  if (endA + 1 < a.length) lines.push("  " + a[endA + 1]);
  return {
    removed: remSlice.length,
    added: addSlice.length,
    diff: lines.join("\n").slice(0, 1800)
  };
}

/* Поднимает ?v= у перечисленных css/js в index.html (та же логика, что при автосбросе кэша в патчах) */
export function bumpAssetVersions(indexText, assetPaths) {
  const nums = Array.from(indexText.matchAll(/\?v=(\d+)/g), m => parseInt(m[1], 10)).filter(Number.isFinite);
  const nextV = (nums.length ? Math.max(...nums) : 41) + 1;
  let out = indexText, bumped = 0;
  for (const ap of assetPaths) {
    const escAp = ap.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`((?:href|src)=["']${escAp})(?:\\?v=\\d+)?(["'])`, "g");
    const before = out;
    out = out.replace(re, `$1?v=${nextV}$2`);
    if (out !== before) bumped++;
  }
  return { text: out, nextV, bumped };
}
