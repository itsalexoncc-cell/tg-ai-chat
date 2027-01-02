import {
  DEFAULT_PACKAGES,
  DEFAULT_TIER_PRICING,
  FREE_DAILY_LIMIT,
  FREE_WEEKLY_LIMIT,
  PACKAGES_CONFIG_KEY,
  PROVIDER_WALLET_KEY,
  STAR_USD_RATE_KEY,
  TIERS_CONFIG_KEY,
  VALID_TIERS,
  getAppUrl
} from "../config/constants.js";
import { PROVIDER_META } from "../config/providers.js";
import { getProviderSecret, hasProviderSecret } from "../config/secrets.js";
import { authUser } from "../core/auth.js";
import { encryptKey } from "../core/crypto.js";
import { escHtml } from "../core/html.js";
import { logErr, response, validProvider } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import {
  getPackages,
  getProviderWallet,
  getStarUsdRate,
  getTierPricing,
  sanitizePackages,
  sanitizeTierPricing
} from "../services/billingConfig.js";
import {
  adjustUserCredits,
  computeFreeQuota,
  normTierId,
  setUserTier,
  setUserUnlimited
} from "../services/credits.js";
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
      const [starRate, pw, realPay, usage, bals, pmu] = await Promise.all([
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
        ).first(),
        env.DB.prepare(
          "SELECT COUNT(*) AS ops, COALESCE(SUM(CASE WHEN engine = 'cloud' THEN 1 ELSE 0 END), 0) AS ai_calls, COALESCE(SUM(prompt_tokens), 0) AS pin, COALESCE(SUM(completion_tokens), 0) AS pout, COALESCE(SUM(cost_usd), 0) AS cost FROM project_memory_usage WHERE created_at >= ?"
        ).bind(since).first().catch(() => null)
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
        total_spent_all: Number(bals && bals.spent) || 0,
        project_memory: {
          ops: Number(pmu && pmu.ops) || 0,
          ai_calls: Number(pmu && pmu.ai_calls) || 0,
          prompt_tokens: Number(pmu && pmu.pin) || 0,
          completion_tokens: Number(pmu && pmu.pout) || 0,
          cost_usd: Number((Number(pmu && pmu.cost) || 0).toFixed(6))
        }
      };
    };

    const queryUsers = async () => {
      const res = await env.DB.prepare(`
        SELECT
          u.telegram_user_id AS user_id,
          u.first_name,
          u.username,
          COALESCE(u.blocked, 0) AS blocked,
          u.last_seen,
          COALESCE(b.balance, 0) AS balance,
          COALESCE(b.reserved, 0) AS reserved,
          COALESCE(b.total_granted, 0) AS total_granted,
          COALESCE(b.total_spent, 0) AS total_spent,
          COALESCE(b.unlimited, 0) AS unlimited,
          COALESCE(NULLIF(b.tier, ''), 'basic') AS tier,
          COALESCE(b.free_day_key, '') AS free_day_key,
          COALESCE(b.free_day_spent, 0) AS free_day_spent,
          COALESCE(b.free_week_key, '') AS free_week_key,
          COALESCE(b.free_week_spent, 0) AS free_week_spent,
          CASE WHEN b.telegram_user_id IS NOT NULL THEN 1 ELSE 0 END AS has_wallet,
          CASE WHEN m.telegram_user_id IS NOT NULL THEN 1 ELSE 0 END AS has_managed,
          CASE WHEN EXISTS (SELECT 1 FROM user_keys k WHERE k.telegram_user_id = u.telegram_user_id) THEN 1 ELSE 0 END AS has_byok,
          m.code AS managed_code,
          COALESCE(b.updated_at, 0) AS updated_at
        FROM users u
        LEFT JOIN user_balances b ON b.telegram_user_id = u.telegram_user_id
        LEFT JOIN user_managed m ON m.telegram_user_id = u.telegram_user_id
        ORDER BY COALESCE(b.unlimited, 0) DESC, has_managed DESC, has_wallet DESC, has_byok DESC, balance DESC, blocked ASC, u.last_seen DESC
        LIMIT 500
      `).all();
      const now = Date.now();
      const tp = await getTierPricing(env);
      const freeLimits = { daily: tp.free_daily_limit, weekly: tp.free_weekly_limit };
      const results = (res.results || []).map(r => {
        const rawTier = normTierId(r.tier, "basic");
        const isInf = Number(r.unlimited) === 1 || rawTier === "infinity";
        const bal = Math.max(0, Number(r.balance) || 0);
        const totalGranted = Math.max(0, Number(r.total_granted) || 0);
        const hasManaged = Number(r.has_managed) === 1;
        const hasWallet = Number(r.has_wallet) === 1;
        const hasByok = Number(r.has_byok) === 1;
        const hasSystem = hasManaged || (hasWallet && (bal > 0 || isInf || totalGranted > 0));
        const accessMode = hasSystem ? "managed" : (hasByok ? "byok" : "none");
        const assignedTier = isInf ? "infinity" : rawTier;
        const freeActive = hasSystem && !isInf && (assignedTier === "free" || bal <= 0);
        const fq = computeFreeQuota(r, now, freeLimits);
        return {
          user_id: r.user_id,
          first_name: r.first_name,
          username: r.username,
          blocked: Number(r.blocked) === 1 ? 1 : 0,
          last_seen: r.last_seen || "",
          balance: bal,
          reserved: Math.max(0, Number(r.reserved) || 0),
          total_granted: totalGranted,
          total_spent: Math.max(0, Number(r.total_spent) || 0),
          unlimited: isInf ? 1 : 0,
          tier: isInf ? "infinity" : (freeActive ? "free" : assignedTier),
          assigned_tier: assignedTier,
          free_active: freeActive,
          free_daily_limit: fq.dailyLimit,
          free_weekly_limit: fq.weeklyLimit,
          free_daily_remaining: fq.dailyRemaining,
          free_weekly_remaining: fq.weeklyRemaining,
          has_wallet: r.has_wallet,
          has_managed: r.has_managed,
          has_byok: hasByok ? 1 : 0,
          access_mode: accessMode,
          managed_code: r.managed_code,
          updated_at: r.updated_at
        };
      });
      return { results };
    };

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
      const [stats, usersRes, payRes, packages, tierPricing] = await Promise.all([
        buildStats(days),
        queryUsers(),
        queryPayments(payDays),
        getPackages(env),
        getTierPricing(env)
      ]);
      return response({
        stats,
        users: usersRes.results,
        payments: payRes.results,
        packages,
        tier_pricing: tierPricing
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

    // Удаление отдельной записи из истории операций пользователя
    const mdeltx = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/tx\/([^/]+)$/);
    if (mdeltx && m === "DELETE") {
      const uid = mdeltx[1];
      let txId = "";
      try { txId = decodeURIComponent(mdeltx[2]).trim(); } catch { txId = mdeltx[2].trim(); }
      if (!txId || txId.length > 160) return response({ error: "Некорректный ID записи" }, 400);
      const r = await env.DB.prepare(
        "DELETE FROM credit_transactions WHERE id = ? AND user_id = ?"
      ).bind(txId, uid).run();
      return response({ ok: true, deleted: !!(r.meta && r.meta.changes) });
    }

    // Применение одного из 5 тарифов (free / basic / pro / ultra / infinity) пользователю (только администратор)
    const mtier = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/tier$/);
    if (mtier && m === "POST") {
      const uid = mtier[1];
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const rawTier = String(body.tier || "").trim().toLowerCase();
      if (!VALID_TIERS.has(rawTier)) {
        return response({ error: "Некорректный тариф (доступны: free, basic, pro, ultra, infinity)" }, 400);
      }
      const reason = String(body.reason || "").trim().slice(0, 120);
      await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_user_id) VALUES (?)").bind(uid).run();
      const credits = await setUserTier(env, uid, rawTier, { reason, by: a.userId });
      return response({ ok: true, credits });
    }

    // Ручное начисление / списание кредитов или установка безлимита (∞) пользователю
    const madj = p.match(/^\/admin\/finance\/users\/(\d{3,20})\/adjust$/);
    if (madj && m === "POST") {
      const uid = madj[1];
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const reason = String(body.reason || "").trim().slice(0, 120);
      if (body.unlimited === true || body.unlimited === false) {
        await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_user_id) VALUES (?)").bind(uid).run();
        const credits = await setUserUnlimited(env, uid, !!body.unlimited, { reason, by: a.userId });
        if (body.notify !== false && body.unlimited === true) {
          try {
            await tgCall(env, "sendMessage", {
              chat_id: uid,
              text: "♾ <b>Безлимитный доступ к токенам</b>\n\nНа ваш баланс установлен <b>безлимитный доступ (∞)</b> — лимиты на токены сняты." +
                (reason ? "\nКомментарий: " + escHtml(reason) : "") +
                "\nТекущий баланс: <b>∞ tok.</b>",
              parse_mode: "HTML"
            });
          } catch {}
        }
        return response({ ok: true, credits });
      }
      const amount = Math.round(Number(body.amount) || 0);
      if (!amount || Math.abs(amount) > 1000000000) {
        return response({ error: "Укажите ненулевую сумму токенов" }, 400);
      }
      await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_user_id) VALUES (?)").bind(uid).run();
      const credits = await adjustUserCredits(env, uid, amount, amount > 0 ? "admin_grant" : "admin_debit", { reason, by: a.userId });

      if (body.notify !== false && amount > 0) {
        const balLabel = credits.unlimited ? "∞" : Number(credits.balance).toLocaleString("ru-RU");
        try {
          await tgCall(env, "sendMessage", {
            chat_id: uid,
            text: "🎁 <b>Начисление токенов</b>\n\nНа ваш баланс начислено: <b>+" + amount.toLocaleString("ru-RU") + " токенов</b>" +
              (reason ? "\nКомментарий: " + escHtml(reason) : "") +
              "\nТекущий баланс: <b>" + balLabel + " токенов</b>",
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
      const workerSec = hasProviderSecret(env, d.provider);
      const useWorkerKey = !!(d.use_worker_key || (!d.key && workerSec));
      return response(Object.assign(
        { active: true, base: d.base || "", has_key: !!d.key || useWorkerKey, use_worker_key: useWorkerKey, key_hint: d.key ? maskKey(d.key) : (useWorkerKey ? "Секрет Worker" : "") },
        managedMeta(d)
      ));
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
      const savedKey = sameProv ? (d.key || "") : "";
      const workerKey = (!rawKey && !savedKey) ? getProviderSecret(env, prov) : "";
      const useKey = rawKey || savedKey || workerKey;
      const rawBase = (m === "POST" && typeof body.base === "string") ? body.base.trim().slice(0, 300) : "";
      // Если используется серверный секрет Worker — всегда обращаемся только к официальному meta.base
      const base = String((workerKey ? meta.base : (rawBase || (sameProv ? (d.base || "") : "") || meta.base)) || "").replace(/\/+$/, "");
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
        const headers = useKey ? { Authorization: "Bearer " + useKey } : {};
        if (prov === "openrouter" && env.APP_URL) {
          headers["HTTP-Referer"] = env.APP_URL;
          headers["X-Title"] = "AI Chat";
        }
        target = base + "/models";
        init = { method: "GET", headers };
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
      const useWorkerKey = !key && hasProviderSecret(env, provider);
      if (!key && !useWorkerKey && !/^custom\d*$/.test(provider)) {
        return response({ error: "Введите API-ключ для выбранного провайдера" }, 400);
      }

      const meta = PROVIDER_META[provider] || { type: "oai", base: "" };
      const rawBase = typeof body.base === "string"
        ? body.base.trim().slice(0, 300)
        : (sameProv && body.base === undefined ? (d.base || "") : "");
      const effBase = String((useWorkerKey ? meta.base : (rawBase || meta.base)) || "").replace(/\/+$/, "");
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
        use_worker_key: useWorkerKey,
        base: useWorkerKey ? "" : rawBase,
        name,
        billing: true,
        models
      });
      const enc = await encryptKey(JSON.stringify(next), env.ENCRYPTION_SECRET);
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare("INSERT OR IGNORE INTO users (telegram_user_id) VALUES (?)").bind(uid),
        env.DB.prepare("INSERT OR IGNORE INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, updated_at) VALUES (?, 0, 0, 0, 0, 0, 'free', ?)").bind(uid, now),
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
            reply_markup: { inline_keyboard: [[{ text: "Открыть RuvChat", web_app: { url: getAppUrl(env) } }]] }
          });
        } catch {}
      }

      return response(Object.assign(
        { ok: true, active: true, base: next.base || "", has_key: !!next.key || useWorkerKey, use_worker_key: useWorkerKey, key_hint: next.key ? maskKey(next.key) : (useWorkerKey ? "Секрет Worker" : "") },
        managedMeta(next)
      ));
    }

    // Пакеты и тарифы пополнения
    if (p === "/admin/finance/packages" && m === "GET") {
      const [packages, tierPricing] = await Promise.all([getPackages(env), getTierPricing(env)]);
      return response({ packages, tier_pricing: tierPricing });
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

    if (p === "/admin/finance/tiers" && m === "GET") {
      return response({ tier_pricing: await getTierPricing(env) });
    }

    if (p === "/admin/finance/tiers" && m === "PUT") {
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }
      const next = body.reset ? sanitizeTierPricing(DEFAULT_TIER_PRICING) : sanitizeTierPricing(body.tier_pricing || body);
      await env.DB.prepare(`
        INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
      `).bind(TIERS_CONFIG_KEY, JSON.stringify(next)).run();
      return response({ ok: true, tier_pricing: next });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("http", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
