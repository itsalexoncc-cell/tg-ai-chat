import { getAppUrl } from "../config/constants.js";
import { hasProviderSecret } from "../config/secrets.js";
import { authUser } from "../core/auth.js";
import { decryptKey, encryptKey } from "../core/crypto.js";
import { escHtml } from "../core/html.js";
import { logErr, readJson, response, validProvider } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { ensureSchema } from "../db/schema.js";
import { managedProxy } from "../services/ai/proxy.js";
import { getPackages, getTierPricing } from "../services/billingConfig.js";
import { getUserCredits, grantUserCredits } from "../services/credits.js";
import { genCode, loadManaged, managedMeta, normCode } from "../services/managed.js";
import { R, tgCall } from "../services/telegram.js";

export async function handleSetup(request, env, url, ctx) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    await ensureSchema(env);
    const p = url.pathname, m = request.method;

    // баланс, пакеты, тарифы и история операций VEYRA Credits текущего пользователя
    // Списания администратором и смена тарифов НИКОГДА не возвращаются в кошелёк пользователя
    if (p === "/credits" && m === "GET") {
      const [d, txRes, allPkgs, tierPricing] = await Promise.all([
        loadManaged(env, a.userId),
        env.DB.prepare(
          "SELECT id, type, amount, balance_after, meta, created_at FROM credit_transactions " +
          "WHERE user_id = ? AND type NOT IN ('admin_debit', 'admin_tier', 'admin_unlimited', 'admin_limited') " +
          "AND NOT (type = 'admin_grant' AND amount < 0) " +
          "ORDER BY created_at DESC LIMIT 200"
        ).bind(a.userId).all(),
        getPackages(env),
        getTierPricing(env)
      ]);
      const credits = await getUserCredits(env, a.userId, d, a.isAdmin);
      const pkgs = allPkgs.filter(x => x.active !== false);
      return response(Object.assign(credits, { transactions: txRes.results, packages: pkgs, tier_pricing: tierPricing }));
    }

    // проверка кода без списания: есть ли уже системное подключение (нужно для подтверждения перезаписи)
    if (p === "/setup/check" && m === "POST") {
      if (await rateLimited(env, "setup:" + a.userId)) return response({ error: "Слишком много попыток. Подождите минуту.", code: "rate" }, 429);
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const code = normCode(body.code);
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
      const body = await readJson(request);
      if (!body) return response({ error: "Некорректный формат запроса" }, 400);
      const code = normCode(body.code);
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
          if (first) {
            await env.DB.prepare(
              "INSERT OR IGNORE INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, updated_at) VALUES (?, 0, 0, 0, 0, 0, 'free', ?)"
            ).bind(a.userId, Date.now()).run();
          }
          credits = await getUserCredits(env, a.userId, d, a.isAdmin);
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
      const credits = await getUserCredits(env, a.userId, d, a.isAdmin);
      return response(d ? Object.assign({ active: true, credits }, managedMeta(d)) : { active: false, credits });
    }

    // сброс системного подключения самим пользователем (баланс VEYRA Credits сохраняется)
    if (p === "/managed" && m === "DELETE") {
      await env.DB.prepare("DELETE FROM user_managed WHERE telegram_user_id = ?").bind(a.userId).run();
      return response({ ok: true });
    }

    // проксирование запроса к провайдеру: ключ подставляется на сервере, кредиты контролируются здесь же
    if (p === "/managed/proxy" && m === "POST") return await managedProxy(request, env, a.userId, url, ctx, a.isAdmin);

    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);

    if (p === "/admin/setup-codes" && m === "POST") {
      const b = await readJson(request);
      if (!b) return response({ error: "Некорректный формат запроса" }, 400);
      if (!validProvider(b.provider)) return response({ error: "Неверный провайдер" }, 400);
      const key = typeof b.key === "string" ? b.key.trim() : "";
      if (key.length > 10000) return response({ error: "Ключ слишком длинный" }, 400);
      const useWorkerKey = !key && hasProviderSecret(env, b.provider);
      const initialCredits = Math.max(0, parseInt(b.initial_credits != null ? b.initial_credits : b.limit) || 0);
      const payload = {
        provider: b.provider,
        key,
        use_worker_key: useWorkerKey,
        base: typeof b.base === "string" ? b.base.trim().slice(0, 300) : "",
        name: typeof b.name === "string" ? b.name.trim().slice(0, 40) : "",
        limit: initialCredits,
        initial_credits: initialCredits,
        billing: true,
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
      const webAppUrl = getAppUrl(env) + "?startapp=" + encodeURIComponent(code);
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
    return response({ error: "Server error", code: "server" }, 500);
  }
}
