import {
  ADMIN_NOTIFY_KEY,
  SYSTEM_PROMPT_KEY,
  SYSTEM_PROMPT_MAX
} from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { logErr, readJson, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import { touchUser } from "../db/users.js";
import { getAdminNotify } from "../services/notifications.js";
import { getActiveSeasonalTheme } from "../services/themes.js";
import { loadManaged } from "../services/managed.js";
import { getImageConfig, mediaStatus } from "../services/media.js";
import { getVoiceConfig, getVoicePublicStatus } from "./voice.js";

export async function handleConfig(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;

    await ensureSchema(env);

    // GET /config — для всех пользователей приложения (заодно регистрируем пользователя)
    if (url.pathname === "/config") {
      if (request.method !== "GET") return response({ error: "Method not allowed" }, 405);
      try { await touchUser(env, a.user); } catch {}
      const [row, seasonalTheme, voice] = await Promise.all([
        env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(SYSTEM_PROMPT_KEY).first(),
        getActiveSeasonalTheme(env),
        getVoicePublicStatus(env)
      ]);
      const out = { system_prompt: row ? row.value : null, seasonal_theme: seasonalTheme, voice, admin: a.isAdmin };
      // Как будет выполняться STT/TTS/генерация изображений именно для этого пользователя:
      // own — свой ключ, system — системная модель по подписке, free — бесплатная модель, none — недоступно.
      try {
        const [voiceCfg, imageCfg, managed] = await Promise.all([
          getVoiceConfig(env),
          getImageConfig(env),
          loadManaged(env, a.userId)
        ]);
        out.media = await mediaStatus(env, a.userId, {
          voiceCfg,
          imageCfg,
          managed,
          isAdmin: a.isAdmin
        });
      } catch (e) { logErr("config.media", e); }
      if (a.isAdmin) {
        const fb = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM feedback WHERE status != 'read'"
        ).first();
        out.unread_feedback = fb ? Number(fb.n) || 0 : 0;
        out.admin_notify = await getAdminNotify(env);
      }
      return response(out);
    }

    // /admin/system-prompt и /admin/notify — только администратор
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);

    if (url.pathname === "/admin/notify") {
      if (request.method === "GET") {
        return response({ admin_notify: await getAdminNotify(env) });
      }
      if (request.method === "PUT") {
        const body = await readJson(request);
        if (!body) return response({ error: "Некорректный формат запроса" }, 400);
        const cfg = { req: body.req !== false, rev: body.rev !== false };
        await env.DB.prepare(`
          INSERT INTO app_config (key, value, updated_at)
          VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key)
          DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        `).bind(ADMIN_NOTIFY_KEY, JSON.stringify(cfg)).run();
        return response({ ok: true, admin_notify: cfg });
      }
      return response({ error: "Method not allowed" }, 405);
    }

    if (request.method === "PUT") {
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      if (typeof body.text !== "string") {
        return response({ error: "Field text is required" }, 400);
      }
      const text = body.text.trim();
      if (text.length > SYSTEM_PROMPT_MAX) {
        return response({ error: "Prompt is too long (max " + SYSTEM_PROMPT_MAX + " characters)" }, 400);
      }

      await env.DB.prepare(`
        INSERT INTO app_config (key, value, updated_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key)
        DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
      `).bind(SYSTEM_PROMPT_KEY, text).run();

      return response({ ok: true });
    }

    if (request.method === "DELETE") {
      await env.DB.prepare("DELETE FROM app_config WHERE key = ?").bind(SYSTEM_PROMPT_KEY).run();
      return response({ ok: true });
    }

    return response({ error: "Method not allowed" }, 405);

  } catch (e) {
    logErr("http", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
