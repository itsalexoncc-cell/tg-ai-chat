import {
  FEEDBACK_COOLDOWN_MS,
  FEEDBACK_MAX_LEN,
  FEEDBACK_TYPES,
  WELCOME_BONUS_TEXT
} from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { logErr, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import { touchUser } from "../db/users.js";
import { notifyAdminFeedback } from "../services/notifications.js";

export async function handleFeedback(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    await ensureSchema(env);

    const p = url.pathname, m = request.method;

    // Отправка отзыва/предложения любым авторизованным пользователем
    if (p === "/feedback") {
      if (m !== "POST") return response({ error: "Method not allowed" }, 405);
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }

      const type = FEEDBACK_TYPES.has(body.type) ? body.type : "review";
      const isWelcomeBonus = type === "code" && body.welcome_bonus === true;
      let text = typeof body.text === "string" ? body.text.trim() : "";
      const anonymous = type === "code" ? 0 : (body.anonymous ? 1 : 0);

      if (type === "code") {
        if (isWelcomeBonus) text = WELCOME_BONUS_TEXT;
        else if (!text) text = "Заявка на получение доступа";
        try { await touchUser(env, a.user); } catch {}
      } else if (text.length < 3) {
        return response({ error: "Сообщение слишком короткое" }, 400);
      }
      if (text.length > FEEDBACK_MAX_LEN) {
        return response({ error: "Сообщение слишком длинное (максимум " + FEEDBACK_MAX_LEN + " символов)" }, 400);
      }

      const now = Date.now();
      if (isWelcomeBonus) {
        const existing = await env.DB.prepare(
          "SELECT id, created_at, status FROM feedback WHERE user_id = ? AND type = 'code' ORDER BY created_at DESC LIMIT 1"
        ).bind(a.userId).first();
        if (existing && (existing.status !== "read" || now - Number(existing.created_at) < 24 * 3600 * 1000)) {
          return response({ ok: true, already_sent: true, id: existing.id });
        }
      } else {
        const last = await env.DB.prepare(
          "SELECT created_at FROM feedback WHERE user_id = ? ORDER BY created_at DESC LIMIT 1"
        ).bind(a.userId).first();

        if (last && now - Number(last.created_at) < FEEDBACK_COOLDOWN_MS) {
          const wait = Math.ceil((FEEDBACK_COOLDOWN_MS - (now - Number(last.created_at))) / 1000);
          return response({ error: "Подождите " + wait + " сек. перед следующей отправкой" }, 429);
        }
      }

      const id = crypto.randomUUID();
      const fullName = [a.user.first_name, a.user.last_name].filter(Boolean).join(" ").slice(0, 120) || null;
      const username = a.user.username ? String(a.user.username).slice(0, 64) : null;

      await env.DB.prepare(
        "INSERT INTO feedback (id, user_id, first_name, username, type, text, anonymous, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?)"
      ).bind(id, a.userId, fullName, username, type, text, anonymous, now).run();

      try {
        await notifyAdminFeedback(env, {
          type,
          text,
          anonymous: !!anonymous,
          userId: a.userId,
          fullName,
          username
        });
      } catch {}

      return response({ ok: true, id });
    }

    // Все маршруты /admin/feedback* доступны только администратору
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);

    if (p === "/admin/feedback" && m === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT f.id, f.user_id, " +
        "COALESCE(NULLIF(f.first_name, ''), NULLIF(u.first_name, '')) AS first_name, " +
        "COALESCE(NULLIF(f.username, ''), NULLIF(u.username, '')) AS username, " +
        "f.type, f.text, f.anonymous, f.status, f.created_at " +
        "FROM feedback f " +
        "LEFT JOIN users u ON u.telegram_user_id = f.user_id " +
        "ORDER BY f.created_at DESC LIMIT 100"
      ).all();
      const items = results.map(r => ({
        id: r.id,
        type: r.type,
        text: r.text,
        anonymous: !!r.anonymous,
        user_id: r.anonymous ? null : r.user_id,
        first_name: r.anonymous ? null : r.first_name,
        username: r.anonymous ? null : r.username,
        status: r.status,
        created_at: r.created_at
      }));
      return response({ items });
    }

    if (p === "/admin/feedback/read-all" && m === "POST") {
      await env.DB.prepare("UPDATE feedback SET status = 'read' WHERE status != 'read'").run();
      return response({ ok: true });
    }

    const mr = p.match(/^\/admin\/feedback\/([\w-]{8,64})\/read$/);
    if (mr && m === "POST") {
      await env.DB.prepare("UPDATE feedback SET status = 'read' WHERE id = ?").bind(mr[1]).run();
      return response({ ok: true });
    }

    const md = p.match(/^\/admin\/feedback\/([\w-]{8,64})$/);
    if (md && m === "DELETE") {
      await env.DB.prepare("DELETE FROM feedback WHERE id = ?").bind(md[1]).run();
      return response({ ok: true });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("http", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
