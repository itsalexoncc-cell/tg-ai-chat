import { BROADCAST_DRAFT_KEY } from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { composeTelegramMessage } from "../core/html.js";
import { readJson, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import {
  createBroadcast,
  getBroadcast,
  parseContent,
  pub,
  runBatch
} from "../services/broadcasts.js";
import { sendToChat, uploadMedia } from "../services/telegram.js";

export async function handleAdmin(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);
    await ensureSchema(env);

    const p = url.pathname, m = request.method;

    if (p === "/admin/media" && m === "POST") return await uploadMedia(request, env, a.userId);

    if (p === "/admin/broadcasts/draft" && m === "GET") {
      const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(BROADCAST_DRAFT_KEY).first();
      if (!row || !row.value) return response({ draft: null });
      try {
        const d = JSON.parse(row.value);
        return response({ draft: d && typeof d === "object" ? d : null });
      } catch {
        return response({ draft: null });
      }
    }

    if (p === "/admin/broadcasts/draft" && m === "PUT") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const title = typeof body.title === "string" ? body.title.slice(0, 600) : "";
      const text = typeof body.text === "string" ? body.text.slice(0, 16000) : "";
      if (!title.trim() && !text.trim()) {
        await env.DB.prepare("DELETE FROM app_config WHERE key = ?").bind(BROADCAST_DRAFT_KEY).run();
        return response({ ok: true, draft: null });
      }
      const compiled = composeTelegramMessage(title, text);
      const draft = {
        title,
        text,
        plain_text: compiled.text,
        entities: compiled.entities,
        custom_emoji_count: compiled.customEmojiCount,
        updated_at: Date.now()
      };
      await env.DB.prepare(
        "INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP"
      ).bind(BROADCAST_DRAFT_KEY, JSON.stringify(draft)).run();
      return response({ ok: true, draft });
    }

    if (p === "/admin/broadcasts/draft" && m === "DELETE") {
      await env.DB.prepare("DELETE FROM app_config WHERE key = ?").bind(BROADCAST_DRAFT_KEY).run();
      return response({ ok: true });
    }

    if (p === "/admin/broadcasts/test" && m === "POST") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const c = parseContent(body);
      if (c.error) return response({ error: c.error }, 400);
      const r = await sendToChat(env, a.userId, { text: c.plainText, entities: c.entities }, c.media);
      if (!r.ok) return response({ error: "Telegram: " + (r.desc || "не удалось отправить") }, 400);

      let warning = "";
      const reqCe = Number(r.custom_emoji_requested) || 0;
      const delCe = Number(r.custom_emoji_delivered) || 0;
      if (r.custom_emoji_fallback) {
        warning = "Telegram отклонил Custom Emoji (" + (r.fallback_reason || "нет прав") + "). Сообщение отправлено с обычными Unicode-эмодзи. Проверьте Telegram Premium у владельца бота или имя на Fragment.";
      } else if (reqCe > 0 && delCe < reqCe) {
        warning = "Telegram сохранил " + delCe + " из " + reqCe + " Custom Emoji (часть заменена на обычные эмодзи). Проверьте наличие Telegram Premium у владельца бота (Bot API 9.4) или Fragment username.";
      }

      return response({
        ok: true,
        entities_count: c.entities.length,
        custom_emoji_requested: reqCe,
        custom_emoji_delivered: delCe,
        custom_emoji_fallback: !!r.custom_emoji_fallback,
        warning
      });
    }

    if (p === "/admin/broadcasts" && m === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id, title, text, plain_text, entities, media, status, total, sent, failed, blocked, last_error, created_at, finished_at FROM broadcasts ORDER BY created_at DESC LIMIT 30"
      ).all();
      const u = await env.DB.prepare(
        "SELECT COUNT(*) AS total, COALESCE(SUM(blocked), 0) AS blocked FROM users"
      ).first();
      return response({ items: results.map(pub), users: { total: u.total, blocked: u.blocked } });
    }

    if (p === "/admin/broadcasts" && m === "POST") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      return await createBroadcast(env, body);
    }

    const mm = p.match(/^\/admin\/broadcasts\/([\w-]{8,64})\/(run|cancel)$/);
    if (mm && m === "POST") {
      const id = mm[1];
      if (mm[2] === "run") {
        const st = await runBatch(env, id);
        return st ? response(st) : response({ error: "Рассылка не найдена" }, 404);
      }
      await env.DB.batch([
        env.DB.prepare("UPDATE broadcasts SET status = 'cancelled', finished_at = ?, lock_until = 0 WHERE id = ? AND status = 'sending'").bind(Date.now(), id),
        env.DB.prepare("DELETE FROM broadcast_recipients WHERE broadcast_id = ?").bind(id)
      ]);
      const st = await getBroadcast(env, id);
      return st ? response(st) : response({ error: "Рассылка не найдена" }, 404);
    }

    const dm = p.match(/^\/admin\/broadcasts\/([\w-]{8,64})$/);
    if (dm && m === "DELETE") {
      const id = dm[1];
      const row = await env.DB.prepare("SELECT status FROM broadcasts WHERE id = ?").bind(id).first();
      if (!row) return response({ error: "Рассылка не найдена" }, 404);
      if (row.status === "sending") {
        return response({ error: "Сначала отмените активную рассылку" }, 409);
      }
      await env.DB.batch([
        env.DB.prepare("DELETE FROM broadcast_recipients WHERE broadcast_id = ?").bind(id),
        env.DB.prepare("DELETE FROM broadcasts WHERE id = ?").bind(id)
      ]);
      return response({ ok: true });
    }

    if (p === "/admin/broadcasts" && m === "DELETE") {
      await env.DB.batch([
        env.DB.prepare(
          "DELETE FROM broadcast_recipients WHERE broadcast_id IN (SELECT id FROM broadcasts WHERE status != 'sending')"
        ),
        env.DB.prepare("DELETE FROM broadcasts WHERE status != 'sending'")
      ]);
      return response({ ok: true });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    return response({ error: "Server error: " + ((e && e.message) || "unknown"), code: "server" }, 500);
  }
}
