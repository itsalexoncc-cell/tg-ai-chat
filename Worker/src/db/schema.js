import { logErr } from "../core/http.js";

/* ---------- схема БД (создаётся автоматически при первом обращении) ---------- */
let schemaReady = false;
let schemaPromise = null;
const SCHEMA_MARKER_KEY = "schema_v31";

async function initSchema(env) {
  // Быстрый путь: если миграции уже выполнены в этой БД — один лёгкий SELECT вместо 40+ запросов на каждом холодном старте
  try {
    const marker = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(SCHEMA_MARKER_KEY).first();
    if (marker && marker.value === "1") {
      schemaReady = true;
      return;
    }
  } catch {}

  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS users (telegram_user_id TEXT PRIMARY KEY, first_name TEXT, username TEXT, language_code TEXT, blocked INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, last_seen TEXT DEFAULT CURRENT_TIMESTAMP)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS broadcasts (id TEXT PRIMARY KEY, client_token TEXT UNIQUE, title TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '', plain_text TEXT NOT NULL DEFAULT '', entities TEXT NOT NULL DEFAULT '[]', media TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'sending', total INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at INTEGER NOT NULL, finished_at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS broadcast_recipients (broadcast_id TEXT NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY (broadcast_id, user_id))"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_recipients_status ON broadcast_recipients (broadcast_id, status)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS setup_codes (code TEXT PRIMARY KEY, payload TEXT NOT NULL, iv TEXT NOT NULL, provider TEXT, note TEXT, max_uses INTEGER NOT NULL DEFAULT 1, uses INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_managed (telegram_user_id TEXT PRIMARY KEY, code TEXT, payload TEXT NOT NULL, iv TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_managed_code ON user_managed (code)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, first_name TEXT, username TEXT, type TEXT NOT NULL DEFAULT 'review', text TEXT NOT NULL, anonymous INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'new', created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback (created_at DESC)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_feedback_user_time ON feedback (user_id, created_at)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_balances (telegram_user_id TEXT PRIMARY KEY, balance INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0, total_granted INTEGER NOT NULL DEFAULT 0, total_spent INTEGER NOT NULL DEFAULT 0, unlimited INTEGER NOT NULL DEFAULT 0, tier TEXT NOT NULL DEFAULT 'basic', free_day_key TEXT NOT NULL DEFAULT '', free_day_spent INTEGER NOT NULL DEFAULT 0, free_week_key TEXT NOT NULL DEFAULT '', free_week_spent INTEGER NOT NULL DEFAULT 0, img_edit_day_key TEXT NOT NULL DEFAULT '', img_edit_day_count INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS credit_transactions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type TEXT NOT NULL, amount INTEGER NOT NULL, balance_after INTEGER NOT NULL, meta TEXT, created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_tx_user_time ON credit_transactions (user_id, created_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS usage_logs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, credits_charged INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ok', created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_usage_user_time ON usage_logs (user_id, created_at DESC)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_usage_time ON usage_logs (created_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS model_pricing (model TEXT PRIMARY KEY, price_in REAL NOT NULL DEFAULT 1, price_out REAL NOT NULL DEFAULT 1, cost_in_usd REAL NOT NULL DEFAULT 0, cost_out_usd REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, package_id TEXT NOT NULL, tier TEXT, credits INTEGER NOT NULL, stars INTEGER NOT NULL, usd_value REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', is_test INTEGER NOT NULL DEFAULT 0, tg_charge_id TEXT, created_at INTEGER NOT NULL, paid_at INTEGER)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_payments_user_time ON payments (user_id, created_at DESC)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_payments_status_time ON payments (status, created_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS patch_history (id TEXT PRIMARY KEY, message TEXT NOT NULL, commit_sha TEXT, parent_sha TEXT, files TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'applied', created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_keys (telegram_user_id TEXT NOT NULL, provider TEXT NOT NULL, encrypted_key TEXT NOT NULL, iv TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (telegram_user_id, provider))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS setup_redemptions (code TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (code, user_id))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_state (telegram_user_id TEXT PRIMARY KEY, payload TEXT NOT NULL, iv TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_chats (telegram_user_id TEXT NOT NULL, chat_id TEXT NOT NULL, project_id TEXT NOT NULL DEFAULT '', payload TEXT NOT NULL, iv TEXT NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (telegram_user_id, chat_id))"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_user_chats_user_time ON user_chats (telegram_user_id, updated_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS project_chat_digests (user_id TEXT NOT NULL, project_id TEXT NOT NULL, chat_id TEXT NOT NULL, payload TEXT NOT NULL, iv TEXT NOT NULL, msg_count INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, chat_id))"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_proj_digests_user_proj ON project_chat_digests (user_id, project_id, updated_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS project_memory_usage (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, project_id TEXT NOT NULL DEFAULT '', operation TEXT NOT NULL, engine TEXT NOT NULL, provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_pmu_user_time ON project_memory_usage (user_id, created_at DESC)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_pmu_time ON project_memory_usage (created_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS system_models (id TEXT PRIMARY KEY, provider TEXT NOT NULL, type TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', price_input REAL NOT NULL DEFAULT 0, price_output REAL NOT NULL DEFAULT 0, price_unit TEXT NOT NULL DEFAULT '1m_tokens', price_sort REAL NOT NULL DEFAULT 0, is_free INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', source TEXT NOT NULL DEFAULT 'seed', price_manual INTEGER NOT NULL DEFAULT 0, meta TEXT NOT NULL DEFAULT '{}', last_seen_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_system_models_type_status ON system_models (type, status, price_sort)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_system_models_provider ON system_models (provider, type)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_memories (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'detail', payload TEXT NOT NULL, iv TEXT NOT NULL, source_chat_id TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_user_memories_user_time ON user_memories (user_id, updated_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS chat_summaries (user_id TEXT NOT NULL, chat_id TEXT NOT NULL, payload TEXT NOT NULL, iv TEXT NOT NULL, covered_count INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, chat_id))"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS user_memory_settings (user_id TEXT PRIMARY KEY, auto_remember INTEGER NOT NULL DEFAULT 1, cross_chat INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_traces (trace_id TEXT PRIMARY KEY, admin_user_id TEXT NOT NULL, source_mode TEXT NOT NULL DEFAULT 'managed', routing_type TEXT NOT NULL DEFAULT 'manual', classifier_engine TEXT NOT NULL DEFAULT 'none', classifier_skip_reason TEXT NOT NULL DEFAULT '', initial_provider TEXT NOT NULL DEFAULT '', initial_model TEXT NOT NULL DEFAULT '', final_provider TEXT NOT NULL DEFAULT '', final_model TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'in_progress', total_ms INTEGER NOT NULL DEFAULT 0, query_preview TEXT NOT NULL DEFAULT '', error_reason TEXT NOT NULL DEFAULT '', has_fallback INTEGER NOT NULL DEFAULT 0, event_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_admin_traces_time ON admin_traces (created_at DESC)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_admin_traces_status ON admin_traces (status, created_at DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_trace_events (id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, stage TEXT NOT NULL, operation TEXT NOT NULL DEFAULT '', source_mode TEXT NOT NULL DEFAULT 'managed', provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'ok', duration_ms INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '', meta TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_admin_trace_events_trace ON admin_trace_events (trace_id, created_at ASC, seq ASC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS custom_emoji_sets (name TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', sticker_type TEXT NOT NULL DEFAULT 'custom_emoji', emoji_count INTEGER NOT NULL DEFAULT 0, animated_count INTEGER NOT NULL DEFAULT 0, video_count INTEGER NOT NULL DEFAULT 0, static_count INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'idle', last_error TEXT NOT NULL DEFAULT '', last_error_code INTEGER NOT NULL DEFAULT 0, bot_can_use_hint TEXT NOT NULL DEFAULT '', synced_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS custom_emojis (custom_emoji_id TEXT PRIMARY KEY, set_name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, file_id TEXT NOT NULL, file_unique_id TEXT NOT NULL DEFAULT '', thumbnail_file_id TEXT NOT NULL DEFAULT '', emoji TEXT NOT NULL DEFAULT '', width INTEGER NOT NULL DEFAULT 100, height INTEGER NOT NULL DEFAULT 100, is_animated INTEGER NOT NULL DEFAULT 0, is_video INTEGER NOT NULL DEFAULT 0, needs_repainting INTEGER NOT NULL DEFAULT 0, keywords TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_custom_emojis_set_pos ON custom_emojis (set_name, position ASC)")
  ]);
  // однократный перенос уже существующих пользователей (у кого сохранены ключи)
  try {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO users (telegram_user_id) SELECT DISTINCT telegram_user_id FROM user_keys"
    ).run();
  } catch {}
  // миграции для уже существующей таблицы setup_codes / user_balances / payments / broadcasts / user_chats
  const alters = [
    "ALTER TABLE setup_codes ADD COLUMN target_user_id TEXT",
    "ALTER TABLE setup_codes ADD COLUMN request_id TEXT",
    "ALTER TABLE setup_codes ADD COLUMN initial_credits INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE user_balances ADD COLUMN unlimited INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE user_balances ADD COLUMN tier TEXT NOT NULL DEFAULT 'basic'",
    "ALTER TABLE user_balances ADD COLUMN free_day_key TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE user_balances ADD COLUMN free_day_spent INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE user_balances ADD COLUMN free_week_key TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE user_balances ADD COLUMN free_week_spent INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE user_balances ADD COLUMN img_edit_day_key TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE user_balances ADD COLUMN img_edit_day_count INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE payments ADD COLUMN tier TEXT",
    "ALTER TABLE broadcasts ADD COLUMN plain_text TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE broadcasts ADD COLUMN entities TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE user_chats ADD COLUMN project_id TEXT NOT NULL DEFAULT ''"
  ];
  await Promise.all(alters.map(sql => env.DB.prepare(sql).run().catch(() => {})));
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_user_chats_user_proj ON user_chats (telegram_user_id, project_id, updated_at DESC)").run().catch(() => {});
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

  try {
    await env.DB.prepare(
      "INSERT OR REPLACE INTO app_config (key, value, updated_at) VALUES (?, '1', CURRENT_TIMESTAMP)"
    ).bind(SCHEMA_MARKER_KEY).run();
  } catch {}
  schemaReady = true;
}

export async function ensureSchema(env) {
  if (schemaReady) return;
  if (!schemaPromise) {
    schemaPromise = initSchema(env).finally(() => { schemaPromise = null; });
  }
  return schemaPromise;
}
