import { ensureSchema } from "./schema.js";

/* Регистрация / обновление пользователя при каждом запуске Mini App */
export async function touchUser(env, user) {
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
    [user.first_name, user.last_name].filter(Boolean).join(" ").slice(0, 120) || null,
    user.username || null,
    user.language_code || null
  ).run();
}
