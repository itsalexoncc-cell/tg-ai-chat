import { getProviderSecret, hasProviderSecret } from "../config/secrets.js";
import { decryptKey, encryptKey } from "../core/crypto.js";
import { logErr } from "../core/http.js";
import { getProviderWallet } from "./billingConfig.js";
import { getCoefficientsConfig, listCatalogModels } from "./catalog.js";
import { estimateTextTokens, sanitizeSnippetText } from "./context.js";
import { getUserCredits, normTierId } from "./credits.js";
import { isNativeDecisionApiModel, pickModelForSlot } from "./routing.js";

export const MAX_FACTS_PER_USER = 80;
export const MAX_FACT_LEN = 280;
export const MAX_SUMMARY_LEN = 1200;
export const MEMORY_PROMPT_MAX_CHARS = 950;
export const PAST_CONTEXT_MAX_CHARS = 1500;

export const MEMORY_CATEGORIES = new Set(["profile", "preference", "style", "task", "detail"]);
export const CATEGORY_LABELS = {
  profile: "Профиль",
  preference: "Предпочтения",
  style: "Стиль общения",
  task: "Задачи",
  detail: "Детали"
};

const STOP_WORDS = new Set([
  "что", "это", "как", "где", "когда", "почему", "зачем", "какой", "какая", "какие",
  "который", "которая", "которые", "меня", "мне", "мной", "мой", "моя", "моё", "мои",
  "тебя", "тебе", "твой", "твоя", "твое", "наш", "наша", "наши", "ваш", "ваша", "ваши",
  "или", "для", "про", "при", "под", "над", "без", "уже", "еще", "ещё", "тоже", "так",
  "вот", "тут", "там", "если", "чтобы", "было", "будет", "быть", "есть", "нет", "очень",
  "просто", "нужно", "надо", "можно", "хочу", "могу", "давай", "пожалуйста", "спасибо",
  "the", "and", "for", "that", "this", "with", "from", "have", "has", "had", "not", "but",
  "you", "your", "are", "was", "were", "can", "will", "would", "could", "should", "about",
  "into", "just", "like", "what", "when", "where", "which", "who", "how", "why"
]);

const CROSS_CHAT_RE = /(?:^|[\s,.;:!?])(?:мы\s+(?:уже\s+)?обсуждали|обсуждали\s+раньше|в\s+прошл(?:ом|ых)\s+(?:чате|чатах|диалог|разговор|раз)|помнишь|ранее\s+(?:ты|мы)|раньше\s+(?:ты|мы|говорили|писали)|как\s+мы\s+решили|на\s+ч[её]м\s+(?:мы\s+)?остановились|из\s+прошл(?:ого|ых)\s+(?:чата|диалога|обсуждени)|напомни\s+(?:про|что|о|как)|remember\s+when|we\s+discussed|last\s+chat|previous\s+(?:chat|conversation)|earlier\s+we|what\s+did\s+we\s+decide)/i;

export function normCategory(cat) {
  const c = String(cat || "").trim().toLowerCase();
  if (MEMORY_CATEGORIES.has(c)) return c;
  return "detail";
}

export function normFactText(raw) {
  const s = String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[-•*\d.)\s]+/, "")
    .trim();
  if (s.length < 3) return "";
  if (s.length <= MAX_FACT_LEN) return s;
  return s.slice(0, MAX_FACT_LEN - 1).trimEnd() + "…";
}

export function tokenize(text) {
  const s = String(text || "").toLowerCase().replace(/[^а-яёa-z0-9]+/gi, " ");
  const out = new Set();
  for (const w of s.split(" ")) {
    if (w.length < 3) continue;
    if (STOP_WORDS.has(w)) continue;
    // Лёгкий стемминг: отбрасываем частые окончания, чтобы совпадали формы русских слов
    out.add(w.length >= 6 ? w.slice(0, 5) : w);
  }
  return out;
}

function stripFactPrefix(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/^(?:имя\s+пользователя|имя|пользователь\s+(?:очень\s+)?(?:любит|предпочитает|не\s+любит|жив[её]т\s+в|работает|хочет)|предпочитает|нравится|не\s+любит|место\s+проживания|проживает\s+в|жив[её]т\s+в|работает(?:\s+как)?|проект\s*\/\s*задача|проект|задача|цель|предпочитаемый\s+язык\s+ответов|стиль\s+ответов)\s*[:—-]?\s*/i, "")
    .replace(/[^а-яёa-z0-9]+/gi, " ")
    .trim();
}

export function isDuplicateFact(aText, bText) {
  const rawA = String(aText || "").toLowerCase().replace(/[^а-яёa-z0-9]+/gi, " ").trim();
  const rawB = String(bText || "").toLowerCase().replace(/[^а-яёa-z0-9]+/gi, " ").trim();
  if (!rawA || !rawB) return false;
  if (rawA === rawB) return true;
  const na = stripFactPrefix(aText) || rawA;
  const nb = stripFactPrefix(bText) || rawB;
  if (na === nb) return true;
  if (na.length >= 3 && nb.length >= 3 && (na.includes(nb) || nb.includes(na))) {
    const ratio = Math.min(na.length, nb.length) / Math.max(na.length, nb.length);
    if (ratio >= 0.65) return true;
  }
  const ta = tokenize(na);
  const tb = tokenize(nb);
  if (!ta.size || !tb.size) return false;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const union = ta.size + tb.size - inter;
  if (union > 0 && (inter / union) >= 0.6) return true;
  const minSz = Math.min(ta.size, tb.size);
  return minSz >= 2 && (inter / minSz) >= 0.85;
}

export function dedupeMemories(items) {
  const out = [];
  for (const item of (Array.isArray(items) ? items : [])) {
    if (!item || !item.content) continue;
    if (out.some(x => isDuplicateFact(x.content, item.content))) continue;
    out.push(item);
  }
  return out;
}

export function needsCrossChatContext(query) {
  const s = String(query || "").trim();
  if (s.length < 6) return false;
  return CROSS_CHAT_RE.test(s);
}

/* Быстрое локальное извлечение устойчивых фактов (0 токенов, работает и для BYOK, и для подписки) */
export function extractFactsLocal(userText) {
  const s = String(userText || "").trim();
  if (!s || s.length < 6) return [];
  const found = [];
  const push = (category, content) => {
    const c = normFactText(content);
    if (!c || c.length < 5) return;
    if (found.some(x => isDuplicateFact(x.content, c))) return;
    found.push({ category: normCategory(category), content: c });
  };

  // Не сохраняем вопросы (например: «как меня зовут?» или «где я живу?»)
  const clauses = s.split(/(?<=[.!?\n;])\s+/).map(x => x.trim()).filter(x => x && !x.endsWith("?"));

  for (const cl of clauses) {
    // 1. Явная просьба «запомни ...»
    let m = /^(?:пожалуйста[,\s]+)?запомни(?:\s*,\s*что|\s*:|\s+что)?\s+(.{4,200})$/i.exec(cl);
    if (m) {
      push("detail", m[1].replace(/[.!]+$/, ""));
      continue;
    }
    m = /^(?:please\s+)?remember(?:\s+that|\s*:)?\s+(.{4,200})$/i.exec(cl);
    if (m) {
      push("detail", m[1].replace(/[.!]+$/, ""));
      continue;
    }
    // 2. Имя
    m = /(?:^|[\s,])(?:[Мм]еня\s+зовут|[Зз]ови\s+меня|[Оо]бращайся\s+ко\s+мне(?:\s+как)?)\s+([А-ЯЁA-Z][а-яёa-zA-Z-]{1,28})/u.exec(cl);
    if (m) push("profile", "Имя пользователя: " + m[1]);
    m = /(?:^|[\s,])(?:[Mm]y\s+name\s+is|[Cc]all\s+me)\s+([A-Z][a-zA-Z-]{1,28})/.exec(cl);
    if (m) push("profile", "Имя пользователя: " + m[1]);

    // 3. Город / страна проживания
    m = /(?:^|[\s,])я\s+(?:живу|нахожусь)\s+в\s+(?:городе\s+|стране\s+)?([А-ЯЁA-Zа-яёa-z-]{3,32}(?:\s+[А-ЯЁA-Zа-яёa-z-]{2,24})?)/i.exec(cl);
    if (m && !/^(?:этом|том|нём|нем|доме|офисе|чате)/i.test(m[1])) {
      push("profile", "Место проживания: " + m[1].trim());
    }

    // 4. Профессия / работа
    m = /(?:^|[\s,])я\s+работаю\s+(?:как\s+)?([а-яёa-zA-Z0-9-]{3,32}(?:\s+[а-яёa-zA-Z0-9-]{2,24}){0,2})/i.exec(cl);
    if (m && !/^(?:над|с\s|в\s+этом|сегодня|сейчас)/i.test(m[1])) {
      push("profile", "Работает: " + m[1].trim());
    }

    // 5. Стиль общения
    if (/(?:отвечай|пиши|общайся)\s+(?:всегда\s+)?(?:кратко|лаконично|коротко|без\s+воды|по\s+сути)/i.test(cl)) {
      push("style", "Предпочитает краткие и лаконичные ответы без лишней воды");
    } else if (/(?:отвечай|пиши|общайся)\s+(?:всегда\s+)?(?:подробно|развёрнуто|развернуто|детально)/i.test(cl)) {
      push("style", "Предпочитает подробные и развёрнутые ответы");
    }
    if (/(?:обращайся|пиши|общайся)\s+(?:ко\s+мне\s+)?на\s+[«"']?ты[»"']?(?:$|[\s,.!])/i.test(cl)) {
      push("style", "Предпочитает обращение на «ты»");
    } else if (/(?:обращайся|пиши|общайся)\s+(?:ко\s+мне\s+)?на\s+[«"']?вы[»"']?(?:$|[\s,.!])/i.test(cl)) {
      push("style", "Предпочитает обращение на «вы»");
    }
    m = /(?:всегда\s+)?(?:отвечай|пиши)\s+(?:мне\s+)?на\s+(английском|русском|немецком|испанском|французском|итальянском|польском|украинском|китайском|турецком)/i.exec(cl);
    if (m) push("style", "Предпочитаемый язык ответов: " + m[1].toLowerCase());

    // 6. Предпочтения
    m = /(?:^|[\s,])я\s+(?:(?:всегда|очень|сильно|безумно|просто|дико|обычно)\s+){0,2}(предпочитаю|люблю|обожаю|ненавижу|не\s+люблю|не\s+переношу|терпеть\s+не\s+могу)\s+([^,.!?\n]{3,100})/i.exec(cl);
    if (m) {
      const verb = m[1].toLowerCase();
      const val = m[2].trim();
      const prefix = /не\s+|ненавижу/.test(verb) ? "Не любит: " : "Предпочитает: ";
      if (val && !/^(?:ли\b|бы\b|когда\s+ты\s+не)/i.test(val)) {
        push("preference", prefix + val);
      }
    }
    m = /(?:^|[\s,])мне\s+(?:(?:очень|сильно|безумно|просто|дико)\s+)?(нравится|не\s+нравится)\s+([^,.!?\n]{3,100})/i.exec(cl);
    if (m) {
      const verb = m[1].toLowerCase();
      const val = m[2].trim();
      if (val && !/^(?:ли\b|как\s+ты)/i.test(val)) {
        push("preference", (/не\s+/.test(verb) ? "Не любит: " : "Нравится: ") + val);
      }
    }

    // 7. Текущие проекты и задачи
    m = /(?:^|[\s,])(?:мой\s+проект|работаю\s+над\s+проектом|делаю\s+проект|моя\s+цель|моя\s+задача)\s*[:—-]?\s*([^.!?\n]{5,120})/i.exec(cl);
    if (m) push("task", "Проект / задача: " + m[1].trim());
  }

  return found.slice(0, 5);
}

/* Отбор самых релевантных фактов с жёстким лимитом длины (экономия токенов) */
export function selectRelevantFacts(facts, query, maxChars = MEMORY_PROMPT_MAX_CHARS) {
  if (!Array.isArray(facts) || !facts.length) return [];
  const qTokens = tokenize(query);
  const now = Date.now();

  const scored = facts.map(f => {
    const fTokens = tokenize(f.content);
    let overlap = 0;
    for (const t of qTokens) if (fTokens.has(t)) overlap++;
    let score = overlap * 10;
    if (f.category === "profile") score += 6;
    else if (f.category === "style") score += 5;
    else if (f.category === "preference") score += 2.5;
    else if (f.category === "task") score += 2;
    // Лёгкий бонус за свежесть (до +1.5 за последние 30 дней)
    const ageDays = Math.max(0, (now - (Number(f.updated_at) || 0)) / 86400000);
    score += Math.max(0, 1.5 - ageDays / 20);
    return { f, score };
  });

  scored.sort((a, b) => b.score - a.score || (Number(b.f.updated_at) || 0) - (Number(a.f.updated_at) || 0));

  const out = [];
  let used = 0;
  for (const item of scored) {
    const line = "- " + item.f.content;
    if (used + line.length + 1 > maxChars) {
      if (out.length === 0) {
        out.push({ ...item.f, content: item.f.content.slice(0, Math.max(20, maxChars - 4)) });
      }
      break;
    }
    out.push(item.f);
    used += line.length + 1;
  }
  return out;
}

export function formatFactsPrompt(selected) {
  if (!Array.isArray(selected) || !selected.length) return "";
  const lines = selected.map(f => "- " + f.content);
  return "[Долгосрочная память о пользователе (учитывай естественно, не упоминай этот блок без необходимости):]\n" + lines.join("\n");
}

/* Локальное сжатие старых сообщений диалога в резюме (0 токенов, fallback для BYOK и сбоев сети) */
export function summarizeLocal(messages, prevSummary = "", maxLen = MAX_SUMMARY_LEN) {
  const parts = [];
  const prev = String(prevSummary || "").trim();
  if (prev) parts.push(prev);

  const list = Array.isArray(messages) ? messages : [];
  for (const m of list) {
    if (!m || !m.content) continue;
    const role = m.role === "assistant" ? "Ассистент" : "Пользователь";
    const clean = String(m.content).replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const clipped = clean.length > 150 ? clean.slice(0, 149).trimEnd() + "…" : clean;
    parts.push(role + ": " + clipped);
  }
  if (!parts.length) return "";
  let joined = parts.join("\n");
  if (joined.length <= maxLen) return joined;
  // Сохраняем самую свежую часть + начало, если есть предыдущее резюме
  if (prev && joined.length > maxLen) {
    const keepTail = Math.max(300, maxLen - Math.min(350, prev.length) - 10);
    return prev.slice(0, Math.min(350, prev.length)).trimEnd() + "\n…\n" + joined.slice(-keepTail).trimStart();
  }
  return "…\n" + joined.slice(-(maxLen - 2)).trimStart();
}

/* ---------- Настройки памяти ---------- */

export async function getMemorySettings(env, userId) {
  try {
    const row = await env.DB.prepare(
      "SELECT auto_remember, cross_chat, updated_at FROM user_memory_settings WHERE user_id = ?"
    ).bind(userId).first();
    if (!row) return { auto_remember: true, cross_chat: true, updated_at: 0 };
    return {
      auto_remember: Number(row.auto_remember) !== 0,
      cross_chat: Number(row.cross_chat) !== 0,
      updated_at: Number(row.updated_at) || 0
    };
  } catch (e) {
    logErr("memory.getSettings", e);
    return { auto_remember: true, cross_chat: true, updated_at: 0 };
  }
}

export async function saveMemorySettings(env, userId, patch) {
  const cur = await getMemorySettings(env, userId);
  const next = {
    auto_remember: typeof patch.auto_remember === "boolean" ? patch.auto_remember : cur.auto_remember,
    cross_chat: typeof patch.cross_chat === "boolean" ? patch.cross_chat : cur.cross_chat,
    updated_at: Date.now()
  };
  await env.DB.prepare(`
    INSERT INTO user_memory_settings (user_id, auto_remember, cross_chat, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      auto_remember = excluded.auto_remember,
      cross_chat = excluded.cross_chat,
      updated_at = excluded.updated_at
  `).bind(userId, next.auto_remember ? 1 : 0, next.cross_chat ? 1 : 0, next.updated_at).run();
  return next;
}

/* ---------- CRUD для долгосрочных фактов (D1, AES-GCM) ---------- */

export async function listMemories(env, userId) {
  const res = await env.DB.prepare(
    "SELECT id, category, payload, iv, source_chat_id, created_at, updated_at FROM user_memories WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?"
  ).bind(userId, MAX_FACTS_PER_USER + 20).all();

  const rows = res.results || [];
  const items = await Promise.all(rows.map(async r => {
    try {
      const content = normFactText(await decryptKey(r.payload, r.iv, env.ENCRYPTION_SECRET));
      if (!content) return null;
      return {
        id: r.id,
        category: normCategory(r.category),
        content,
        source_chat_id: r.source_chat_id || "",
        created_at: Number(r.created_at) || 0,
        updated_at: Number(r.updated_at) || 0
      };
    } catch (e) {
      logErr("memory.decrypt", e);
      return null;
    }
  }));
  return items.filter(Boolean);
}

export async function addMemory(env, userId, { category, content, source_chat_id = "" }) {
  const text = normFactText(content);
  if (!text) return null;
  const cat = normCategory(category);
  const existing = await listMemories(env, userId);
  const dup = existing.find(x => isDuplicateFact(x.content, text));
  const now = Date.now();
  const enc = await encryptKey(text, env.ENCRYPTION_SECRET);

  if (dup) {
    await env.DB.prepare(
      "UPDATE user_memories SET category = ?, payload = ?, iv = ?, updated_at = ? WHERE id = ? AND user_id = ?"
    ).bind(cat, enc.encrypted_key, enc.iv, now, dup.id, userId).run();
    return { id: dup.id, category: cat, content: text, source_chat_id: dup.source_chat_id || source_chat_id, created_at: dup.created_at, updated_at: now, updated: true };
  }

  const id = crypto.randomUUID();
  const ops = [
    env.DB.prepare(
      "INSERT INTO user_memories (id, user_id, category, payload, iv, source_chat_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, userId, cat, enc.encrypted_key, enc.iv, String(source_chat_id || "").slice(0, 80), now, now),
    env.DB.prepare(
      "DELETE FROM user_memories WHERE user_id = ? AND id NOT IN (SELECT id FROM user_memories WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?)"
    ).bind(userId, userId, MAX_FACTS_PER_USER)
  ];
  await env.DB.batch(ops);
  return { id, category: cat, content: text, source_chat_id: String(source_chat_id || "").slice(0, 80), created_at: now, updated_at: now, updated: false };
}

export async function upsertMemories(env, userId, candidates, sourceChatId = "") {
  const list = (Array.isArray(candidates) ? candidates : [])
    .map(c => ({ category: normCategory(c && c.category), content: normFactText(c && c.content) }))
    .filter(c => c.content);
  if (!list.length) return [];

  const existing = await listMemories(env, userId);
  const now = Date.now();
  const saved = [];
  const ops = [];

  for (const cand of list.slice(0, 6)) {
    const dup = existing.find(x => isDuplicateFact(x.content, cand.content));
    const enc = await encryptKey(cand.content, env.ENCRYPTION_SECRET);
    if (dup) {
      // Обновляем дату/текст только если новый вариант информативнее или отличается
      if (dup.content !== cand.content || dup.category !== cand.category) {
        ops.push(
          env.DB.prepare(
            "UPDATE user_memories SET category = ?, payload = ?, iv = ?, updated_at = ? WHERE id = ? AND user_id = ?"
          ).bind(cand.category, enc.encrypted_key, enc.iv, now, dup.id, userId)
        );
        dup.category = cand.category;
        dup.content = cand.content;
        dup.updated_at = now;
        saved.push({ ...dup, updated: true });
      }
      continue;
    }
    const id = crypto.randomUUID();
    const rec = { id, category: cand.category, content: cand.content, source_chat_id: String(sourceChatId || "").slice(0, 80), created_at: now, updated_at: now };
    existing.unshift(rec);
    ops.push(
      env.DB.prepare(
        "INSERT INTO user_memories (id, user_id, category, payload, iv, source_chat_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(id, userId, rec.category, enc.encrypted_key, enc.iv, rec.source_chat_id, now, now)
    );
    saved.push({ ...rec, updated: false });
  }

  if (!ops.length) return [];
  ops.push(
    env.DB.prepare(
      "DELETE FROM user_memories WHERE user_id = ? AND id NOT IN (SELECT id FROM user_memories WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?)"
    ).bind(userId, userId, MAX_FACTS_PER_USER)
  );
  await env.DB.batch(ops);
  return saved;
}

export async function updateMemory(env, userId, id, { category, content }) {
  const text = normFactText(content);
  if (!text) return null;
  const cat = normCategory(category);
  const now = Date.now();
  const enc = await encryptKey(text, env.ENCRYPTION_SECRET);
  const r = await env.DB.prepare(
    "UPDATE user_memories SET category = ?, payload = ?, iv = ?, updated_at = ? WHERE id = ? AND user_id = ?"
  ).bind(cat, enc.encrypted_key, enc.iv, now, id, userId).run();
  if (!r.meta || !r.meta.changes) return null;
  return { id, category: cat, content: text, updated_at: now };
}

export async function deleteMemory(env, userId, id) {
  const r = await env.DB.prepare("DELETE FROM user_memories WHERE id = ? AND user_id = ?").bind(id, userId).run();
  return !!(r.meta && r.meta.changes);
}

export async function clearMemories(env, userId, includeSummaries = false) {
  const ops = [env.DB.prepare("DELETE FROM user_memories WHERE user_id = ?").bind(userId)];
  if (includeSummaries) {
    ops.push(env.DB.prepare("DELETE FROM chat_summaries WHERE user_id = ?").bind(userId));
  }
  await env.DB.batch(ops);
}

function guessFactCategory(text) {
  const s = String(text || "").toLowerCase();
  if (/(?:имя|зовут|жив[её]т|прожива|работает|професс|возраст|город|стран)/.test(s)) return "profile";
  if (/(?:отвеча|стиль|кратк|подробн|на «?ты|на «?вы|язык ответов|формат)/.test(s)) return "style";
  if (/(?:проект|задач|цель|планиру|разрабатыва)/.test(s)) return "task";
  if (/(?:любит|предпочит|нравитс|обожа|ненавид|не любит)/.test(s)) return "preference";
  return "detail";
}

export async function replaceMemories(env, userId, rawLines) {
  const existing = await listMemories(env, userId);
  const cleaned = [];
  for (const line of (Array.isArray(rawLines) ? rawLines : [])) {
    const content = normFactText(line);
    if (!content) continue;
    if (cleaned.some(x => isDuplicateFact(x.content, content))) continue;
    const prev = existing.find(x => isDuplicateFact(x.content, content));
    cleaned.push({
      id: prev ? prev.id : crypto.randomUUID(),
      category: prev ? prev.category : guessFactCategory(content),
      content,
      source_chat_id: prev ? (prev.source_chat_id || "") : "",
      created_at: prev ? prev.created_at : 0
    });
    if (cleaned.length >= MAX_FACTS_PER_USER) break;
  }

  const now = Date.now();
  const ops = [env.DB.prepare("DELETE FROM user_memories WHERE user_id = ?").bind(userId)];
  const out = [];
  for (let i = 0; i < cleaned.length; i++) {
    const item = cleaned[i];
    const ts = now - i; // сохраняем порядок строк пользователя при SELECT ... ORDER BY updated_at DESC
    const created = item.created_at || ts;
    const enc = await encryptKey(item.content, env.ENCRYPTION_SECRET);
    ops.push(
      env.DB.prepare(
        "INSERT INTO user_memories (id, user_id, category, payload, iv, source_chat_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(item.id, userId, item.category, enc.encrypted_key, enc.iv, item.source_chat_id, created, ts)
    );
    out.push({ id: item.id, category: item.category, content: item.content, source_chat_id: item.source_chat_id, created_at: created, updated_at: ts });
  }
  await env.DB.batch(ops);
  return out;
}

/* ---------- Резюме диалогов (chat_summaries, AES-GCM) ---------- */

export async function getChatSummary(env, userId, chatId) {
  if (!chatId) return null;
  try {
    const row = await env.DB.prepare(
      "SELECT payload, iv, covered_count, updated_at FROM chat_summaries WHERE user_id = ? AND chat_id = ?"
    ).bind(userId, chatId).first();
    if (!row || !row.payload || !row.iv) return null;
    const summary = String(await decryptKey(row.payload, row.iv, env.ENCRYPTION_SECRET) || "").trim();
    if (!summary) return null;
    return {
      summary,
      covered_count: Math.max(0, Number(row.covered_count) || 0),
      updated_at: Number(row.updated_at) || 0
    };
  } catch (e) {
    logErr("memory.getSummary", e);
    return null;
  }
}

export async function saveChatSummary(env, userId, chatId, { summary, covered_count }) {
  const text = String(summary || "").trim().slice(0, MAX_SUMMARY_LEN);
  if (!chatId || !text) return null;
  const covered = Math.max(0, Math.round(Number(covered_count) || 0));
  const now = Date.now();
  const enc = await encryptKey(text, env.ENCRYPTION_SECRET);
  await env.DB.prepare(`
    INSERT INTO chat_summaries (user_id, chat_id, payload, iv, covered_count, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, chat_id) DO UPDATE SET
      payload = excluded.payload,
      iv = excluded.iv,
      covered_count = excluded.covered_count,
      updated_at = excluded.updated_at
  `).bind(userId, String(chatId).slice(0, 80), enc.encrypted_key, enc.iv, covered, now).run();
  return { summary: text, covered_count: covered, updated_at: now };
}

export async function deleteChatSummary(env, userId, chatId) {
  try {
    await env.DB.prepare("DELETE FROM chat_summaries WHERE user_id = ? AND chat_id = ?").bind(userId, chatId).run();
  } catch {}
}

/* ---------- Подтягивание релевантного контекста из прошлых диалогов ---------- */

export async function searchPastChats(env, userId, query, excludeChatId = "", limit = 3) {
  const qTokens = tokenize(query);
  if (!qTokens.size) return { text: "", chats: [] };

  try {
    const [chatRes, sumRes] = await Promise.all([
      env.DB.prepare(
        "SELECT chat_id, payload, iv, updated_at FROM user_chats WHERE telegram_user_id = ? AND deleted = 0 AND chat_id != ? ORDER BY updated_at DESC LIMIT 35"
      ).bind(userId, String(excludeChatId || "")).all(),
      env.DB.prepare(
        "SELECT chat_id, payload, iv, updated_at FROM chat_summaries WHERE user_id = ? AND chat_id != ? ORDER BY updated_at DESC LIMIT 35"
      ).bind(userId, String(excludeChatId || "")).all()
    ]);

    const sumMap = new Map();
    for (const r of (sumRes.results || [])) {
      try {
        const s = String(await decryptKey(r.payload, r.iv, env.ENCRYPTION_SECRET) || "").trim();
        if (s) sumMap.set(r.chat_id, s);
      } catch {}
    }

    const candidates = [];
    for (const r of (chatRes.results || [])) {
      try {
        const obj = JSON.parse(await decryptKey(r.payload, r.iv, env.ENCRYPTION_SECRET));
        if (!obj || typeof obj !== "object") continue;
        const title = String(obj.title || "Диалог");
        const msgs = Array.isArray(obj.messages) ? obj.messages : [];
        const sumTxt = sumMap.get(r.chat_id) || "";

        const titleToks = tokenize(title);
        const sumToks = tokenize(sumTxt);
        let score = 0;
        for (const t of qTokens) {
          if (titleToks.has(t)) score += 5;
          if (sumToks.has(t)) score += 3;
        }

        const matchedMsgs = [];
        for (const m of msgs) {
          if (!m || !m.content) continue;
          const mt = tokenize(m.content);
          let hit = 0;
          for (const t of qTokens) if (mt.has(t)) hit++;
          if (hit > 0) {
            score += hit * 1.5;
            matchedMsgs.push({ hit, role: m.role === "assistant" ? "Ассистент" : "Пользователь", text: String(m.content).replace(/\s+/g, " ").trim() });
          }
        }

        if (score >= 2.5) {
          matchedMsgs.sort((a, b) => b.hit - a.hit);
          const snippetParts = [];
          if (sumTxt) snippetParts.push("Резюме: " + sumTxt.slice(0, 320));
          for (const mm of matchedMsgs.slice(0, 2)) {
            snippetParts.push(mm.role + ": " + (mm.text.length > 220 ? mm.text.slice(0, 219).trimEnd() + "…" : mm.text));
          }
          if (snippetParts.length) {
            candidates.push({
              id: r.chat_id,
              title,
              updated_at: Number(r.updated_at) || Number(obj.updated) || 0,
              score,
              snippet: snippetParts.join(" | ")
            });
          }
        }
      } catch {}
    }

    candidates.sort((a, b) => b.score - a.score || b.updated_at - a.updated_at);
    const chosen = candidates.slice(0, limit);
    if (!chosen.length) return { text: "", chats: [] };

    const lines = [];
    let used = 0;
    const usedMeta = [];
    for (const c of chosen) {
      const dateStr = c.updated_at ? new Date(c.updated_at).toLocaleDateString("ru-RU") : "";
      const block = "«" + c.title + "»" + (dateStr ? " (" + dateStr + ")" : "") + ": " + c.snippet;
      if (used + block.length + 2 > PAST_CONTEXT_MAX_CHARS) {
        if (!lines.length) lines.push(block.slice(0, PAST_CONTEXT_MAX_CHARS - 2) + "…");
        break;
      }
      lines.push(block);
      used += block.length + 2;
      usedMeta.push({ id: c.id, title: c.title });
    }
    const text = "[Релевантный контекст из прошлых диалогов пользователя:]\n" + lines.join("\n\n");
    return { text, chats: usedMeta };
  } catch (e) {
    logErr("memory.searchPastChats", e);
    return { text: "", chats: [] };
  }
}

/* ---------- Вспомогательный вызов быстрой системной LLM (СТРОГО для подписки / админа, не BYOK) ---------- */

function isSlowSumModel(id) {
  return /(?:deepseek-r1|\bqwq\b|thinking|reasoner|(^|\/)(?:o1|o3|o4)(?:$|-|:)|-r1(?:$|-|:))/i.test(String(id || ""));
}

function normalizeModelIdOnly(spec) {
  const s = String(spec || "").trim();
  const idx = s.indexOf("|");
  return (idx >= 0 ? s.slice(idx + 1) : s).trim().toLowerCase();
}

function inferFastProvider(modelId, byId) {
  const cat = byId.get(modelId);
  if (cat && cat.provider) return { provider: cat.provider, max_price: null, is_free: !!cat.is_free };
  if (modelId.includes("/")) return { provider: "openrouter", max_price: null, is_free: modelId === "openrouter/free" || /:free$/i.test(modelId) };
  if (/^gemini/i.test(modelId)) return { provider: "gemini", max_price: null, is_free: false };
  if (/^(llama|mixtral|gemma)/i.test(modelId)) return { provider: "groq", max_price: null, is_free: false };
  return { provider: "openrouter", max_price: null, is_free: false };
}

async function invokeFastCandidate(env, cand, sysMsg, userMsg, maxTokens, timeoutMs) {
  const prov = cand.provider;
  const model = cand.model;
  const mp = cand.max_price != null && Number(cand.max_price) > 0 ? Number(cand.max_price) : null;

  if (prov === "openrouter") {
    const key = getProviderSecret(env, "openrouter");
    if (!key) return null;
    const headers = { "Content-Type": "application/json", Authorization: "Bearer " + key };
    if (env.APP_URL) { headers["HTTP-Referer"] = env.APP_URL; headers["X-Title"] = "AI Chat"; }
    const makeBody = (withReason) => {
      const b = {
        model,
        temperature: 0.1,
        max_tokens: maxTokens,
        messages: [{ role: "system", content: sysMsg }, { role: "user", content: userMsg }]
      };
      if (mp) b.provider = { max_price: { prompt: mp, completion: mp } };
      if (model === "openrouter/auto") b.cost_tier = "low";
      if (withReason) b.reasoning = { effort: "none", exclude: true };
      return b;
    };
    let r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST", headers, signal: AbortSignal.timeout(timeoutMs), body: JSON.stringify(makeBody(true))
    });
    if (r.status === 400 || r.status === 422) {
      r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", headers, signal: AbortSignal.timeout(timeoutMs), body: JSON.stringify(makeBody(false))
      });
    }
    if (!r.ok) return null;
    const j = await r.json();
    const text = String((j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "").trim();
    if (!text) return null;
    return { text, provider: prov, model: String((j && j.model) || model), usage: (j && j.usage) || null };
  }

  if (prov === "groq") {
    const key = getProviderSecret(env, "groq");
    if (!key) return null;
    const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: maxTokens,
        messages: [{ role: "system", content: sysMsg }, { role: "user", content: userMsg }]
      })
    });
    if (!r.ok) return null;
    const j = await r.json();
    const text = String((j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "").trim();
    if (!text) return null;
    return { text, provider: prov, model, usage: (j && j.usage) || null };
  }

  if (prov === "gemini") {
    const key = getProviderSecret(env, "gemini");
    if (!key) return null;
    const genCfg = { temperature: 0.1, maxOutputTokens: maxTokens };
    if (/gemini-2\.5|gemini-3/i.test(model)) genCfg.thinkingConfig = { thinkingBudget: 0 };
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sysMsg }] },
        contents: [{ role: "user", parts: [{ text: userMsg }] }],
        generationConfig: genCfg
      })
    });
    if (!r.ok) return null;
    const j = await r.json();
    const parts = (j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
    const text = parts.filter(p => p && p.text && !p.thought).map(p => p.text).join(" ").trim();
    if (!text) return null;
    return { text, provider: prov, model, usage: (j && j.usageMetadata) || null };
  }

  return null;
}

async function callFastSystemLlmDetailed(env, userId, managed, isAdmin, sysMsg, userMsg, maxTokens = 260, timeoutMs = 4500, opts = {}) {
  if (!isAdmin && !managed) return null;
  try {
    const [cfg, credits, models] = await Promise.all([
      getCoefficientsConfig(env),
      getUserCredits(env, userId, managed, isAdmin),
      listCatalogModels(env)
    ]);
    const tier = isAdmin ? "infinity" : normTierId(credits && credits.tier, "basic");
    const byId = new Map();
    for (const m of (models || [])) byId.set(m.id, m);

    const excludeLower = normalizeModelIdOnly(opts.excludeModel || "");
    const cands = [];
    const seen = new Set();
    const pushCand = (prov, mdl, mp = null) => {
      const p = String(prov || "").trim().toLowerCase();
      const m = String(mdl || "").trim();
      if (!p || !m || m === "auto") return;
      if (!hasProviderSecret(env, p)) return;
      if (isSlowSumModel(m)) return;
      const cat = byId.get(m) || null;
      if (cat && cat.status === "deprecated") return;
      if (isNativeDecisionApiModel(cat, m)) return;
      if (opts.purpose === "summarize" && excludeLower && m.toLowerCase() === excludeLower) return;
      const sig = p + "|" + m;
      if (seen.has(sig)) return;
      seen.add(sig);
      cands.push({ provider: p, model: m, max_price: mp });
    };

    if (opts.purpose === "summarize") {
      // 1. Предпочитаемые быстрые/бесплатные модели от клиента (не равные модели текущего ответа)
      const prefList = Array.isArray(opts.preferredModels) ? opts.preferredModels : [];
      for (const spec of prefList) {
        const s = String(spec || "").trim();
        if (!s) continue;
        const idx = s.indexOf("|");
        const pHint = idx >= 0 ? s.slice(0, idx).trim().toLowerCase() : "";
        const mId = (idx >= 0 ? s.slice(idx + 1) : s).trim();
        if (!mId) continue;
        const inf = inferFastProvider(mId, byId);
        const prov = (pHint && pHint !== "managed" && hasProviderSecret(env, pHint)) ? pHint : inf.provider;
        pushCand(prov, mId, inf.max_price);
      }

      // 2. Бесплатные и самые дешёвые быстрые системные модели
      pushCand("openrouter", "openrouter/free", null);
      const freeCat = (models || []).filter(m =>
        m && m.type === "text" && m.status !== "deprecated" && m.is_free &&
        !isSlowSumModel(m.id) && !isNativeDecisionApiModel(m, m.id) && hasProviderSecret(env, m.provider)
      ).slice(0, 2);
      for (const fm of freeCat) pushCand(fm.provider, fm.id, null);
      pushCand("groq", "llama-3.3-70b-versatile", null);
      pushCand("gemini", "gemini-2.5-flash-lite", null);
      pushCand("openrouter", "google/gemini-2.5-flash-lite", null);
      pushCand("openrouter", "openai/gpt-4.1-nano", null);
      pushCand("openrouter", "openai/gpt-4o-mini", null);
    }

    // 3. Слоты simple_chat / decisions
    const decPick = pickModelForSlot(env, cfg, models, "decisions", tier);
    if (opts.purpose !== "summarize" && decPick && !decPick.error && decPick.model) {
      pushCand(decPick.provider || inferFastProvider(decPick.model, byId).provider, decPick.model, decPick.max_price);
    }
    const simplePick = pickModelForSlot(env, cfg, models, "simple_chat", tier);
    if (simplePick && !simplePick.error && simplePick.model) {
      pushCand(simplePick.provider || inferFastProvider(simplePick.model, byId).provider, simplePick.model, simplePick.max_price);
    }
    if (opts.purpose === "summarize" && decPick && !decPick.error && decPick.model) {
      pushCand(decPick.provider || inferFastProvider(decPick.model, byId).provider, decPick.model, decPick.max_price);
    }

    const maxTries = opts.purpose === "summarize" ? 2 : 1;
    for (let i = 0; i < cands.length && i < maxTries; i++) {
      const res = await invokeFastCandidate(env, cands[i], sysMsg, userMsg, maxTokens, timeoutMs);
      if (res && res.text) return res;
    }
  } catch (e) {
    logErr("memory.fastLlm", e);
  }
  return null;
}

async function callFastSystemLlm(env, userId, managed, isAdmin, sysMsg, userMsg, maxTokens = 260, timeoutMs = 4500) {
  const res = await callFastSystemLlmDetailed(env, userId, managed, isAdmin, sysMsg, userMsg, maxTokens, timeoutMs, {});
  return res ? res.text : "";
}

/* Автоматическое извлечение устойчивых фактов из реплики пользователя (только для системных ключей) */
export async function extractFactsWithCloud(env, userId, managed, isAdmin, userText, assistantText = "") {
  const u = String(userText || "").trim();
  if (!u || u.length < 12) return [];
  const sysMsg =
    "Ты экстрактор долгосрочной памяти о пользователе. Извлеки ТОЛЬКО устойчивые личные факты (имя, город, профессия, предпочтения, стиль общения, текущие проекты/задачи, важные детали), которые пользователь сообщил о себе или попросил запомнить. " +
    "НЕ сохраняй одноразовые вопросы, приветствия, догадки и чувствительные секреты (пароли, ключи API, номера карт). " +
    "Ответь строго JSON-массивом вида [{\"category\":\"profile|preference|style|task|detail\",\"content\":\"краткий факт на русском\"}]. Если фактов нет — верни [].";
  const userMsg = "Сообщение пользователя:\n" + u.slice(0, 1200) + (assistantText ? ("\n\nКонтекст ответа:\n" + String(assistantText).slice(0, 400)) : "");
  const raw = await callFastSystemLlm(env, userId, managed, isAdmin, sysMsg, userMsg, 240, 4200);
  if (!raw) return [];
  const m = raw.match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[0]);
    if (!Array.isArray(arr)) return [];
    return arr
      .map(x => ({ category: normCategory(x && x.category), content: normFactText(x && x.content) }))
      .filter(x => x.content && x.content.length >= 5)
      .slice(0, 4);
  } catch {
    return [];
  }
}

/* Сжатие старой части диалога в краткое резюме (для системных ключей — дешёвая/альтернативная LLM с fallback на локальное сжатие) */
export async function summarizeWithCloud(env, userId, managed, isAdmin, messages, prevSummary = "", opts = {}) {
  const list = (Array.isArray(messages) ? messages : [])
    .filter(m => m && typeof m.content === "string" && m.content.trim())
    .map(m => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: sanitizeSnippetText(m.content, 900)
    }))
    .filter(m => m.content);
  const cleanPrev = sanitizeSnippetText(prevSummary || "", 800);
  if (!list.length) return { summary: cleanPrev, model: "local", provider: "local", engine: "local" };

  if (isAdmin || managed) {
    const sysMsg =
      "Сожми историю диалога в очень краткое, фактическое резюме на русском языке (до 900 символов). " +
      "Сохрани ключевые факты, цели пользователя, принятые решения, названия/ID документов и открытые вопросы. Без воды и вступлений.";
    const transcript = (cleanPrev ? ("Предыдущее резюме:\n" + cleanPrev.slice(0, 600) + "\n\nНовые сообщения:\n") : "") +
      list.map(m => (m.role === "assistant" ? "Ассистент: " : "Пользователь: ") + m.content).join("\n").slice(0, 4500);
    const llmRes = await callFastSystemLlmDetailed(env, userId, managed, isAdmin, sysMsg, transcript, 320, 6000, {
      purpose: "summarize",
      excludeModel: opts && opts.excludeModel ? String(opts.excludeModel) : "",
      preferredModels: opts && Array.isArray(opts.preferredModels) ? opts.preferredModels : []
    });
    if (llmRes && llmRes.text && llmRes.text.length >= 20) {
      return {
        summary: llmRes.text.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY_LEN),
        model: llmRes.model || "cloud",
        provider: llmRes.provider || "",
        engine: "cloud"
      };
    }
  }
  return {
    summary: summarizeLocal(list, cleanPrev, MAX_SUMMARY_LEN),
    model: "local",
    provider: "local",
    engine: "local"
  };
}

/* =====================================================================
   ЭКОНОМНАЯ ПАМЯТЬ ПРОЕКТОВ (D1-индекс без AI, delta-резюме, учёт расхода)
   ===================================================================== */

const TRIVIAL_MSG_RE = /^(?:привет|здравствуй(?:те)?|хай|ку|добр(?:ое|ый|ой)\s+(?:утро|день|вечер)|ок(?:ей)?|окей|ладно|понял(?:а)?|ясно|хорошо|супер|класс|отлично|спасибо(?:\s+большое)?|благодарю|пока|до\s+свидания|да|нет|ага|угу|\+|thanks|thank\s+you|ok|okay|hi|hello|hey|bye|sure|got\s+it)[!.,?\s👍🙏]*$/i;
const REVISION_MARKER_RE = /(?:передумал|изменил|изменили|теперь\s+вместо|вместо\s+|обновил|обновили|отменил|отменили|перешли\s+на|заменил|заменили|исправил|решили\s+иначе|уточнени|поправк|switched\s+to|changed\s+to|instead\s+of|updated\s+to|cancelled|canceled|replaced\s+with)/i;
const PROJ_SUMMARY_MAX_CHARS = 2600;

function tokenizeProjectQuery(text) {
  const s = String(text || "").toLowerCase();
  const out = new Set();
  const raw = s.replace(/[^а-яёa-z0-9._-]+/gi, " ").split(" ");
  for (const w of raw) {
    if (!w) continue;
    const clean = w.replace(/^[._-]+|[._-]+$/g, "");
    if (!clean) continue;
    if (/^\d{2,}$/.test(clean)) {
      out.add(clean);
      continue;
    }
    if (clean.length < 3 || STOP_WORDS.has(clean)) continue;
    if (/[._-]/.test(clean) && clean.length >= 4) {
      out.add(clean);
      clean.split(/[._-]+/).forEach(p => {
        if (p.length >= 3 && !STOP_WORDS.has(p)) {
          out.add(p.length >= 6 ? p.slice(0, 5) : p);
        }
      });
      continue;
    }
    out.add(clean.length >= 6 ? clean.slice(0, 5) : clean);
  }
  return out;
}

function isTrivialProjText(text) {
  const s = String(text || "").trim();
  if (!s) return true;
  if (s.length <= 3) return true;
  if (s.length <= 42 && TRIVIAL_MSG_RE.test(s)) return true;
  return false;
}

function fmtShortDateRu(ts) {
  const n = Number(ts) || 0;
  if (!n) return "";
  const d = new Date(n);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return dd + "." + mm;
}

/* Детерминированный компактный дайджест чата проекта (0 AI-вызовов, хранится в project_chat_digests) */
export function buildCompactChatDigest(chatObj) {
  if (!chatObj || typeof chatObj !== "object") return null;
  const title = sanitizeSnippetText(chatObj.title || "Диалог", 100);
  const summary = sanitizeSnippetText(chatObj.summary || "", 500);
  const msgs = Array.isArray(chatObj.messages) ? chatObj.messages : [];
  const freq = new Map();
  const addFreq = (str, w) => {
    for (const tok of tokenizeProjectQuery(str)) {
      freq.set(tok, (freq.get(tok) || 0) + w);
    }
  };
  addFreq(title, 3);
  if (summary) addFreq(summary, 2);

  const candidates = [];
  const baseTs = Number(chatObj.updated) || Date.now();
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m || typeof m !== "object") continue;
    const rawTxt = typeof m.content === "string" ? m.content : "";
    const clean = sanitizeSnippetText(rawTxt, 180);
    if (!clean || isTrivialProjText(clean)) continue;
    const role = m.role === "assistant" ? "a" : "u";
    const ts = Number(m.timestamp) || Math.max(0, baseTs - (msgs.length - 1 - i) * 60000);
    const rev = REVISION_MARKER_RE.test(clean);
    const sal = (role === "u" ? 2 : 1) + (rev ? 4 : 0) + (/\d/.test(clean) ? 1.5 : 0) + (clean.length > 40 ? 1 : 0) + (i / Math.max(1, msgs.length));
    addFreq(clean, role === "u" ? 1.4 : 0.7);
    candidates.push({ r: role, ts, x: clean, sal, idx: i });
  }

  candidates.sort((a, b) => b.sal - a.sal || b.idx - a.idx);
  const ex = candidates.slice(0, 10)
    .sort((a, b) => a.idx - b.idx)
    .map(c => ({ r: c.r, ts: c.ts, x: c.x }));

  const k = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(e => e[0]);

  return { t: title, s: summary, k, ex };
}

/* Поиск по истории чатов проекта в D1 БЕЗ обращения к AI (BM25-подобный IDF + свежесть + маркеры изменений) */
export async function searchProjectChatsD1(env, userId, projectId, query, excludeChatId = "", opts = {}) {
  const pid = String(projectId || "").trim();
  const qTokens = tokenizeProjectQuery(query);
  if (!pid || !qTokens.size) return { text: "", chats: [] };
  const maxChars = Math.max(300, Math.min(Number(opts.maxChars) || 1400, 4000));
  const limitChats = Math.max(1, Math.min(Number(opts.limit) || 4, 6));
  const coveredTokens = opts.coveredTokens instanceof Set ? opts.coveredTokens : null;

  try {
    const docs = [];
    const digRes = await env.DB.prepare(
      "SELECT chat_id, payload, iv, updated_at FROM project_chat_digests WHERE user_id = ? AND project_id = ? AND chat_id != ? ORDER BY updated_at DESC LIMIT 60"
    ).bind(userId, pid, String(excludeChatId || "")).all();

    const digRows = (digRes && digRes.results) || [];
    if (digRows.length > 0) {
      for (const r of digRows) {
        try {
          const d = JSON.parse(await decryptKey(r.payload, r.iv, env.ENCRYPTION_SECRET));
          if (!d || typeof d !== "object") continue;
          const kwSet = new Set(Array.isArray(d.k) ? d.k : []);
          const titleToks = tokenizeProjectQuery(d.t || "");
          const sumToks = tokenizeProjectQuery(d.s || "");
          const allToks = new Set([...kwSet, ...titleToks, ...sumToks]);
          docs.push({
            id: r.chat_id,
            title: String(d.t || "Чат"),
            summary: String(d.s || ""),
            excerpts: Array.isArray(d.ex) ? d.ex : [],
            updated_at: Number(r.updated_at) || 0,
            titleToks,
            sumToks,
            allToks
          });
        } catch {}
      }
    } else {
      // Fallback для чатов, синхронизированных до появления project_chat_digests
      const chRes = await env.DB.prepare(
        "SELECT chat_id, payload, iv, updated_at FROM user_chats WHERE telegram_user_id = ? AND deleted = 0 AND (project_id = ? OR project_id = '') AND chat_id != ? ORDER BY updated_at DESC LIMIT 35"
      ).bind(userId, pid, String(excludeChatId || "")).all();
      for (const r of ((chRes && chRes.results) || [])) {
        try {
          const obj = JSON.parse(await decryptKey(r.payload, r.iv, env.ENCRYPTION_SECRET));
          if (!obj || String(obj.projectId || "") !== pid) continue;
          const d = buildCompactChatDigest(obj);
          if (!d) continue;
          const kwSet = new Set(d.k || []);
          const titleToks = tokenizeProjectQuery(d.t || "");
          const sumToks = tokenizeProjectQuery(d.s || "");
          docs.push({
            id: r.chat_id,
            title: d.t,
            summary: d.s,
            excerpts: d.ex,
            updated_at: Number(r.updated_at) || Number(obj.updated) || 0,
            titleToks,
            sumToks,
            allToks: new Set([...kwSet, ...titleToks, ...sumToks])
          });
        } catch {}
      }
    }

    if (!docs.length) return { text: "", chats: [] };

    // IDF по всем чатам проекта (редкие/точные термины получают больший вес)
    const N = docs.length;
    const idf = new Map();
    for (const tok of qTokens) {
      let df = 0;
      for (const d of docs) if (d.allToks.has(tok)) df++;
      if (df > 0) idf.set(tok, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
    }
    if (!idf.size) return { text: "", chats: [] };

    const now = Date.now();
    const ranked = [];
    for (const d of docs) {
      let chatScore = 0;
      for (const tok of qTokens) {
        const w = idf.get(tok);
        if (!w) continue;
        if (d.titleToks.has(tok)) chatScore += 3.0 * w;
        if (d.sumToks.has(tok)) chatScore += 2.0 * w;
        if (d.allToks.has(tok)) chatScore += 1.2 * w;
      }
      const matchedEx = [];
      for (const ex of d.excerpts) {
        if (!ex || !ex.x) continue;
        const eToks = tokenizeProjectQuery(ex.x);
        if (!eToks.size) continue;
        let hitW = 0, hits = 0;
        for (const tok of qTokens) {
          const w = idf.get(tok);
          if (w && eToks.has(tok)) { hitW += w; hits++; }
        }
        if (hits === 0) continue;
        // Дедупликация с тем, что уже есть в резюме проекта
        if (coveredTokens && coveredTokens.size >= 3) {
          let ov = 0;
          for (const t of eToks) if (coveredTokens.has(t)) ov++;
          if (ov / Math.max(1, eToks.size) >= 0.72) continue;
        }
        const exTs = Number(ex.ts) || d.updated_at;
        const ageDays = Math.max(0, (now - exTs) / 86400000);
        const recBoost = 1 + 0.35 * Math.exp(-ageDays / 30);
        const isRev = REVISION_MARKER_RE.test(ex.x);
        matchedEx.push({
          role: ex.r === "a" ? "ИИ" : "Пользователь",
          ts: exTs,
          text: ex.x,
          isRev,
          score: hitW * recBoost * (isRev ? 1.35 : 1)
        });
      }
      if (chatScore <= 0 && !matchedEx.length) continue;
      const docAgeDays = Math.max(0, (now - d.updated_at) / 86400000);
      const docRecBoost = 1 + 0.25 * Math.exp(-docAgeDays / 30);
      const topExSum = matchedEx.sort((a, b) => b.score - a.score || b.ts - a.ts).slice(0, 2).reduce((s, e) => s + e.score, 0);
      ranked.push({
        id: d.id,
        title: d.title,
        updated_at: d.updated_at,
        score: (chatScore + topExSum * 1.4) * docRecBoost,
        excerpts: matchedEx.slice(0, 2),
        summary: d.summary
      });
    }

    if (!ranked.length) return { text: "", chats: [] };
    ranked.sort((a, b) => b.score - a.score || b.updated_at - a.updated_at);

    const lines = [];
    const usedChats = [];
    let used = 0;
    const header = "[Релевантные выдержки из истории чатов проекта:]\n";
    used += header.length;

    for (const c of ranked.slice(0, limitChats)) {
      const parts = [];
      const dateStr = fmtShortDateRu(c.updated_at);
      if (c.excerpts.length) {
        c.excerpts.forEach(ex => {
          const tag = (fmtShortDateRu(ex.ts) ? ("[" + fmtShortDateRu(ex.ts) + (ex.isRev ? ", актуально" : "") + "] ") : (ex.isRev ? "[актуально] " : ""));
          parts.push(tag + ex.role + ": " + ex.text);
        });
      } else if (c.summary) {
        parts.push(c.summary.slice(0, 220));
      }
      if (!parts.length) continue;
      const entry = "«" + c.title + "»" + (dateStr ? " (" + dateStr + ")" : "") + ": " + parts.join(" | ");
      if (used + entry.length + 2 > maxChars) {
        const rem = maxChars - used - 2;
        if (!lines.length && rem > 60) {
          lines.push(entry.slice(0, rem - 1).trimEnd() + "…");
          usedChats.push({ id: c.id, title: c.title });
        }
        break;
      }
      lines.push(entry);
      used += entry.length + 2;
      usedChats.push({ id: c.id, title: c.title });
    }

    if (!lines.length) return { text: "", chats: [] };
    return { text: header + lines.join("\n"), chats: usedChats };
  } catch (e) {
    logErr("memory.searchProjectChatsD1", e);
    return { text: "", chats: [] };
  }
}

/* Оценка стоимости операции памяти по каталогу цен (fallback — wallet cost_per_1m_usd) */
export async function estimateMemoryOpCostUsd(env, modelId, promptTokens, completionTokens) {
  const pin = Math.max(0, Number(promptTokens) || 0);
  const pout = Math.max(0, Number(completionTokens) || 0);
  if (!pin && !pout) return 0;
  try {
    const models = await listCatalogModels(env);
    const key = normalizeModelIdOnly(modelId);
    const found = (models || []).find(m => m && String(m.id || "").toLowerCase() === key);
    if (found) {
      if (found.is_free) return 0;
      const pIn = Math.max(0, Number(found.price_input) || 0);
      const pOut = Math.max(0, Number(found.price_output) || 0);
      if (pIn > 0 || pOut > 0) {
        return Number(((pin * pIn + pout * pOut) / 1e6).toFixed(8));
      }
    }
    const pw = await getProviderWallet(env);
    const rate = Math.max(0, Number(pw && pw.cost_per_1m_usd) || 0);
    return Number((((pin + pout) * rate) / 1e6).toFixed(8));
  } catch {
    return 0;
  }
}

/* Отдельный учёт расходов на память проектов (НЕ смешивается с обычными AI-запросами в usage_logs) */
export async function logProjectMemoryUsage(env, rec) {
  if (!env || !env.DB || !rec) return;
  try {
    await env.DB.prepare(
      "INSERT INTO project_memory_usage (id, user_id, project_id, operation, engine, provider, model, prompt_tokens, completion_tokens, cost_usd, cached, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      crypto.randomUUID(),
      String(rec.userId || ""),
      String(rec.projectId || "").slice(0, 80),
      String(rec.operation || "project_summary_delta").slice(0, 60),
      String(rec.engine || "local").slice(0, 20),
      String(rec.provider || "").slice(0, 40),
      String(rec.model || "").slice(0, 120),
      Math.max(0, Math.round(Number(rec.promptTokens) || 0)),
      Math.max(0, Math.round(Number(rec.completionTokens) || 0)),
      Math.max(0, Number(rec.costUsd) || 0),
      rec.cached ? 1 : 0,
      Date.now()
    ).run();
  } catch (e) {
    logErr("memory.logProjectMemoryUsage", e);
  }
}

/* Локальное инкрементальное объединение дельты с существующим резюме проекта (0 AI-вызовов) */
export function mergeProjectSummaryLocal(prevSummary, deltaItems, maxLen = 2200) {
  const existing = String(prevSummary || "")
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  const out = existing.slice();
  const seen = existing.map(l => l.toLowerCase());

  const list = Array.isArray(deltaItems) ? deltaItems : [];
  for (const item of list) {
    const raw = typeof item === "string" ? item : (item && item.content) || "";
    const clean = sanitizeSnippetText(raw, 200);
    if (!clean || isTrivialProjText(clean)) continue;
    const line = clean.startsWith("-") ? clean : ("- " + clean);
    const low = line.toLowerCase();
    if (seen.some(s => s === low || isDuplicateFact(s, low))) continue;
    out.push(line);
    seen.push(low);
  }
  if (!out.length) return "";
  let joined = out.join("\n");
  while (joined.length > maxLen && out.length > 2) {
    const dropIdx = out.findIndex(l => !l.startsWith("#"));
    if (dropIdx >= 0) out.splice(dropIdx, 1);
    else out.shift();
    joined = out.join("\n");
  }
  return joined.length > maxLen ? joined.slice(0, maxLen - 1).trimEnd() + "…" : joined;
}

/* Инкрементальное обновление резюме проекта через дешёвую LLM (только дельта новых сведений + учёт в project_memory_usage) */
export async function summarizeProjectDeltaWithCloud(env, userId, managed, isAdmin, opts = {}) {
  const projectId = String(opts.projectId || "").slice(0, 80);
  const projectName = String(opts.projectName || "Проект").slice(0, 80);
  const cleanPrev = String(opts.prevSummary || "").trim().slice(0, PROJ_SUMMARY_MAX_CHARS);
  const list = (Array.isArray(opts.deltaMessages) ? opts.deltaMessages : [])
    .filter(m => m && typeof m.content === "string" && m.content.trim())
    .map(m => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: sanitizeSnippetText(m.content, 500)
    }))
    .filter(m => m.content && !isTrivialProjText(m.content));

  if (!list.length) {
    return { summary: cleanPrev, unchanged: true, model: "local", provider: "local", engine: "local", usage: { prompt_tokens: 0, completion_tokens: 0, cost_usd: 0 } };
  }

  if (isAdmin || managed) {
    const sysMsg =
      "Ты обновляешь компактное резюме проекта «" + projectName + "» на русском языке (максимум 1800 символов). " +
      "Сохрани неизменившиеся важные пункты из текущего резюме. " +
      "Обнови/замени устаревшие или противоречащие решения новыми. " +
      "Добавь ТОЛЬКО устойчивые факты, решения, требования, имена файлов и открытые задачи. " +
      "Игнорируй приветствия, воду, повторы и временные детали. " +
      "Используй краткие разделы: ## Цель, ## Решения и факты, ## Задачи. " +
      "Если в новых сообщениях нет значимых изменений для резюме — ответь строго одним словом: NO_CHANGES";

    const deltaText = list.map(m => (m.role === "assistant" ? "Ассистент: " : "Пользователь: ") + m.content).join("\n").slice(0, 3600);
    const userMsg = (cleanPrev ? ("ТЕКУЩЕЕ РЕЗЮМЕ:\n" + cleanPrev + "\n\n") : "") + "НОВЫЕ СООБЩЕНИЯ (ДЕЛЬТА):\n" + deltaText;

    const llmRes = await callFastSystemLlmDetailed(env, userId, managed, isAdmin, sysMsg, userMsg, 420, 6500, {
      purpose: "summarize",
      excludeModel: opts.excludeModel ? String(opts.excludeModel) : "",
      preferredModels: Array.isArray(opts.preferredModels) ? opts.preferredModels : []
    });

    if (llmRes && llmRes.text) {
      const u = llmRes.usage || {};
      const pin = Math.max(0, Math.round(Number(u.prompt_tokens != null ? u.prompt_tokens : u.promptTokenCount) || estimateTextTokens(sysMsg + "\n" + userMsg)));
      const pout = Math.max(0, Math.round(Number(u.completion_tokens != null ? u.completion_tokens : u.candidatesTokenCount) || estimateTextTokens(llmRes.text)));
      const costUsd = await estimateMemoryOpCostUsd(env, llmRes.model || "", pin, pout);
      await logProjectMemoryUsage(env, {
        userId,
        projectId,
        operation: "project_summary_delta",
        engine: "cloud",
        provider: llmRes.provider || "",
        model: llmRes.model || "cloud",
        promptTokens: pin,
        completionTokens: pout,
        costUsd
      });
      const rawOut = llmRes.text.trim();
      if (/^NO_CHANGES[.!]?$/i.test(rawOut)) {
        return {
          summary: cleanPrev,
          unchanged: true,
          model: llmRes.model || "cloud",
          provider: llmRes.provider || "",
          engine: "cloud",
          usage: { prompt_tokens: pin, completion_tokens: pout, cost_usd: costUsd }
        };
      }
      if (rawOut.length >= 16) {
        return {
          summary: rawOut.slice(0, PROJ_SUMMARY_MAX_CHARS),
          unchanged: false,
          model: llmRes.model || "cloud",
          provider: llmRes.provider || "",
          engine: "cloud",
          usage: { prompt_tokens: pin, completion_tokens: pout, cost_usd: costUsd }
        };
      }
    }
  }

  const localMerged = mergeProjectSummaryLocal(cleanPrev, list, 2200);
  await logProjectMemoryUsage(env, {
    userId,
    projectId,
    operation: "project_summary_local",
    engine: "local",
    provider: "local",
    model: "local",
    promptTokens: 0,
    completionTokens: 0,
    costUsd: 0
  });
  return {
    summary: localMerged,
    unchanged: localMerged === cleanPrev,
    model: "local",
    provider: "local",
    engine: "local",
    usage: { prompt_tokens: 0, completion_tokens: 0, cost_usd: 0 }
  };
}
