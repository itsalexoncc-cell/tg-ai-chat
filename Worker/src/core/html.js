export const escHtml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* Поддерживаемые форматы токенов Custom Emoji:
   1. Канонический формат редактора: {{<emoji>|<id>}} (не содержит * ` [ ] ( ) < >, поэтому безопасно вкладывается внутрь bold/italic/link)
   2. MarkdownV2 формат Telegram:      ![<emoji>](tg://emoji?id=<id>)
   3. HTML формат Telegram:            <tg-emoji emoji-id="<id>"><emoji></tg-emoji> */
export const CUSTOM_EMOJI_TOKEN_RE = /\{\{([^|{}\n]{0,32})\|(-?\d{1,30})\}\}|!\[([^\]\n]{0,32})\]\(tg:\/\/emoji\?id=(-?\d{1,30})\)|<tg-emoji\s+emoji-id=["'](-?\d{1,30})["']>([^<\n]{0,32})<\/tg-emoji>/g;

const ALLOWED_ENTITY_TYPES = new Set([
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "spoiler",
  "code",
  "pre",
  "text_link",
  "custom_emoji",
  "blockquote",
  "expandable_blockquote"
]);

function normalizeCustomEmojiMatch(m) {
  if (m[2]) return { emoji: (m[1] || "").trim() || "⭐", id: m[2] };
  if (m[4]) return { emoji: (m[3] || "").trim() || "⭐", id: m[4] };
  return { emoji: (m[6] || "").trim() || "⭐", id: m[5] };
}

function matchCustomEmojiAt(src, pos) {
  const re = new RegExp(CUSTOM_EMOJI_TOKEN_RE.source, "y");
  re.lastIndex = pos;
  const m = re.exec(src);
  if (!m) return null;
  const info = normalizeCustomEmojiMatch(m);
  return { len: m[0].length, emoji: info.emoji, id: info.id };
}

/* Заменяет токены Custom Emoji на fallback Unicode-эмодзи (для превью в истории) */
export function stripCustomEmojiTokens(src) {
  return String(src || "").replace(new RegExp(CUSTOM_EMOJI_TOKEN_RE.source, "g"), (...args) => {
    const info = normalizeCustomEmojiMatch(args);
    return info.emoji;
  });
}

/* Мини-разметка: **жирный**, *курсив*, `код`, [ссылка](https://…), {{emoji|id}} → HTML Telegram.
   Сохранено для обратной совместимости и HTML-представления. */
export function toHtml(src) {
  const codes = [];
  const ces = [];
  let s = String(src || "").replace(/`([^`\n]+)`/g, (m, c) => {
    codes.push(c);
    return "\u0000" + (codes.length - 1) + "\u0000";
  });
  s = s.replace(new RegExp(CUSTOM_EMOJI_TOKEN_RE.source, "g"), (...args) => {
    const info = normalizeCustomEmojiMatch(args);
    ces.push(info);
    return "\u0001" + (ces.length - 1) + "\u0001";
  });
  s = escHtml(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, "$1<i>$2</i>")
    .replace(/(^|[^_\w])__([^_\n]+)__(?!_)/g, "$1<u>$2</u>")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, t, u) =>
      '<a href="' + u.replace(/"/g, "&quot;") + '">' + t + "</a>");
  s = s.replace(/\u0001(\d+)\u0001/g, (m, i) => {
    const ce = ces[+i];
    return '<tg-emoji emoji-id="' + ce.id + '">' + escHtml(ce.emoji) + "</tg-emoji>";
  });
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => "<code>" + escHtml(codes[+i]) + "</code>");
}

export function composeHtml(title, text) {
  const t = title ? "<b>" + toTitleHtml(title) + "</b>\n\n" : "";
  return (t + toHtml(text)).trim();
}

function toTitleHtml(title) {
  const ces = [];
  let s = String(title || "").replace(new RegExp(CUSTOM_EMOJI_TOKEN_RE.source, "g"), (...args) => {
    const info = normalizeCustomEmojiMatch(args);
    ces.push(info);
    return "\u0001" + (ces.length - 1) + "\u0001";
  });
  s = escHtml(s);
  return s.replace(/\u0001(\d+)\u0001/g, (m, i) => {
    const ce = ces[+i];
    return '<tg-emoji emoji-id="' + ce.id + '">' + escHtml(ce.emoji) + "</tg-emoji>";
  });
}

/* ---------- Точный однопроходный UTF-16 парсер разметки → { text, entities } ---------- */

function parseSegments(src, opts) {
  const allowBold = opts.bold;
  const allowItalic = opts.italic;
  const allowUnderline = !!opts.underline;
  const allowLink = opts.link;
  const allowCode = opts.code;
  const entities = [];
  let out = "";
  let i = 0;
  let justClosed = false;
  const len = src.length;

  while (i < len) {
    const ch = src[i];

    // 1. Custom Emoji token ({{emoji|id}}, ![emoji](tg://emoji?id=id), <tg-emoji emoji-id="id">emoji</tg-emoji>)
    if (ch === "{" || ch === "!" || ch === "<") {
      const ce = matchCustomEmojiAt(src, i);
      if (ce) {
        const offset = out.length;
        out += ce.emoji;
        entities.push({
          type: "custom_emoji",
          offset,
          length: ce.emoji.length,
          custom_emoji_id: ce.id
        });
        i += ce.len;
        justClosed = true;
        continue;
      }
    }

    // 2. Inline code `...` (внутри code не допускаются вложенные entities по правилам Telegram Bot API)
    if (allowCode && ch === "`") {
      const close = src.indexOf("`", i + 1);
      const nl = src.indexOf("\n", i + 1);
      if (close > i + 1 && (nl === -1 || close < nl)) {
        const codeTxt = src.slice(i + 1, close);
        const offset = out.length;
        out += codeTxt;
        entities.push({ type: "code", offset, length: codeTxt.length });
        i = close + 1;
        justClosed = true;
        continue;
      }
    }

    // 3. Link [label](https://...) — поддерживаем токены ![emoji](tg://emoji?id=...) внутри текста ссылки
    if (allowLink && ch === "[") {
      const lm = matchLinkAt(src, i);
      if (lm) {
        const inner = parseSegments(lm.label, {
          bold: allowBold,
          italic: allowItalic,
          underline: allowUnderline,
          link: false,
          code: false
        });
        if (inner.text.length > 0) {
          const offset = out.length;
          out += inner.text;
          entities.push({ type: "text_link", offset, length: inner.text.length, url: lm.url });
          for (const e of inner.entities) {
            entities.push(Object.assign({}, e, { offset: e.offset + offset }));
          }
          i += lm.len;
          justClosed = true;
          continue;
        }
      }
    }

    // 4. Bold **...** (закрытие на той же строке)
    if (allowBold && ch === "*" && src[i + 1] === "*") {
      const close = findClosingBold(src, i + 2);
      if (close > i + 2) {
        const inner = parseSegments(src.slice(i + 2, close), {
          bold: false,
          italic: allowItalic,
          underline: allowUnderline,
          link: allowLink,
          code: false
        });
        if (inner.text.length > 0) {
          const offset = out.length;
          out += inner.text;
          entities.push({ type: "bold", offset, length: inner.text.length });
          for (const e of inner.entities) {
            entities.push(Object.assign({}, e, { offset: e.offset + offset }));
          }
          i = close + 2;
          justClosed = true;
          continue;
        }
      }
    }

    // 5. Italic *...* (только если перед * нет * и \w, либо предыдущий токен только что закрылся)
    if (allowItalic && ch === "*" && src[i + 1] !== "*") {
      const prev = !justClosed && i > 0 ? src[i - 1] : "";
      if (!prev || !/[*\w]/.test(prev)) {
        const close = findClosingItalic(src, i + 1);
        if (close > i + 1) {
          const inner = parseSegments(src.slice(i + 1, close), {
            bold: allowBold,
            italic: false,
            underline: allowUnderline,
            link: allowLink,
            code: false
          });
          if (inner.text.length > 0) {
            const offset = out.length;
            out += inner.text;
            entities.push({ type: "italic", offset, length: inner.text.length });
            for (const e of inner.entities) {
              entities.push(Object.assign({}, e, { offset: e.offset + offset }));
            }
            i = close + 1;
            justClosed = true;
            continue;
          }
        }
      }
    }

    // 6. Underline __...__ (не ломаем идентификаторы вида foo__bar__baz)
    if (allowUnderline && ch === "_" && src[i + 1] === "_") {
      const prev = !justClosed && i > 0 ? src[i - 1] : "";
      if (!prev || !/[_\w]/.test(prev)) {
        const close = findClosingUnderline(src, i + 2);
        if (close > i + 2) {
          const inner = parseSegments(src.slice(i + 2, close), {
            bold: allowBold,
            italic: allowItalic,
            underline: false,
            link: allowLink,
            code: false
          });
          if (inner.text.length > 0) {
            const offset = out.length;
            out += inner.text;
            entities.push({ type: "underline", offset, length: inner.text.length });
            for (const e of inner.entities) {
              entities.push(Object.assign({}, e, { offset: e.offset + offset }));
            }
            i = close + 2;
            justClosed = true;
            continue;
          }
        }
      }
    }

    out += ch;
    justClosed = false;
    i++;
  }

  return { text: out, entities };
}

function matchLinkAt(src, pos) {
  let j = pos + 1;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "\n") return null;
    if (ch === "!" || ch === "{" || ch === "<") {
      const ce = matchCustomEmojiAt(src, j);
      if (ce) { j += ce.len; continue; }
    }
    if (ch === "]") {
      if (src[j + 1] !== "(") return null;
      const uStart = j + 2;
      const uMatch = /^(https?:\/\/[^)\s]+)\)/.exec(src.slice(uStart));
      if (!uMatch) return null;
      const label = src.slice(pos + 1, j);
      if (!label) return null;
      return { label, url: uMatch[1], len: uStart + uMatch[0].length - pos };
    }
    j++;
  }
  return null;
}

function findClosingBold(src, start) {
  let j = start;
  let inItalic = false;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "\n") return -1;
    if (ch === "{" || ch === "!" || ch === "<") {
      const ce = matchCustomEmojiAt(src, j);
      if (ce) { j += ce.len; continue; }
    }
    if (ch === "*" && src[j + 1] === "*") {
      // Если внутри открыт курсив и закрывается ***, первую * относим к курсиву, а ** — к жирному
      if (inItalic && src[j + 2] === "*") j++;
      return j;
    }
    if (ch === "*") inItalic = !inItalic;
    j++;
  }
  return -1;
}

function findClosingItalic(src, start) {
  let j = start;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "\n") return -1;
    if (ch === "{" || ch === "!" || ch === "<") {
      const ce = matchCustomEmojiAt(src, j);
      if (ce) { j += ce.len; continue; }
    }
    if (ch === "*") {
      if (src[j + 1] === "*") {
        j += 2;
        continue;
      }
      return j;
    }
    j++;
  }
  return -1;
}

function findClosingUnderline(src, start) {
  let j = start;
  while (j < src.length) {
    const ch = src[j];
    if (ch === "\n") return -1;
    if (ch === "{" || ch === "!" || ch === "<") {
      const ce = matchCustomEmojiAt(src, j);
      if (ce) { j += ce.len; continue; }
    }
    if (ch === "_" && src[j + 1] === "_") {
      if (src[j + 2] === "_") {
        j++;
        continue;
      }
      return j;
    }
    j++;
  }
  return -1;
}

export function parseTitleWithCustomEmoji(rawTitle) {
  const trimmed = String(rawTitle || "").trim();
  if (!trimmed) return { text: "", entities: [] };
  const inner = parseSegments(trimmed, {
    bold: false,
    italic: false,
    underline: false,
    link: false,
    code: false
  });
  if (!inner.text) return { text: "", entities: [] };
  const entities = [{ type: "bold", offset: 0, length: inner.text.length }];
  for (const e of inner.entities) entities.push(e);
  return { text: inner.text, entities };
}

export function parseTelegramMarkup(src) {
  const trimmed = String(src || "").trim();
  if (!trimmed) return { text: "", entities: [] };
  return parseSegments(trimmed, {
    bold: true,
    italic: true,
    underline: true,
    link: true,
    code: true
  });
}

export function sanitizeEntities(rawEntities, textLength) {
  if (!Array.isArray(rawEntities) || !textLength || textLength <= 0) return [];
  const out = [];
  for (const e of rawEntities) {
    if (!e || typeof e !== "object") continue;
    const type = String(e.type || "");
    if (!ALLOWED_ENTITY_TYPES.has(type)) continue;
    const offset = Number(e.offset);
    const length = Number(e.length);
    if (!Number.isInteger(offset) || !Number.isInteger(length)) continue;
    if (offset < 0 || length <= 0 || offset + length > textLength) continue;
    const item = { type, offset, length };
    if (type === "text_link") {
      const url = typeof e.url === "string" ? e.url.trim() : "";
      if (!/^https?:\/\/\S+$/i.test(url)) continue;
      item.url = url;
    } else if (type === "custom_emoji") {
      const id = String(e.custom_emoji_id || "").trim();
      if (!/^-?\d{1,30}$/.test(id)) continue;
      item.custom_emoji_id = id;
    } else if (type === "pre" && typeof e.language === "string" && e.language.trim()) {
      item.language = e.language.trim().slice(0, 64);
    }
    out.push(item);
  }
  out.sort((a, b) => a.offset - b.offset || b.length - a.length);
  return out;
}

export function composeTelegramMessage(title, text) {
  const titleRes = parseTitleWithCustomEmoji(title);
  const bodyRes = parseTelegramMarkup(text);
  let plainText = "";
  const entities = [];

  if (titleRes.text && bodyRes.text) {
    plainText = titleRes.text + "\n\n" + bodyRes.text;
    const shift = titleRes.text.length + 2;
    for (const e of titleRes.entities) entities.push(e);
    for (const e of bodyRes.entities) entities.push(Object.assign({}, e, { offset: e.offset + shift }));
  } else if (titleRes.text) {
    plainText = titleRes.text;
    for (const e of titleRes.entities) entities.push(e);
  } else if (bodyRes.text) {
    plainText = bodyRes.text;
    for (const e of bodyRes.entities) entities.push(e);
  }

  const clean = sanitizeEntities(entities, plainText.length);
  const customEmojiCount = clean.filter(e => e.type === "custom_emoji").length;

  return {
    text: plainText,
    entities: clean,
    titlePlain: titleRes.text,
    customEmojiCount
  };
}
