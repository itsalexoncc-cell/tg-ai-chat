import {
  BATCH_DEFAULT,
  CAPTION_MAX,
  CHUNK,
  MAX_MEDIA,
  MSG_PER_SEC,
  TEXT_MAX
} from "../config/constants.js";
import { response, sleep } from "../core/http.js";
import { composeHtml } from "../core/html.js";
import { sendToChat } from "./telegram.js";

export function parseContent(body) {
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : "";
  const text = typeof body.text === "string" ? body.text.trim() : "";
  let media = Array.isArray(body.media) ? body.media : [];
  if (media.length > MAX_MEDIA) return { error: "Не больше " + MAX_MEDIA + " вложений" };
  media = media.map(m => ({
    id: String((m && m.id) || ""),
    type: m && m.type === "video" ? "video" : "photo"
  }));
  if (media.some(m => !/^[\w-]{10,250}$/.test(m.id))) return { error: "Некорректное вложение" };
  if (!title && !text && !media.length) return { error: "Сообщение пустое" };
  const html = composeHtml(title, text);
  if (html.length > TEXT_MAX) return { error: "Текст слишком длинный (максимум около " + TEXT_MAX + " символов)" };
  return { title, text, media, html };
}

export function pub(b) {
  let mc = 0;
  try { mc = JSON.parse(b.media || "[]").length; } catch {}
  return {
    id: b.id,
    title: b.title,
    preview: String(b.text || "").slice(0, 120),
    media: mc,
    status: b.status,
    total: b.total,
    sent: b.sent,
    failed: b.failed,
    blocked: b.blocked,
    last_error: b.last_error,
    created_at: b.created_at,
    finished_at: b.finished_at
  };
}

export async function getBroadcast(env, id) {
  const b = await env.DB.prepare(
    "SELECT id, title, text, media, status, total, sent, failed, blocked, last_error, created_at, finished_at FROM broadcasts WHERE id = ?"
  ).bind(id).first();
  return b ? pub(b) : null;
}

/* Один шаг рассылки. Блокировка (lock_until) не даёт двум вызовам обрабатывать одну рассылку одновременно. */
export async function runBatch(env, id) {
  const limit = Math.max(5, Math.min(500, parseInt(env.BATCH_SIZE) || BATCH_DEFAULT));
  const now = Date.now();

  const claim = await env.DB.prepare(
    "UPDATE broadcasts SET lock_until = ? WHERE id = ? AND status = 'sending' AND lock_until < ?"
  ).bind(now + 60000, id, now).run();

  if (!claim.meta || !claim.meta.changes) {
    const st = await getBroadcast(env, id);
    if (!st) return null;
    if (st.status === "sending") {
      const row = await env.DB.prepare("SELECT lock_until FROM broadcasts WHERE id = ?").bind(id).first();
      const wait = row ? Math.max(0, Math.ceil((row.lock_until - Date.now()) / 1000)) : 0;
      return Object.assign(st, { busy: true, retry_after: Math.min(wait, 60) });
    }
    return st;
  }

  const b = await env.DB.prepare("SELECT * FROM broadcasts WHERE id = ?").bind(id).first();
  const { results: rows } = await env.DB.prepare(
    "SELECT user_id FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'pending' LIMIT ?"
  ).bind(id, limit).all();

  const html = composeHtml(b.title, b.text);
  const media = JSON.parse(b.media || "[]");
  const perUser = (media.length > 1 ? media.length : 1) +
    (media.length && html && html.length > CAPTION_MAX ? 1 : 0);

  let sent = 0, failed = 0, blocked = 0, retryAfter = 0, lastError = null;
  const stmts = [];
  const mark = (uid, status) => stmts.push(
    env.DB.prepare("UPDATE broadcast_recipients SET status = ? WHERE broadcast_id = ? AND user_id = ?").bind(status, id, uid)
  );

  for (let i = 0; i < rows.length && !retryAfter; i += CHUNK) {
    const t0 = Date.now();
    const chunk = rows.slice(i, i + CHUNK);
    const res = await Promise.all(chunk.map(r => sendToChat(env, r.user_id, html, media)));

    res.forEach((r, k) => {
      const uid = chunk[k].user_id;
      if (r.ok) {
        sent++; mark(uid, "sent");
      } else if (r.code === 429) {
        retryAfter = Math.max(retryAfter, r.retry || 5);      // останется pending — повторим позже
      } else if (r.code === 403 || (r.code === 400 && /chat not found|user is deactivated|PEER_ID_INVALID/i.test(r.desc))) {
        blocked++; mark(uid, "blocked");
        stmts.push(env.DB.prepare("UPDATE users SET blocked = 1 WHERE telegram_user_id = ?").bind(uid));
      } else {
        failed++; mark(uid, "failed"); lastError = r.desc || "unknown error";
      }
    });

    const wait = chunk.length * perUser / MSG_PER_SEC * 1000 - (Date.now() - t0);
    if (wait > 0 && i + CHUNK < rows.length && !retryAfter) await sleep(wait);
  }

  stmts.push(env.DB.prepare(
    "UPDATE broadcasts SET sent = sent + ?, failed = failed + ?, blocked = blocked + ?, last_error = COALESCE(?, last_error), lock_until = ? WHERE id = ?"
  ).bind(sent, failed, blocked, lastError, retryAfter ? Date.now() + retryAfter * 1000 : 0, id));
  await env.DB.batch(stmts);

  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'pending'"
  ).bind(id).first();

  if (!left || left.n === 0) {
    await env.DB.batch([
      env.DB.prepare("UPDATE broadcasts SET status = 'done', finished_at = ?, lock_until = 0 WHERE id = ? AND status = 'sending'").bind(Date.now(), id),
      env.DB.prepare("DELETE FROM broadcast_recipients WHERE broadcast_id = ?").bind(id)
    ]);
  }

  const st = await getBroadcast(env, id);
  if (retryAfter) st.retry_after = retryAfter;
  return st;
}

export async function createBroadcast(env, body) {
  const token = typeof body.token === "string" ? body.token : "";
  if (!/^[\w-]{8,64}$/.test(token)) return response({ error: "Некорректный токен запуска" }, 400);

  const c = parseContent(body);
  if (c.error) return response({ error: c.error }, 400);

  // защита от повторного запуска: тот же токен возвращает уже созданную рассылку
  const existing = await env.DB.prepare("SELECT id FROM broadcasts WHERE client_token = ?").bind(token).first();
  if (existing) return response(Object.assign(await getBroadcast(env, existing.id), { duplicate: true }));

  // одновременно может идти только одна рассылка
  const active = await env.DB.prepare("SELECT id FROM broadcasts WHERE status = 'sending' LIMIT 1").first();
  if (active) return response({ error: "Другая рассылка ещё не завершена. Продолжите или отмените её в истории.", id: active.id }, 409);

  const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE blocked = 0").first();
  if (!cnt || !cnt.n) return response({ error: "Нет получателей" }, 400);

  const id = crypto.randomUUID();
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO broadcasts (id, client_token, title, text, media, status, total, created_at) VALUES (?, ?, ?, ?, ?, 'sending', 0, ?)")
        .bind(id, token, c.title, c.text, JSON.stringify(c.media), Date.now()),
      env.DB.prepare("INSERT INTO broadcast_recipients (broadcast_id, user_id) SELECT ?, telegram_user_id FROM users WHERE blocked = 0").bind(id),
      env.DB.prepare("UPDATE broadcasts SET total = (SELECT COUNT(*) FROM broadcast_recipients WHERE broadcast_id = ?) WHERE id = ?").bind(id, id)
    ]);
  } catch {
    // гонка двух одинаковых запросов: сработало ограничение UNIQUE по токену
    const again = await env.DB.prepare("SELECT id FROM broadcasts WHERE client_token = ?").bind(token).first();
    if (again) return response(Object.assign(await getBroadcast(env, again.id), { duplicate: true }));
    throw new Error("create failed");
  }
  return response(await getBroadcast(env, id));
}
