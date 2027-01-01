import { calcTierPrice, CREDIT_TIERS, getAppUrl } from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { escHtml } from "../core/html.js";
import { logErr, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import { getPackages, getStarUsdRate, getTierPricing } from "../services/billingConfig.js";
import { getUserCredits } from "../services/credits.js";
import { loadManaged } from "../services/managed.js";
import { tgCall } from "../services/telegram.js";

export async function handlePreCheckoutQuery(env, pcq) {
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

export async function handleSuccessfulPayment(env, msg) {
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

  // Статус платежа, баланс, тариф и запись в журнал меняются ОДНОЙ транзакцией (D1 batch атомарен).
  // Идемпотентность: кредиты начисляются, только если для платежа ещё нет записи в журнале, поэтому повторная доставка
  // того же сообщения от Telegram (в том числе после сбоя посреди обработки) не приведёт ни к потере, ни к двойному начислению.
  const noTx = "AND NOT EXISTS (SELECT 1 FROM credit_transactions t WHERE t.id = ?) " +
    "AND NOT EXISTS (SELECT 1 FROM credit_transactions t WHERE t.user_id = p.user_id AND t.type = 'purchase' AND t.meta LIKE ?)";
  const res = await env.DB.batch([
    env.DB.prepare(
      "UPDATE payments SET status = 'paid', tg_charge_id = ?, paid_at = ? WHERE id = ? AND status = 'pending' AND is_test = 0"
    ).bind(chargeId, now, pid),
    env.DB.prepare(
      "INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, tier, updated_at) " +
      "SELECT p.user_id, p.credits, 0, p.credits, 0, COALESCE(NULLIF(p.tier, ''), 'basic'), ? FROM payments p " +
      "WHERE p.id = ? AND p.status = 'paid' AND p.is_test = 0 AND p.tg_charge_id = ? " + noTx + " " +
      "ON CONFLICT(telegram_user_id) DO UPDATE SET balance = balance + excluded.balance, total_granted = total_granted + excluded.total_granted, " +
      "tier = CASE WHEN (SELECT p2.tier FROM payments p2 WHERE p2.id = ?) IN ('basic','pro','ultra') THEN excluded.tier WHEN COALESCE(NULLIF(user_balances.tier, ''), 'free') = 'free' THEN 'basic' ELSE user_balances.tier END, updated_at = excluded.updated_at"
    ).bind(now, pid, chargeId, txId, legacy, pid),
    env.DB.prepare(
      "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) " +
      "SELECT ?, p.user_id, 'purchase', p.credits, (SELECT CASE WHEN COALESCE(b.unlimited, 0) = 1 THEN -1 ELSE b.balance END FROM user_balances b WHERE b.telegram_user_id = p.user_id), " +
      "json_object('payment_id', p.id, 'package_id', p.package_id, 'tier', p.tier, 'stars', p.stars, 'tg_charge_id', p.tg_charge_id), ? FROM payments p " +
      "WHERE p.id = ? AND p.status = 'paid' AND p.is_test = 0 AND p.tg_charge_id = ? " + noTx
    ).bind(txId, now, pid, chargeId, txId, legacy)
  ]);
  const granted = !!(res[2] && res[2].meta && res[2].meta.changes);
  if (!granted) return; // уже обработан раньше (или платёж не найден)

  const row = await env.DB.prepare("SELECT user_id, credits, stars, package_id, tier FROM payments WHERE id = ?").bind(pid).first();
  if (!row) return;
  const targetUid = String(row.user_id || uid);
  const creditsObj = await getUserCredits(env, targetUid, null);
  const balLabel = creditsObj.unlimited ? "∞" : Number(creditsObj.balance).toLocaleString("ru-RU");
  const tierMeta = row.tier && CREDIT_TIERS[String(row.tier).toLowerCase()];
  const tierLine = tierMeta ? ("\nТариф: <b>" + tierMeta.title + "</b>") : "";

  await tgCall(env, "sendMessage", {
    chat_id: targetUid,
    text: "✅ <b>Оплата прошла успешно!</b>\n\nНачислено: <b>+" + Number(row.credits).toLocaleString("ru-RU") + " токенов</b>" + tierLine + "\nТекущий баланс: <b>" + balLabel + " токенов</b>",
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: getAppUrl(env) } }]] }
  });

  const adminId = env.ADMIN_ID ? String(env.ADMIN_ID).trim() : "";
  if (adminId && adminId !== targetUid) {
    const who = [msg.from.first_name, msg.from.username ? "@" + msg.from.username : "", "ID <code>" + escHtml(targetUid) + "</code>"].filter(Boolean).join(" · ");
    await tgCall(env, "sendMessage", {
      chat_id: adminId,
      text: "⭐ <b>Новая оплата Telegram Stars!</b>\n👤 " + who + (tierMeta ? ("\nТариф: <b>" + tierMeta.title + "</b>") : "") + "\nСумма: <b>" + row.stars + " ⭐</b> → +" + Number(row.credits).toLocaleString("ru-RU") + " токенов",
      parse_mode: "HTML"
    });
  }
}

export async function handlePayments(request, env, url) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    await ensureSchema(env);
    const p = url.pathname, m = request.method;

    if (p === "/payments/invoice" && m === "POST") {
      let body = {};
      try { body = await request.json(); } catch { return response({ error: "Некорректный формат запроса" }, 400); }

      let pkgId = "", tierId = null, credits = 0, stars = 0, title = "", description = "", priceLabel = "Токены";

      // Интерактивный расчёт по тарифу и количеству токенов: сумма в Stars всегда пересчитывается на сервере по актуальным тарифам!
      if (body.tier != null || body.tokens != null) {
        const tierPricing = await getTierPricing(env);
        const calc = calcTierPrice(body.tier, body.tokens, tierPricing);
        if (!calc) {
          return response({ error: "Некорректный тариф или количество токенов" }, 400);
        }
        tierId = calc.tier;
        credits = calc.tokens;
        stars = calc.stars;
        pkgId = "tier:" + calc.tier + ":" + calc.tokens;
        title = calc.title + " · " + credits.toLocaleString("ru-RU") + " токенов";
        description = "Пополнение баланса VEYRA AI (тариф " + calc.title + ") на " + credits.toLocaleString("ru-RU") + " токенов";
        priceLabel = "tok. · " + calc.title;
      } else {
        // Обратная совместимость со старыми фиксированными пакетами
        const rawPkgId = String(body.package_id || "").trim();
        const pkgs = await getPackages(env);
        const pkg = pkgs.find(x => x.id === rawPkgId && x.active !== false);
        if (!pkg) return response({ error: "Выбранный пакет недоступен" }, 400);
        pkgId = pkg.id;
        credits = pkg.credits;
        stars = pkg.stars;
        title = (pkg.title ? pkg.title + " · " : "") + Number(pkg.credits).toLocaleString("ru-RU") + " токенов";
        description = "Пополнение баланса VEYRA AI на " + Number(pkg.credits).toLocaleString("ru-RU") + " токенов";
      }

      const rate = await getStarUsdRate(env);
      const usdValue = Number((stars * rate).toFixed(4));
      const pid = crypto.randomUUID();
      const now = Date.now();

      await env.DB.prepare(
        "INSERT INTO payments (id, user_id, package_id, tier, credits, stars, usd_value, status, is_test, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)"
      ).bind(pid, a.userId, pkgId, tierId, credits, stars, usdValue, now).run();

      const inv = await tgCall(env, "createInvoiceLink", {
        title,
        description,
        payload: "vp:" + pid,
        provider_token: "",
        currency: "XTR",
        prices: [{ label: priceLabel, amount: stars }]
      });
      if (!inv.ok || !inv.result) {
        await env.DB.prepare("UPDATE payments SET status = 'failed' WHERE id = ?").bind(pid).run();
        return response({ error: "Telegram: " + (inv.description || "не удалось создать счёт Stars") }, 400);
      }
      return response({ mode: "stars", payment_id: pid, invoice_url: inv.result, tier: tierId, tokens: credits, stars });
    }

    if (p === "/payments/status" && m === "GET") {
      const pid = String(url.searchParams.get("id") || "").trim();
      if (!/^[\w-]{8,64}$/.test(pid)) return response({ error: "Некорректный платёж" }, 400);
      const row = await env.DB.prepare(
        "SELECT status, credits, stars, tier, paid_at FROM payments WHERE id = ? AND user_id = ?"
      ).bind(pid, a.userId).first();
      if (!row) return response({ error: "Платёж не найден" }, 404);
      const d = await loadManaged(env, a.userId);
      const credits = await getUserCredits(env, a.userId, d, a.isAdmin);
      return response({ status: row.status, added: row.credits, stars: row.stars, tier: row.tier || null, paid_at: row.paid_at, credits });
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("http", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
