/* VEYRA worker v25
   Обновление: полная облачная синхронизация через D1 (таблицы user_state и user_chats) —
               настройки, списки моделей, свои endpoint-ы, тумблеры веб-поиска и текстовая история чатов.
   Переключатели (Variables в Cloudflare, все необязательные):
     STRICT_HOLD=0            — вернуть старый резерв 2000 кредитов без оценки запроса
     ENFORCE_MODELS=0         — не проверять белый список моделей
     ENFORCE_CODE_TARGET=1    — персональный код может применить только указанный пользователь
     CRON_BATCHES=N           — сколько пачек рассылки обрабатывать за один запуск cron (по умолчанию 1)
     RATE_LIMITER             — необязательный ratelimit-биндинг Cloudflare */
const ALLOWED_ORIGIN = "https://itsalexoncc-cell.github.io";
const APP_URL = "https://itsalexoncc-cell.github.io/tg-ai-chat/";
const CORS_METHODS = "GET, POST, PUT, DELETE, OPTIONS";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function logErr(where, e) {
  try { console.error("[" + where + "]", (e && e.stack) || (e && e.message) || String(e)); } catch {}
}

function safeEq(a, b) {
  a = String(a || ""); b = String(b || "");
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* Необязательный лимитер: работает только если в wrangler добавлен ratelimit-биндинг RATE_LIMITER, иначе ничего не ограничивает */
async function rateLimited(env, key) {
  try {
    if (!env.RATE_LIMITER || typeof env.RATE_LIMITER.limit !== "function") return false;
    const r = await env.RATE_LIMITER.limit({ key });
    return !!r && r.success === false;
  } catch { return false; }
}

function response(data, status = 200, origin = ALLOWED_ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": CORS_METHODS,
      "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
      "Vary": "Origin"
    }
  });
}

function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value) {
  return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}

function toHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(keyBytes, message) {
  const key = await crypto.subtle.importKey(
    "raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
}

/* Возвращает объект пользователя Telegram (с id) или null */
async function verifyTelegram(initData, botToken) {
  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  const userText = params.get("user");

  if (!receivedHash || !authDate || !userText) return null;
  if (!Number.isFinite(authDate)) return null;

  const now = Math.floor(Date.now() / 1000);
  if (authDate > now + 60 || now - authDate > 86400) return null;

  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = await hmac(
    encoder.encode("WebAppData"),
    encoder.encode(botToken)
  );

  const calculatedHash = toHex(
    await hmac(secretKey, encoder.encode(dataCheckString))
  );

  if (calculatedHash.length !== receivedHash.length) return null;

  let difference = 0;
  for (let i = 0; i < calculatedHash.length; i++) {
    difference |= calculatedHash.charCodeAt(i) ^ receivedHash.charCodeAt(i);
  }
  if (difference !== 0) return null;

  try {
    const user = JSON.parse(userText);
    return user && user.id ? user : null;
  } catch {
    return null;
  }
}

async function authUser(request, env) {
  const initData = request.headers.get("X-Telegram-Init-Data");
  if (!initData) return { error: response({ error: "Откройте приложение через Telegram", code: "need_telegram" }, 401) };
  const user = await verifyTelegram(initData, env.TELEGRAM_BOT_TOKEN);
  if (!user) return { error: response({ error: "Сессия Telegram устарела. Закройте приложение и откройте заново.", code: "session" }, 401) };
  const userId = String(user.id);
  // администратор определяется только здесь: ADMIN_ID задаётся в настройках воркера
  const isAdmin = !!env.ADMIN_ID && userId === String(env.ADMIN_ID).trim();
  return { user, userId, isAdmin };
}

const _encKeyCache = new Map();
function encryptionKey(secret) {
  let p = _encKeyCache.get(secret);
  if (!p) {
    p = deriveEncryptionKey(secret).catch(e => { _encKeyCache.delete(secret); throw e; });
    _encKeyCache.set(secret, p);
  }
  return p;
}

async function deriveEncryptionKey(secret) {
  const material = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("tg-ai-chat-v1"),
      info: encoder.encode("api-key-encryption")
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptKey(value, secret) {
  const key = await encryptionKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(value)
  );

  return {
    encrypted_key: toBase64(new Uint8Array(encrypted)),
    iv: toBase64(iv)
  };
}

async function decryptKey(encrypted, iv, secret) {
  const key = await encryptionKey(secret);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv) },
    key,
    fromBase64(encrypted)
  );
  return decoder.decode(decrypted);
}

function validProvider(provider) {
  return typeof provider === "string" &&
    /^[a-z0-9_-]{1,40}$/.test(provider);
}

/* ---------- схема БД (создаётся автоматически при первом обращении) ---------- */
let schemaReady = false;

async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS users (telegram_user_id TEXT PRIMARY KEY, first_name TEXT, username TEXT, language_code TEXT, blocked INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, last_seen TEXT DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS broadcasts (id TEXT PRIMARY KEY, client_token TEXT UNIQUE, title TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', media TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'sending', total INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at INTEGER NOT NULL, finished_at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS broadcast_recipients (broadcast_id TEXT NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY (broadcast_id, user_id))"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_recipients_status ON broadcast_recipients (broadcast_id, status)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS setup_codes (code TEXT PRIMARY KEY, payload TEXT NOT NULL, iv TEXT NOT NULL, provider TEXT, note TEXT, max_uses INTEGER NOT NULL DEFAULT 1, uses INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_managed (telegram_user_id TEXT PRIMARY KEY, code TEXT, payload TEXT NOT NULL, iv TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_managed_code ON user_managed (code)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, first_name TEXT, username TEXT, type TEXT NOT NULL DEFAULT 'review', text TEXT NOT NULL, anonymous INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'new', created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback (created_at DESC)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_feedback_user_time ON feedback (user_id, created_at)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_balances (telegram_user_id TEXT PRIMARY KEY, balance INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0, total_granted INTEGER NOT NULL DEFAULT 0, total_spent INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS credit_transactions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type TEXT NOT NULL, amount INTEGER NOT NULL, balance_after INTEGER NOT NULL, meta TEXT, created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_tx_user_time ON credit_transactions (user_id, created_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS usage_logs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, credits_charged INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ok', created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_usage_user_time ON usage_logs (user_id, created_at DESC)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_usage_time ON usage_logs (created_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS model_pricing (model TEXT PRIMARY KEY, price_in REAL NOT NULL DEFAULT 1, price_out REAL NOT NULL DEFAULT 1, cost_in_usd REAL NOT NULL DEFAULT 0, cost_out_usd REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, package_id TEXT NOT NULL, credits INTEGER NOT NULL, stars INTEGER NOT NULL, usd_value REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', is_test INTEGER NOT NULL DEFAULT 0, tg_charge_id TEXT, created_at INTEGER NOT NULL, paid_at INTEGER)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_payments_user_time ON payments (user_id, created_at DESC)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_payments_status_time ON payments (status, created_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS patch_history (id TEXT PRIMARY KEY, message TEXT NOT NULL, commit_sha TEXT, parent_sha TEXT, files TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'applied', created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_keys (telegram_user_id TEXT NOT NULL, provider TEXT NOT NULL, encrypted_key TEXT NOT NULL, iv TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (telegram_user_id, provider))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS setup_redemptions (code TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (code, user_id))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_state (telegram_user_id TEXT PRIMARY KEY, payload TEXT NOT NULL, iv TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_chats (telegram_user_id TEXT NOT NULL, chat_id TEXT NOT NULL, payload TEXT NOT NULL, iv TEXT NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (telegram_user_id, chat_id))"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_user_chats_user_time ON user_chats (telegram_user_id, updated_at DESC)")
  ]);
  // однократный перенос уже существующих пользователей (у кого сохранены ключи)
  try {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO users (telegram_user_id) SELECT DISTINCT telegram_user_id FROM user_keys"
    ).run();
  } catch {}
  // миграции для уже существующей таблицы setup_codes
  try { await env.DB.prepare("ALTER TABLE setup_codes ADD COLUMN target_user_id TEXT").run(); } catch {}
  try { await env.DB.prepare("ALTER TABLE setup_codes ADD COLUMN request_id TEXT").run(); } catch {}
  try { await env.DB.prepare("ALTER TABLE setup_codes ADD COLUMN initial_credits INTEGER NOT NULL DEFAULT 0").run(); } catch {}
  // однократная очистка старых записей балансов @itsalexon и @tvoipupsik8 и синхронизация total_granted
  try {
    const cleaned = await env.DB.prepare("SELECT value FROM app_config WHERE key = 'cleanup_v14_legacy_balances'").first();
    if (!cleaned) {
      const { results: legacyU } = await env.DB.prepare(
        "SELECT telegram_user_id FROM users WHERE LOWER(REPLACE(COALESCE(username, ''), '@', '')) IN ('itsalexon', 'tvoipupsik8')"
      ).all();
      const cOps = [
        env.DB.prepare("INSERT OR REPLACE INTO app_config (key, value, updated_at) VALUES ('cleanup_v14_legacy_balances', '1', CURRENT_TIMESTAMP)")
      ];
      for (const u of (legacyU || [])) {
        cOps.push(env.DB.prepare("DELETE FROM user_balances WHERE telegram_user_id = ?").bind(u.telegram_user_id));
        cOps.push(env.DB.prepare("DELETE FROM credit_transactions WHERE user_id = ?").bind(u.telegram_user_id));
        cOps.push(env.DB.prepare("DELETE FROM user_managed WHERE telegram_user_id = ?").bind(u.telegram_user_id));
      }
      cOps.push(env.DB.prepare("UPDATE user_balances SET total_granted = balance + total_spent WHERE total_granted > balance + total_spent"));
      await env.DB.batch(cOps);
    }
  } catch {}
  // однократное заполнение списка уже выполненных активаций (чтобы старые коды нельзя было применить повторно ради кредитов)
  try {
    const bf = await env.DB.prepare("SELECT value FROM app_config WHERE key = 'backfill_redemptions_v22'").first();
    if (!bf) {
      await env.DB.batch([
        env.DB.prepare("INSERT OR IGNORE INTO setup_redemptions (code, user_id, created_at) SELECT code, telegram_user_id, updated_at FROM user_managed WHERE code IS NOT NULL AND code != ''"),
        env.DB.prepare(
          "INSERT OR IGNORE INTO setup_redemptions (code, user_id, created_at) " +
          "SELECT c, user_id, created_at FROM (SELECT CASE WHEN json_valid(meta) THEN json_extract(meta, '$.code') END AS c, user_id, created_at FROM credit_transactions WHERE type = 'grant') WHERE c IS NOT NULL AND c != ''"
        ),
        env.DB.prepare("INSERT OR REPLACE INTO app_config (key, value, updated_at) VALUES ('backfill_redemptions_v22', '1', CURRENT_TIMESTAMP)")
      ]);
    }
  } catch (e) { logErr("schema.backfill", e); }
  schemaReady = true;
}

/* Регистрация / обновление пользователя при каждом запуске Mini App */
async function touchUser(env, user) {
  await ensureSchema(env);
  await env.DB.prepare(`
    INSERT INTO users (telegram_user_id, first_name, username, language_code, blocked, created_at, last_seen)
    VALUES (?, ?, ?, ?, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT(telegram_user_id) DO UPDATE SET
      first_name = excluded.first_name,
      username = excluded.username,
      language_code = excluded.language_code,
      blocked = 0,
      last_seen = CURRENT_TIMESTAMP
    WHERE users.blocked != 0
       OR users.last_seen IS NULL
       OR users.last_seen < datetime('now', '-10 minutes')
       OR COALESCE(users.first_name, '') != COALESCE(excluded.first_name, '')
       OR COALESCE(users.username, '') != COALESCE(excluded.username, '')
       OR COALESCE(users.language_code, '') != COALESCE(excluded.language_code, '')
  `).bind(
    String(user.id),
    user.first_name || null,
    user.username || null,
    user.language_code || null
  ).run();
}

/* ---------- базовый системный промпт и настройки уведомлений админа ---------- */
const SYSTEM_PROMPT_KEY = "system_prompt";
const SYSTEM_PROMPT_MAX = 4000;
const ADMIN_NOTIFY_KEY = "admin_notify";
const DEF_CODE_REQ_TEXT = "Заявка на получение кода быстрой настройки";

async function getAdminNotify(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM app_config WHERE key = ?"
    ).bind(ADMIN_NOTIFY_KEY).first();
    if (!row || !row.value) return { req: true, rev: true };
    const j = JSON.parse(row.value);
    return { req: j.req !== false, rev: j.rev !== false };
  } catch {
    return { req: true, rev: true };
  }
}

async function notifyAdminFeedback(env, { type, text, anonymous, userId, fullName, username }) {
  const adminId = env.ADMIN_ID ? String(env.ADMIN_ID).trim() : "";
  if (!adminId) return;
  const cfg = await getAdminNotify(env);
  const isReq = type === "code";
  if (isReq && !cfg.req) return;
  if (!isReq && !cfg.rev) return;

  const head = isReq
    ? "🔑 <b>Новая заявка на код</b>"
    : type === "bug"
      ? "🐞 <b>Сообщение об ошибке</b>"
      : type === "idea"
        ? "💡 <b>Новое предложение</b>"
        : "💬 <b>Новый отзыв</b>";

  let who = "Анонимно";
  if (!anonymous) {
    const parts = [];
    if (fullName) parts.push(escHtml(fullName));
    if (username) parts.push("@" + escHtml(String(username).replace(/^@/, "")));
    if (userId) parts.push("ID <code>" + escHtml(userId) + "</code>");
    who = parts.length ? parts.join(" · ") : "Пользователь";
  }

  const lines = [head, "👤 " + who];
  const cleanText = String(text || "").trim();
  if (cleanText && (!isReq || cleanText !== DEF_CODE_REQ_TEXT)) {
    const cut = cleanText.length > 1200 ? cleanText.slice(0, 1200) + "…" : cleanText;
    lines.push("", escHtml(cut));
  }

  const webAppUrl = APP_URL + "?startapp=" + (isReq ? "admin_req" : "admin_rev");
  const btnText = isReq ? "Открыть заявки" : "Открыть отзывы";

  await tgCall(env, "sendMessage", {
    chat_id: adminId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: btnText, web_app: { url: webAppUrl } }]]
    }
  });
}

/* ---------- сезонное оформление (автоподхват *.css из папки themes/ на GitHub) ---------- */
const GITHUB_REPO = "itsalexoncc-cell/tg-ai-chat";
const THEME_DIR = "themes";
const SEASON_THEME_KEY = "seasonal_theme";
const THEMES_CACHE_KEY = "seasonal_themes_cache";
const THEME_FILE_RE = /^(?:themes\/[a-z0-9_-]{1,50}\.css|theme-[a-z0-9_-]{1,50}\.css)$/i;
const THEME_DIR_BASENAME_RE = /^[a-z0-9_-]{1,50}\.css$/i;
const THEME_ROOT_BASENAME_RE = /^theme-[a-z0-9_-]{1,50}\.css$/i;
const THEME_EFFECTS = new Set([
  "none", "snow", "petals", "leaves", "stars", "rain",
  "halloween", "easter", "solstice"
]);

async function getActiveSeasonalTheme(env) {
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

function parseThemeMeta(file, cssText, sha) {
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

async function fetchThemeCssText(repo, branch, file, downloadUrl) {
  const urls = [];
  if (downloadUrl) urls.push(downloadUrl);
  const encFile = String(file || "").split("/").map(encodeURIComponent).join("/");
  urls.push(`https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch || "main")}/${encFile}`);
  urls.push(APP_URL + encFile + "?t=" + Date.now());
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

async function listGithubThemes(env, forceRefresh) {
  const repo = String(env.GITHUB_REPO || GITHUB_REPO).trim();
  const branch = String(env.GITHUB_BRANCH || "main").trim();
  let cached = null;
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(THEMES_CACHE_KEY).first();
    if (row && row.value) cached = JSON.parse(row.value);
  } catch {}
  if (!forceRefresh && cached && Array.isArray(cached.items) && cached.items.length && Date.now() - Number(cached.ts || 0) < 300000) {
    return { items: cached.items, repo, cached: true, source: "cache" };
  }

  let themeFiles = null;
  let source = "api";
  let lastErr = "";

  // 1) GitHub REST API: сначала ищем в папке themes/, при отсутствии папки — резервно в корне (theme-*.css)
  try {
    const headers = { "User-Agent": "veyra-ai-worker", "Accept": "application/vnd.github+json" };
    if (env.GITHUB_TOKEN) headers.Authorization = "Bearer " + env.GITHUB_TOKEN;
    const refQuery = branch ? ("?ref=" + encodeURIComponent(branch)) : "";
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
    if (cached && Array.isArray(cached.items)) {
      return { items: cached.items, repo, stale: true, source: "cache", github_error: lastErr };
    }
    return { items: [], repo, stale: true, source: "none", github_error: lastErr };
  }

  const items = await Promise.all(themeFiles.map(async f => {
    const txt = await fetchThemeCssText(repo, branch, f.name, f.download_url);
    return parseThemeMeta(f.name, txt, f.sha || String(Date.now()).slice(-8));
  }));

  items.sort((a, b) => (Number(a.order || 99) - Number(b.order || 99)) || a.name.localeCompare(b.name, "ru"));
  try {
    await env.DB.prepare(`
      INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
    `).bind(THEMES_CACHE_KEY, JSON.stringify({ ts: Date.now(), items })).run();
  } catch {}

  return { items, repo, cached: false, source };
}

async function handleThemes(request, env, url) {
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
    return response({ error: (e && e.message) || "Server error" }, 500);
  }
}

async function handleConfig(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;

    await ensureSchema(env);

    // GET /config — для всех пользователей приложения (заодно регистрируем пользователя)
    if (url.pathname === "/config") {
      if (request.method !== "GET") return response({ error: "Method not allowed" }, 405);
      try { await touchUser(env, a.user); } catch {}
      const [row, seasonalTheme] = await Promise.all([
        env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(SYSTEM_PROMPT_KEY).first(),
        getActiveSeasonalTheme(env)
      ]);
      const out = { system_prompt: row ? row.value : null, seasonal_theme: seasonalTheme, admin: a.isAdmin };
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
        const body = await request.json();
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
      const body = await request.json();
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
    return response({ error: "Server error" }, 500);
  }
}

/* =====================================================================
   РАССЫЛКИ
   ===================================================================== */
const MAX_MEDIA = 10;
const PHOTO_MAX = 10 * 1024 * 1024;
const VIDEO_MAX = 45 * 1024 * 1024;
const CAPTION_MAX = 1024;
const TEXT_MAX = 4000;
const CHUNK = 10;            // сколько пользователей обрабатываем параллельно
const MSG_PER_SEC = 25;      // запас от лимита Telegram (~30 сообщений/с)
const BATCH_DEFAULT = 20;    // пользователей за один вызов /run (укладывается в 50 подзапросов бесплатного плана)

const escHtml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* Мини-разметка: **жирный**, *курсив*, `код`, [ссылка](https://…) → HTML Telegram.
   Клиент использует ту же логику для предпросмотра. */
function toHtml(src) {
  const codes = [];
  let s = String(src || "").replace(/`([^`\n]+)`/g, (m, c) => {
    codes.push(c);
    return "\u0000" + (codes.length - 1) + "\u0000";
  });
  s = escHtml(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, "$1<i>$2</i>")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, t, u) =>
      '<a href="' + u.replace(/"/g, "&quot;") + '">' + t + "</a>");
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => "<code>" + escHtml(codes[+i]) + "</code>");
}

function composeHtml(title, text) {
  return ((title ? "<b>" + escHtml(title) + "</b>\n\n" : "") + toHtml(text)).trim();
}

function parseContent(body) {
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

async function tgCall(env, method, body) {
  let res;
  try {
    res = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/" + method,
      body instanceof FormData
        ? { method: "POST", body }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { ok: false, error_code: 0, description: "network error" };
  }
  try {
    return await res.json();
  } catch {
    return { ok: false, error_code: res.status, description: "bad response" };
  }
}

const R = r => ({
  ok: !!r.ok,
  code: r.error_code || 0,
  desc: r.description || "",
  retry: (r.parameters && r.parameters.retry_after) || 0
});

/* Отправка одного уведомления в один чат: текст, одно медиа или альбом */
async function sendToChat(env, chatId, html, media) {
  if (!media.length) {
    return R(await tgCall(env, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" }));
  }
  const withCaption = !!html && html.length <= CAPTION_MAX;
  const cap = withCaption ? { caption: html, parse_mode: "HTML" } : {};
  let r;
  if (media.length === 1) {
    const m = media[0];
    r = await tgCall(env, m.type === "video" ? "sendVideo" : "sendPhoto",
      Object.assign({ chat_id: chatId, [m.type === "video" ? "video" : "photo"]: m.id }, cap));
  } else {
    r = await tgCall(env, "sendMediaGroup", {
      chat_id: chatId,
      media: media.map((m, i) => Object.assign({ type: m.type, media: m.id }, i === 0 ? cap : {}))
    });
  }
  let out = R(r);
  if (out.ok && html && !withCaption) {
    out = R(await tgCall(env, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" }));
  }
  return out;
}

function pub(b) {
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

async function getBroadcast(env, id) {
  const b = await env.DB.prepare(
    "SELECT id, title, text, media, status, total, sent, failed, blocked, last_error, created_at, finished_at FROM broadcasts WHERE id = ?"
  ).bind(id).first();
  return b ? pub(b) : null;
}

/* Один шаг рассылки. Блокировка (lock_until) не даёт двум вызовам обрабатывать одну рассылку одновременно. */
async function runBatch(env, id) {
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

async function createBroadcast(env, body) {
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

async function uploadMedia(request, env, adminId) {
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file !== "object" || !file.size) return response({ error: "Файл не получен" }, 400);

  const isVideo = /^video\//.test(file.type);
  const isPhoto = /^image\/(jpeg|png)$/.test(file.type);
  if (!isVideo && !isPhoto) return response({ error: "Поддерживаются JPEG, PNG и MP4" }, 400);
  if (file.size > (isVideo ? VIDEO_MAX : PHOTO_MAX)) {
    return response({ error: isVideo ? "Видео больше 45 МБ" : "Фото больше 10 МБ" }, 400);
  }

  // Загружаем файл в чат администратора, чтобы получить file_id, и сразу удаляем сообщение.
  // Дальше рассылка использует только file_id — файл не передаётся повторно.
  const fd = new FormData();
  fd.append("chat_id", adminId);
  fd.append("disable_notification", "true");
  fd.append(isVideo ? "video" : "photo", file, file.name || (isVideo ? "video.mp4" : "photo.jpg"));
  if (isVideo) fd.append("supports_streaming", "true");

  const r = await tgCall(env, isVideo ? "sendVideo" : "sendPhoto", fd);
  if (!r.ok) return response({ error: "Telegram: " + (r.description || "ошибка загрузки") }, 400);

  const msg = r.result;
  const fileId = isVideo ? msg.video.file_id : msg.photo[msg.photo.length - 1].file_id;
  await tgCall(env, "deleteMessage", { chat_id: adminId, message_id: msg.message_id });
  return response({ id: fileId, type: isVideo ? "video" : "photo" });
}

async function handleAdmin(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);
    await ensureSchema(env);

    const p = url.pathname, m = request.method;

    if (p === "/admin/media" && m === "POST") return await uploadMedia(request, env, a.userId);

    if (p === "/admin/broadcasts/test" && m === "POST") {
      const c = parseContent(await request.json());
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
      return await createBroadcast(env, await request.json());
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
    return response({ error: "Server error: " + ((e && e.message) || "unknown") }, 500);
  }
}

/* Webhook бота: /start (приветственный бонус 200 000 VEYRA Credits + кнопка «Получить»),
   callback_query (заявка на бонус админу), my_chat_member (отслеживание блокировок).
   Включается, если задан секрет WEBHOOK_SECRET. */
const WELCOME_BONUS_CREDITS = 200000;
const WELCOME_BONUS_TEXT = "Заявка на приветственный бонус 200 000 VEYRA Credits";

async function sendStartMessage(env, chatId, user) {
  const uid = String(user.id);
  const managed = await env.DB.prepare("SELECT 1 AS x FROM user_managed WHERE telegram_user_id = ?").bind(uid).first();
  const bal = await env.DB.prepare("SELECT balance, total_granted FROM user_balances WHERE telegram_user_id = ?").bind(uid).first();
  const hasAccess = !!managed || (bal && Number(bal.total_granted) > 0);

  if (hasAccess) {
    const lines = ["👋 <b>Добро пожаловать в VEYRA AI!</b>"];
    if (bal) lines.push("", "Ваш баланс: <b>" + Number(bal.balance || 0).toLocaleString("ru-RU") + " VEYRA Credits</b>");
    lines.push("", "Нажмите кнопку ниже, чтобы открыть приложение.");
    await tgCall(env, "sendMessage", {
      chat_id: chatId,
      text: lines.join("\n"),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: APP_URL } }]] }
    });
    return;
  }

  const pendingReq = await env.DB.prepare(
    "SELECT id FROM feedback WHERE user_id = ? AND type = 'code' AND status != 'read' LIMIT 1"
  ).bind(uid).first();

  if (pendingReq) {
    await tgCall(env, "sendMessage", {
      chat_id: chatId,
      text: "🎁 <b>Заявка на приветственный бонус 200 000 VEYRA Credits уже отправлена!</b>\n\nКак только доступ будет готов, бот пришлёт его сюда в чат.",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: APP_URL } }]] }
    });
    return;
  }

  await tgCall(env, "sendMessage", {
    chat_id: chatId,
    text: "✨ <b>Добро пожаловать в VEYRA AI!</b>\n\nПолучи приветственный бонус — <b>200 000 VEYRA Credits</b>.\n\nНажми кнопку <b>«Получить»</b> ниже, чтобы отправить заявку и получить персональный доступ.",
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: "🎁 Получить", callback_data: "claim_welcome_bonus" }],
        [{ text: "Открыть VEYRA AI", web_app: { url: APP_URL } }]
      ]
    }
  });
}

async function handleWelcomeBonusClaim(env, cq) {
  const u = cq.from;
  if (!u || !u.id) return;
  const uid = String(u.id);
  await touchUser(env, u);

  const managed = await env.DB.prepare("SELECT 1 AS x FROM user_managed WHERE telegram_user_id = ?").bind(uid).first();
  const bal = await env.DB.prepare("SELECT total_granted FROM user_balances WHERE telegram_user_id = ?").bind(uid).first();
  if (managed || (bal && Number(bal.total_granted) > 0)) {
    await tgCall(env, "answerCallbackQuery", {
      callback_query_id: cq.id,
      text: "Приветственный бонус уже активирован на вашем аккаунте.",
      show_alert: true
    });
    return;
  }

  const existing = await env.DB.prepare(
    "SELECT id, created_at, status FROM feedback WHERE user_id = ? AND type = 'code' ORDER BY created_at DESC LIMIT 1"
  ).bind(uid).first();
  const now = Date.now();
  if (existing && (existing.status !== "read" || now - Number(existing.created_at) < 24 * 3600 * 1000)) {
    await tgCall(env, "answerCallbackQuery", {
      callback_query_id: cq.id,
      text: "Ваша заявка уже отправлена! Как только доступ будет готов, бот пришлёт его сюда.",
      show_alert: true
    });
    return;
  }

  const id = crypto.randomUUID();
  const fullName = [u.first_name, u.last_name].filter(Boolean).join(" ").slice(0, 120) || null;
  const username = u.username ? String(u.username).slice(0, 64) : null;

  await env.DB.prepare(
    "INSERT INTO feedback (id, user_id, first_name, username, type, text, anonymous, status, created_at) VALUES (?, ?, ?, ?, 'code', ?, 0, 'new', ?)"
  ).bind(id, uid, fullName, username, WELCOME_BONUS_TEXT, now).run();

  try {
    await notifyAdminFeedback(env, {
      type: "code",
      text: WELCOME_BONUS_TEXT,
      anonymous: false,
      userId: uid,
      fullName,
      username
    });
  } catch {}

  await tgCall(env, "answerCallbackQuery", {
    callback_query_id: cq.id,
    text: "Заявка на 200 000 VEYRA Credits отправлена!"
  });

  if (cq.message && cq.message.chat && cq.message.message_id) {
    await tgCall(env, "editMessageText", {
      chat_id: cq.message.chat.id,
      message_id: cq.message.message_id,
      text: "✅ <b>Заявка на приветственный бонус 200 000 VEYRA Credits отправлена!</b>\n\nОжидайте — скоро бот пришлёт вам персональный доступ прямо в этот чат.",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: APP_URL } }]] }
    });
  }
}

async function handleWebhook(request, env) {
  if (!env.WEBHOOK_SECRET || request.method !== "POST") return new Response("Not found", { status: 404 });
  if (!safeEq(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.WEBHOOK_SECRET)) {
    return new Response("Forbidden", { status: 403 });
  }
  let upd = null;
  try {
    upd = await request.json();
    await ensureSchema(env);

    const pcq = upd.pre_checkout_query;
    if (pcq && pcq.id) {
      await handlePreCheckoutQuery(env, pcq);
      return new Response("ok");
    }

    const cq = upd.callback_query;
    if (cq && cq.data === "claim_welcome_bonus") {
      await handleWelcomeBonusClaim(env, cq);
      return new Response("ok");
    }

    const msg = upd.message;
    if (msg && msg.chat && msg.chat.type === "private" && msg.from && !msg.from.is_bot) {
      try { await touchUser(env, msg.from); } catch (e) { logErr("webhook.touchUser", e); }
      if (msg.successful_payment) {
        try {
          await handleSuccessfulPayment(env, msg);
        } catch (e) {
          logErr("webhook.payment", e);
          return new Response("payment error", { status: 500 });   // Telegram повторит доставку; обработка идемпотентна
        }
        return new Response("ok");
      }
      if (typeof msg.text === "string" && /^\/start(\s|$)/i.test(msg.text.trim())) {
        await sendStartMessage(env, msg.chat.id, msg.from);
      }
    }

    const mc = upd.my_chat_member;
    if (mc && mc.chat && mc.chat.type === "private" && mc.new_chat_member) {
      const st = mc.new_chat_member.status;
      if (st === "kicked") {
        await env.DB.prepare("UPDATE users SET blocked = 1 WHERE telegram_user_id = ?").bind(String(mc.chat.id)).run();
      } else if (st === "member") {
        await touchUser(env, mc.from);
      }
    }
  } catch (e) {
    logErr("webhook", e);
    if (upd && upd.message && upd.message.successful_payment) return new Response("error", { status: 500 });
  }
  return new Response("ok");
}

/* =====================================================================
   БЫСТРАЯ НАСТРОЙКА (коды)
   ===================================================================== */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function genCode() {
  const b = crypto.getRandomValues(new Uint8Array(10));
  let s = "";
  for (const x of b) s += CODE_ALPHABET[x % 32];
  return s.slice(0, 5) + "-" + s.slice(5);
}
function normCode(v) {
  const s = String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length === 10 ? s.slice(0, 5) + "-" + s.slice(5) : "";
}

/* =====================================================================
   СКРЫТОЕ СИСТЕМНОЕ ПОДКЛЮЧЕНИЕ (ключ никогда не уходит в браузер)
   ===================================================================== */
const PROVIDER_META = {
  openai:     { type: "oai",       base: "https://api.openai.com/v1" },
  anthropic:  { type: "anthropic", base: "https://api.anthropic.com" },
  gemini:     { type: "gemini",    base: "https://generativelanguage.googleapis.com/v1beta" },
  deepseek:   { type: "oai",       base: "https://api.deepseek.com" },
  openrouter: { type: "oai",       base: "https://openrouter.ai/api/v1" },
  xai:        { type: "oai",       base: "https://api.x.ai/v1" },
  mistral:    { type: "oai",       base: "https://api.mistral.ai/v1" },
  groq:       { type: "oai",       base: "https://api.groq.com/openai/v1" }
};
const PROXY_MAX_BODY = 30 * 1024 * 1024;

/* Читает тело запроса, не превышая max байт. Возвращает ArrayBuffer или null, если тело больше лимита. */
async function readLimited(request, max) {
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { try { await reader.cancel(); } catch {} return null; }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out.buffer;
}

/* =====================================================================
   СИСТЕМА БАЛАНСА VEYRA CREDITS И API GATEWAY
   ===================================================================== */
const HOLD_AMOUNT = 2000;
const STALE_HOLD_MS = 600000;
const PARSE_MAX = 2 * 1024 * 1024;     // тело больше этого размера не разбирается целиком (вложения)
const BIG_BODY_EST_TOKENS = 20000;     // оценка входа для больших запросов с вложениями
const DEFAULT_OUT_EST = 2000;          // оценка вывода, если клиент не передал max_tokens
const STREAM_USAGE_PROVS = new Set(["openai", "deepseek", "openrouter", "groq", "xai", "mistral"]);

/* то, что можно показать клиенту: без ключа и без адреса */
function managedMeta(d) {
  const ic = Math.max(0, Number(d.initial_credits != null ? d.initial_credits : d.limit) || 0);
  return {
    provider: d.provider,
    name: d.name || "",
    limit: ic,
    initial_credits: ic,
    models: Array.isArray(d.models) ? d.models : []
  };
}

async function getUserCredits(env, userId, managedData) {
  const row = await env.DB.prepare(
    "SELECT balance, reserved, total_granted, total_spent, updated_at FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();
  if (row) {
    const stale = Number(row.reserved) > 0 && Date.now() - Number(row.updated_at || 0) > STALE_HOLD_MS;
    const reserved = stale ? 0 : Math.max(0, Number(row.reserved) || 0);
    const balance = Math.max(0, Number(row.balance) || 0);
    return {
      enabled: true,
      balance,
      reserved,
      available: Math.max(0, balance - reserved),
      total_granted: Math.max(0, Number(row.total_granted) || 0),
      total_spent: Math.max(0, Number(row.total_spent) || 0)
    };
  }
  const initCr = managedData ? Math.max(0, Number(managedData.initial_credits != null ? managedData.initial_credits : managedData.limit) || 0) : 0;
  if (initCr > 0) {
    return { enabled: true, balance: initCr, reserved: 0, available: initCr, total_granted: initCr, total_spent: 0 };
  }
  return { enabled: false, balance: 0, reserved: 0, available: 0, total_granted: 0, total_spent: 0 };
}

async function grantUserCredits(env, userId, amount, type, metaObj) {
  const add = Math.max(0, Math.round(Number(amount) || 0));
  if (!add) return await getUserCredits(env, userId, null);
  const now = Date.now();
  // баланс и запись в журнал — одной транзакцией
  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, updated_at)
      VALUES (?, ?, 0, ?, 0, ?)
      ON CONFLICT(telegram_user_id) DO UPDATE SET
        balance = balance + excluded.balance,
        total_granted = total_granted + excluded.total_granted,
        updated_at = excluded.updated_at
    `).bind(userId, add, add, now),
    env.DB.prepare(
      "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, ?, ?, (SELECT balance FROM user_balances WHERE telegram_user_id = ?), ?, ?)"
    ).bind(crypto.randomUUID(), userId, type || "grant", add, userId, JSON.stringify(metaObj || {}), now)
  ]);
  return await getUserCredits(env, userId, null);
}

async function reserveCredits(env, userId, managedData, want, minNeeded) {
  const now = Date.now();
  let row = await env.DB.prepare(
    "SELECT balance, reserved, updated_at FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();

  if (!row) {
    const initCr = Math.max(0, Number(managedData.initial_credits != null ? managedData.initial_credits : managedData.limit) || 0);
    if (initCr <= 0 && !managedData.billing) return { enabled: false, hold: 0 };
    await env.DB.prepare(
      "INSERT OR IGNORE INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, updated_at) VALUES (?, ?, 0, ?, 0, ?)"
    ).bind(userId, initCr, initCr, now).run();
    row = await env.DB.prepare(
      "SELECT balance, reserved, updated_at FROM user_balances WHERE telegram_user_id = ?"
    ).bind(userId).first();
  }
  if (!row) return { enabled: false, hold: 0 };

  // сбрасываем зависший резерв, если предыдущий поток оборвался аварийно
  if (Number(row.reserved) > 0 && now - Number(row.updated_at || 0) > STALE_HOLD_MS) {
    await env.DB.prepare("UPDATE user_balances SET reserved = 0, updated_at = ? WHERE telegram_user_id = ?").bind(now, userId).run();
    row.reserved = 0;
  }

  const balance = Math.max(0, Number(row.balance) || 0);
  const avail = balance - Math.max(0, Number(row.reserved) || 0);
  if (avail <= 0) return { enabled: true, insufficient: true, balance, hold: 0 };

  // не хватает даже на вход запроса — отказываем заранее, а не уходим в минус за счёт владельца ключа
  if (minNeeded > 0 && avail < minNeeded) return { enabled: true, insufficient: true, balance, hold: 0 };
  const hold = Math.min(Math.max(HOLD_AMOUNT, Number(want) || 0), Math.max(1, avail));
  const claim = await env.DB.prepare(
    "UPDATE user_balances SET reserved = reserved + ?, updated_at = ? WHERE telegram_user_id = ? AND (balance - reserved) >= ?"
  ).bind(hold, now, userId, hold).run();

  if (!claim.meta || !claim.meta.changes) {
    const fresh = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
    return { enabled: true, insufficient: true, balance: fresh ? Math.max(0, Number(fresh.balance) || 0) : 0, hold: 0 };
  }
  return { enabled: true, insufficient: false, balance, hold, available: avail };
}

async function releaseHold(env, userId, hold) {
  if (!hold || hold <= 0) return;
  try {
    await env.DB.prepare(
      "UPDATE user_balances SET reserved = MAX(0, reserved - ?), updated_at = ? WHERE telegram_user_id = ?"
    ).bind(hold, Date.now(), userId).run();
  } catch {}
}

let _priceCache = { ts: 0, map: null };
/* Множитель кредитов за токен для модели. Если модели нет в таблице model_pricing — 1:1, как раньше. */
async function getModelPrice(env, model) {
  try {
    const now = Date.now();
    if (!_priceCache.map || now - _priceCache.ts > 60000) {
      const { results } = await env.DB.prepare("SELECT model, price_in, price_out FROM model_pricing").all();
      const map = new Map();
      for (const r of (results || [])) {
        const pi = Number(r.price_in), po = Number(r.price_out);
        map.set(String(r.model), { in: Number.isFinite(pi) && pi >= 0 ? pi : 1, out: Number.isFinite(po) && po >= 0 ? po : 1 });
      }
      _priceCache = { ts: now, map };
    }
    const hit = _priceCache.map.get(String(model || ""));
    if (hit) return hit;
  } catch (e) { logErr("price", e); }
  return { in: 1, out: 1 };
}

async function settleUsage(env, { userId, hold, provider, model, promptTokens, completionTokens, reqChars, outChars, gotUsage, status }) {
  try {
    let inTok = Math.max(0, Math.round(Number(promptTokens) || 0));
    let outTok = Math.max(0, Math.round(Number(completionTokens) || 0));
    if (!gotUsage && inTok === 0 && outTok === 0) {
      if (!outChars) {
        await releaseHold(env, userId, hold);
        return;
      }
      inTok = Math.max(1, Math.ceil((reqChars || 0) / 4));
      outTok = Math.max(1, Math.ceil(outChars / 4));
    }
    // Базовый расход всегда 1:1 (1 токен провайдера = 1 VEYRA Credit)
    const pr = await getModelPrice(env, model);
    const credits = Math.max(1, Math.ceil(inTok * pr.in + outTok * pr.out));
    const pw = await getProviderWallet(env);
    const costUsd = ((inTok + outTok) * (pw.cost_per_1m_usd || 0)) / 1e6;
    const now = Date.now();

    await env.DB.prepare(
      "UPDATE user_balances SET balance = MAX(0, balance - ?), reserved = MAX(0, reserved - ?), total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
    ).bind(credits, Math.max(0, hold || 0), credits, now, userId).run();

    const row = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
    const balAfter = row ? Math.max(0, Number(row.balance) || 0) : 0;

    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO usage_logs (id, user_id, provider, model, prompt_tokens, completion_tokens, credits_charged, cost_usd, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), userId, String(provider || ""), String(model || ""), inTok, outTok, credits, costUsd, status || "ok", now),
      env.DB.prepare(
        "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'spend', ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), userId, -credits, balAfter, JSON.stringify({ provider, model, in: inTok, out: outTok }), now)
    ]);
  } catch (e) {
    logErr("settleUsage", e);
    await releaseHold(env, userId, hold);
  }
}

function extractUsageFromEvent(j, providerType, acc) {
  if (!j || typeof j !== "object") return;
  if (providerType === "anthropic") {
    if (j.type === "message_start" && j.message && j.message.usage) {
      const u = j.message.usage;
      acc.inTok = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
      acc.got = true;
    } else if (j.type === "message_delta" && j.usage) {
      acc.outTok = Number(j.usage.output_tokens) || acc.outTok;
      acc.got = true;
    } else if (j.type === "content_block_delta" && j.delta && typeof j.delta.text === "string") {
      acc.outChars += j.delta.text.length;
    }
  } else if (providerType === "gemini") {
    if (j.usageMetadata) {
      acc.inTok = Number(j.usageMetadata.promptTokenCount) || acc.inTok;
      acc.outTok = (Number(j.usageMetadata.candidatesTokenCount) || 0) + (Number(j.usageMetadata.thoughtsTokenCount) || 0);
      acc.got = true;
    }
    const parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
    if (Array.isArray(parts)) {
      for (const p of parts) if (p && typeof p.text === "string") acc.outChars += p.text.length;
    }
  } else {
    if (j.usage && (j.usage.prompt_tokens != null || j.usage.input_tokens != null)) {
      acc.inTok = Number(j.usage.prompt_tokens != null ? j.usage.prompt_tokens : j.usage.input_tokens) || acc.inTok;
      acc.outTok = Number(j.usage.completion_tokens != null ? j.usage.completion_tokens : j.usage.output_tokens) || acc.outTok;
      acc.got = true;
    }
    if (j.type === "response.completed" && j.response && j.response.usage) {
      const u = j.response.usage;
      acc.inTok = Number(u.input_tokens != null ? u.input_tokens : u.prompt_tokens) || acc.inTok;
      acc.outTok = Number(u.output_tokens != null ? u.output_tokens : u.completion_tokens) || acc.outTok;
      acc.got = true;
    } else if (j.type === "response.output_text.delta" && typeof j.delta === "string") {
      acc.outChars += j.delta.length;
    } else if (j.type === "message.output.delta" && j.content != null) {
      if (typeof j.content === "string") acc.outChars += j.content.length;
      else if (Array.isArray(j.content)) {
        for (const x of j.content) if (x && typeof x.text === "string") acc.outChars += x.text.length;
      } else if (typeof j.content.text === "string") acc.outChars += j.content.text.length;
    }
    if (Array.isArray(j.outputs)) {
      for (const o of j.outputs) {
        if (!o || o.type !== "message.output") continue;
        if (typeof o.content === "string") acc.outChars += o.content.length;
        else if (Array.isArray(o.content)) {
          for (const x of o.content) if (x && typeof x.text === "string") acc.outChars += x.text.length;
        }
      }
    }
    if (Array.isArray(j.output)) {
      for (const o of j.output) {
        if (!o || !Array.isArray(o.content)) continue;
        for (const x of o.content) if (x && typeof x.text === "string") acc.outChars += x.text.length;
      }
    }
    const ch = j.choices && j.choices[0];
    if (ch) {
      const dl = ch.delta || ch.message || {};
      if (typeof dl.content === "string") acc.outChars += dl.content.length;
      else if (Array.isArray(dl.content)) {
        for (const x of dl.content) if (x && typeof x.text === "string") acc.outChars += x.text.length;
      }
      if (typeof dl.reasoning_content === "string") acc.outChars += dl.reasoning_content.length;
    }
  }
}

async function loadManaged(env, userId) {
  const row = await env.DB.prepare(
    "SELECT payload, iv FROM user_managed WHERE telegram_user_id = ?"
  ).bind(userId).first();
  if (!row) return null;
  try {
    return JSON.parse(await decryptKey(row.payload, row.iv, env.ENCRYPTION_SECRET));
  } catch {
    return null;
  }
}

/* ---- оценка запроса для резерва кредитов ---- */
function isBlobString(s) {
  return /^(?:data:[^,]{0,100},)?[A-Za-z0-9+\/=\r\n]{200,}$/.test(s.slice(0, 300));
}

/* Грубая оценка входных токенов: текст / 3 символа, каждое вложение (base64) считается как 2000 токенов */
function estimateInputTokens(obj) {
  let chars = 0, blobs = 0, nodes = 0;
  const walk = v => {
    if (++nodes > 200000) return;
    if (typeof v === "string") {
      if (v.length > 4000 && isBlobString(v)) blobs++;
      else chars += v.length;
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x);
    } else if (v && typeof v === "object") {
      for (const k in v) walk(v[k]);
    }
  };
  walk(obj);
  return Math.ceil(chars / 3) + blobs * 2000;
}

function requestedMaxOut(p) {
  const g = p && p.generationConfig, ca = p && p.completion_args;
  const v = [p && p.max_tokens, p && p.max_completion_tokens, p && p.max_output_tokens, g && g.maxOutputTokens, ca && ca.max_tokens]
    .map(Number).find(x => x > 0);
  return v ? Math.min(Math.round(v), 200000) : 0;
}

/* Ужимает max_tokens клиента до cap, только если он уже задан. Ничего не добавляет. Возвращает true, если тело изменено. */
function clampMaxOut(p, cap) {
  let changed = false;
  const fix = (o, k) => { if (o && Number(o[k]) > cap) { o[k] = cap; changed = true; } };
  fix(p, "max_tokens"); fix(p, "max_completion_tokens"); fix(p, "max_output_tokens");
  fix(p && p.generationConfig, "maxOutputTokens");
  fix(p && p.completion_args, "max_tokens");
  return changed;
}

/* Имена моделей из «сырого» тела (для больших запросов, которые не разбираются целиком) */
function extractModelNames(txt) {
  const out = [];
  const re = /"model"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(txt)) !== null) { out.push(m[1]); if (out.length > 50) break; }
  return out;
}

async function managedProxy(request, env, userId, url, ctx) {
  const d = await loadManaged(env, userId);
  if (!d) return response({ error: "Системное подключение не настроено", code: "no_managed" }, 404);

  const meta = PROVIDER_META[d.provider] || { type: "oai", base: "" };
  const base = String(d.base || meta.base || "").replace(/\/+$/, "");
  if (!/^https:\/\//i.test(base)) return response({ error: "Некорректный адрес провайдера" }, 500);

  const op = url.searchParams.get("op");
  const isGenOp = op === "chat" || op === "responses" || op === "conversations";
  let model = url.searchParams.get("model") || "";
  let target, init;
  let billing = { enabled: false, hold: 0 };
  let reqChars = 0;

  if (op === "models") {
    if (meta.type === "anthropic") {
      target = base + "/v1/models?limit=100";
      init = { method: "GET", headers: { "x-api-key": d.key, "anthropic-version": "2023-06-01" } };
    } else if (meta.type === "gemini") {
      target = base + "/models?pageSize=200";
      init = { method: "GET", headers: { "x-goog-api-key": d.key } };
    } else {
      target = base + "/models";
      init = { method: "GET", headers: d.key ? { Authorization: "Bearer " + d.key } : {} };
    }
  } else if (isGenOp) {
    if (await rateLimited(env, "chat:" + userId)) return response({ error: "Слишком много запросов. Подождите немного.", code: "rate" }, 429);
    const len = parseInt(request.headers.get("Content-Length") || "0");
    if (len > PROXY_MAX_BODY) return response({ error: "Запрос слишком большой: вложения и переписка весят больше " + Math.round(PROXY_MAX_BODY / 1048576) + " МБ", code: "too_large" }, 413);
    // читаем тело целиком с жёстким ограничением: без заголовка Content-Length (chunked) лимит иначе не сработал бы
    let bodyBuf = await readLimited(request, PROXY_MAX_BODY);
    if (!bodyBuf) return response({ error: "Запрос слишком большой: вложения и переписка весят больше " + Math.round(PROXY_MAX_BODY / 1048576) + " МБ", code: "too_large" }, 413);

    // небольшие запросы разбираем целиком; большие (с вложениями) не копируем в память лишний раз
    let parsed = null, rawModels = null;
    const bodyBytes = bodyBuf.byteLength;
    const whitelist = (env.ENFORCE_MODELS !== "0" && Array.isArray(d.models) && d.models.length) ? d.models : null;
    if (bodyBytes <= PARSE_MAX) {
      try {
        const txt = decoder.decode(bodyBuf);
        reqChars = txt.length;
        const pj = JSON.parse(txt);
        if (pj && typeof pj === "object" && !Array.isArray(pj)) parsed = pj;
      } catch {}
    } else {
      reqChars = Math.min(bodyBytes, 400000);
      if (whitelist && meta.type !== "gemini") {
        try { rawModels = extractModelNames(decoder.decode(bodyBuf)); } catch { rawModels = []; }
      }
    }

    // белый список моделей: проверяем и модель из адреса, и модель из тела запроса
    if (whitelist) {
      const bodyModels = parsed ? (typeof parsed.model === "string" ? [parsed.model] : []) : (rawModels || []);
      const all = (model ? [model] : []).concat(bodyModels);
      const needBody = meta.type !== "gemini";
      if (!all.length || (needBody && !bodyModels.length) || all.some(x => whitelist.indexOf(x) < 0)) {
        return response({ error: "Эта модель недоступна для вашего подключения", code: "bad_request" }, 400);
      }
    }
    if (!model) {
      if (parsed && typeof parsed.model === "string") model = parsed.model;
      else if (rawModels && rawModels[0]) model = rawModels[0];
    }

    // проверка баланса VEYRA Credits и атомарный резерв перед отправкой провайдеру
    const strict = env.STRICT_HOLD !== "0";
    const estIn = parsed ? estimateInputTokens(parsed) : BIG_BODY_EST_TOKENS;
    const outReq = parsed ? requestedMaxOut(parsed) : 0;
    const want = strict ? estIn + (outReq || DEFAULT_OUT_EST) : HOLD_AMOUNT;
    billing = await reserveCredits(env, userId, d, want, strict ? estIn : 0);
    if (billing.enabled && billing.insufficient) {
      return response({
        error: "Недостаточно VEYRA Credits на балансе. Пополните баланс или примените промокод.",
        code: "no_credits",
        balance: billing.balance
      }, 402);
    }

    if (parsed) {
      let changed = false;
      // потолок вывода по остатку баланса: только если клиент сам задал max_tokens (иначе поведение модели не трогаем)
      if (strict && billing.enabled && !parsed.thinking) {
        const cap = Math.max(256, (billing.available || 0) - estIn);
        if (clampMaxOut(parsed, cap)) changed = true;
      }
      // для Chat Completions OpenAI-совместимых провайдеров просим usage в стриме (в /responses и /conversations это поле не используется)
      if (op === "chat" && billing.enabled && meta.type === "oai" && STREAM_USAGE_PROVS.has(d.provider) && parsed.stream && !parsed.stream_options) {
        parsed.stream_options = { include_usage: true };
        changed = true;
      }
      if (changed) bodyBuf = encoder.encode(JSON.stringify(parsed)).buffer;
    }

    const headers = { "Content-Type": "application/json" };
    if (op === "responses") {
      target = base + "/responses";
      if (d.key) headers.Authorization = "Bearer " + d.key;
    } else if (op === "conversations") {
      target = base + "/conversations";
      headers["Accept"] = "text/event-stream";
      if (d.key) headers.Authorization = "Bearer " + d.key;
    } else if (meta.type === "anthropic") {
      target = base + "/v1/messages";
      headers["x-api-key"] = d.key;
      headers["anthropic-version"] = "2023-06-01";
    } else if (meta.type === "gemini") {
      if (!/^[\w.\-]{1,100}$/.test(model)) {
        await releaseHold(env, userId, billing.hold);
        return response({ error: "Некорректная модель" }, 400);
      }
      target = base + "/models/" + encodeURIComponent(model) + ":streamGenerateContent?alt=sse";
      headers["x-goog-api-key"] = d.key;
    } else {
      target = base + "/chat/completions";
      if (d.key) headers.Authorization = "Bearer " + d.key;
    }
    init = { method: "POST", headers, body: bodyBuf };
  } else {
    return response({ error: "Неизвестная операция" }, 400);
  }

  let up;
  try {
    up = await fetch(target, init);
  } catch {
    if (billing.enabled) await releaseHold(env, userId, billing.hold);
    return response({ error: "Провайдер ИИ недоступен", code: "upstream" }, 502);
  }

  const corsHeaders = {
    "Content-Type": up.headers.get("Content-Type") || "application/json",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": CORS_METHODS,
    "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
    "Vary": "Origin"
  };

  if (!billing.enabled || !isGenOp) {
    return new Response(up.body, { status: up.status, headers: corsHeaders });
  }

  // ошибка провайдера — ничего не списываем, возвращаем резерв
  if (!up.ok || !up.body) {
    await releaseHold(env, userId, billing.hold);
    return new Response(up.body, { status: up.status, headers: corsHeaders });
  }

  const ct = String(up.headers.get("Content-Type") || "");
  if (/application\/json/i.test(ct)) {
    const rawText = await up.text();
    const acc = { inTok: 0, outTok: 0, outChars: 0, got: false };
    try { extractUsageFromEvent(JSON.parse(rawText), meta.type, acc); } catch {}
    const settleP = settleUsage(env, {
      userId, hold: billing.hold, provider: d.provider, model,
      promptTokens: acc.inTok, completionTokens: acc.outTok,
      reqChars, outChars: acc.outChars, gotUsage: acc.got, status: "ok"
    });
    if (ctx && ctx.waitUntil) ctx.waitUntil(settleP);
    else await settleP;
    return new Response(rawText, { status: up.status, headers: corsHeaders });
  }

  // Стриминг: отдаём чанки мгновенно, параллельно перехватываем usage и фиксируем списание при завершении/отмене
  const reader = up.body.getReader();
  const sseDec = new TextDecoder();
  let sseBuf = "";
  const acc = { inTok: 0, outTok: 0, outChars: 0, got: false };
  let settled = false;

  const parseSseBuf = (flush) => {
    const lines = sseBuf.split(/\r?\n/);
    sseBuf = flush ? "" : (lines.pop() || "");
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const v = line.slice(5).trim();
      if (!v || v === "[DONE]") continue;
      try { extractUsageFromEvent(JSON.parse(v), meta.type, acc); } catch {}
    }
  };

  const finalize = (st) => {
    if (settled) return;
    settled = true;
    try { sseBuf += sseDec.decode(); parseSseBuf(true); } catch {}
    const p = settleUsage(env, {
      userId, hold: billing.hold, provider: d.provider, model,
      promptTokens: acc.inTok, completionTokens: acc.outTok,
      reqChars, outChars: acc.outChars, gotUsage: acc.got, status: st || "ok"
    });
    if (ctx && ctx.waitUntil) ctx.waitUntil(p);
  };

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          finalize("ok");
          controller.close();
          return;
        }
        controller.enqueue(value);
        try {
          sseBuf += sseDec.decode(value, { stream: true });
          if (sseBuf.length > 65536) parseSseBuf(false);
          else if (sseBuf.indexOf("\n") >= 0) parseSseBuf(false);
        } catch {}
      } catch (err) {
        finalize("error");
        try { controller.error(err); } catch {}
      }
    },
    async cancel() {
      try { await reader.cancel(); } catch {}
      finalize("cancelled");
    }
  });

  return new Response(stream, { status: up.status, headers: corsHeaders });
}

/* =====================================================================
   ОТПРАВКА ФАЙЛОВ В ЛИЧНЫЙ ЧАТ С БОТОМ
   В мобильных клиентах Telegram ссылки «скачать» внутри Mini App не работают, поэтому приложение
   передаёт файл сюда, а бот присылает его самому пользователю (только ему: chat_id берётся из подписанных данных Telegram).
   ===================================================================== */
const FILE_SEND_MAX = 25 * 1024 * 1024;

function cleanFileName(name) {
  const n = String(name || "file").replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/^\.+/, "").slice(0, 120);
  return n || "file";
}

async function sendFile(request, env, userId) {
  const len = parseInt(request.headers.get("Content-Length") || "0");
  if (len > FILE_SEND_MAX + 1024 * 1024) {
    return response({ error: "Файл слишком большой для отправки (максимум " + Math.round(FILE_SEND_MAX / 1048576) + " МБ)", code: "too_large" }, 413);
  }
  let form;
  try { form = await request.formData(); } catch { return response({ error: "Не удалось прочитать файл", code: "bad_request" }, 400); }
  const file = form.get("file");
  if (!file || typeof file !== "object" || typeof file.size !== "number" || !file.size) {
    return response({ error: "Файл не получен", code: "bad_request" }, 400);
  }
  if (file.size > FILE_SEND_MAX) {
    return response({ error: "Файл слишком большой для отправки (максимум " + Math.round(FILE_SEND_MAX / 1048576) + " МБ)", code: "too_large" }, 413);
  }

  const fd = new FormData();
  fd.append("chat_id", userId);
  fd.append("disable_content_type_detection", "true");
  fd.append("document", file, cleanFileName(file.name));
  const r = await tgCall(env, "sendDocument", fd);
  if (r.ok) return response({ ok: true });

  const code = r.error_code || 0, desc = String(r.description || "");
  if (code === 403 || (code === 400 && /chat not found|user is deactivated|PEER_ID_INVALID/i.test(desc))) {
    return response({ error: "Telegram не разрешил боту написать вам. Откройте чат с ботом и нажмите «Запустить».", code: "bot_blocked" }, 403);
  }
  if (code === 429) return response({ error: "Слишком много отправок. Подождите минуту.", code: "rate" }, 429);
  if (code === 413 || /too large|too big/i.test(desc)) return response({ error: "Telegram не принял такой большой файл", code: "too_large" }, 413);
  return response({ error: "Не удалось отправить файл через Telegram", code: "server" }, 502);
}

async function handleFiles(request, env) {
  try {
    if (request.method !== "POST") return response({ error: "Method not allowed" }, 405);
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (await rateLimited(env, "files:" + a.userId)) return response({ error: "Слишком много отправок. Подождите минуту.", code: "rate" }, 429);
    return await sendFile(request, env, a.userId);
  } catch (e) {
    logErr("http", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}

async function handleSetup(request, env, url, ctx) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    await ensureSchema(env);
    const p = url.pathname, m = request.method;

    // баланс, пакеты и история операций VEYRA Credits текущего пользователя
    if (p === "/credits" && m === "GET") {
      const [d, txRes, allPkgs] = await Promise.all([
        loadManaged(env, a.userId),
        env.DB.prepare(
          "SELECT id, type, amount, balance_after, meta, created_at FROM credit_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 200"
        ).bind(a.userId).all(),
        getPackages(env)
      ]);
      const credits = await getUserCredits(env, a.userId, d);
      const pkgs = allPkgs.filter(x => x.active !== false);
      return response(Object.assign(credits, { transactions: txRes.results, packages: pkgs }));
    }

    // проверка кода без списания: есть ли уже системное подключение (нужно для подтверждения перезаписи)
    if (p === "/setup/check" && m === "POST") {
      if (await rateLimited(env, "setup:" + a.userId)) return response({ error: "Слишком много попыток. Подождите минуту.", code: "rate" }, 429);
      const code = normCode((await request.json()).code);
      if (!code) return response({ error: "Неверный код" }, 400);
      const row = await env.DB.prepare(
        "SELECT c.provider, c.initial_credits, c.target_user_id, c.uses, c.max_uses, " +
        "EXISTS (SELECT 1 FROM setup_redemptions r WHERE r.code = c.code AND r.user_id = ?) AS mine " +
        "FROM setup_codes c WHERE c.code = ? AND c.revoked = 0 AND c.expires_at > ?"
      ).bind(a.userId, code, Date.now()).first();
      const mine = !!(row && Number(row.mine));
      const foreign = !!(row && env.ENFORCE_CODE_TARGET === "1" && row.target_user_id && String(row.target_user_id) !== a.userId);
      if (!row || (!mine && (Number(row.uses) >= Number(row.max_uses) || foreign))) {
        return response({ error: "Код недействителен, уже использован или истёк" }, 400);
      }
      const ex = await env.DB.prepare("SELECT 1 AS x FROM user_managed WHERE telegram_user_id = ?").bind(a.userId).first();
      // повторное применение своего кода кредитов не добавляет
      return response({ provider: row.provider, initial_credits: mine ? 0 : (Number(row.initial_credits) || 0), existing: !!ex, already_redeemed: mine });
    }

    // погашение кода: данные (в том числе ключ) остаются на сервере и НЕ возвращаются клиенту
    // Один пользователь получает кредиты по одному коду только один раз; повторное применение просто обновляет подключение.
    if (p === "/setup/redeem" && m === "POST") {
      if (await rateLimited(env, "setup:" + a.userId)) return response({ error: "Слишком много попыток. Подождите минуту.", code: "rate" }, 429);
      const code = normCode((await request.json()).code);
      if (!code) return response({ error: "Неверный код" }, 400);
      const invalid = () => response({ error: "Код недействителен, уже использован или истёк" }, 400);
      const now = Date.now();
      const cm = await env.DB.prepare(
        "SELECT payload, iv, initial_credits, target_user_id, revoked, expires_at FROM setup_codes WHERE code = ?"
      ).bind(code).first();
      if (!cm || cm.revoked || Number(cm.expires_at) <= now) return invalid();
      if (env.ENFORCE_CODE_TARGET === "1" && cm.target_user_id && String(cm.target_user_id) !== a.userId) return invalid();

      // «ворота»: строка в setup_redemptions создаётся атомарно, параллельные запросы не пройдут оба
      const gate = await env.DB.prepare(
        "INSERT OR IGNORE INTO setup_redemptions (code, user_id, created_at) VALUES (?, ?, ?)"
      ).bind(code, a.userId, now).run();
      const first = !!(gate.meta && gate.meta.changes);
      if (first) {
        const r = await env.DB.prepare(
          "UPDATE setup_codes SET uses = uses + 1 WHERE code = ? AND revoked = 0 AND uses < max_uses AND expires_at > ?"
        ).bind(code, now).run();
        if (!r.meta || !r.meta.changes) {
          await env.DB.prepare("DELETE FROM setup_redemptions WHERE code = ? AND user_id = ?").bind(code, a.userId).run();
          return invalid();
        }
      }
      let granted = false;
      try {
        await env.DB.prepare(`
          INSERT INTO user_managed (telegram_user_id, code, payload, iv, updated_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(telegram_user_id) DO UPDATE SET code = excluded.code, payload = excluded.payload, iv = excluded.iv, updated_at = excluded.updated_at
        `).bind(a.userId, code, cm.payload, cm.iv, Date.now()).run();
        const d = JSON.parse(await decryptKey(cm.payload, cm.iv, env.ENCRYPTION_SECRET));
        const initCr = Math.max(0, Number(cm.initial_credits || d.initial_credits || d.limit || 0));
        let credits;
        if (first && initCr > 0) {
          credits = await grantUserCredits(env, a.userId, initCr, "grant", { code, provider: d.provider });
          granted = true;
        } else {
          credits = await getUserCredits(env, a.userId, d);
        }
        return response(Object.assign(managedMeta(d), { credits }));
      } catch (err) {
        logErr("setup.redeem", err);
        // не удалось сохранить — возвращаем использование кода (если кредиты ещё не начислены)
        if (first && !granted) {
          try {
            await env.DB.batch([
              env.DB.prepare("UPDATE setup_codes SET uses = MAX(0, uses - 1) WHERE code = ?").bind(code),
              env.DB.prepare("DELETE FROM setup_redemptions WHERE code = ? AND user_id = ?").bind(code, a.userId)
            ]);
          } catch (e2) { logErr("setup.redeem.rollback", e2); }
        }
        return response({ error: "Не удалось применить код" }, 500);
      }
    }

    // статус системного подключения (без ключа и адреса) + баланс VEYRA Credits
    if (p === "/managed" && m === "GET") {
      const d = await loadManaged(env, a.userId);
      const credits = await getUserCredits(env, a.userId, d);
      return response(d ? Object.assign({ active: true, credits }, managedMeta(d)) : { active: false, credits });
    }

    // сброс системного подключения самим пользователем (баланс VEYRA Credits сохраняется)
    if (p === "/managed" && m === "DELETE") {
      await env.DB.prepare("DELETE FROM user_managed WHERE telegram_user_id = ?").bind(a.userId).run();
      return response({ ok: true });
    }

    // проксирование запроса к провайдеру: ключ подставляется на сервере, кредиты контролируются здесь же
    if (p === "/managed/proxy" && m === "POST") return await managedProxy(request, env, a.userId, url, ctx);

    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);

    if (p === "/admin/setup-codes" && m === "POST") {
      const b = await request.json();
      if (!validProvider(b.provider)) return response({ error: "Неверный провайдер" }, 400);
      const key = typeof b.key === "string" ? b.key.trim() : "";
      if (key.length > 10000) return response({ error: "Ключ слишком длинный" }, 400);
      const initialCredits = Math.max(0, parseInt(b.initial_credits != null ? b.initial_credits : b.limit) || 0);
      const payload = {
        provider: b.provider,
        key,
        base: typeof b.base === "string" ? b.base.trim().slice(0, 300) : "",
        name: typeof b.name === "string" ? b.name.trim().slice(0, 40) : "",
        limit: initialCredits,
        initial_credits: initialCredits,
        billing: initialCredits > 0,
        models: (Array.isArray(b.models) ? b.models : []).filter(x => typeof x === "string" && x.length < 120).slice(0, 100)
      };
      const maxUses = Math.min(100, Math.max(1, parseInt(b.max_uses) || 1));
      const days = Math.min(90, Math.max(1, parseInt(b.days) || 7));
      const enc = await encryptKey(JSON.stringify(payload), env.ENCRYPTION_SECRET);
      const targetUid = typeof b.target_user_id === "string" && /^\d{3,20}$/.test(b.target_user_id.trim()) ? b.target_user_id.trim() : null;
      const reqId = typeof b.request_id === "string" && /^[\w-]{8,64}$/.test(b.request_id.trim()) ? b.request_id.trim() : null;
      const code = genCode(), now = Date.now();
      await env.DB.prepare(
        "INSERT INTO setup_codes (code, payload, iv, provider, note, max_uses, created_at, expires_at, target_user_id, request_id, initial_credits) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(code, enc.encrypted_key, enc.iv, b.provider, String(b.note || "").slice(0, 60), maxUses, now, now + days * 864e5, targetUid, reqId, initialCredits).run();
      return response({ code });
    }

    if (p === "/admin/setup-codes" && m === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT code, provider, note, max_uses, uses, revoked, created_at, expires_at, target_user_id, request_id, initial_credits FROM setup_codes ORDER BY created_at DESC LIMIT 30"
      ).all();
      return response({ items: results });
    }

    const mm = p.match(/^\/admin\/setup-codes\/([A-Z0-9-]{11})$/);
    if (mm && m === "DELETE") {
      const code = mm[1];
      const purge = url.searchParams.get("purge") === "1";
      if (purge) {
        // Удаляем только запись о коде (без сброса системного подключения и баланса пользователя)
        await env.DB.batch([
          env.DB.prepare("DELETE FROM setup_redemptions WHERE code = ?").bind(code),
          env.DB.prepare("DELETE FROM setup_codes WHERE code = ?").bind(code)
        ]);
      } else {
        // Отзыв активного кода: запрещаем новые активации, существующие подключения не трогаем
        await env.DB.prepare("UPDATE setup_codes SET revoked = 1 WHERE code = ?").bind(code).run();
      }
      return response({ ok: true });
    }

    if (p === "/admin/users" && m === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT telegram_user_id AS user_id, first_name, username FROM users WHERE blocked = 0 ORDER BY last_seen DESC LIMIT 100"
      ).all();
      return response({ items: results });
    }

    const ms = p.match(/^\/admin\/setup-codes\/([A-Z0-9-]{11})\/send$/);
    if (ms && m === "POST") {
      const code = ms[1];
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const targetId = String(body.user_id || "").trim();
      if (!/^\d{3,20}$/.test(targetId)) {
        return response({ error: "Укажите корректный Telegram ID пользователя" }, 400);
      }
      const row = await env.DB.prepare(
        "SELECT code, provider, revoked, uses, max_uses, expires_at FROM setup_codes WHERE code = ?"
      ).bind(code).first();
      if (!row) return response({ error: "Код не найден" }, 404);
      if (row.revoked || row.uses >= row.max_uses || row.expires_at <= Date.now()) {
        return response({ error: "Этот код уже недействителен, использован или отозван" }, 400);
      }
      const mode = body.mode === "button" || body.mode === "code" ? body.mode : "both";
      const comment = typeof body.message === "string" ? body.message.trim().slice(0, 500) : "";
      const webAppUrl = APP_URL + "?startapp=" + encodeURIComponent(code);
      const lines = [];
      if (mode === "button") {
        lines.push("🔑 <b>Доступ к VEYRA AI готов!</b>");
        if (comment) lines.push("", escHtml(comment));
        lines.push("", "Нажмите кнопку «Вставить API» ниже, для автоматического применения настройки.");
      } else if (mode === "code") {
        lines.push("🔑 <b>Ваш код быстрой настройки готов!</b>", "", "Код: <code>" + escHtml(code) + "</code>");
        if (comment) lines.push("", escHtml(comment));
        lines.push("", "Скопируйте код и вставьте его в приложении в разделе «Быстрая настройка».");
      } else {
        lines.push("🔑 <b>Доступ к VEYRA AI готов!</b>", "", "Код: <code>" + escHtml(code) + "</code>");
        if (comment) lines.push("", escHtml(comment));
        lines.push("", "Нажмите кнопку «Вставить API» ниже, для автоматического применения настройки, или скопируйте код вручную.");
      }
      const payload = {
        chat_id: targetId,
        text: lines.join("\n"),
        parse_mode: "HTML"
      };
      if (mode !== "code") {
        payload.reply_markup = {
          inline_keyboard: [[{ text: "Вставить API", web_app: { url: webAppUrl } }]]
        };
      }
      const r = R(await tgCall(env, "sendMessage", payload));
      if (!r.ok) {
        if (r.code === 403 || (r.code === 400 && /chat not found|user is deactivated|PEER_ID_INVALID/i.test(r.desc))) {
          return response({
            error: "Бот не может написать этому пользователю: он не запускал бота (/start) или заблокировал его. Скопируйте и отправьте код вручную."
          }, 400);
        }
        return response({ error: "Telegram: " + (r.desc || "не удалось отправить сообщение") }, 400);
      }
      const reqId = typeof body.request_id === "string" && /^[\w-]{8,64}$/.test(body.request_id.trim()) ? body.request_id.trim() : "";
      try {
        const ops = [
          env.DB.prepare(
            "UPDATE setup_codes SET target_user_id = ?, request_id = CASE WHEN ? != '' THEN ? ELSE request_id END WHERE code = ?"
          ).bind(targetId, reqId, reqId, code)
        ];
        if (reqId) {
          ops.push(env.DB.prepare("UPDATE feedback SET status = 'read' WHERE id = ?").bind(reqId));
        } else {
          ops.push(env.DB.prepare("UPDATE feedback SET status = 'read' WHERE user_id = ? AND type = 'code' AND status != 'read'").bind(targetId));
        }
        await env.DB.batch(ops);
      } catch {}
      return response({ ok: true });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("http", e);
    return response({ error: "Server error" }, 500);
  }
}


/* =====================================================================
   ПАКЕТЫ КРЕДИТОВ, TELEGRAM STARS И ФИНАНСОВАЯ АДМИНКА
   ===================================================================== */
const PACKAGES_CONFIG_KEY = "credit_packages";
const STAR_USD_RATE_KEY = "star_usd_rate";
const PROVIDER_WALLET_KEY = "provider_wallet";
const DEFAULT_STAR_USD_RATE = 0.013;

const DEFAULT_PACKAGES = [
  { id: "pack_200k", title: "Стартовый", credits: 200000, stars: 50, badge: "Базовый", active: true },
  { id: "pack_500k", title: "Оптимальный", credits: 500000, stars: 100, badge: "Популярный", active: true },
  { id: "pack_1500k", title: "Про", credits: 1500000, stars: 250, badge: "Выгода 17%", active: true },
  { id: "pack_5000k", title: "Максимум", credits: 5000000, stars: 750, badge: "Выгода 40%", active: true }
];

function sanitizePackages(raw) {
  if (!Array.isArray(raw) || !raw.length) return DEFAULT_PACKAGES.map(x => Object.assign({}, x));
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length && out.length < 12; i++) {
    const p = raw[i];
    if (!p || typeof p !== "object") continue;
    let id = String(p.id || ("pack_" + (i + 1))).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
    if (!id || seen.has(id)) id = "pack_" + (i + 1) + "_" + Math.floor(Math.random() * 999);
    seen.add(id);
    const credits = Math.max(1000, Math.min(1000000000, Math.round(Number(p.credits) || 0)));
    const stars = Math.max(1, Math.min(1000000, Math.round(Number(p.stars) || 0)));
    const title = String(p.title || "").trim().slice(0, 40) || (credits.toLocaleString("ru-RU") + " Cr");
    const badge = String(p.badge || "").trim().slice(0, 24);
    const active = p.active !== false;
    out.push({ id, title, credits, stars, badge, active });
  }
  return out.length ? out : DEFAULT_PACKAGES.map(x => Object.assign({}, x));
}

async function getPackages(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(PACKAGES_CONFIG_KEY).first();
    if (row && row.value) return sanitizePackages(JSON.parse(row.value));
  } catch {}
  return DEFAULT_PACKAGES.map(x => Object.assign({}, x));
}

async function getStarUsdRate(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(STAR_USD_RATE_KEY).first();
    const v = row ? Number(row.value) : NaN;
    if (Number.isFinite(v) && v > 0 && v < 10) return v;
  } catch {}
  return DEFAULT_STAR_USD_RATE;
}

async function getProviderWallet(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(PROVIDER_WALLET_KEY).first();
    if (row && row.value) {
      const j = JSON.parse(row.value);
      return {
        base_tokens: Math.max(0, Math.round(Number(j.base_tokens) || 0)),
        set_at: Math.max(0, Number(j.set_at) || 0),
        cost_per_1m_usd: Math.max(0, Number(j.cost_per_1m_usd) || 0)
      };
    }
  } catch {}
  return { base_tokens: 0, set_at: 0, cost_per_1m_usd: 0 };
}

async function adjustUserCredits(env, userId, delta, type, metaObj) {
  const d = Math.round(Number(delta) || 0);
  if (!d) return await getUserCredits(env, userId, null);
  const now = Date.now();
  const row = await env.DB.prepare(
    "SELECT balance FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();
  const curBal = row ? Math.max(0, Number(row.balance) || 0) : 0;
  const newBal = Math.max(0, curBal + d);
  const actualDelta = newBal - curBal;

  if (!row) {
    await env.DB.prepare(
      "INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, updated_at) VALUES (?, ?, 0, ?, 0, ?)"
    ).bind(userId, newBal, actualDelta > 0 ? actualDelta : 0, now).run();
  } else {
    await env.DB.prepare(
      "UPDATE user_balances SET balance = ?, total_granted = MAX(0, total_granted + ?), updated_at = ? WHERE telegram_user_id = ?"
    ).bind(newBal, actualDelta, now, userId).run();
  }

  const txType = type || (actualDelta >= 0 ? "admin_grant" : "admin_debit");
  await env.DB.prepare(
    "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, txType, actualDelta, newBal, JSON.stringify(metaObj || {}), now).run();

  return await getUserCredits(env, userId, null);
}

async function handlePreCheckoutQuery(env, pcq) {
  const payload = String(pcq.invoice_payload || "");
  if (!payload.startsWith("vp:")) {
    await tgCall(env, "answerPreCheckoutQuery", {
      pre_checkout_query_id: pcq.id,
      ok: false,
      error_message: "Некорректный платёж."
    });
    return;
  }
  const pid = payload.slice(3);
  const row = await env.DB.prepare(
    "SELECT id, user_id, stars, status, is_test FROM payments WHERE id = ?"
  ).bind(pid).first();
  if (!row || row.status !== "pending" || row.is_test || pcq.currency !== "XTR" || Number(pcq.total_amount) !== Number(row.stars)) {
    await tgCall(env, "answerPreCheckoutQuery", {
      pre_checkout_query_id: pcq.id,
      ok: false,
      error_message: "Счёт устарел или уже оплачен. Создайте новый."
    });
    return;
  }
  await tgCall(env, "answerPreCheckoutQuery", { pre_checkout_query_id: pcq.id, ok: true });
}

async function handleSuccessfulPayment(env, msg) {
  const sp = msg.successful_payment;
  if (!sp || sp.currency !== "XTR") return;
  const payload = String(sp.invoice_payload || "");
  if (!payload.startsWith("vp:")) return;
  const pid = payload.slice(3);
  const uid = String(msg.from.id);
  const now = Date.now();
  const chargeId = String(sp.telegram_payment_charge_id || "").slice(0, 200);
  const txId = "pay:" + pid;
  const legacy = '%"payment_id":"' + pid + '"%';

  // Статус платежа, баланс и запись в журнал меняются ОДНОЙ транзакцией (D1 batch атомарен).
  // Идемпотентность: кредиты начисляются, только если для платежа ещё нет записи в журнале, поэтому повторная доставка
  // того же сообщения от Telegram (в том числе после сбоя посреди обработки) не приведёт ни к потере, ни к двойному начислению.
  const noTx = "AND NOT EXISTS (SELECT 1 FROM credit_transactions t WHERE t.id = ?) " +
    "AND NOT EXISTS (SELECT 1 FROM credit_transactions t WHERE t.user_id = p.user_id AND t.type = 'purchase' AND t.meta LIKE ?)";
  const res = await env.DB.batch([
    env.DB.prepare(
      "UPDATE payments SET status = 'paid', tg_charge_id = ?, paid_at = ? WHERE id = ? AND status = 'pending' AND is_test = 0"
    ).bind(chargeId, now, pid),
    env.DB.prepare(
      "INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, updated_at) " +
      "SELECT p.user_id, p.credits, 0, p.credits, 0, ? FROM payments p " +
      "WHERE p.id = ? AND p.status = 'paid' AND p.is_test = 0 AND p.tg_charge_id = ? " + noTx + " " +
      "ON CONFLICT(telegram_user_id) DO UPDATE SET balance = balance + excluded.balance, total_granted = total_granted + excluded.total_granted, updated_at = excluded.updated_at"
    ).bind(now, pid, chargeId, txId, legacy),
    env.DB.prepare(
      "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) " +
      "SELECT ?, p.user_id, 'purchase', p.credits, (SELECT b.balance FROM user_balances b WHERE b.telegram_user_id = p.user_id), " +
      "json_object('payment_id', p.id, 'package_id', p.package_id, 'stars', p.stars, 'tg_charge_id', p.tg_charge_id), ? FROM payments p " +
      "WHERE p.id = ? AND p.status = 'paid' AND p.is_test = 0 AND p.tg_charge_id = ? " + noTx
    ).bind(txId, now, pid, chargeId, txId, legacy)
  ]);
  const granted = !!(res[2] && res[2].meta && res[2].meta.changes);
  if (!granted) return; // уже обработан раньше (или платёж не найден)

  const row = await env.DB.prepare("SELECT user_id, credits, stars, package_id FROM payments WHERE id = ?").bind(pid).first();
  if (!row) return;
  const targetUid = String(row.user_id || uid);
  const creditsObj = await getUserCredits(env, targetUid, null);

  await tgCall(env, "sendMessage", {
    chat_id: targetUid,
    text: "✅ <b>Оплата прошла успешно!</b>\n\nНачислено: <b>+" + Number(row.credits).toLocaleString("ru-RU") + " VEYRA Credits</b>\nТекущий баланс: <b>" + Number(creditsObj.balance).toLocaleString("ru-RU") + " VEYRA Credits</b>",
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: APP_URL } }]] }
  });

  const adminId = env.ADMIN_ID ? String(env.ADMIN_ID).trim() : "";
  if (adminId && adminId !== targetUid) {
    const who = [msg.from.first_name, msg.from.username ? "@" + msg.from.username : "", "ID <code>" + escHtml(targetUid) + "</code>"].filter(Boolean).join(" · ");
    await tgCall(env, "sendMessage", {
      chat_id: adminId,
      text: "⭐ <b>Новая оплата Telegram Stars!</b>\n👤 " + who + "\nСумма: <b>" + row.stars + " ⭐</b> → +" + Number(row.credits).toLocaleString("ru-RU") + " VEYRA Credits",
      parse_mode: "HTML"
    });
  }
}

async function handlePayments(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    await ensureSchema(env);
    const p = url.pathname, m = request.method;

    if (p === "/payments/invoice" && m === "POST") {
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const pkgId = String(body.package_id || "").trim();
      const pkgs = await getPackages(env);
      const pkg = pkgs.find(x => x.id === pkgId && x.active !== false);
      if (!pkg) return response({ error: "Выбранный пакет недоступен" }, 400);

      const rate = await getStarUsdRate(env);
      const usdValue = Number((pkg.stars * rate).toFixed(4));
      const pid = crypto.randomUUID();
      const now = Date.now();

      await env.DB.prepare(
        "INSERT INTO payments (id, user_id, package_id, credits, stars, usd_value, status, is_test, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?)"
      ).bind(pid, a.userId, pkg.id, pkg.credits, pkg.stars, usdValue, now).run();

      const inv = await tgCall(env, "createInvoiceLink", {
        title: (pkg.title ? pkg.title + " · " : "") + Number(pkg.credits).toLocaleString("ru-RU") + " Credits",
        description: "Пополнение баланса VEYRA AI на " + Number(pkg.credits).toLocaleString("ru-RU") + " VEYRA Credits",
        payload: "vp:" + pid,
        provider_token: "",
        currency: "XTR",
        prices: [{ label: "VEYRA Credits", amount: pkg.stars }]
      });
      if (!inv.ok || !inv.result) {
        await env.DB.prepare("UPDATE payments SET status = 'failed' WHERE id = ?").bind(pid).run();
        return response({ error: "Telegram: " + (inv.description || "не удалось создать счёт Stars") }, 400);
      }
      return response({ mode: "stars", payment_id: pid, invoice_url: inv.result, package: pkg });
    }

    if (p === "/payments/status" && m === "GET") {
      const pid = String(url.searchParams.get("id") || "").trim();
      if (!/^[\w-]{8,64}$/.test(pid)) return response({ error: "Некорректный платёж" }, 400);
      const row = await env.DB.prepare(
        "SELECT status, credits, stars, paid_at FROM payments WHERE id = ? AND user_id = ?"
      ).bind(pid, a.userId).first();
      if (!row) return response({ error: "Платёж не найден" }, 404);
      const d = await loadManaged(env, a.userId);
      const credits = await getUserCredits(env, a.userId, d);
      return response({ status: row.status, added: row.credits, stars: row.stars, paid_at: row.paid_at, credits });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("http", e);
    return response({ error: "Server error" }, 500);
  }
}

async function handleFinance(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);
    await ensureSchema(env);
    const p = url.pathname, m = request.method;

    const buildStats = async (days) => {
      const since = days > 0 ? Date.now() - days * 86400000 : 0;
      const [starRate, pw, realPay, usage, bals] = await Promise.all([
        getStarUsdRate(env),
        getProviderWallet(env),
        env.DB.prepare(
          "SELECT COUNT(*) AS cnt, COALESCE(SUM(stars), 0) AS stars, COALESCE(SUM(usd_value), 0) AS usd, COUNT(DISTINCT user_id) AS buyers FROM payments WHERE status = 'paid' AND COALESCE(is_test, 0) = 0 AND created_at >= ?"
        ).bind(since).first(),
        env.DB.prepare(
          "SELECT COUNT(*) AS reqs, COALESCE(SUM(prompt_tokens), 0) AS pin, COALESCE(SUM(completion_tokens), 0) AS pout, COALESCE(SUM(credits_charged), 0) AS cr, COALESCE(SUM(cost_usd), 0) AS cost FROM usage_logs WHERE created_at >= ?"
        ).bind(since).first(),
        env.DB.prepare(
          "SELECT COUNT(*) AS users, COALESCE(SUM(balance), 0) AS bal, COALESCE(SUM(total_granted), 0) AS granted, COALESCE(SUM(total_spent), 0) AS spent FROM user_balances"
        ).first()
      ]);

      let spentSinceSet = 0;
      if (pw.base_tokens > 0 && pw.set_at > 0) {
        const spRow = await env.DB.prepare(
          "SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tok FROM usage_logs WHERE created_at >= ?"
        ).bind(pw.set_at).first();
        spentSinceSet = Math.max(0, Number(spRow && spRow.tok) || 0);
      }

      const periodTokens = (Number(usage && usage.pin) || 0) + (Number(usage && usage.pout) || 0);
      const revStars = Number(realPay && realPay.stars) || 0;
      const revUsd = Number((revStars * starRate).toFixed(4));
      const apiCostUsd = pw.cost_per_1m_usd > 0
        ? Number(((periodTokens * pw.cost_per_1m_usd) / 1e6).toFixed(6))
        : Number((Number(usage && usage.cost) || 0).toFixed(6));
      const profitUsd = Number((revUsd - apiCostUsd).toFixed(4));
      const paidCnt = Number(realPay && realPay.cnt) || 0;

      return {
        days,
        star_usd_rate: starRate,
        provider_wallet: {
          base_tokens: pw.base_tokens,
          set_at: pw.set_at,
          spent_since_set: spentSinceSet,
          remaining_tokens: Math.max(0, pw.base_tokens - spentSinceSet),
          cost_per_1m_usd: pw.cost_per_1m_usd
        },
        revenue_stars: revStars,
        revenue_usd: revUsd,
        paid_count: paidCnt,
        paying_users: Number(realPay && realPay.buyers) || 0,
        avg_check_stars: paidCnt > 0 ? Math.round(revStars / paidCnt) : 0,
        requests_count: Number(usage && usage.reqs) || 0,
        prompt_tokens: Number(usage && usage.pin) || 0,
        completion_tokens: Number(usage && usage.pout) || 0,
        period_tokens: periodTokens,
        credits_spent: Number(usage && usage.cr) || 0,
        api_cost_usd: apiCostUsd,
        profit_usd: profitUsd,
        wallet_users: Number(bals && bals.users) || 0,
        total_balances: Number(bals && bals.bal) || 0,
        total_granted_all: Number(bals && bals.granted) || 0,
        total_spent_all: Number(bals && bals.spent) || 0
      };
    };

    const queryUsers = () => env.DB.prepare(`
      SELECT
        u.telegram_user_id AS user_id,
        u.first_name,
        u.username,
        COALESCE(b.balance, 0) AS balance,
        COALESCE(b.reserved, 0) AS reserved,
        COALESCE(b.total_granted, 0) AS total_granted,
        COALESCE(b.total_spent, 0) AS total_spent,
        CASE WHEN b.telegram_user_id IS NOT NULL THEN 1 ELSE 0 END AS has_wallet,
        CASE WHEN m.telegram_user_id IS NOT NULL THEN 1 ELSE 0 END AS has_managed,
        m.code AS managed_code,
        COALESCE(b.updated_at, 0) AS updated_at
      FROM users u
      LEFT JOIN user_balances b ON b.telegram_user_id = u.telegram_user_id
      LEFT JOIN user_managed m ON m.telegram_user_id = u.telegram_user_id
      WHERE b.telegram_user_id IS NOT NULL OR m.telegram_user_id IS NOT NULL
      ORDER BY has_wallet DESC, has_managed DESC, balance DESC, u.last_seen DESC
      LIMIT 200
    `).all();

    const queryPayments = (payDays) => {
      const since = payDays > 0 ? Date.now() - payDays * 86400000 : 0;
      return env.DB.prepare(`
        SELECT p.id, p.user_id, u.first_name, u.username, p.package_id, p.credits, p.stars, p.usd_value, p.created_at, p.paid_at
        FROM payments p
        LEFT JOIN users u ON u.telegram_user_id = p.user_id
        WHERE p.status = 'paid' AND COALESCE(p.is_test, 0) = 0 AND p.created_at >= ?
        ORDER BY COALESCE(p.paid_at, p.created_at) DESC
        LIMIT 150
      `).bind(since).all();
    };

    // Все вкладки финансов за один запрос (для мгновенной фоновой предзагрузки)
    if (p === "/admin/finance/all" && m === "GET") {
      const rawDays = url.searchParams.get("days");
      const days = rawDays === "0" ? 0 : Math.max(0, Math.min(3650, parseInt(rawDays) || 30));
      const payDays = Math.max(0, Math.min(3650, parseInt(url.searchParams.get("pay_days")) || 0));
      const [stats, usersRes, payRes, packages] = await Promise.all([
        buildStats(days),
        queryUsers(),
        queryPayments(payDays),
        getPackages(env)
      ]);
      return response({
        stats,
        users: usersRes.results,
        payments: payRes.results,
        packages
      });
    }

    // Статистика: кошелёк провайдера, выданные/израсходованные кредиты и прибыль
    if (p === "/admin/finance/stats" && m === "GET") {
      const rawDays = url.searchParams.get("days");
      const days = rawDays === "0" ? 0 : Math.max(0, Math.min(3650, parseInt(rawDays) || 30));
      return response(await buildStats(days));
    }

    // Сохранение баланса кошелька провайдера и параметров расчёта прибыли
    if (p === "/admin/finance/provider-wallet" && m === "PUT") {
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const cur = await getProviderWallet(env);
      const next = { base_tokens: cur.base_tokens, set_at: cur.set_at, cost_per_1m_usd: cur.cost_per_1m_usd };

      if (body.base_tokens != null && body.base_tokens !== "") {
        const val = Math.max(0, Math.min(1000000000000, Math.round(Number(body.base_tokens) || 0)));
        if (body.mode === "add") {
          let spent = 0;
          if (cur.base_tokens > 0 && cur.set_at > 0) {
            const spRow = await env.DB.prepare(
              "SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tok FROM usage_logs WHERE created_at >= ?"
            ).bind(cur.set_at).first();
            spent = Math.max(0, Number(spRow && spRow.tok) || 0);
          }
          next.base_tokens = Math.max(0, cur.base_tokens - spent) + val;
          next.set_at = Date.now();
        } else {
          next.base_tokens = val;
          next.set_at = Date.now();
        }
      }
      if (body.cost_per_1m_usd != null && body.cost_per_1m_usd !== "") {
        const c = Number(body.cost_per_1m_usd);
        if (!Number.isFinite(c) || c < 0 || c > 10000) return response({ error: "Некорректная цена за 1M токенов" }, 400);
        next.cost_per_1m_usd = Number(c.toFixed(4));
      }
      await env.DB.prepare(`
        INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
      `).bind(PROVIDER_WALLET_KEY, JSON.stringify(next)).run();

      let starRate = await getStarUsdRate(env);
      if (body.star_usd_rate != null && body.star_usd_rate !== "") {
        const r = Number(body.star_usd_rate);
        if (!Number.isFinite(r) || r <= 0 || r >= 10) return response({ error: "Некорректный курс Stars → USD" }, 400);
        starRate = r;
        await env.DB.prepare(`
          INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
        `).bind(STAR_USD_RATE_KEY, String(r)).run();
      }
      return response({ ok: true, provider_wallet: next, star_usd_rate: starRate });
    }

    // История оплат Telegram Stars
    if (p === "/admin/finance/payments" && m === "GET") {
      const days = Math.max(0, Math.min(3650, parseInt(url.searchParams.get("days")) || 0));
      const payRes = await queryPayments(days);
      return response({ items: payRes.results });
    }

    // Пользователи и их балансы
    if (p === "/admin/finance/users" && m === "GET") {
      const { results } = await queryUsers();
      return response({ items: results });
    }

    // История операций конкретного пользователя
    const mtx = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/tx$/);
    if (mtx && m === "GET") {
      const uid = mtx[1];
      const { results } = await env.DB.prepare(
        "SELECT id, type, amount, balance_after, meta, created_at FROM credit_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 200"
      ).bind(uid).all();
      return response({ items: results });
    }

    // Ручное начисление / списание кредитов пользователю
    const madj = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/adjust$/);
    if (madj && m === "POST") {
      const uid = madj[1];
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const amount = Math.round(Number(body.amount) || 0);
      if (!amount || Math.abs(amount) > 1000000000) {
        return response({ error: "Укажите ненулевую сумму кредитов" }, 400);
      }
      const reason = String(body.reason || "").trim().slice(0, 120);
      await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_user_id) VALUES (?)").bind(uid).run();
      const credits = await adjustUserCredits(env, uid, amount, amount > 0 ? "admin_grant" : "admin_debit", { reason, by: a.userId });

      if (body.notify !== false && amount > 0) {
        try {
          await tgCall(env, "sendMessage", {
            chat_id: uid,
            text: "🎁 <b>Начисление VEYRA Credits</b>\n\nНа ваш баланс начислено: <b>+" + amount.toLocaleString("ru-RU") + " VEYRA Credits</b>" +
              (reason ? "\nКомментарий: " + escHtml(reason) : "") +
              "\nТекущий баланс: <b>" + Number(credits.balance).toLocaleString("ru-RU") + " VEYRA Credits</b>",
            parse_mode: "HTML"
          });
        } catch {}
      }
      return response({ ok: true, credits });
    }

    // Полный сброс системного подключения и удаление информации о пользователе (из «Пользователи → Балансы»)
    const mdelb = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/balance$/);
    if (mdelb && m === "DELETE") {
      const uid = mdelb[1];
      await env.DB.batch([
        env.DB.prepare("DELETE FROM user_managed WHERE telegram_user_id = ?").bind(uid),
        env.DB.prepare("DELETE FROM user_balances WHERE telegram_user_id = ?").bind(uid),
        env.DB.prepare("DELETE FROM credit_transactions WHERE user_id = ?").bind(uid),
        env.DB.prepare("DELETE FROM setup_redemptions WHERE user_id = ?").bind(uid),
        env.DB.prepare("DELETE FROM users WHERE telegram_user_id = ?").bind(uid)
      ]);
      return response({ ok: true });
    }

    // Текущие настройки системного подключения пользователя (без выдачи ключа)
    const mman = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/managed$/);
    if (mman && m === "GET") {
      const uid = mman[1];
      const d = await loadManaged(env, uid);
      if (!d) return response({ active: false });
      return response(Object.assign({ active: true }, managedMeta(d)));
    }

    // Загрузка списка моделей напрямую от провайдера по сохранённому ключу пользователя
    const mmod = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/managed\/models$/);
    if (mmod && m === "GET") {
      const uid = mmod[1];
      const d = await loadManaged(env, uid);
      if (!d) return response({ error: "У пользователя нет системного подключения" }, 404);
      const meta = PROVIDER_META[d.provider] || { type: "oai", base: "" };
      const base = String(d.base || meta.base || "").replace(/\/+$/, "");
      if (!/^https:\/\//i.test(base)) return response({ error: "Некорректный адрес провайдера" }, 500);

      let target, init;
      if (meta.type === "anthropic") {
        target = base + "/v1/models?limit=100";
        init = { method: "GET", headers: { "x-api-key": d.key, "anthropic-version": "2023-06-01" } };
      } else if (meta.type === "gemini") {
        target = base + "/models?pageSize=200";
        init = { method: "GET", headers: { "x-goog-api-key": d.key } };
      } else {
        target = base + "/models";
        init = { method: "GET", headers: d.key ? { Authorization: "Bearer " + d.key } : {} };
      }

      let up;
      try {
        up = await fetch(target, init);
      } catch {
        return response({ error: "Провайдер ИИ недоступен" }, 502);
      }
      if (!up.ok) {
        return response({ error: "Провайдер вернул ошибку " + up.status }, 502);
      }
      let j = {};
      try { j = await up.json(); } catch { return response({ error: "Некорректный ответ провайдера" }, 502); }
      let list = meta.type === "gemini"
        ? (j.models || []).filter(x => (x.supportedGenerationMethods || []).includes("generateContent")).map(x => String(x.name || "").replace(/^models\//, ""))
        : (j.data || []).map(x => x.id);
      list = Array.from(new Set(list.filter(x => typeof x === "string" && x.length > 0 && x.length < 120))).sort();
      return response({ models: list });
    }

    // Обновление списка моделей пользователя (ключ, провайдер и баланс сохраняются)
    if (mman && m === "PUT") {
      const uid = mman[1];
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const d = await loadManaged(env, uid);
      if (!d) return response({ error: "У пользователя нет системного подключения" }, 404);

      const models = Array.from(new Set(
        (Array.isArray(body.models) ? body.models : [])
          .filter(x => typeof x === "string" && x.trim().length > 0 && x.trim().length < 120)
          .map(x => x.trim())
      )).slice(0, 100);

      if (!models.length) {
        return response({ error: "Выберите хотя бы одну модель" }, 400);
      }

      const next = Object.assign({}, d, { models });
      const enc = await encryptKey(JSON.stringify(next), env.ENCRYPTION_SECRET);
      await env.DB.prepare(
        "UPDATE user_managed SET payload = ?, iv = ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(enc.encrypted_key, enc.iv, Date.now(), uid).run();

      if (body.notify === true) {
        try {
          const preview = "\nДоступные модели:\n• " + models.slice(0, 10).map(escHtml).join("\n• ") +
            (models.length > 10 ? "\n…и ещё " + (models.length - 10) : "");
          await tgCall(env, "sendMessage", {
            chat_id: uid,
            text: "🤖 <b>Список моделей обновлён!</b>" + preview + "\n\nИзменения уже применены — просто откройте приложение.",
            parse_mode: "HTML",
            reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: APP_URL } }]] }
          });
        } catch {}
      }

      return response(Object.assign({ ok: true }, managedMeta(next)));
    }

    // Пакеты пополнения
    if (p === "/admin/finance/packages" && m === "GET") {
      return response({ packages: await getPackages(env) });
    }

    if (p === "/admin/finance/packages" && m === "PUT") {
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const pkgs = body.reset ? DEFAULT_PACKAGES.map(x => Object.assign({}, x)) : sanitizePackages(body.packages);
      await env.DB.prepare(`
        INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
      `).bind(PACKAGES_CONFIG_KEY, JSON.stringify(pkgs)).run();
      return response({ ok: true, packages: pkgs });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("http", e);
    return response({ error: "Server error" }, 500);
  }
}

/* =====================================================================
   ОТЗЫВЫ И ПРЕДЛОЖЕНИЯ
   ===================================================================== */
const FEEDBACK_TYPES = new Set(["review", "idea", "bug", "code"]);
const FEEDBACK_MAX_LEN = 2000;
const FEEDBACK_COOLDOWN_MS = 30000;

async function handleFeedback(request, env, url) {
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
      let text = typeof body.text === "string" ? body.text.trim() : "";
      const anonymous = type === "code" ? 0 : (body.anonymous ? 1 : 0);

      if (type === "code") {
        if (!text) text = "Заявка на получение кода быстрой настройки";
        try { await touchUser(env, a.user); } catch {}
      } else if (text.length < 3) {
        return response({ error: "Сообщение слишком короткое" }, 400);
      }
      if (text.length > FEEDBACK_MAX_LEN) {
        return response({ error: "Сообщение слишком длинное (максимум " + FEEDBACK_MAX_LEN + " символов)" }, 400);
      }

      const now = Date.now();
      const last = await env.DB.prepare(
        "SELECT created_at FROM feedback WHERE user_id = ? ORDER BY created_at DESC LIMIT 1"
      ).bind(a.userId).first();

      if (last && now - Number(last.created_at) < FEEDBACK_COOLDOWN_MS) {
        const wait = Math.ceil((FEEDBACK_COOLDOWN_MS - (now - Number(last.created_at))) / 1000);
        return response({ error: "Подождите " + wait + " сек. перед следующей отправкой" }, 429);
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
        "SELECT id, user_id, first_name, username, type, text, anonymous, status, created_at FROM feedback ORDER BY created_at DESC LIMIT 100"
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
    return response({ error: "Server error" }, 500);
  }
}

/* =====================================================================
   ПАТЧЕР GITHUB (Dry Run, строгие валидаторы, атомарный коммит и откат)
   ===================================================================== */
const PATCH_MAX_OPS = 60;
const PATCH_MAX_FILES = 30;
const PATCH_ALLOWED_PATH_RE = /^(index\.html|README\.md|theme-[a-z0-9_-]{1,50}\.css|themes\/[a-z0-9_-]{1,50}\.css|(?:css|js)\/[a-z0-9._-]{1,60}\.(?:css|js))$/i;
const PATCH_PROTECTED_DELETE = new Set(["index.html", "js/core.js", "js/admin.js", "js/init.js", "css/core.css"]);

function decodeBase64Utf8(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return decoder.decode(bytes);
}

function ghHeaders(env) {
  const h = {
    "User-Agent": "veyra-ai-worker",
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  if (env.GITHUB_TOKEN) h.Authorization = "Bearer " + env.GITHUB_TOKEN;
  return h;
}

async function ghApi(env, method, path, body) {
  const init = { method, headers: ghHeaders(env) };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch("https://api.github.com" + path, init);
  let data = null;
  try { data = await res.json(); } catch {}
  return { ok: res.ok, status: res.status, data };
}

async function fetchRepoFileText(env, repo, branch, filePath) {
  const encPath = filePath.split("/").map(encodeURIComponent).join("/");
  if (env.GITHUB_TOKEN) {
    const r = await ghApi(env, "GET", `/repos/${repo}/contents/${encPath}?ref=${encodeURIComponent(branch)}`);
    if (r.status === 404) return { exists: false, content: "" };
    if (!r.ok || !r.data) throw new Error(`GitHub не отдал ${filePath} (HTTP ${r.status})`);
    if (typeof r.data.content === "string") {
      return { exists: true, content: decodeBase64Utf8(r.data.content) };
    }
    if (r.data.download_url) {
      const dr = await fetch(r.data.download_url, { headers: ghHeaders(env) });
      if (dr.ok) return { exists: true, content: await dr.text() };
    }
    throw new Error(`Не удалось прочитать ${filePath}`);
  }
  const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${encPath}?t=${Date.now()}`;
  const res = await fetch(rawUrl, { headers: { "User-Agent": "veyra-ai-worker" } });
  if (res.status === 404) return { exists: false, content: "" };
  if (!res.ok) throw new Error(`Не удалось прочитать ${filePath} (HTTP ${res.status})`);
  return { exists: true, content: await res.text() };
}

function parsePatchInput(raw) {
  if (raw && typeof raw === "object") return raw;
  let txt = String(raw || "").trim();
  const fence = txt.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) txt = fence[1].trim();
  if (!txt) throw new Error("Патч пустой");
  let obj;
  try { obj = JSON.parse(txt); } catch (e) { throw new Error("Некорректный JSON: " + ((e && e.message) || "синтаксическая ошибка")); }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("Корнем патча должен быть JSON-объект");
  return obj;
}

function validateJsSyntax(filePath, src) {
  const errs = [];
  if (/^```/m.test(src)) errs.push(`${filePath}: найдены маркеры Markdown \`\`\` внутри JS-кода`);
  let i = 0;
  const n = src.length;
  const stack = [];
  const pairs = { "{": "}", "(": ")", "[": "]" };
  const regexPrev = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "/", "%", "~", "^", "<", ">"]);
  let inLc = false, inBc = false, inS = null, inRx = false, inCc = false, prev = "";
  let line = 1;
  while (i < n) {
    const ch = src[i];
    const nxt = i + 1 < n ? src[i + 1] : "";
    if (ch === "\n") line++;
    if (inLc) {
      if (ch === "\n") inLc = false;
      i++; continue;
    }
    if (inBc) {
      if (ch === "*" && nxt === "/") { inBc = false; i += 2; continue; }
      i++; continue;
    }
    if (inS) {
      if (ch === "\\") { if (nxt === "\n") line++; i += 2; continue; }
      if (ch === inS) { inS = null; prev = '"'; }
      i++; continue;
    }
    if (inRx) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === "[") { inCc = true; i++; continue; }
      if (ch === "]" && inCc) { inCc = false; i++; continue; }
      if (ch === "/" && !inCc) { inRx = false; prev = "r"; i++; continue; }
      if (ch === "\n") { inRx = false; inCc = false; }
      i++; continue;
    }
    if (ch === "/" && nxt === "/") { inLc = true; i += 2; continue; }
    if (ch === "/" && nxt === "*") { inBc = true; i += 2; continue; }
    if (ch === "/" && (prev === "" || regexPrev.has(prev))) { inRx = true; inCc = false; i++; continue; }
    if (ch === "'" || ch === '"' || ch === "`") { inS = ch; i++; continue; }
    if (pairs[ch]) {
      stack.push({ exp: pairs[ch], line });
      prev = ch;
    } else if (ch === "}" || ch === ")" || ch === "]") {
      const top = stack.pop();
      if (!top || top.exp !== ch) {
        errs.push(`${filePath}: лишняя или непарная скобка «${ch}» в строке ${line}`);
        break;
      }
      prev = ch;
    } else if (!/\s/.test(ch)) {
      if (/[a-zA-Z_$]/.test(ch)) {
        let j = i;
        while (j < n && /[a-zA-Z0-9_$]/.test(src[j])) j++;
        const kw = src.slice(i, j);
        prev = (kw === "return" || kw === "case" || kw === "throw" || kw === "typeof" || kw === "void" || kw === "delete" || kw === "in" || kw === "of" || kw === "else" || kw === "do") ? "=" : "id";
        i = j; continue;
      }
      prev = ch;
    }
    i++;
  }
  if (!errs.length) {
    if (inBc) errs.push(`${filePath}: незакрытый комментарий /* ... */`);
    else if (inS) errs.push(`${filePath}: незакрытая строка (${inS})`);
    else if (stack.length) {
      const last = stack[stack.length - 1];
      errs.push(`${filePath}: не закрыта скобка (ожидается «${last.exp}», открыта в строке ${last.line})`);
    }
  }
  return errs;
}

function validateCssSyntax(filePath, src) {
  const errs = [];
  let i = 0, d = 0, line = 1, inC = false, inS = null;
  const n = src.length;
  while (i < n) {
    const ch = src[i], nxt = i + 1 < n ? src[i + 1] : "";
    if (ch === "\n") line++;
    if (inC) { if (ch === "*" && nxt === "/") { inC = false; i += 2; continue; } i++; continue; }
    if (inS) { if (ch === "\\") { i += 2; continue; } if (ch === inS) inS = null; i++; continue; }
    if (ch === "/" && nxt === "*") { inC = true; i += 2; continue; }
    if (ch === "'" || ch === '"') { inS = ch; i++; continue; }
    if (ch === "{") d++;
    else if (ch === "}") {
      d--;
      if (d < 0) { errs.push(`${filePath}: лишняя закрывающая «}» в строке ${line}`); break; }
    }
    i++;
  }
  if (!errs.length) {
    if (inC) errs.push(`${filePath}: незакрытый CSS-комментарий`);
    else if (inS) errs.push(`${filePath}: незакрытая строка в CSS`);
    else if (d !== 0) errs.push(`${filePath}: не закрыто блоков «{»: ${d}`);
  }
  const svgRe = /url\((['"]?)data:image\/svg\+xml,([^)'"]+)\1\)/gi;
  let m;
  while ((m = svgRe.exec(src)) !== null) {
    const rawUri = m[2];
    if (rawUri.indexOf("#") >= 0) {
      errs.push(`${filePath}: неэкранированный символ «#» внутри data:image/svg+xml (нужно %23)`);
      break;
    }
    try {
      const dec = decodeURIComponent(rawUri);
      if (!/<svg[\s>]/i.test(dec) || !/<\/svg>/i.test(dec)) {
        errs.push(`${filePath}: повреждённый встроенный SVG (нет <svg>...</svg>)`);
        break;
      }
    } catch {
      errs.push(`${filePath}: некорректная URL-кодировка data:image/svg+xml`);
      break;
    }
  }
  return errs;
}

function validateHtmlSyntax(filePath, src) {
  const errs = [];
  if (!/<!doctype\s+html>/i.test(src)) errs.push(`${filePath}: отсутствует <!doctype html>`);
  if (!/<html[\s>]/i.test(src) || !/<\/html>/i.test(src)) errs.push(`${filePath}: нарушена структура <html>...</html>`);
  if (!/<body[\s>]/i.test(src) || !/<\/body>/i.test(src)) errs.push(`${filePath}: нарушена структура <body>...</body>`);
  const scOpen = (src.match(/<script\b/gi) || []).length;
  const scClose = (src.match(/<\/script>/gi) || []).length;
  if (scOpen !== scClose) errs.push(`${filePath}: несовпадение тегов <script> (${scOpen}) и </script> (${scClose})`);
  return errs;
}

function computeLineStatsAndDiff(oldText, newText) {
  const a = oldText ? oldText.split("\n") : [];
  const b = newText ? newText.split("\n") : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1, endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
  const remSlice = a.slice(start, endA + 1);
  const addSlice = b.slice(start, endB + 1);
  const lines = [];
  if (start > 0) lines.push("  " + a[start - 1]);
  const maxShow = 14;
  remSlice.slice(0, maxShow).forEach(l => lines.push("- " + l));
  if (remSlice.length > maxShow) lines.push(`- … ещё ${remSlice.length - maxShow} строк`);
  addSlice.slice(0, maxShow).forEach(l => lines.push("+ " + l));
  if (addSlice.length > maxShow) lines.push(`+ … ещё ${addSlice.length - maxShow} строк`);
  if (endA + 1 < a.length) lines.push("  " + a[endA + 1]);
  return {
    removed: remSlice.length,
    added: addSlice.length,
    diff: lines.join("\n").slice(0, 1800)
  };
}

async function preparePatchPlan(env, rawPatch) {
  const repo = String(env.GITHUB_REPO || GITHUB_REPO).trim();
  const branch = String(env.GITHUB_BRANCH || "main").trim();
  const errors = [];
  let spec;
  try {
    spec = parsePatchInput(rawPatch);
  } catch (e) {
    return { ok: false, errors: [(e && e.message) || "Некорректный формат патча"], repo, branch };
  }

  const message = String(spec.message || "chore: patch via admin panel").trim().slice(0, 120) || "chore: patch via admin panel";
  const bumpCache = spec.bumpCache !== false;
  const ops = Array.isArray(spec.ops) ? spec.ops : [];
  if (!ops.length) return { ok: false, errors: ["Список операций ops пуст"], repo, branch };
  if (ops.length > PATCH_MAX_OPS) return { ok: false, errors: [`Слишком много операций (максимум ${PATCH_MAX_OPS})`], repo, branch };

  const uniquePaths = new Set();
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op || typeof op !== "object") { errors.push(`Операция #${i + 1}: неверный формат`); continue; }
    const fp = String(op.file || "").trim().replace(/^\/+/, "");
    if (!fp || fp.includes("..") || !PATCH_ALLOWED_PATH_RE.test(fp)) {
      errors.push(`Операция #${i + 1}: путь «${fp || "(пусто)"}» не разрешён белым списком`);
      continue;
    }
    const act = String(op.action || "replace").toLowerCase();
    if (!["replace", "append", "prepend", "create", "overwrite", "delete", "move"].includes(act)) {
      errors.push(`Операция #${i + 1} (${fp}): неизвестное действие «${act}»`);
      continue;
    }
    if (act === "delete" && PATCH_PROTECTED_DELETE.has(fp)) {
      errors.push(`Операция #${i + 1}: защищённый файл «${fp}» нельзя удалить патчем`);
      continue;
    }
    if (act === "move") {
      const fromFp = String(op.from || "").trim().replace(/^\/+/, "");
      if (!fromFp || fromFp.includes("..") || !PATCH_ALLOWED_PATH_RE.test(fromFp)) {
        errors.push(`Операция #${i + 1}: исходный путь «${fromFp || "(пусто)"}» не разрешён белым списком`);
        continue;
      }
      if (PATCH_PROTECTED_DELETE.has(fromFp)) {
        errors.push(`Операция #${i + 1}: защищённый файл «${fromFp}» нельзя переносить патчем`);
        continue;
      }
      if (fromFp === fp) {
        errors.push(`Операция #${i + 1}: исходный и целевой пути совпадают (${fp})`);
        continue;
      }
      uniquePaths.add(fromFp);
    }
    uniquePaths.add(fp);
  }
  if (uniquePaths.size > PATCH_MAX_FILES) {
    errors.push(`Затронуто слишком много файлов (${uniquePaths.size}, максимум ${PATCH_MAX_FILES})`);
  }
  if (errors.length) return { ok: false, errors, repo, branch };

  // Загружаем исходные версии всех затронутых файлов
  const filesMap = new Map();
  try {
    await Promise.all(Array.from(uniquePaths).map(async fp => {
      const f = await fetchRepoFileText(env, repo, branch, fp);
      filesMap.set(fp, {
        path: fp,
        existed: f.exists,
        original: f.content,
        current: f.content,
        deleted: false,
        kind: f.exists ? "replace" : "create",
        warnings: [],
        note: ""
      });
    }));
  } catch (e) {
    return { ok: false, errors: [(e && e.message) || "Не удалось загрузить файлы с GitHub"], repo, branch };
  }

  // Применяем операции последовательно в памяти
  const movedThemes = {};
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const fp = String(op.file || "").trim().replace(/^\/+/, "");
    const act = String(op.action || "replace").toLowerCase();
    const st = filesMap.get(fp);
    if (!st) continue;

    if (act === "create") {
      if (st.existed && !st.deleted) {
        errors.push(`#${i + 1} (${fp}): файл уже существует — используйте action:"overwrite" или "replace"`);
        continue;
      }
      if (typeof op.content !== "string") { errors.push(`#${i + 1} (${fp}): требуется строковое поле content`); continue; }
      st.current = op.content;
      st.deleted = false;
      st.kind = "create";
      st.note = "Новый файл";
    } else if (act === "overwrite") {
      if (typeof op.content !== "string") { errors.push(`#${i + 1} (${fp}): требуется строковое поле content`); continue; }
      st.current = op.content;
      st.deleted = false;
      st.kind = st.existed ? "overwrite" : "create";
      st.note = st.existed ? "Полная замена" : "Новый файл";
    } else if (act === "delete") {
      if (!st.existed) { errors.push(`#${i + 1} (${fp}): файл не найден для удаления`); continue; }
      st.deleted = true;
      st.current = "";
      st.kind = "delete";
      st.note = "Удаление файла";
    } else if (act === "move") {
      const fromFp = String(op.from || "").trim().replace(/^\/+/, "");
      const src = filesMap.get(fromFp);
      if (!src || !src.existed || src.deleted) {
        if (op.optional) continue;
        errors.push(`#${i + 1}: исходный файл «${fromFp}» не найден на GitHub`);
        continue;
      }
      st.current = src.current;
      st.deleted = false;
      st.kind = st.existed ? "overwrite" : "create";
      st.note = "Перенесено из " + fromFp;
      src.deleted = true;
      src.current = "";
      src.kind = "delete";
      src.note = "Перенесено в " + fp;
      if (THEME_FILE_RE.test(fromFp) && THEME_FILE_RE.test(fp)) movedThemes[fromFp] = fp;
    } else if (act === "append" || act === "prepend") {
      if (!st.existed || st.deleted) { errors.push(`#${i + 1} (${fp}): файл не существует`); continue; }
      const chunk = typeof op.content === "string" ? op.content : (typeof op.replace === "string" ? op.replace : null);
      if (chunk === null) { errors.push(`#${i + 1} (${fp}): требуется поле content`); continue; }
      if (op.once !== false && chunk.trim() && st.current.includes(chunk.trim())) {
        st.warnings.push("Фрагмент уже присутствует (пропущен)");
        continue;
      }
      st.current = act === "append" ? (st.current.replace(/\s*$/, "\n") + chunk) : (chunk + "\n" + st.current);
      st.kind = "replace";
      st.note = act === "append" ? "Добавление в конец" : "Добавление в начало";
    } else if (act === "replace") {
      if (!st.existed || st.deleted) { errors.push(`#${i + 1} (${fp}): файл не существует`); continue; }
      if (typeof op.find !== "string" || !op.find.length) { errors.push(`#${i + 1} (${fp}): требуется непустое поле find`); continue; }
      if (typeof op.replace !== "string") { errors.push(`#${i + 1} (${fp}): требуется поле replace`); continue; }
      const parts = st.current.split(op.find);
      const count = parts.length - 1;
      if (count === 0) {
        errors.push(`#${i + 1} (${fp}): фрагмент find не найден в актуальной версии файла`);
        continue;
      }
      if (count > 1 && !op.all) {
        errors.push(`#${i + 1} (${fp}): фрагмент find встречается ${count} раза — уточните контекст (или укажите "all": true)`);
        continue;
      }
      st.current = op.all ? parts.join(op.replace) : (parts[0] + op.replace + parts.slice(1).join(op.find));
      st.kind = "replace";
      st.note = count > 1 ? `Замен: ${count}` : "Точечная замена";
    }
  }

  if (errors.length) return { ok: false, errors, repo, branch };

  // Автоматический сброс кэша ?v= в index.html при изменении css/*.css или js/*.js
  const assetsTouched = Array.from(filesMap.values())
    .filter(st => !st.deleted && st.current !== st.original && /^(?:css|js)\/[^/]+\.(?:css|js)$/i.test(st.path))
    .map(st => st.path);

  if (bumpCache && assetsTouched.length) {
    let idxSt = filesMap.get("index.html");
    if (!idxSt) {
      try {
        const f = await fetchRepoFileText(env, repo, branch, "index.html");
        if (f.exists) {
          idxSt = { path: "index.html", existed: true, original: f.content, current: f.content, deleted: false, kind: "cache", warnings: [], note: "" };
          filesMap.set("index.html", idxSt);
        }
      } catch {}
    }
    if (idxSt && !idxSt.deleted) {
      const nums = Array.from(idxSt.current.matchAll(/\?v=(\d+)/g), m => parseInt(m[1], 10)).filter(Number.isFinite);
      const nextV = (nums.length ? Math.max(...nums) : 41) + 1;
      let bumped = 0;
      for (const ap of assetsTouched) {
        const escAp = ap.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(`((?:href|src)=["']${escAp})(?:\\?v=\\d+)?(["'])`, "g");
        const before = idxSt.current;
        idxSt.current = idxSt.current.replace(re, `$1?v=${nextV}$2`);
        if (idxSt.current !== before) bumped++;
      }
      if (bumped > 0) {
        idxSt.note = idxSt.note ? (idxSt.note + ` · авто-кэш ?v=${nextV}`) : `Автосброс кэша ?v=${nextV}`;
      }
    }
  }

  // Собираем только реально изменившиеся файлы и проверяем синтаксис
  const changed = [];
  let themesTouched = false;
  for (const st of filesMap.values()) {
    const isChanged = st.deleted ? st.existed : (!st.existed || st.current !== st.original);
    if (!isChanged) continue;
    if (THEME_FILE_RE.test(st.path)) themesTouched = true;
    if (!st.deleted) {
      if (/\.js$/i.test(st.path)) errors.push(...validateJsSyntax(st.path, st.current));
      else if (/\.css$/i.test(st.path)) errors.push(...validateCssSyntax(st.path, st.current));
      else if (/\.html$/i.test(st.path)) errors.push(...validateHtmlSyntax(st.path, st.current));
    }
    const stat = computeLineStatsAndDiff(st.existed ? st.original : "", st.deleted ? "" : st.current);
    changed.push({
      path: st.path,
      action: st.kind,
      deleted: st.deleted,
      content: st.current,
      added: stat.added,
      removed: stat.removed,
      diff: stat.diff,
      warnings: st.warnings,
      note: st.note
    });
  }

  if (errors.length) return { ok: false, errors, repo, branch };
  if (!changed.length) return { ok: false, errors: ["Изменений не обнаружено: файлы уже совпадают с результатом патча"], repo, branch };

  return { ok: true, repo, branch, message, files: changed, themesTouched, movedThemes };
}

async function commitAtomicPatch(env, plan) {
  const { repo, branch, message, files } = plan;
  const refRes = await ghApi(env, "GET", `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  if (!refRes.ok || !refRes.data || !refRes.data.object) {
    throw new Error(`Не удалось получить ветку ${branch} (HTTP ${refRes.status})`);
  }
  const headSha = refRes.data.object.sha;

  const commitRes = await ghApi(env, "GET", `/repos/${repo}/git/commits/${headSha}`);
  if (!commitRes.ok || !commitRes.data || !commitRes.data.tree) {
    throw new Error(`Не удалось прочитать последний коммит (HTTP ${commitRes.status})`);
  }
  const baseTreeSha = commitRes.data.tree.sha;

  const treeEntries = [];
  for (const f of files) {
    if (f.deleted) {
      treeEntries.push({ path: f.path, mode: "100644", type: "blob", sha: null });
    } else {
      const blobRes = await ghApi(env, "POST", `/repos/${repo}/git/blobs`, {
        content: f.content,
        encoding: "utf-8"
      });
      if (!blobRes.ok || !blobRes.data || !blobRes.data.sha) {
        throw new Error(`Не удалось загрузить файл ${f.path} (HTTP ${blobRes.status})`);
      }
      treeEntries.push({ path: f.path, mode: "100644", type: "blob", sha: blobRes.data.sha });
    }
  }

  const treeRes = await ghApi(env, "POST", `/repos/${repo}/git/trees`, {
    base_tree: baseTreeSha,
    tree: treeEntries
  });
  if (!treeRes.ok || !treeRes.data || !treeRes.data.sha) {
    throw new Error(`Не удалось собрать дерево коммита (HTTP ${treeRes.status})`);
  }

  const newCommitRes = await ghApi(env, "POST", `/repos/${repo}/git/commits`, {
    message,
    tree: treeRes.data.sha,
    parents: [headSha]
  });
  if (!newCommitRes.ok || !newCommitRes.data || !newCommitRes.data.sha) {
    throw new Error(`Не удалось создать коммит (HTTP ${newCommitRes.status})`);
  }
  const newCommitSha = newCommitRes.data.sha;

  const updRefRes = await ghApi(env, "PATCH", `/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, {
    sha: newCommitSha,
    force: false
  });
  if (!updRefRes.ok) {
    throw new Error(`Не удалось обновить ветку ${branch} (HTTP ${updRefRes.status}) — возможно, ветка успела измениться`);
  }

  return { commit_sha: newCommitSha, parent_sha: headSha };
}

/* Дерево файлов коммита: путь → {sha, mode} */
async function ghTreeMap(env, repo, commitSha) {
  const c = await ghApi(env, "GET", `/repos/${repo}/git/commits/${commitSha}`);
  if (!c.ok || !c.data || !c.data.tree) throw new Error("Не удалось прочитать коммит " + String(commitSha).slice(0, 7));
  const t = await ghApi(env, "GET", `/repos/${repo}/git/trees/${c.data.tree.sha}?recursive=1`);
  if (!t.ok || !t.data || !Array.isArray(t.data.tree)) throw new Error("Не удалось прочитать дерево коммита " + String(commitSha).slice(0, 7));
  if (t.data.truncated) throw new Error("Дерево репозитория слишком большое для отката");
  const map = new Map();
  for (const e of t.data.tree) if (e.type === "blob") map.set(e.path, { sha: e.sha, mode: e.mode });
  return { treeSha: c.data.tree.sha, map };
}

async function ghBlobText(env, repo, sha) {
  const r = await ghApi(env, "GET", `/repos/${repo}/git/blobs/${sha}`);
  if (!r.ok || !r.data || typeof r.data.content !== "string") throw new Error("Не удалось прочитать файл из GitHub");
  return decodeBase64Utf8(r.data.content);
}

/* Поднимает ?v= у перечисленных css/js в index.html (та же логика, что при автосбросе кэша в патчах) */
function bumpAssetVersions(indexText, assetPaths) {
  const nums = Array.from(indexText.matchAll(/\?v=(\d+)/g), m => parseInt(m[1], 10)).filter(Number.isFinite);
  const nextV = (nums.length ? Math.max(...nums) : 41) + 1;
  let out = indexText, bumped = 0;
  for (const ap of assetPaths) {
    const escAp = ap.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`((?:href|src)=["']${escAp})(?:\\?v=\\d+)?(["'])`, "g");
    const before = out;
    out = out.replace(re, `$1?v=${nextV}$2`);
    if (out !== before) bumped++;
  }
  return { text: out, nextV, bumped };
}

/* Откат патча: возвращает ТОЛЬКО файлы этого патча к версии до него. Всё, что менялось после (в том числе руками), не трогается.
   Если файл патча уже менялся позже — откат отклоняется, чтобы не затереть чужие правки. */
async function revertPatch(env, repo, branch, row) {
  let paths = [];
  try { const arr = JSON.parse(row.files || "[]"); if (Array.isArray(arr)) paths = arr.filter(x => typeof x === "string" && PATCH_ALLOWED_PATH_RE.test(x) && !x.includes("..")); } catch {}
  if (!paths.length || !row.commit_sha) return { status: 400, body: { error: "В записи патча нет файлов для отката" } };

  const refRes = await ghApi(env, "GET", `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  if (!refRes.ok || !refRes.data || !refRes.data.object) throw new Error("Не удалось прочитать ветку " + branch);
  const headSha = refRes.data.object.sha;

  const [head, patched, parent] = await Promise.all([
    ghTreeMap(env, repo, headSha), ghTreeMap(env, repo, row.commit_sha), ghTreeMap(env, repo, row.parent_sha)
  ]);

  const entries = [], conflicts = [], assets = [];
  let touchIndex = false;
  for (const fp of paths) {
    if (fp === "index.html") { touchIndex = true; continue; }
    const h = head.map.get(fp), pt = patched.map.get(fp), pr = parent.map.get(fp);
    const hs = h ? h.sha : null, ps = pt ? pt.sha : null, rs = pr ? pr.sha : null;
    if (hs !== ps) { conflicts.push(fp); continue; }       // файл менялся после патча
    if (hs === rs) continue;                                // уже совпадает с версией до патча
    entries.push({ path: fp, mode: (pr && pr.mode) || "100644", type: "blob", sha: rs });   // sha: null удаляет файл, созданный патчем
    if (/^(?:css|js)\/[^/]+\.(?:css|js)$/i.test(fp)) assets.push(fp);
  }

  if (touchIndex) {
    const hI = head.map.get("index.html"), pI = patched.map.get("index.html"), rI = parent.map.get("index.html");
    let restoredWhole = false;
    if (hI && pI && rI) {
      const norm = s => s.replace(/\?v=\d+/g, "?v=0");
      const [pText, rText] = await Promise.all([ghBlobText(env, repo, pI.sha), ghBlobText(env, repo, rI.sha)]);
      if (norm(pText) !== norm(rText)) {
        // патч менял сам index.html, а не только ?v=
        if (hI.sha !== pI.sha) conflicts.push("index.html");
        else { entries.push({ path: "index.html", mode: rI.mode || "100644", type: "blob", sha: rI.sha }); restoredWhole = true; }
      }
    }
    if (!restoredWhole && hI && assets.length) {
      // index.html остаётся текущим, но у откатываемых файлов поднимается ?v=, чтобы Telegram не держал в кэше версию патча
      const b = bumpAssetVersions(await ghBlobText(env, repo, hI.sha), assets);
      if (b.bumped > 0) {
        const blob = await ghApi(env, "POST", `/repos/${repo}/git/blobs`, { content: b.text, encoding: "utf-8" });
        if (!blob.ok || !blob.data || !blob.data.sha) throw new Error("Не удалось загрузить index.html (HTTP " + blob.status + ")");
        entries.push({ path: "index.html", mode: (hI && hI.mode) || "100644", type: "blob", sha: blob.data.sha });
      }
    }
  }

  if (conflicts.length) {
    return { status: 409, body: { error: "Откат невозможен: эти файлы менялись после патча — " + conflicts.join(", ") + ". Сначала откатите более поздние патчи или исправьте файлы вручную.", conflicts } };
  }
  if (!entries.length) return { status: 400, body: { error: "Нечего откатывать: файлы уже совпадают с версией до патча" } };

  const tree = await ghApi(env, "POST", `/repos/${repo}/git/trees`, { base_tree: head.treeSha, tree: entries });
  if (!tree.ok || !tree.data || !tree.data.sha) throw new Error("Не удалось собрать дерево отката (HTTP " + tree.status + ")");
  const rev = await ghApi(env, "POST", `/repos/${repo}/git/commits`, { message: "revert: " + row.message, tree: tree.data.sha, parents: [headSha] });
  if (!rev.ok || !rev.data || !rev.data.sha) throw new Error("Не удалось создать коммит отката");
  const upd = await ghApi(env, "PATCH", `/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: rev.data.sha, force: false });
  if (!upd.ok) throw new Error("Не удалось обновить ветку " + branch + " — возможно, она успела измениться");
  return { status: 200, commit_sha: rev.data.sha, head_sha: headSha };
}

async function handlePatches(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);
    await ensureSchema(env);

    const p = url.pathname, m = request.method;
    const repo = String(env.GITHUB_REPO || GITHUB_REPO).trim();
    const branch = String(env.GITHUB_BRANCH || "main").trim();

    if (p === "/admin/patches" && m === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id, message, commit_sha, parent_sha, files, status, created_at FROM patch_history ORDER BY created_at DESC LIMIT 20"
      ).all();
      return response({ configured: !!env.GITHUB_TOKEN, repo, branch, items: results || [] });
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
    return response({ error: (e && e.message) || "Server error" }, 500);
  }
}

/* =====================================================================
   ОБЛАЧНАЯ СИНХРОНИЗАЦИЯ НАСТРОЕК, МОДЕЛЕЙ И ТЕКСТОВОЙ ИСТОРИИ ЧАТОВ
   ===================================================================== */
const SYNC_SETTINGS_MAX = 200 * 1024;
const SYNC_CHAT_MAX = 400 * 1024;
const SYNC_MAX_CHATS = 100;
const SYNC_TOMBSTONE_TTL = 30 * 86400000;

function sanitizeSyncChat(raw) {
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
      content: typeof m.content === "string" ? m.content : ""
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
    messages.push(msg);
  }
  const chat = { id, title, model, updated, messages };
  let serialized = JSON.stringify(chat);
  // Если переписка слишком длинная для одной строки D1 — аккуратно обрезаем самые старые сообщения в облачной копии
  while (serialized.length > SYNC_CHAT_MAX && chat.messages.length > 2) {
    chat.messages.shift();
    serialized = JSON.stringify(chat);
  }
  if (serialized.length > SYNC_CHAT_MAX) return null;
  return { id, updated, serialized };
}

async function handleSync(request, env, url) {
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
        return { id: c.id, updated: c.updated, payload: enc.encrypted_key, iv: enc.iv };
      }));

      const now = Date.now();
      const ops = encrypted.map(c =>
        env.DB.prepare(`
          INSERT INTO user_chats (telegram_user_id, chat_id, payload, iv, updated_at, deleted)
          VALUES (?, ?, ?, ?, ?, 0)
          ON CONFLICT(telegram_user_id, chat_id) DO UPDATE SET
            payload = excluded.payload,
            iv = excluded.iv,
            updated_at = excluded.updated_at,
            deleted = 0
          WHERE excluded.updated_at >= user_chats.updated_at
        `).bind(uid, c.id, c.payload, c.iv, c.updated)
      );
      ops.push(
        env.DB.prepare("DELETE FROM user_chats WHERE telegram_user_id = ? AND deleted = 1 AND updated_at < ?")
          .bind(uid, now - SYNC_TOMBSTONE_TTL),
        env.DB.prepare(
          "DELETE FROM user_chats WHERE telegram_user_id = ? AND deleted = 0 AND chat_id NOT IN (" +
          "SELECT chat_id FROM user_chats WHERE telegram_user_id = ? AND deleted = 0 ORDER BY updated_at DESC LIMIT ?)"
        ).bind(uid, uid, SYNC_MAX_CHATS)
      );
      await env.DB.batch(ops);
      return response({ ok: true, saved: encrypted.length, server_time: now });
    }

    // DELETE /sync/chats — пометить все чаты пользователя удалёнными (синхронная очистка на всех устройствах)
    if (p === "/sync/chats" && m === "DELETE") {
      const now = Date.now();
      await env.DB.prepare(
        "UPDATE user_chats SET deleted = 1, payload = '', iv = '', updated_at = ? WHERE telegram_user_id = ? AND deleted = 0"
      ).bind(now, uid).run();
      return response({ ok: true, updated_at: now });
    }

    // DELETE /sync/chats/:id — пометить один чат удалённым
    const mdc = p.match(/^\/sync\/chats\/([\w-]{4,80})$/);
    if (mdc && m === "DELETE") {
      const chatId = mdc[1];
      const now = Date.now();
      await env.DB.prepare(`
        INSERT INTO user_chats (telegram_user_id, chat_id, payload, iv, updated_at, deleted)
        VALUES (?, ?, '', '', ?, 1)
        ON CONFLICT(telegram_user_id, chat_id) DO UPDATE SET
          payload = '',
          iv = '',
          updated_at = excluded.updated_at,
          deleted = 1
      `).bind(uid, chatId, now).run();
      return response({ ok: true, updated_at: now });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("sync", e);
    return response({ error: "Server error" }, 500);
  }
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin");

    if (origin && origin !== ALLOWED_ORIGIN) {
      return new Response("Forbidden", { status: 403 });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
          "Access-Control-Allow-Methods": CORS_METHODS,
          "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin"
        }
      });
    }

    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1").first();
        return response({ ok: true, database: true });
      } catch {
        return response({ ok: false, error: "Database unavailable" }, 500);
      }
    }

    if (url.pathname === "/webhook") return handleWebhook(request, env);

    if (url.pathname === "/files/send") return handleFiles(request, env);

    if (url.pathname === "/config" || url.pathname === "/admin/system-prompt" || url.pathname === "/admin/notify") {
      return handleConfig(request, env, url);
    }

    if (url.pathname === "/admin/themes") {
      return handleThemes(request, env, url);
    }

    if (url.pathname === "/admin/patches" || url.pathname.startsWith("/admin/patches/")) {
      return handlePatches(request, env, url);
    }

    if (url.pathname === "/feedback" || url.pathname === "/admin/feedback" || url.pathname.startsWith("/admin/feedback/")) {
      return handleFeedback(request, env, url);
    }

    if (url.pathname === "/admin/media" || url.pathname.startsWith("/admin/broadcasts")) {
      return handleAdmin(request, env, url);
    }

    if (url.pathname.startsWith("/payments/")) {
      return handlePayments(request, env, url);
    }

    if (url.pathname.startsWith("/admin/finance/")) {
      return handleFinance(request, env, url);
    }

    if (url.pathname === "/sync" || url.pathname.startsWith("/sync/")) {
      return handleSync(request, env, url);
    }

    if (url.pathname === "/credits" || url.pathname === "/admin/users" || url.pathname.startsWith("/setup/") || url.pathname.startsWith("/managed") || url.pathname.startsWith("/admin/setup-codes")) {
      return handleSetup(request, env, url, ctx);
    }

    if (url.pathname !== "/keys") {
      return response({ error: "Not found" }, 404);
    }

    try {
      const a = await authUser(request, env);
      if (a.error) return a.error;
      const userId = a.userId;

      const provider = url.searchParams.get("provider");

      if (request.method === "GET") {
        if (url.searchParams.get("all") === "1") {
          const { results } = await env.DB.prepare(
            "SELECT provider, encrypted_key, iv FROM user_keys WHERE telegram_user_id = ?"
          ).bind(userId).all();
          const keys = {};
          await Promise.all((results || []).map(async row => {
            try {
              keys[row.provider] = await decryptKey(row.encrypted_key, row.iv, env.ENCRYPTION_SECRET);
            } catch {}
          }));
          return response({ keys });
        }

        if (!validProvider(provider)) {
          return response({ error: "Invalid provider" }, 400);
        }

        const row = await env.DB.prepare(
          "SELECT encrypted_key, iv FROM user_keys WHERE telegram_user_id = ? AND provider = ?"
        ).bind(userId, provider).first();

        if (!row) return response({ key: null });

        const key = await decryptKey(
          row.encrypted_key,
          row.iv,
          env.ENCRYPTION_SECRET
        );

        return response({ key });
      }

      if (request.method === "PUT") {
        if (await rateLimited(env, "keys:" + userId)) return response({ error: "Слишком много запросов. Подождите минуту.", code: "rate" }, 429);
        const body = await request.json();
        const selectedProvider = body.provider;
        const apiKey = body.key;

        if (!validProvider(selectedProvider)) {
          return response({ error: "Invalid provider" }, 400);
        }

        if (typeof apiKey !== "string" || apiKey.length < 1 || apiKey.length > 10000) {
          return response({ error: "Invalid API key" }, 400);
        }

        const encrypted = await encryptKey(apiKey, env.ENCRYPTION_SECRET);

        await env.DB.prepare(`
          INSERT INTO user_keys (telegram_user_id, provider, encrypted_key, iv, updated_at)
          VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(telegram_user_id, provider)
          DO UPDATE SET encrypted_key = excluded.encrypted_key,
                        iv = excluded.iv,
                        updated_at = CURRENT_TIMESTAMP
        `).bind(
          userId,
          selectedProvider,
          encrypted.encrypted_key,
          encrypted.iv
        ).run();

        return response({ ok: true });
      }

      if (request.method === "DELETE") {
        if (!validProvider(provider)) {
          return response({ error: "Invalid provider" }, 400);
        }

        await env.DB.prepare(
          "DELETE FROM user_keys WHERE telegram_user_id = ? AND provider = ?"
        ).bind(userId, provider).run();

        return response({ ok: true });
      }

      return response({ error: "Method not allowed" }, 405);

    } catch (e) {
      logErr("http", e);
      return response({ error: "Server error" }, 500);
    }
  },

  /* Необязательный Cron Trigger (раз в минуту): дорассылает незавершённые рассылки, даже если приложение закрыто */
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        await ensureSchema(env);
        const { results } = await env.DB.prepare("SELECT id FROM broadcasts WHERE status = 'sending'").all();
        const rounds = Math.max(1, Math.min(20, parseInt(env.CRON_BATCHES) || 1));
        for (const r of results) {
          for (let i = 0; i < rounds; i++) {
            const st = await runBatch(env, r.id);
            if (!st || st.status !== "sending" || st.busy || st.retry_after) break;
          }
        }
      } catch (e) { logErr("cron", e); }
    })());
  }
};
