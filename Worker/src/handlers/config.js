import {
  ADMIN_NOTIFY_KEY,
  SYSTEM_PROMPT_KEY,
  SYSTEM_PROMPT_MAX
} from "../config/constants.js";
import { getConfiguredAdminProviders, getSecretStatusMap } from "../config/secrets.js";
import { authUser } from "../core/auth.js";
import { logErr, readJson, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import { touchUser } from "../db/users.js";
import { getAdminNotify } from "../services/notifications.js";
import { isAdminTraceLoggingEnabled } from "../services/adminTrace.js";
import { getTierPricing } from "../services/billingConfig.js";
import { getActiveSeasonalTheme } from "../services/themes.js";
import { getVoicePublicStatus } from "./voice.js";

export async function handleConfig(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;

    await ensureSchema(env);

    // GET /config — для всех пользователей приложения (заодно регистрируем пользователя)
    if (url.pathname === "/config") {
      if (request.method !== "GET") return response({ error: "Method not allowed" }, 405);
      const [row, seasonalTheme, voice, tierPricing] = await Promise.all([
        env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(SYSTEM_PROMPT_KEY).first(),
        getActiveSeasonalTheme(env),
        getVoicePublicStatus(env, a.isAdmin),
        getTierPricing(env),
        touchUser(env, a.user).catch(() => {})
      ]);
      const out = { system_prompt: row ? row.value : null, seasonal_theme: seasonalTheme, voice, tier_pricing: tierPricing, admin: a.isAdmin };
      if (a.isAdmin) {
        const [fb, adminNotify, tracesEnabled] = await Promise.all([
          env.DB.prepare("SELECT COUNT(*) AS n FROM feedback WHERE status != 'read'").first(),
          getAdminNotify(env),
          isAdminTraceLoggingEnabled(env)
        ]);
        out.unread_feedback = fb ? Number(fb.n) || 0 : 0;
        out.admin_notify = adminNotify;
        out.admin_traces_enabled = tracesEnabled;
        out.admin_providers = getConfiguredAdminProviders(env);
        out.admin_secrets = getSecretStatusMap(env);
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
