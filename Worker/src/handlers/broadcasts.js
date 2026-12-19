import { authUser } from "../core/auth.js";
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

    if (p === "/admin/broadcasts/test" && m === "POST") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const c = parseContent(body);
      if (c.error) return response({ error: c.error }, 400);
      const r = await sendToChat(env, a.userId, c.html, c.media);
      if (!r.ok) return response({ error: "Telegram: " + (r.desc || "не удалось отправить") }, 400);
      return response({ ok: true });
    }

    if (p === "/admin/broadcasts" && m === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id, title, text, media, status, total, sent, failed, blocked, last_error, created_at, finished_at FROM broadcasts ORDER BY created_at DESC LIMIT 30"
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
