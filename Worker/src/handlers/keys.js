import { hasProviderSecret } from "../config/secrets.js";
import { authUser } from "../core/auth.js";
import { decryptKey, encryptKey } from "../core/crypto.js";
import { logErr, readJson, response, validProvider } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { touchUser } from "../db/users.js";

export async function handleKeys(request, env, url) {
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
          // Секреты Worker для админа никогда не передаются на клиент
          if (a.isAdmin && hasProviderSecret(env, row.provider)) return;
          try {
            keys[row.provider] = await decryptKey(row.encrypted_key, row.iv, env.ENCRYPTION_SECRET);
          } catch {}
        }));
        return response({ keys });
      }

      if (!validProvider(provider)) {
        return response({ error: "Invalid provider" }, 400);
      }

      if (a.isAdmin && hasProviderSecret(env, provider)) {
        return response({ key: null, server_secret: true });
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
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const selectedProvider = body.provider;
      const apiKey = body.key;

      if (!validProvider(selectedProvider)) {
        return response({ error: "Invalid provider" }, 400);
      }

      if (a.isAdmin && hasProviderSecret(env, selectedProvider)) {
        return response({ error: "Для этого провайдера у администратора используется серверный секрет Worker" }, 400);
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
      try { await touchUser(env, a.user); } catch {}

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
    return response({ error: "Server error", code: "server" }, 500);
  }
}
