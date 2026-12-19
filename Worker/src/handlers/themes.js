import {
  SEASON_THEME_KEY,
  THEME_EFFECTS,
  THEME_FILE_RE
} from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { logErr, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import { getActiveSeasonalTheme, listGithubThemes } from "../services/themes.js";

export async function handleThemes(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);
    await ensureSchema(env);

    if (request.method === "GET") {
      const force = url.searchParams.get("refresh") === "1";
      const [active, listed] = await Promise.all([
        getActiveSeasonalTheme(env),
        listGithubThemes(env, force)
      ]);
      return response({
        active,
        items: listed.items,
        repo: listed.repo,
        branch: listed.branch || "",
        stale: !!listed.stale,
        source: listed.source || "api",
        github_error: listed.github_error || ""
      });
    }

    if (request.method === "PUT") {
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const file = String(body.file || "").trim();
      if (!file) {
        await env.DB.prepare("DELETE FROM app_config WHERE key = ?").bind(SEASON_THEME_KEY).run();
        return response({ ok: true, seasonal_theme: null });
      }
      if (!THEME_FILE_RE.test(file)) {
        return response({ error: "Файл темы должен лежать в папке themes/ (например, themes/theme-winter.css)" }, 400);
      }
      const saved = {
        file,
        name: String(body.name || file).trim().slice(0, 60),
        desc: String(body.desc || "").trim().slice(0, 140),
        effect: THEME_EFFECTS.has(body.effect) ? body.effect : "none",
        accent: /^#[0-9a-f]{3,8}$/i.test(String(body.accent || "")) ? String(body.accent) : "",
        v: String(body.sha || Date.now())
      };
      await env.DB.prepare(`
        INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
      `).bind(SEASON_THEME_KEY, JSON.stringify(saved)).run();
      return response({ ok: true, seasonal_theme: saved });
    }

    if (request.method === "DELETE") {
      await env.DB.prepare("DELETE FROM app_config WHERE key = ?").bind(SEASON_THEME_KEY).run();
      return response({ ok: true, seasonal_theme: null });
    }

    return response({ error: "Method not allowed" }, 405);
  } catch (e) {
    logErr("http", e);
    return response({ error: (e && e.message) || "Server error", code: "server" }, 500);
  }
}
