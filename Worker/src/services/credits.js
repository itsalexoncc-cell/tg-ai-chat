import { HOLD_AMOUNT, STALE_HOLD_MS } from "../config/constants.js";
import { logErr } from "../core/http.js";
import { getProviderWallet } from "./billingConfig.js";

export async function getUserCredits(env, userId, managedData) {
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

export async function grantUserCredits(env, userId, amount, type, metaObj) {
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

export async function adjustUserCredits(env, userId, delta, type, metaObj) {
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

export async function reserveCredits(env, userId, managedData, want, minNeeded) {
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

export async function releaseHold(env, userId, hold) {
  if (!hold || hold <= 0) return;
  try {
    await env.DB.prepare(
      "UPDATE user_balances SET reserved = MAX(0, reserved - ?), updated_at = ? WHERE telegram_user_id = ?"
    ).bind(hold, Date.now(), userId).run();
  } catch {}
}

let _priceCache = { ts: 0, map: null };

/* Множитель кредитов за токен для модели. Если модели нет в таблице model_pricing — 1:1, как раньше. */
export async function getModelPrice(env, model) {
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

export async function settleUsage(env, { userId, hold, provider, model, promptTokens, completionTokens, reqChars, outChars, gotUsage, status }) {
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
