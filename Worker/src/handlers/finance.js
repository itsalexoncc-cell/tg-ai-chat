import {
  DEFAULT_PACKAGES,
  PACKAGES_CONFIG_KEY,
  PROVIDER_WALLET_KEY,
  STAR_USD_RATE_KEY,
  getAppUrl
} from "../config/constants.js";
import { PROVIDER_META } from "../config/providers.js";
import { authUser } from "../core/auth.js";
import { encryptKey } from "../core/crypto.js";
import { escHtml } from "../core/html.js";
import { logErr, response, validProvider } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import {
  CREDIT_COEFFICIENTS_KEY,
  CREDIT_CONVERSION_KEY,
  OPENROUTER_BUDGET_KEY,
  getCreditCoefficients,
  getCreditConversion,
  getPackages,
  getProviderWallet,
  getStarUsdRate,
  sanitizeCreditCoefficients,
  sanitizePackages
} from "../services/billingConfig.js";
import { adjustUserCredits, getUserCredits, setUserUnlimited } from "../services/credits.js";
import { MEDIA_DEFAULTS, getMediaConfig, saveMediaConfig } from "../services/media.js";
import { loadManaged, managedMeta } from "../services/managed.js";
import { tgCall } from "../services/telegram.js";

export async function handleFinance(request, env, url) {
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
          "SELECT COUNT(*) AS users, COALESCE(SUM(CASE WHEN COALESCE(unlimited, 0) = 1 THEN 0 ELSE balance END), 0) AS bal, COALESCE(SUM(total_granted), 0) AS granted, COALESCE(SUM(total_spent), 0) AS spent FROM user_balances"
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
        COALESCE(b.unlimited, 0) AS unlimited,
        COALESCE(NULLIF(b.tier, ''), 'basic') AS tier,
        CASE WHEN b.telegram_user_id IS NOT NULL THEN 1 ELSE 0 END AS has_wallet,
        CASE WHEN m.telegram_user_id IS NOT NULL THEN 1 ELSE 0 END AS has_managed,
        m.code AS managed_code,
        COALESCE(b.updated_at, 0) AS updated_at
      FROM users u
      LEFT JOIN user_balances b ON b.telegram_user_id = u.telegram_user_id
      LEFT JOIN user_managed m ON m.telegram_user_id = u.telegram_user_id
      WHERE b.telegram_user_id IS NOT NULL OR m.telegram_user_id IS NOT NULL
      ORDER BY COALESCE(b.unlimited, 0) DESC, has_wallet DESC, has_managed DESC, balance DESC, u.last_seen DESC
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

    if (p === "/admin/finance/credit-settings" && m === "GET") {
      const [coefficients, conversion] = await Promise.all([
        getCreditCoefficients(env),
        getCreditConversion(env)
      ]);
      let budget = { daily_usd: 0, monthly_usd: 0, max_request_usd: 0 };
      try {
        const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(OPENROUTER_BUDGET_KEY).first();
        if (row && row.value) budget = Object.assign(budget, JSON.parse(row.value));
      } catch {}
      return response({ coefficients, conversion, budget });
    }

    if (p === "/admin/finance/credit-settings" && m === "PUT") {
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const now = Date.now();
      const ops = [];
      if (body.coefficients) {
        const coefficients = sanitizeCreditCoefficients(body.coefficients);
        ops.push(env.DB.prepare(
          "INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP"
        ).bind(CREDIT_COEFFICIENTS_KEY, JSON.stringify(coefficients)));
      }
      if (body.conversion) {
        const creditsPerUsd = Number(body.conversion.credits_per_usd);
        if (!Number.isFinite(creditsPerUsd) || creditsPerUsd <= 0 || creditsPerUsd > 100000000) {
          return response({ error: "Некорректный курс конвертации USD в VEYRA Credits" }, 400);
        }
        ops.push(env.DB.prepare(
          "INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP"
        ).bind(CREDIT_CONVERSION_KEY, JSON.stringify({ credits_per_usd: Number(creditsPerUsd), mode: "usd_to_credits", updated_at: now })));
      }
      if (body.budget) {
        const budget = {
          daily_usd: Math.max(0, Number(body.budget.daily_usd) || 0),
          monthly_usd: Math.max(0, Number(body.budget.monthly_usd) || 0),
          max_request_usd: Math.max(0, Number(body.budget.max_request_usd) || 0)
        };
        ops.push(env.DB.prepare(
          "INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP"
        ).bind(OPENROUTER_BUDGET_KEY, JSON.stringify(budget)));
      }
      if (ops.length) await env.DB.batch(ops);
      return response({ ok: true });
    }

    if (p === "/admin/finance/image-generation" && (m === "GET" || m === "PUT")) {
      if (m === "GET") {
        let cfg = { enabled: true, provider: "openrouter", model: "", base_credits: 1000 };
        try {
          const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = 'image_generation_config'").first();
          if (row && row.value) cfg = Object.assign(cfg, JSON.parse(row.value));
        } catch {}
        return response(cfg);
      }
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const cfg = {
        enabled: body.enabled !== false,
        provider: "openrouter",
        model: String(body.model || "").trim().slice(0, 120),
        base_credits: Math.max(1, Math.min(1000000, Math.round(Number(body.base_credits) || 1000)))
      };
      await env.DB.prepare(
        "INSERT INTO app_config (key, value, updated_at) VALUES ('image_generation_config', ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP"
      ).bind(JSON.stringify(cfg)).run();
      return response({ ok: true, config: cfg });
    }

    // Бесплатный резерв служебных функций (STT / TTS / изображения): только модели с нулевой ценой
    if (p === "/admin/finance/media-free" && (m === "GET" || m === "PUT")) {
      if (m === "GET") {
        const cfg = await getMediaConfig(env, true);
        return response({ free: cfg.free, defaults: MEDIA_DEFAULTS.free });
      }
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const free = {};
      for (const fn of ["stt", "tts", "image"]) {
        const src = body.free && body.free[fn] ? body.free[fn] : body[fn] || {};
        const provider = typeof src.provider === "string" ? src.provider.trim() : "";
        const model = typeof src.model === "string" ? src.model.trim() : "";
        // бесплатный резерв допускает только модели с подтверждённой нулевой ценой (OpenRouter :free)
        if (model && provider !== "openrouter") {
          return response({ error: "Бесплатный резерв поддерживает только модели OpenRouter с суффиксом :free" }, 400);
        }
        if (model && !/:free$/.test(model)) {
          return response({ error: "Модель «" + model + "» платная. Укажите вариант с суффиксом :free" }, 400);
        }
        free[fn] = { provider: model ? provider : "", model };
      }
      const cfg = await saveMediaConfig(env, { free });
      return response({ ok: true, free: cfg.free });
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
        "SELECT id, type, amount, balance_after, meta, created_at, COALESCE(hidden_from_user,0) AS hidden_from_user FROM credit_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 200"
      ).bind(uid).all();
      return response({ items: results });
    }

    const mar = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/tx\/([^/]+)\/archive$/);
    if (mar && m === "POST") {
      const uid = mar[1], txId = mar[2].slice(0, 128);
      const row = await env.DB.prepare(
        "SELECT id FROM credit_transactions WHERE user_id = ? AND id = ?"
      ).bind(uid, txId).first();
      if (!row) return response({ error: "Запись не найдена" }, 404);
      await env.DB.prepare(
        "UPDATE credit_transactions SET hidden_from_user = 1 WHERE user_id = ? AND id = ?"
      ).bind(uid, txId).run();
      return response({ ok: true, archived: true });
    }

    const mdel = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/tx\/([^/]+)$/);
    if (mdel && m === "DELETE") {
      const uid = mdel[1], txId = mdel[2].slice(0, 128);
      const row = await env.DB.prepare(
        "SELECT id FROM credit_transactions WHERE user_id = ? AND id = ?"
      ).bind(uid, txId).first();
      if (!row) return response({ error: "Запись не найдена" }, 404);
      await env.DB.prepare(
        "DELETE FROM credit_transactions WHERE user_id = ? AND id = ?"
      ).bind(uid, txId).run();
      return response({ ok: true, deleted: true });
    }

    // Ручное начисление / списание кредитов или установка безлимита (∞) пользователю
    const madj = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/adjust$/);
    if (madj && m === "POST") {
      const uid = madj[1];
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const reason = String(body.reason || "").trim().slice(0, 120);
      if (body.tier) {
        const tier = String(body.tier).trim().toLowerCase();
        if (!["free", "basic", "pro", "ultra"].includes(tier)) {
          return response({ error: "Некорректный тариф" }, 400);
        }
        await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_user_id) VALUES (?)").bind(uid).run();
        await env.DB.prepare(`
          INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, tier_source, updated_at)
          VALUES (?, 0, 0, 0, 0, 0, ?, 'admin', ?)
          ON CONFLICT(telegram_user_id) DO UPDATE SET tier = excluded.tier, tier_source = 'admin', updated_at = excluded.updated_at
        `).bind(uid, tier, Date.now()).run();
        await env.DB.prepare(
          "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'admin_tier', 0, (SELECT CASE WHEN COALESCE(unlimited,0)=1 THEN -1 ELSE balance END FROM user_balances WHERE telegram_user_id = ?), ?, ?)"
        ).bind(crypto.randomUUID(), uid, uid, JSON.stringify({ tier, reason, by: a.userId }), Date.now()).run();
        const credits = await getUserCredits(env, uid, null);
        return response({ ok: true, tier, credits });
      }
      if (body.unlimited === true || body.unlimited === false) {
        await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_user_id) VALUES (?)").bind(uid).run();
        const credits = await setUserUnlimited(env, uid, !!body.unlimited, { reason, by: a.userId });
        if (body.notify !== false && body.unlimited === true) {
          try {
            await tgCall(env, "sendMessage", {
              chat_id: uid,
              text: "♾ <b>Безлимитный доступ VEYRA Credits</b>\n\nНа ваш баланс установлен <b>безлимитный доступ (∞)</b> — лимиты на кредиты сняты." +
                (reason ? "\nКомментарий: " + escHtml(reason) : "") +
                "\nТекущий баланс: <b>∞ VEYRA Credits</b>",
              parse_mode: "HTML"
            });
          } catch {}
        }
        return response({ ok: true, credits });
      }
      const amount = Math.round(Number(body.amount) || 0);
      if (!amount || Math.abs(amount) > 1000000000) {
        return response({ error: "Укажите ненулевую сумму кредитов" }, 400);
      }
      await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_user_id) VALUES (?)").bind(uid).run();
      const credits = await adjustUserCredits(env, uid, amount, amount > 0 ? "admin_grant" : "admin_debit", { reason, by: a.userId });

      if (body.notify !== false && amount > 0) {
        const balLabel = credits.unlimited ? "∞" : Number(credits.balance).toLocaleString("ru-RU");
        try {
          await tgCall(env, "sendMessage", {
            chat_id: uid,
            text: "🎁 <b>Начисление VEYRA Credits</b>\n\nНа ваш баланс начислено: <b>+" + amount.toLocaleString("ru-RU") + " VEYRA Credits</b>" +
              (reason ? "\nКомментарий: " + escHtml(reason) : "") +
              "\nТекущий баланс: <b>" + balLabel + " VEYRA Credits</b>",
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

    const maskKey = (k) => {
      const s = String(k || "");
      if (!s) return "";
      return s.length > 10 ? s.slice(0, 4) + "…" + s.slice(-4) : "••••";
    };

    // Текущие настройки системного подключения пользователя (без выдачи самого ключа)
    const mman = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/managed$/);
    if (mman && m === "GET") {
      const uid = mman[1];
      const d = await loadManaged(env, uid);
      if (!d) return response({ active: false });
      return response(Object.assign({ active: true, base: d.base || "", has_key: !!d.key, key_hint: maskKey(d.key) }, managedMeta(d)));
    }

    // Загрузка списка моделей напрямую от провайдера (GET — по сохранённому, POST — с учётом выбранного провайдера/ключа/Base URL)
    const mmod = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/managed\/models$/);
    if (mmod && (m === "GET" || m === "POST")) {
      const uid = mmod[1];
      const d = await loadManaged(env, uid);
      let body = {};
      if (m === "POST") {
        try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      }
      const prov = (m === "POST" && validProvider(body.provider)) ? body.provider : (d ? d.provider : "");
      if (!prov) return response({ error: "Выберите провайдера" }, 400);
      const sameProv = !!(d && d.provider === prov);
      const meta = PROVIDER_META[prov] || { type: "oai", base: "" };
      const rawKey = (m === "POST" && typeof body.key === "string") ? body.key.trim() : "";
      const useKey = rawKey || (sameProv ? (d.key || "") : "");
      const rawBase = (m === "POST" && typeof body.base === "string") ? body.base.trim().slice(0, 300) : "";
      const base = String(rawBase || (sameProv ? (d.base || "") : "") || meta.base || "").replace(/\/+$/, "");
      if (!/^https:\/\//i.test(base)) return response({ error: "Укажите корректный Base URL (https://…)" }, 400);
      if (!useKey && !/^custom\d*$/.test(prov)) return response({ error: "Введите API-ключ для загрузки моделей" }, 400);

      let target, init;
      if (meta.type === "anthropic") {
        target = base + "/v1/models?limit=100";
        init = { method: "GET", headers: { "x-api-key": useKey, "anthropic-version": "2023-06-01" } };
      } else if (meta.type === "gemini") {
        target = base + "/models?pageSize=200";
        init = { method: "GET", headers: { "x-goog-api-key": useKey } };
      } else {
        target = base + "/models";
        init = { method: "GET", headers: useKey ? { Authorization: "Bearer " + useKey } : {} };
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

    // Полное удалённое обновление системного подключения пользователя (провайдер, API-ключ, Base URL, название, модели)
    if (mman && m === "PUT") {
      const uid = mman[1];
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const d = await loadManaged(env, uid);

      const provider = body.provider !== undefined ? String(body.provider || "").trim() : (d ? d.provider : "");
      if (!validProvider(provider)) {
        return response({ error: "Неверный провайдер" }, 400);
      }
      const sameProv = !!(d && d.provider === provider);
      const rawKey = typeof body.key === "string" ? body.key.trim() : "";
      if (rawKey.length > 10000) return response({ error: "Ключ слишком длинный" }, 400);
      const key = rawKey || (sameProv ? (d.key || "") : "");
      if (!key && !/^custom\d*$/.test(provider)) {
        return response({ error: "Введите API-ключ для выбранного провайдера" }, 400);
      }

      const meta = PROVIDER_META[provider] || { type: "oai", base: "" };
      const rawBase = typeof body.base === "string"
        ? body.base.trim().slice(0, 300)
        : (sameProv && body.base === undefined ? (d.base || "") : "");
      const effBase = String(rawBase || meta.base || "").replace(/\/+$/, "");
      if (!/^https:\/\//i.test(effBase)) {
        return response({ error: "Укажите корректный Base URL (https://…)" }, 400);
      }
      const name = typeof body.name === "string"
        ? body.name.trim().slice(0, 40)
        : (sameProv && body.name === undefined ? (d.name || "") : "");

      const models = Array.from(new Set(
        (Array.isArray(body.models) ? body.models : [])
          .filter(x => typeof x === "string" && x.trim().length > 0 && x.trim().length < 120)
          .map(x => x.trim())
      )).slice(0, 100);

      if (!models.length) {
        return response({ error: "Выберите хотя бы одну модель" }, 400);
      }

      const next = Object.assign({}, d || {}, {
        provider,
        key,
        base: rawBase,
        name,
        billing: true,
        models
      });
      const enc = await encryptKey(JSON.stringify(next), env.ENCRYPTION_SECRET);
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare("INSERT OR IGNORE INTO users (telegram_user_id) VALUES (?)").bind(uid),
        env.DB.prepare("INSERT OR IGNORE INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, updated_at) VALUES (?, 0, 0, 0, 0, 0, ?)").bind(uid, now),
        env.DB.prepare(`
          INSERT INTO user_managed (telegram_user_id, code, payload, iv, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(telegram_user_id) DO UPDATE SET payload = excluded.payload, iv = excluded.iv, updated_at = excluded.updated_at
        `).bind(uid, "ADMIN", enc.encrypted_key, enc.iv, now)
      ]);

      if (body.notify === true) {
        try {
          const preview = "\nДоступные модели:\n• " + models.slice(0, 10).map(escHtml).join("\n• ") +
            (models.length > 10 ? "\n…и ещё " + (models.length - 10) : "");
          await tgCall(env, "sendMessage", {
            chat_id: uid,
            text: "⚙️ <b>Настройки подключения обновлены!</b>" + preview + "\n\nИзменения уже применены — просто откройте приложение.",
            parse_mode: "HTML",
            reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: getAppUrl(env) } }]] }
          });
        } catch {}
      }

      return response(Object.assign({ ok: true, active: true, base: next.base || "", has_key: !!next.key, key_hint: maskKey(next.key) }, managedMeta(next)));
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
    return response({ error: "Server error", code: "server" }, 500);
  }
}
