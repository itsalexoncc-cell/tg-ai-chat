import {
  SYNC_CHAT_MAX,
  SYNC_MAX_CHATS,
  SYNC_SETTINGS_MAX,
  SYNC_TOMBSTONE_TTL
} from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { decryptKey, encryptKey } from "../core/crypto.js";
import { logErr, response } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { ensureSchema } from "../db/schema.js";
import { buildCompactChatDigest } from "../services/memory.js";
import { sanitizeStoredWidget } from "../services/widgets.js";

/* =====================================================================
   ОБЛАЧНАЯ СИНХРОНИЗАЦИЯ НАСТРОЕК, МОДЕЛЕЙ И ТЕКСТОВОЙ ИСТОРИИ ЧАТОВ
   ===================================================================== */
function stripBase64FromText(raw) {
  let s = typeof raw === "string" ? raw : "";
  if (s.length > 500 && /base64,/i.test(s)) {
    s = s.replace(/data:[a-z0-9.+\/-]{3,40};base64,[A-Za-z0-9+\/=\r\n]{120,}/gi, "[изображение]");
  }
  return s;
}

function sanitizeDocRef(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id || "").trim().slice(0, 80);
  const title = String(raw.title || "Документ").trim().slice(0, 140);
  if (!id && !title) return null;
  const out = { id, title };
  if (raw.subtitle) out.subtitle = String(raw.subtitle).trim().slice(0, 180);
  if (raw.ext) out.ext = String(raw.ext).trim().slice(0, 12);
  if (raw.summary) out.summary = String(raw.summary).trim().slice(0, 320);
  if (raw.fileId) out.fileId = String(raw.fileId).trim().slice(0, 80);
  if (Number.isFinite(Number(raw.size)) && Number(raw.size) >= 0) out.size = Math.round(Number(raw.size));
  return out;
}

function sanitizeImgMeta(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  if (typeof raw.prompt === "string" && raw.prompt.trim()) {
    out.prompt = stripBase64FromText(raw.prompt.trim()).slice(0, 400);
  }
  if (Array.isArray(raw.history) && raw.history.length) {
    out.history = raw.history.slice(-8)
      .filter(x => typeof x === "string" && x.trim())
      .map(x => stripBase64FromText(x.trim()).slice(0, 200));
    if (!out.history.length) delete out.history;
  }
  if (raw.provider) out.provider = String(raw.provider).slice(0, 40);
  if (raw.model) out.model = String(raw.model).slice(0, 120);
  if (typeof raw.fromSystem === "boolean") out.fromSystem = raw.fromSystem;
  if (raw.attId) out.attId = String(raw.attId).slice(0, 80);
  if (typeof raw.url === "string" && /^https?:\/\//i.test(raw.url)) out.url = raw.url.slice(0, 400);
  return Object.keys(out).length ? out : null;
}

function sanitizeMsgUsage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const pt = Math.max(0, Math.round(Number(raw.prompt_tokens) || 0));
  const ct = Math.max(0, Math.round(Number(raw.completion_tokens) || 0));
  const tot = Math.max(pt + ct, Math.round(Number(raw.total_tokens) || 0));
  const cached = Math.max(0, Math.round(Number(raw.cached_tokens) || 0));
  const est = Math.max(0, Math.round(Number(raw.estimated_prompt_tokens) || 0));
  const saved = Math.max(0, Math.round(Number(raw.saved_tokens) || 0));
  if (!pt && !ct && !tot && !cached && !est && !saved) return null;
  return {
    prompt_tokens: pt,
    completion_tokens: ct,
    total_tokens: tot,
    cached_tokens: cached,
    estimated_prompt_tokens: est,
    saved_tokens: saved,
    source: raw.source === "api" ? "api" : "estimated"
  };
}

function sanitizeTokenStats(raw) {
  if (!raw || typeof raw !== "object") return null;
  const prompt = Math.max(0, Math.round(Number(raw.prompt) || 0));
  const completion = Math.max(0, Math.round(Number(raw.completion) || 0));
  const cached = Math.max(0, Math.round(Number(raw.cached) || 0));
  const saved_est = Math.max(0, Math.round(Number(raw.saved_est) || 0));
  const turns = Math.max(0, Math.round(Number(raw.turns) || 0));
  if (!prompt && !completion && !cached && !saved_est && !turns) return null;
  return { prompt, completion, cached, saved_est, turns };
}

export function sanitizeSyncChat(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id || "").trim();
  if (!/^[\w-]{4,80}$/.test(id)) return null;
  const title = String(raw.title || "Новый чат").slice(0, 120);
  const model = String(raw.model || "").slice(0, 160);
  const updated = Math.max(0, Math.round(Number(raw.updated) || Date.now()));
  const rawMsgs = Array.isArray(raw.messages) ? raw.messages : [];
  const messages = [];
  for (let i = 0; i < rawMsgs.length && messages.length < 400; i++) {
    const m = rawMsgs[i];
    if (!m || typeof m !== "object") continue;
    const msg = {
      role: m.role === "assistant" ? "assistant" : "user",
      content: stripBase64FromText(typeof m.content === "string" ? m.content : "")
    };
    if (typeof m.model === "string" && m.model) msg.model = m.model.slice(0, 160);
    if (Number.isFinite(Number(m.timestamp)) && Number(m.timestamp) > 0) msg.timestamp = Math.round(Number(m.timestamp));
    if (Array.isArray(m.sources) && m.sources.length) {
      msg.sources = m.sources.slice(0, 12)
        .filter(s => s && typeof s.url === "string" && /^https?:\/\//i.test(s.url))
        .map(s => ({ url: s.url.slice(0, 500), title: String(s.title || "").slice(0, 80) }));
      if (!msg.sources.length) delete msg.sources;
    }
    if (Array.isArray(m.attachments) && m.attachments.length) {
      msg.attachments = m.attachments.slice(0, 10)
        .filter(a => a && typeof a === "object" && a.id)
        .map(a => ({
          id: String(a.id).slice(0, 80),
          name: String(a.name || "file").slice(0, 160),
          type: String(a.type || "").slice(0, 80),
          kind: String(a.kind || "").slice(0, 20),
          size: Math.max(0, Math.round(Number(a.size) || 0)),
          from: a.from ? String(a.from).slice(0, 20) : undefined
        }));
      if (!msg.attachments.length) delete msg.attachments;
    }
    if (Array.isArray(m.files) && m.files.length) {
      msg.files = m.files.slice(0, 10)
        .filter(a => a && typeof a === "object" && a.id)
        .map(a => ({
          id: String(a.id).slice(0, 80),
          name: String(a.name || "file").slice(0, 160),
          type: String(a.type || "").slice(0, 80),
          kind: String(a.kind || "").slice(0, 20),
          size: Math.max(0, Math.round(Number(a.size) || 0))
        }));
      if (!msg.files.length) delete msg.files;
    }
    if (m.widget && typeof m.widget === "object") {
      const cleanWidget = sanitizeStoredWidget(m.widget);
      if (cleanWidget) msg.widget = cleanWidget;
    }
    // Паттерн «Ссылки вместо контента»: docData никогда не синхронизируем, только компактный docRef
    const cleanDocRef = sanitizeDocRef(m.docRef || (m.docData && typeof m.docData === "object" ? {
      id: m.docData.id || "",
      title: m.docData.title || "Документ",
      subtitle: m.docData.subtitle || "",
      ext: m.docData.format || "docx",
      summary: m.docData.summary || ""
    } : null));
    if (cleanDocRef) msg.docRef = cleanDocRef;
    const cleanImgMeta = sanitizeImgMeta(m.imgMeta);
    if (cleanImgMeta) msg.imgMeta = cleanImgMeta;
    const cleanUsage = sanitizeMsgUsage(m.usage);
    if (cleanUsage) msg.usage = cleanUsage;
    messages.push(msg);
  }
  const chat = { id, title, model, updated, messages };
  if (typeof raw.projectId === "string" && /^[\w-]{4,80}$/.test(raw.projectId.trim())) {
    chat.projectId = raw.projectId.trim();
  }
  if (typeof raw.summary === "string" && raw.summary.trim()) {
    chat.summary = stripBase64FromText(raw.summary.trim()).slice(0, 1200);
  }
  if (Number.isFinite(Number(raw.summaryCovered)) && Number(raw.summaryCovered) > 0) {
    chat.summaryCovered = Math.round(Number(raw.summaryCovered));
  }
  const cleanStats = sanitizeTokenStats(raw.tokenStats);
  if (cleanStats) chat.tokenStats = cleanStats;
  let serialized = JSON.stringify(chat);
  // Если переписка слишком длинная для одной строки D1 — аккуратно обрезаем самые старые сообщения в облачной копии
  while (serialized.length > SYNC_CHAT_MAX && chat.messages.length > 2) {
    chat.messages.shift();
    serialized = JSON.stringify(chat);
  }
  if (serialized.length > SYNC_CHAT_MAX) return null;
  const projectId = chat.projectId || "";
  const digest = projectId ? buildCompactChatDigest(chat) : null;
  return { id, updated, serialized, projectId, msgCount: chat.messages.length, digest };
}

export async function handleSync(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    await ensureSchema(env);
    const p = url.pathname, m = request.method;
    const uid = a.userId;

    // GET /sync — загрузка настроек, моделей и текстовой истории чатов одним запросом
    if (p === "/sync" && m === "GET") {
      const cutoff = Date.now() - SYNC_TOMBSTONE_TTL;
      const [stRow, chatRes] = await Promise.all([
        env.DB.prepare("SELECT payload, iv, updated_at FROM user_state WHERE telegram_user_id = ?").bind(uid).first(),
        env.DB.prepare(
          "SELECT chat_id, payload, iv, updated_at, deleted FROM user_chats WHERE telegram_user_id = ? AND (deleted = 0 OR updated_at >= ?) ORDER BY updated_at DESC LIMIT 200"
        ).bind(uid, cutoff).all()
      ]);

      let settings = null;
      let settingsUpdatedAt = 0;
      if (stRow && stRow.payload && stRow.iv) {
        try {
          settings = JSON.parse(await decryptKey(stRow.payload, stRow.iv, env.ENCRYPTION_SECRET));
          settingsUpdatedAt = Number(stRow.updated_at) || 0;
        } catch (e) { logErr("sync.decryptState", e); }
      }

      const activeRows = [];
      const deletedChats = [];
      for (const r of (chatRes.results || [])) {
        if (Number(r.deleted)) {
          deletedChats.push({ id: r.chat_id, updated: Number(r.updated_at) || 0 });
        } else if (activeRows.length < SYNC_MAX_CHATS) {
          activeRows.push(r);
        }
      }

      const chats = (await Promise.all(activeRows.map(async r => {
        try {
          const obj = JSON.parse(await decryptKey(r.payload, r.iv, env.ENCRYPTION_SECRET));
          if (obj && typeof obj === "object") {
            obj.id = r.chat_id;
            obj.updated = Math.max(Number(obj.updated) || 0, Number(r.updated_at) || 0);
            return obj;
          }
        } catch (e) { logErr("sync.decryptChat", e); }
        return null;
      }))).filter(Boolean);

      return response({
        settings,
        settings_updated_at: settingsUpdatedAt,
        chats,
        deleted_chats: deletedChats,
        server_time: Date.now()
      });
    }

    // PUT /sync/settings — сохранение зашифрованных настроек, моделей, endpoint-ов и тумблеров поиска
    if (p === "/sync/settings" && m === "PUT") {
      if (await rateLimited(env, "sync:" + uid)) return response({ error: "Слишком много запросов. Подождите немного.", code: "rate" }, 429);
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      if (!body.settings || typeof body.settings !== "object" || Array.isArray(body.settings)) {
        return response({ error: "Поле settings обязательно" }, 400);
      }
      const serialized = JSON.stringify(body.settings);
      if (serialized.length > SYNC_SETTINGS_MAX) {
        return response({ error: "Настройки слишком большие для синхронизации" }, 413);
      }
      const now = Date.now();
      const enc = await encryptKey(serialized, env.ENCRYPTION_SECRET);
      await env.DB.prepare(`
        INSERT INTO user_state (telegram_user_id, payload, iv, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(telegram_user_id) DO UPDATE SET
          payload = excluded.payload,
          iv = excluded.iv,
          updated_at = excluded.updated_at
      `).bind(uid, enc.encrypted_key, enc.iv, now).run();
      return response({ ok: true, updated_at: now });
    }

    // PUT /sync/chats — сохранение одного или нескольких чатов (текст + метаданные, зашифровано)
    if (p === "/sync/chats" && m === "PUT") {
      if (await rateLimited(env, "sync:" + uid)) return response({ error: "Слишком много запросов. Подождите немного.", code: "rate" }, 429);
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const rawList = Array.isArray(body.chats) ? body.chats : (body.chat ? [body.chat] : []);
      if (!rawList.length) return response({ ok: true, saved: 0, server_time: Date.now() });

      const cleanList = [];
      for (let i = 0; i < rawList.length && cleanList.length < 30; i++) {
        const c = sanitizeSyncChat(rawList[i]);
        if (c) cleanList.push(c);
      }
      if (!cleanList.length) return response({ ok: true, saved: 0, server_time: Date.now() });

      const encrypted = await Promise.all(cleanList.map(async c => {
        const enc = await encryptKey(c.serialized, env.ENCRYPTION_SECRET);
        let digEnc = null;
        if (c.projectId && c.digest) {
          digEnc = await encryptKey(JSON.stringify(c.digest), env.ENCRYPTION_SECRET);
        }
        return {
          id: c.id,
          updated: c.updated,
          projectId: c.projectId || "",
          msgCount: Math.max(0, Number(c.msgCount) || 0),
          payload: enc.encrypted_key,
          iv: enc.iv,
          digEnc
        };
      }));

      const now = Date.now();
      const ops = [];
      for (const c of encrypted) {
        ops.push(
          env.DB.prepare(`
            INSERT INTO user_chats (telegram_user_id, chat_id, project_id, payload, iv, updated_at, deleted)
            VALUES (?, ?, ?, ?, ?, ?, 0)
            ON CONFLICT(telegram_user_id, chat_id) DO UPDATE SET
              project_id = excluded.project_id,
              payload = excluded.payload,
              iv = excluded.iv,
              updated_at = excluded.updated_at,
              deleted = 0
            WHERE excluded.updated_at >= user_chats.updated_at
          `).bind(uid, c.id, c.projectId, c.payload, c.iv, c.updated)
        );
        if (c.projectId && c.digEnc) {
          ops.push(
            env.DB.prepare(`
              INSERT INTO project_chat_digests (user_id, project_id, chat_id, payload, iv, msg_count, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(user_id, chat_id) DO UPDATE SET
                project_id = excluded.project_id,
                payload = excluded.payload,
                iv = excluded.iv,
                msg_count = excluded.msg_count,
                updated_at = excluded.updated_at
              WHERE excluded.updated_at >= project_chat_digests.updated_at
            `).bind(uid, c.projectId, c.id, c.digEnc.encrypted_key, c.digEnc.iv, c.msgCount, c.updated)
          );
        } else {
          ops.push(
            env.DB.prepare("DELETE FROM project_chat_digests WHERE user_id = ? AND chat_id = ?").bind(uid, c.id)
          );
        }
      }
      ops.push(
        env.DB.prepare("DELETE FROM user_chats WHERE telegram_user_id = ? AND deleted = 1 AND updated_at < ?")
          .bind(uid, now - SYNC_TOMBSTONE_TTL),
        env.DB.prepare(
          "DELETE FROM user_chats WHERE telegram_user_id = ? AND deleted = 0 AND chat_id NOT IN (" +
          "SELECT chat_id FROM user_chats WHERE telegram_user_id = ? AND deleted = 0 ORDER BY updated_at DESC LIMIT ?)"
        ).bind(uid, uid, SYNC_MAX_CHATS),
        env.DB.prepare(
          "DELETE FROM project_chat_digests WHERE user_id = ? AND chat_id NOT IN (" +
          "SELECT chat_id FROM user_chats WHERE telegram_user_id = ? AND deleted = 0)"
        ).bind(uid, uid)
      );
      await env.DB.batch(ops);
      return response({ ok: true, saved: encrypted.length, server_time: now });
    }

    // DELETE /sync/chats — пометить все чаты пользователя удалёнными (синхронная очистка на всех устройствах)
    if (p === "/sync/chats" && m === "DELETE") {
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE user_chats SET deleted = 1, project_id = '', payload = '', iv = '', updated_at = ? WHERE telegram_user_id = ? AND deleted = 0"
        ).bind(now, uid),
        env.DB.prepare("DELETE FROM chat_summaries WHERE user_id = ?").bind(uid),
        env.DB.prepare("DELETE FROM project_chat_digests WHERE user_id = ?").bind(uid)
      ]);
      return response({ ok: true, updated_at: now });
    }

    // DELETE /sync/chats/:id — пометить один чат удалённым
    const mdc = p.match(/^\/sync\/chats\/([\w-]{4,80})$/);
    if (mdc && m === "DELETE") {
      const chatId = mdc[1];
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare(`
          INSERT INTO user_chats (telegram_user_id, chat_id, project_id, payload, iv, updated_at, deleted)
          VALUES (?, ?, '', '', '', ?, 1)
          ON CONFLICT(telegram_user_id, chat_id) DO UPDATE SET
            project_id = '',
            payload = '',
            iv = '',
            updated_at = excluded.updated_at,
            deleted = 1
        `).bind(uid, chatId, now),
        env.DB.prepare("DELETE FROM chat_summaries WHERE user_id = ? AND chat_id = ?").bind(uid, chatId),
        env.DB.prepare("DELETE FROM project_chat_digests WHERE user_id = ? AND chat_id = ?").bind(uid, chatId)
      ]);
      return response({ ok: true, updated_at: now });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("sync", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
