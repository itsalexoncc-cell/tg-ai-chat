import {
  APP_URL,
  GITHUB_REPO,
  SEASON_THEME_KEY,
  THEMES_CACHE_KEY,
  THEME_DIR,
  THEME_DIR_BASENAME_RE,
  THEME_EFFECTS,
  THEME_FILE_RE,
  THEME_ROOT_BASENAME_RE,
  getAppUrl
} from "../config/constants.js";

export async function getActiveSeasonalTheme(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(SEASON_THEME_KEY).first();
    if (!row || !row.value) return null;
    const j = JSON.parse(row.value);
    if (!j || !THEME_FILE_RE.test(String(j.file || ""))) return null;
    return {
      file: String(j.file),
      name: String(j.name || j.file).slice(0, 60),
      desc: String(j.desc || "").slice(0, 140),
      effect: THEME_EFFECTS.has(j.effect) ? j.effect : "none",
      accent: /^#[0-9a-f]{3,8}$/i.test(String(j.accent || "")) ? String(j.accent) : "",
      v: String(j.v || "")
    };
  } catch {
    return null;
  }
}

export function parseThemeMeta(file, cssText, sha) {
  const head = String(cssText || "").slice(0, 2000);
  const pick = key => {
    const m = head.match(new RegExp("@theme-" + key + "\\s*:\\s*([^\\r\\n*]+)", "i"));
    return m ? m[1].trim() : "";
  };
  const baseName = String(file || "").replace(/^themes\//i, "");
  const fallback = baseName.replace(/^theme-/i, "").replace(/\.css$/i, "").replace(/[-_]+/g, " ");
  const name = (pick("name") || (fallback.charAt(0).toUpperCase() + fallback.slice(1))).slice(0, 60);
  const desc = pick("desc").slice(0, 140);
  const dates = pick("dates").slice(0, 48);
  const rawOrder = parseInt(pick("order"), 10);
  const order = Number.isFinite(rawOrder) ? rawOrder : (/^(?:theme-)?winter\.css$/i.test(baseName) ? 1 : 99);
  const rawEff = pick("effect").toLowerCase();
  const effect = THEME_EFFECTS.has(rawEff) ? rawEff : "none";
  const rawAcc = pick("accent");
  const accent = /^#[0-9a-f]{3,8}$/i.test(rawAcc) ? rawAcc : "";
  return { file, name, desc, dates, order, effect, accent, sha: String(sha || "").slice(0, 10) };
}

async function fetchThemeCssText(repo, branch, file, downloadUrl, appUrl) {
  const urls = [];
  if (downloadUrl) urls.push(downloadUrl);
  const encFile = String(file || "").split("/").map(encodeURIComponent).join("/");
  urls.push(`https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch || "main")}/${encFile}`);
  urls.push((appUrl || APP_URL) + encFile + "?t=" + Date.now());
  for (const u of urls) {
    try {
      const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 (compatible; veyra-ai-worker/1.0)" } });
      if (r.ok) return await r.text();
    } catch {}
  }
  return "";
}

async function listGithubThemesViaWeb(repo, branch, dir) {
  const b = branch || "main";
  const pageUrl = dir
    ? `https://github.com/${repo}/tree/${encodeURIComponent(b)}/${encodeURIComponent(dir)}`
    : `https://github.com/${repo}/tree/${encodeURIComponent(b)}`;
  const res = await fetch(pageUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml,application/json"
    }
  });
  if (!res.ok) throw new Error("GitHub Web вернул " + res.status);
  const html = await res.text();
  const found = new Set();
  const repoEsc = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pat = dir ? (dir + "/[a-z0-9_-]{1,50}\\.css") : "theme-[a-z0-9_-]{1,50}\\.css";
  const reJson = new RegExp('"path"\\s*:\\s*"(' + pat + ')"', "gi");
  let m;
  while ((m = reJson.exec(html)) !== null) found.add(m[1]);
  const reLink = new RegExp("/" + repoEsc + "/blob/[^/\"'<>]+/(" + pat + ")(?:[\"'?#\\s<>]|$)", "gi");
  while ((m = reLink.exec(html)) !== null) found.add(m[1]);
  return Array.from(found).slice(0, 20).map(name => ({ name, sha: "", download_url: "" }));
}

export async function listGithubThemes(env, forceRefresh) {
  const repo = String(env.GITHUB_REPO || GITHUB_REPO).trim();
  const branch = String(env.GITHUB_BRANCH || "").trim();
  if (!branch) {
    return { items: [], repo, branch: "", stale: true, source: "none", github_error: "Не задана переменная окружения GITHUB_BRANCH" };
  }
  let cached = null;
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(THEMES_CACHE_KEY).first();
    if (row && row.value) cached = JSON.parse(row.value);
  } catch {}
  const sameTarget = cached && (!cached.repo || cached.repo === repo) && (!cached.branch || cached.branch === branch);
  if (!forceRefresh && sameTarget && Array.isArray(cached.items) && cached.items.length && Date.now() - Number(cached.ts || 0) < 300000) {
    return { items: cached.items, repo, branch, cached: true, source: "cache" };
  }

  let themeFiles = null;
  let source = "api";
  let lastErr = "";

  // 1) GitHub REST API: сначала ищем в папке themes/, при отсутствии папки — резервно в корне (theme-*.css)
  try {
    const headers = { "User-Agent": "veyra-ai-worker", "Accept": "application/vnd.github+json" };
    if (env.GITHUB_TOKEN) headers.Authorization = "Bearer " + env.GITHUB_TOKEN;
    const refQuery = "?ref=" + encodeURIComponent(branch);
    const resDir = await fetch(`https://api.github.com/repos/${repo}/contents/${THEME_DIR}${refQuery}`, { headers });
    if (resDir.ok) {
      const files = await resDir.json();
      const found = (Array.isArray(files) ? files : [])
        .filter(f => f && f.type === "file" && THEME_DIR_BASENAME_RE.test(f.name))
        .slice(0, 20)
        .map(f => ({ name: f.path || (THEME_DIR + "/" + f.name), sha: f.sha, download_url: f.download_url }));
      if (found.length) themeFiles = found;
    } else if (resDir.status !== 404) {
      lastErr = "GitHub API " + resDir.status;
    }
    if (!themeFiles && !lastErr) {
      const resRoot = await fetch(`https://api.github.com/repos/${repo}/contents${refQuery}`, { headers });
      if (resRoot.ok) {
        const files = await resRoot.json();
        themeFiles = (Array.isArray(files) ? files : [])
          .filter(f => f && f.type === "file" && THEME_ROOT_BASENAME_RE.test(f.name))
          .slice(0, 20)
          .map(f => ({ name: f.name, sha: f.sha, download_url: f.download_url }));
      } else {
        lastErr = "GitHub API " + resRoot.status;
      }
    }
  } catch (e) {
    lastErr = (e && e.message) || "GitHub API error";
  }

  // 2) Резервный способ без лимита API: сначала themes/, затем корень
  if (!themeFiles) {
    try {
      const found = await listGithubThemesViaWeb(repo, branch, THEME_DIR);
      if (found.length) { themeFiles = found; source = "web"; lastErr = ""; }
    } catch {}
    if (!themeFiles) {
      try {
        themeFiles = await listGithubThemesViaWeb(repo, branch, "");
        source = "web";
        lastErr = "";
      } catch (e) {
        lastErr = (lastErr ? lastErr + "; " : "") + ((e && e.message) || "GitHub Web error");
      }
    }
  }

  if (!themeFiles) {
    if (sameTarget && Array.isArray(cached.items)) {
      return { items: cached.items, repo, branch, stale: true, source: "cache", github_error: lastErr };
    }
    return { items: [], repo, branch, stale: true, source: "none", github_error: lastErr };
  }

  const appUrl = getAppUrl(env);
  const items = await Promise.all(themeFiles.map(async f => {
    const txt = await fetchThemeCssText(repo, branch, f.name, f.download_url, appUrl);
    return parseThemeMeta(f.name, txt, f.sha || String(Date.now()).slice(-8));
  }));

  const ord = t => (t && t.order !== "" && t.order != null && Number.isFinite(Number(t.order))) ? Number(t.order) : 99;
  items.sort((a, b) => (ord(a) - ord(b)) || a.name.localeCompare(b.name, "ru"));
  try {
    await env.DB.prepare(`
      INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
    `).bind(THEMES_CACHE_KEY, JSON.stringify({ ts: Date.now(), repo, branch, items })).run();
  } catch {}

  return { items, repo, branch, cached: false, source };
}
