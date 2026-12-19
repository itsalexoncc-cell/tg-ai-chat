import {
  GITHUB_REPO,
  SEASON_THEME_KEY,
  THEMES_CACHE_KEY
} from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { logErr, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import { commitAtomicPatch, preparePatchPlan, revertPatch } from "../services/github/patcher.js";
import { getActiveSeasonalTheme } from "../services/themes.js";

export async function handlePatches(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);
    await ensureSchema(env);

    const p = url.pathname, m = request.method;
    const repo = String(env.GITHUB_REPO || GITHUB_REPO).trim();
    const rawBranch = String(env.GITHUB_BRANCH || "").trim();
    const branch = rawBranch;

    if (p === "/admin/patches" && m === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id, message, commit_sha, parent_sha, files, status, created_at FROM patch_history ORDER BY created_at DESC LIMIT 20"
      ).all();
      return response({ configured: !!(env.GITHUB_TOKEN && rawBranch), repo, branch: rawBranch, items: results || [] });
    }

    if (p === "/admin/patches/preview" && m === "POST") {
      let body = {};
      try { body = await request.json(); } catch { return response({ ok: false, errors: ["Некорректный формат запроса"] }, 400); }
      const plan = await preparePatchPlan(env, body.patch);
      if (!plan.ok) return response({ ok: false, errors: plan.errors }, 400);
      return response({
        ok: true,
        message: plan.message,
        repo: plan.repo,
        branch: plan.branch,
        files: plan.files.map(f => ({
          path: f.path,
          action: f.action,
          added: f.added,
          removed: f.removed,
          diff: f.diff,
          warnings: f.warnings,
          note: f.note
        }))
      });
    }

    if (p === "/admin/patches/apply" && m === "POST") {
      if (!env.GITHUB_TOKEN) {
        return response({ error: "Не задан секрет GITHUB_TOKEN в Cloudflare Worker (нужен токен GitHub с правом Contents: Read & Write)." }, 400);
      }
      if (!rawBranch) {
        return response({ error: "Не задана переменная окружения GITHUB_BRANCH в Cloudflare Worker (укажите ветку dev или main)." }, 400);
      }
      let body = {};
      try { body = await request.json(); } catch { return response({ ok: false, errors: ["Некорректный формат запроса"] }, 400); }
      const plan = await preparePatchPlan(env, body.patch);
      if (!plan.ok) return response({ ok: false, errors: plan.errors }, 400);

      const res = await commitAtomicPatch(env, plan);
      const id = crypto.randomUUID();
      const paths = plan.files.map(f => f.path);
      await env.DB.prepare(
        "INSERT INTO patch_history (id, message, commit_sha, parent_sha, files, status, created_at) VALUES (?, ?, ?, ?, ?, 'applied', ?)"
      ).bind(id, plan.message, res.commit_sha, res.parent_sha, JSON.stringify(paths), Date.now()).run();

      if (plan.themesTouched) {
        try { await env.DB.prepare("DELETE FROM app_config WHERE key = ?").bind(THEMES_CACHE_KEY).run(); } catch {}
      }
      if (plan.movedThemes && Object.keys(plan.movedThemes).length) {
        try {
          const curT = await getActiveSeasonalTheme(env);
          if (curT && plan.movedThemes[curT.file]) {
            curT.file = plan.movedThemes[curT.file];
            curT.v = String(res.commit_sha || Date.now()).slice(0, 10);
            await env.DB.prepare(`
              INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
            `).bind(SEASON_THEME_KEY, JSON.stringify(curT)).run();
          }
        } catch {}
      }
      return response({ ok: true, id, commit_sha: res.commit_sha, parent_sha: res.parent_sha, files: paths, themes_touched: plan.themesTouched });
    }

    if (p === "/admin/patches/revert" && m === "POST") {
      if (!env.GITHUB_TOKEN) {
        return response({ error: "Не задан секрет GITHUB_TOKEN в Cloudflare Worker." }, 400);
      }
      if (!rawBranch) {
        return response({ error: "Не задана переменная окружения GITHUB_BRANCH в Cloudflare Worker (укажите ветку dev или main)." }, 400);
      }
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const id = String(body.id || "").trim();
      const row = await env.DB.prepare(
        "SELECT id, message, commit_sha, parent_sha, files, status FROM patch_history WHERE id = ?"
      ).bind(id).first();
      if (!row || !row.parent_sha) return response({ error: "Запись патча не найдена" }, 404);
      if (row.status !== "applied") return response({ error: "Этот патч уже откачен" }, 400);

      const rv = await revertPatch(env, repo, branch, row);
      if (rv.status !== 200) return response(rv.body, rv.status);

      await env.DB.batch([
        env.DB.prepare("UPDATE patch_history SET status = 'reverted' WHERE id = ?").bind(row.id),
        env.DB.prepare(
          "INSERT INTO patch_history (id, message, commit_sha, parent_sha, files, status, created_at) VALUES (?, ?, ?, ?, ?, 'revert', ?)"
        ).bind(crypto.randomUUID(), "revert: " + row.message, rv.commit_sha, rv.head_sha, row.files || "[]", Date.now()),
        env.DB.prepare("DELETE FROM app_config WHERE key = ?").bind(THEMES_CACHE_KEY)
      ]);
      return response({ ok: true, commit_sha: rv.commit_sha });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("http", e);
    return response({ error: (e && e.message) || "Server error", code: "server" }, 500);
  }
}
