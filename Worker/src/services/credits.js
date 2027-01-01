import {
  FREE_DAILY_LIMIT,
  FREE_WEEKLY_LIMIT,
  HOLD_AMOUNT,
  STALE_HOLD_MS,
  VALID_TIERS
} from "../config/constants.js";
import { logErr } from "../core/http.js";
import { getFreeLimits, getProviderWallet } from "./billingConfig.js";
import { getTierTextMultiplier } from "./catalog.js";

export function normTierId(raw, fallback = "basic") {
  const k = String(raw || "").trim().toLowerCase();
  return VALID_TIERS.has(k) ? k : fallback;
}

export function getUtcDayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

export function getUtcWeekKey(ts = Date.now()) {
  const d = new Date(ts);
  const day = d.getUTCDay() || 7;
  const thu = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 4 - day));
  const yearStart = new Date(Date.UTC(thu.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((thu - yearStart) / 86400000) + 1) / 7);
  return `${thu.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function computeFreeQuota(row, now = Date.now(), limits = null) {
  const dailyLimit = (limits && Number.isFinite(Number(limits.daily)))
    ? Math.max(0, Math.round(Number(limits.daily)))
    : FREE_DAILY_LIMIT;
  const weeklyLimit = (limits && Number.isFinite(Number(limits.weekly)))
    ? Math.max(0, Math.round(Number(limits.weekly)))
    : FREE_WEEKLY_LIMIT;
  const dayKey = getUtcDayKey(now);
  const weekKey = getUtcWeekKey(now);
  const daySpent = (row && String(row.free_day_key || "") === dayKey)
    ? Math.max(0, Number(row.free_day_spent) || 0)
    : 0;
  const weekSpent = (row && String(row.free_week_key || "") === weekKey)
    ? Math.max(0, Number(row.free_week_spent) || 0)
    : 0;
  const dailyRemaining = Math.max(0, dailyLimit - daySpent);
  const weeklyRemaining = Math.max(0, weeklyLimit - weekSpent);
  return {
    dayKey,
    weekKey,
    daySpent,
    weekSpent,
    dailyLimit,
    weeklyLimit,
    dailyRemaining,
    weeklyRemaining,
    available: Math.min(dailyRemaining, weeklyRemaining)
  };
}

function formatResetInRu(now = Date.now()) {
  const d = new Date(now);
  const resetAt = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  const diffMin = Math.max(1, Math.ceil((resetAt - now) / 60000));
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  const resetIn = h > 0 ? (m > 0 ? `через ${h} ч ${m} мин` : `через ${h} ч`) : `через ${m} мин`;
  return { resetAt, resetIn };
}

export async function checkImageEditDailyLimit(env, userId, tier, editBillingCfg = null, isAdmin = false) {
  if (isAdmin) return { allowed: true, unlimited: true, limit: 0, used: 0, remaining: Infinity };
  const t = normTierId(tier, "basic");
  let limit = 4;
  if (t === "ultra") {
    limit = editBillingCfg && editBillingCfg.ultra_daily_limit != null
      ? Math.max(0, Math.round(Number(editBillingCfg.ultra_daily_limit)))
      : 20;
  } else {
    limit = editBillingCfg && editBillingCfg.pro_daily_limit != null
      ? Math.max(0, Math.round(Number(editBillingCfg.pro_daily_limit)))
      : 4;
  }
  if (limit === 0) return { allowed: true, unlimited: true, limit: 0, used: 0, remaining: Infinity };
  const now = Date.now();
  const dayKey = getUtcDayKey(now);
  let used = 0;
  try {
    const row = await env.DB.prepare(
      "SELECT COALESCE(img_edit_day_key, '') AS img_edit_day_key, COALESCE(img_edit_day_count, 0) AS img_edit_day_count FROM user_balances WHERE telegram_user_id = ?"
    ).bind(userId).first();
    if (row && String(row.img_edit_day_key || "") === dayKey) {
      used = Math.max(0, Number(row.img_edit_day_count) || 0);
    }
  } catch (e) {
    logErr("img_edit_quota_read", e);
  }
  const remaining = Math.max(0, limit - used);
  const { resetAt, resetIn } = formatResetInRu(now);
  return {
    allowed: used < limit,
    unlimited: false,
    limit,
    used,
    remaining,
    dayKey,
    resetAt,
    resetIn
  };
}

export async function incrementImageEditDailyUsage(env, userId, now = Date.now()) {
  const dayKey = getUtcDayKey(now);
  try {
    await env.DB.prepare(`
      INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, img_edit_day_key, img_edit_day_count, updated_at)
      VALUES (?, 0, 0, 0, 0, 0, 'basic', ?, 1, ?)
      ON CONFLICT(telegram_user_id) DO UPDATE SET
        img_edit_day_count = CASE WHEN user_balances.img_edit_day_key = excluded.img_edit_day_key THEN user_balances.img_edit_day_count + 1 ELSE 1 END,
        img_edit_day_key = excluded.img_edit_day_key,
        updated_at = excluded.updated_at
    `).bind(userId, dayKey, now).run();
  } catch (e) {
    logErr("img_edit_quota_inc", e);
  }
}

export async function getUserCredits(env, userId, managedData, isAdmin = false) {
  const now = Date.now();
  const [row, limits] = await Promise.all([
    env.DB.prepare(
      "SELECT balance, reserved, total_granted, total_spent, COALESCE(unlimited, 0) AS unlimited, COALESCE(NULLIF(tier, ''), 'basic') AS tier, COALESCE(free_day_key, '') AS free_day_key, COALESCE(free_day_spent, 0) AS free_day_spent, COALESCE(free_week_key, '') AS free_week_key, COALESCE(free_week_spent, 0) AS free_week_spent, updated_at FROM user_balances WHERE telegram_user_id = ?"
    ).bind(userId).first(),
    getFreeLimits(env)
  ]);

  if (isAdmin) {
    const fq = computeFreeQuota(row, now, limits);
    return {
      enabled: true,
      unlimited: true,
      admin: true,
      tier: "infinity",
      assigned_tier: "infinity",
      free_active: false,
      free_daily_limit: fq.dailyLimit,
      free_weekly_limit: fq.weeklyLimit,
      free_daily_spent: fq.daySpent,
      free_weekly_spent: fq.weekSpent,
      free_daily_remaining: fq.dailyRemaining,
      free_weekly_remaining: fq.weeklyRemaining,
      balance: row ? Math.max(0, Number(row.balance) || 0) : 0,
      reserved: 0,
      available: 0,
      total_granted: row ? Math.max(0, Number(row.total_granted) || 0) : 0,
      total_spent: row ? Math.max(0, Number(row.total_spent) || 0) : 0
    };
  }

  if (row) {
    const rawTier = normTierId(row.tier, "basic");
    const unlimited = Number(row.unlimited) === 1 || rawTier === "infinity";
    const assignedTier = unlimited ? "infinity" : rawTier;
    const stale = Number(row.reserved) > 0 && now - Number(row.updated_at || 0) > STALE_HOLD_MS;
    const reserved = unlimited || stale ? 0 : Math.max(0, Number(row.reserved) || 0);
    const balance = Math.max(0, Number(row.balance) || 0);
    const fq = computeFreeQuota(row, now, limits);
    const freeActive = !unlimited && (assignedTier === "free" || balance <= 0);
    const effectiveTier = unlimited ? "infinity" : (freeActive ? "free" : assignedTier);
    const available = unlimited
      ? 0
      : (freeActive ? Math.max(0, fq.available - reserved) : Math.max(0, balance - reserved));

    return {
      enabled: true,
      unlimited,
      tier: effectiveTier,
      assigned_tier: assignedTier,
      free_active: freeActive,
      free_daily_limit: fq.dailyLimit,
      free_weekly_limit: fq.weeklyLimit,
      free_daily_spent: fq.daySpent,
      free_weekly_spent: fq.weekSpent,
      free_daily_remaining: fq.dailyRemaining,
      free_weekly_remaining: fq.weeklyRemaining,
      balance,
      reserved,
      available,
      total_granted: Math.max(0, Number(row.total_granted) || 0),
      total_spent: Math.max(0, Number(row.total_spent) || 0)
    };
  }

  const initCr = managedData ? Math.max(0, Number(managedData.initial_credits != null ? managedData.initial_credits : managedData.limit) || 0) : 0;
  if (managedData) {
    const freeActive = initCr <= 0;
    return {
      enabled: true,
      unlimited: false,
      tier: freeActive ? "free" : "basic",
      assigned_tier: freeActive ? "free" : "basic",
      free_active: freeActive,
      free_daily_limit: limits.daily,
      free_weekly_limit: limits.weekly,
      free_daily_spent: 0,
      free_weekly_spent: 0,
      free_daily_remaining: limits.daily,
      free_weekly_remaining: limits.weekly,
      balance: initCr,
      reserved: 0,
      available: freeActive ? Math.min(limits.daily, limits.weekly) : initCr,
      total_granted: initCr,
      total_spent: 0
    };
  }
  return {
    enabled: false,
    unlimited: false,
    tier: "free",
    assigned_tier: "free",
    free_active: true,
    free_daily_limit: limits.daily,
    free_weekly_limit: limits.weekly,
    free_daily_spent: 0,
    free_weekly_spent: 0,
    free_daily_remaining: limits.daily,
    free_weekly_remaining: limits.weekly,
    balance: 0,
    reserved: 0,
    available: 0,
    total_granted: 0,
    total_spent: 0
  };
}

export async function grantUserCredits(env, userId, amount, type, metaObj) {
  const add = Math.max(0, Math.round(Number(amount) || 0));
  if (!add) return await getUserCredits(env, userId, null);
  const now = Date.now();
  // баланс и запись в журнал — одной транзакцией
  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, updated_at)
      VALUES (?, ?, 0, ?, 0, 0, 'basic', ?)
      ON CONFLICT(telegram_user_id) DO UPDATE SET
        balance = balance + excluded.balance,
        total_granted = total_granted + excluded.total_granted,
        tier = CASE
          WHEN COALESCE(user_balances.unlimited, 0) = 1 OR user_balances.tier = 'infinity' THEN user_balances.tier
          WHEN COALESCE(NULLIF(user_balances.tier, ''), 'free') = 'free' THEN 'basic'
          ELSE user_balances.tier
        END,
        updated_at = excluded.updated_at
    `).bind(userId, add, add, now),
    env.DB.prepare(
      "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, ?, ?, (SELECT CASE WHEN COALESCE(unlimited, 0) = 1 THEN -1 ELSE balance END FROM user_balances WHERE telegram_user_id = ?), ?, ?)"
    ).bind(crypto.randomUUID(), userId, type || "grant", add, userId, JSON.stringify(metaObj || {}), now)
  ]);
  return await getUserCredits(env, userId, null);
}

export async function setUserTier(env, userId, rawTier, metaObj) {
  const tier = normTierId(rawTier, "");
  if (!tier) return null;
  const flag = tier === "infinity" ? 1 : 0;
  const now = Date.now();
  const prevRow = await env.DB.prepare(
    "SELECT balance, COALESCE(unlimited, 0) AS unlimited, COALESCE(NULLIF(tier, ''), 'basic') AS tier FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();
  const prevTier = prevRow
    ? (Number(prevRow.unlimited) === 1 ? "infinity" : normTierId(prevRow.tier, "basic"))
    : "basic";

  await env.DB.prepare(`
    INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, updated_at)
    VALUES (?, 0, 0, 0, 0, ?, ?, ?)
    ON CONFLICT(telegram_user_id) DO UPDATE SET
      unlimited = excluded.unlimited,
      tier = excluded.tier,
      reserved = CASE WHEN excluded.unlimited = 1 THEN 0 ELSE reserved END,
      updated_at = excluded.updated_at
  `).bind(userId, flag, tier, now).run();

  const row = await env.DB.prepare(
    "SELECT balance FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();
  const balAfter = flag ? -1 : (row ? Math.max(0, Number(row.balance) || 0) : 0);

  await env.DB.prepare(
    "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'admin_tier', 0, ?, ?, ?)"
  ).bind(
    crypto.randomUUID(),
    userId,
    balAfter,
    JSON.stringify(Object.assign({}, metaObj || {}, { tier, prev_tier: prevTier, unlimited: !!flag })),
    now
  ).run();

  return await getUserCredits(env, userId, null);
}

export async function setUserUnlimited(env, userId, unlimited, metaObj) {
  const flag = unlimited ? 1 : 0;
  const now = Date.now();
  const prevRow = await env.DB.prepare(
    "SELECT COALESCE(NULLIF(tier, ''), 'basic') AS tier FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();
  const fallbackTier = (prevRow && prevRow.tier && prevRow.tier !== "infinity") ? normTierId(prevRow.tier, "basic") : "basic";
  const nextTier = flag ? "infinity" : fallbackTier;

  await env.DB.prepare(`
    INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, updated_at)
    VALUES (?, 0, 0, 0, 0, ?, ?, ?)
    ON CONFLICT(telegram_user_id) DO UPDATE SET
      unlimited = excluded.unlimited,
      tier = excluded.tier,
      reserved = CASE WHEN excluded.unlimited = 1 THEN 0 ELSE reserved END,
      updated_at = excluded.updated_at
  `).bind(userId, flag, nextTier, now).run();

  const row = await env.DB.prepare(
    "SELECT balance FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();
  const balAfter = flag ? -1 : (row ? Math.max(0, Number(row.balance) || 0) : 0);

  await env.DB.prepare(
    "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, ?, 0, ?, ?, ?)"
  ).bind(
    crypto.randomUUID(),
    userId,
    flag ? "admin_unlimited" : "admin_limited",
    balAfter,
    JSON.stringify(Object.assign({}, metaObj || {}, { unlimited: !!flag, tier: nextTier })),
    now
  ).run();

  return await getUserCredits(env, userId, null);
}

export async function adjustUserCredits(env, userId, delta, type, metaObj) {
  const d = Math.round(Number(delta) || 0);
  if (!d) return await getUserCredits(env, userId, null);
  const now = Date.now();
  const row = await env.DB.prepare(
    "SELECT balance, COALESCE(unlimited, 0) AS unlimited FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();
  const curBal = row ? Math.max(0, Number(row.balance) || 0) : 0;
  const newBal = Math.max(0, curBal + d);
  const actualDelta = newBal - curBal;
  const keepUnlimited = row && Number(row.unlimited) === 1 ? 1 : 0;

  if (!row) {
    const initTier = newBal > 0 ? "basic" : "free";
    await env.DB.prepare(
      "INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, updated_at) VALUES (?, ?, 0, ?, 0, 0, ?, ?)"
    ).bind(userId, newBal, actualDelta > 0 ? actualDelta : 0, initTier, now).run();
  } else {
    const upToBasic = !keepUnlimited && actualDelta > 0 && newBal > 0 ? 1 : 0;
    await env.DB.prepare(
      "UPDATE user_balances SET balance = ?, total_granted = MAX(0, total_granted + ?), unlimited = ?, " +
      "tier = CASE WHEN ? = 1 OR tier = 'infinity' THEN tier WHEN ? <= 0 THEN 'free' WHEN ? = 1 AND COALESCE(NULLIF(tier, ''), 'free') = 'free' THEN 'basic' ELSE tier END, " +
      "updated_at = ? WHERE telegram_user_id = ?"
    ).bind(newBal, actualDelta, keepUnlimited, keepUnlimited, newBal, upToBasic, now, userId).run();
  }

  const txType = type || (actualDelta >= 0 ? "admin_grant" : "admin_debit");
  await env.DB.prepare(
    "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, txType, actualDelta, keepUnlimited ? -1 : newBal, JSON.stringify(metaObj || {}), now).run();

  return await getUserCredits(env, userId, null);
}

export async function reserveCredits(env, userId, managedData, want, minNeeded, isAdmin = false) {
  if (isAdmin) {
    return { enabled: false, unlimited: true, freeMode: false, tier: "infinity", insufficient: false, balance: 0, hold: 0, available: Number.MAX_SAFE_INTEGER };
  }
  const now = Date.now();
  const selSql = "SELECT balance, reserved, COALESCE(unlimited, 0) AS unlimited, COALESCE(NULLIF(tier, ''), 'basic') AS tier, COALESCE(free_day_key, '') AS free_day_key, COALESCE(free_day_spent, 0) AS free_day_spent, COALESCE(free_week_key, '') AS free_week_key, COALESCE(free_week_spent, 0) AS free_week_spent, updated_at FROM user_balances WHERE telegram_user_id = ?";
  let row = await env.DB.prepare(selSql).bind(userId).first();

  if (!row) {
    const initCr = managedData ? Math.max(0, Number(managedData.initial_credits != null ? managedData.initial_credits : managedData.limit) || 0) : 0;
    const initTier = initCr > 0 ? "basic" : "free";
    await env.DB.prepare(
      "INSERT OR IGNORE INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, updated_at) VALUES (?, ?, 0, ?, 0, 0, ?, ?)"
    ).bind(userId, initCr, initCr, initTier, now).run();
    row = await env.DB.prepare(selSql).bind(userId).first();
  }
  if (!row) return { enabled: true, unlimited: false, freeMode: false, tier: "free", insufficient: true, balance: 0, hold: 0 };

  const rawTier = normTierId(row.tier, "basic");
  // безлимитный режим («Бесконечность»): никаких ограничений и списаний с баланса
  if (Number(row.unlimited) === 1 || rawTier === "infinity") {
    return { enabled: true, unlimited: true, freeMode: false, tier: "infinity", insufficient: false, balance: 0, hold: 0, available: Number.MAX_SAFE_INTEGER };
  }

  // сбрасываем зависший резерв, если предыдущий поток оборвался аварийно
  if (Number(row.reserved) > 0 && now - Number(row.updated_at || 0) > STALE_HOLD_MS) {
    await env.DB.prepare("UPDATE user_balances SET reserved = 0, updated_at = ? WHERE telegram_user_id = ?").bind(now, userId).run();
    row.reserved = 0;
  }

  const balance = Math.max(0, Number(row.balance) || 0);
  const reserved = Math.max(0, Number(row.reserved) || 0);

  // Режим Free: действует для пользователей с тарифом Free или когда платный баланс закончился (<= 0)
  if (rawTier === "free" || balance <= 0) {
    const limits = await getFreeLimits(env);
    const fq = computeFreeQuota(row, now, limits);
    const avail = Math.max(0, fq.available - reserved);
    if (avail <= 0 || (minNeeded > 0 && avail < minNeeded)) {
      return {
        enabled: true,
        unlimited: false,
        freeMode: true,
        tier: "free",
        insufficient: true,
        balance,
        hold: 0,
        free_daily_remaining: fq.dailyRemaining,
        free_weekly_remaining: fq.weeklyRemaining,
        free_daily_limit: fq.dailyLimit,
        free_weekly_limit: fq.weeklyLimit
      };
    }
    const hold = Math.min(Math.max(HOLD_AMOUNT, Number(want) || 0), Math.max(1, avail));
    const claim = await env.DB.prepare(`
      UPDATE user_balances
      SET free_day_key = ?,
          free_day_spent = CASE WHEN free_day_key = ? THEN free_day_spent ELSE 0 END,
          free_week_key = ?,
          free_week_spent = CASE WHEN free_week_key = ? THEN free_week_spent ELSE 0 END,
          reserved = reserved + ?,
          updated_at = ?
      WHERE telegram_user_id = ?
        AND (? - (CASE WHEN free_day_key = ? THEN free_day_spent ELSE 0 END) - reserved) >= ?
        AND (? - (CASE WHEN free_week_key = ? THEN free_week_spent ELSE 0 END) - reserved) >= ?
    `).bind(
      fq.dayKey, fq.dayKey,
      fq.weekKey, fq.weekKey,
      hold, now, userId,
      fq.dailyLimit, fq.dayKey, hold,
      fq.weeklyLimit, fq.weekKey, hold
    ).run();

    if (!claim.meta || !claim.meta.changes) {
      const fresh = await env.DB.prepare(selSql).bind(userId).first();
      const fq2 = computeFreeQuota(fresh, now, limits);
      return {
        enabled: true,
        unlimited: false,
        freeMode: true,
        tier: "free",
        insufficient: true,
        balance: fresh ? Math.max(0, Number(fresh.balance) || 0) : 0,
        hold: 0,
        free_daily_remaining: fq2.dailyRemaining,
        free_weekly_remaining: fq2.weeklyRemaining,
        free_daily_limit: fq2.dailyLimit,
        free_weekly_limit: fq2.weeklyLimit
      };
    }
    return { enabled: true, unlimited: false, freeMode: true, tier: "free", insufficient: false, balance, hold, available: avail };
  }

  const avail = balance - reserved;
  if (avail <= 0) return { enabled: true, unlimited: false, freeMode: false, tier: rawTier, insufficient: true, balance, hold: 0 };

  // не хватает даже на вход запроса — отказываем заранее, а не уходим в минус за счёт владельца ключа
  if (minNeeded > 0 && avail < minNeeded) return { enabled: true, unlimited: false, freeMode: false, tier: rawTier, insufficient: true, balance, hold: 0 };
  const hold = Math.min(Math.max(HOLD_AMOUNT, Number(want) || 0), Math.max(1, avail));
  const claim = await env.DB.prepare(
    "UPDATE user_balances SET reserved = reserved + ?, updated_at = ? WHERE telegram_user_id = ? AND (balance - reserved) >= ?"
  ).bind(hold, now, userId, hold).run();

  if (!claim.meta || !claim.meta.changes) {
    const fresh = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
    return { enabled: true, unlimited: false, freeMode: false, tier: rawTier, insufficient: true, balance: fresh ? Math.max(0, Number(fresh.balance) || 0) : 0, hold: 0 };
  }
  return { enabled: true, unlimited: false, freeMode: false, tier: rawTier, insufficient: false, balance, hold, available: avail };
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

export function normVoiceTurn(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  return /^[a-zA-Z0-9_-]{8,48}$/.test(s) ? s : "";
}

function appendTxOp(meta, entry) {
  if (!entry || !entry.op) return;
  const ops = Array.isArray(meta.ops) ? meta.ops.slice() : [];
  const keyOp = String(entry.op);
  const keyMdl = String(entry.model || "");
  const idx = ops.findIndex(x => x && x.op === keyOp && (keyOp === "llm" || keyOp === "decisions" || String(x.model || "") === keyMdl));
  if (idx >= 0) {
    const cur = Object.assign({}, ops[idx]);
    if (entry.label) cur.label = entry.label;
    if (entry.model) cur.model = entry.model;
    if (entry.in) cur.in = (Number(cur.in) || 0) + (Number(entry.in) || 0);
    if (entry.out) cur.out = (Number(cur.out) || 0) + (Number(entry.out) || 0);
    if (entry.cost != null) cur.cost = (Number(cur.cost) || 0) + (Number(entry.cost) || 0);
    if (entry.free) cur.free = true;
    ops[idx] = cur;
  } else {
    const clean = { op: keyOp, label: String(entry.label || keyOp) };
    if (keyMdl) clean.model = keyMdl;
    if (entry.in) clean.in = Number(entry.in) || 0;
    if (entry.out) clean.out = Number(entry.out) || 0;
    if (entry.cost != null && Number(entry.cost) > 0) clean.cost = Number(entry.cost);
    if (entry.free) clean.free = true;
    ops.push(clean);
  }
  meta.ops = ops;
}

function normChatId(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  return /^[a-zA-Z0-9_-]{3,80}$/.test(s) ? s : "";
}

function normChatTitle(raw) {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 80) : "";
}

function applyPartToMeta(nextMeta, part, credits, unlimited) {
  if (unlimited) nextMeta.unlimited = true;
  if (!part) return;
  const cid = normChatId(part.chat_id || part.chatId || "");
  if (cid && !nextMeta.chat_id) nextMeta.chat_id = cid;
  const ctitle = normChatTitle(part.chat_title || part.chatTitle || "");
  if (ctitle && (!nextMeta.chat_title || nextMeta.chat_title === "Новый чат")) {
    nextMeta.chat_title = ctitle;
  }
  if (part.slot && (!nextMeta.slot || part.kind === "llm")) {
    nextMeta.slot = String(part.slot).slice(0, 48);
  }
  if (part.kind !== "decisions" && (part.decision_model || part.decision_engine)) {
    const dm = String(part.decision_model || part.decision_engine).slice(0, 120);
    nextMeta.decision_model = dm;
    appendTxOp(nextMeta, { op: "decisions", label: "Decisions", model: dm });
  }
  if (part.kind === "decisions") {
    nextMeta.decisions_credits = (Number(nextMeta.decisions_credits) || 0) + credits;
    const dm = String(part.decision_model || part.model || part.decision_engine || "").slice(0, 120);
    if (dm) nextMeta.decision_model = dm;
    if (part.target_model && !nextMeta.has_llm && !nextMeta.model) {
      nextMeta.model = String(part.target_model);
    }
    appendTxOp(nextMeta, {
      op: "decisions",
      label: "Decisions",
      model: dm,
      cost: credits
    });
  } else if (part.kind === "llm") {
    nextMeta.has_llm = true;
    nextMeta.provider = part.provider || nextMeta.provider || "";
    nextMeta.model = part.model || nextMeta.model || "";
    nextMeta.in = (Number(nextMeta.in) || 0) + (Number(part.in) || 0);
    nextMeta.out = (Number(nextMeta.out) || 0) + (Number(part.out) || 0);
    if (Number(part.cached_in) > 0) {
      nextMeta.cached_in = (Number(nextMeta.cached_in) || 0) + Number(part.cached_in);
    }
    nextMeta.llm_credits = (Number(nextMeta.llm_credits) || 0) + credits;
    if (part.free) nextMeta.free = true;
    appendTxOp(nextMeta, {
      op: "llm",
      label: nextMeta.slot ? ("LLM · slot:" + nextMeta.slot) : "LLM",
      model: part.model || "",
      in: Number(part.in) || 0,
      out: Number(part.out) || 0,
      cost: credits,
      free: !!part.free
    });
  } else if (part.kind === "web_search") {
    nextMeta.search_credits = (Number(nextMeta.search_credits) || 0) + credits;
    const isWeather = part.aux === "open-meteo" || part.provider === "open-meteo";
    const auxName = String(part.aux || part.provider || "").slice(0, 80);
    if (part.target_model && !nextMeta.has_llm) {
      nextMeta.model = String(part.target_model);
      if (part.target_provider) nextMeta.provider = String(part.target_provider);
    } else if (!nextMeta.model) {
      nextMeta.model = part.model || (isWeather ? "Погода (Open-Meteo)" : "Веб-поиск");
    }
    appendTxOp(nextMeta, {
      op: isWeather ? "weather" : "web_search",
      label: isWeather ? "Погода (Open-Meteo)" : "Поиск в интернете",
      model: auxName,
      cost: credits
    });
  } else if (part.kind === "image_generation") {
    nextMeta.image_credits = (Number(nextMeta.image_credits) || 0) + credits;
    if (!nextMeta.has_llm && !nextMeta.model) {
      nextMeta.model = part.model || "Генерация изображения";
      nextMeta.provider = part.provider || nextMeta.provider || "";
    }
    appendTxOp(nextMeta, {
      op: "image_generation",
      label: "Генерация изображения",
      model: part.model || "",
      cost: credits
    });
  } else if (part.kind === "stt") {
    nextMeta.voice = true;
    nextMeta.voice_stt = (Number(nextMeta.voice_stt) || 0) + credits;
    nextMeta.stt_model = part.model || nextMeta.stt_model || "";
    if (!nextMeta.has_llm && !nextMeta.model) nextMeta.model = "Голосовой ассистент";
    appendTxOp(nextMeta, {
      op: "stt",
      label: "STT (голос)",
      model: part.model || "",
      cost: credits
    });
  } else if (part.kind === "tts") {
    nextMeta.voice = true;
    nextMeta.voice_tts = (Number(nextMeta.voice_tts) || 0) + credits;
    nextMeta.tts_model = part.model || nextMeta.tts_model || "";
    if (!nextMeta.has_llm && !nextMeta.model) nextMeta.model = "Голосовой ассистент";
    appendTxOp(nextMeta, {
      op: "tts",
      label: "TTS (озвучка)",
      model: part.model || "",
      cost: credits
    });
  }
}

/* Объединяет списания одного хода (LLM + Decisions + поиск/погода + изображения + голос) в одну строку credit_transactions.
   Использует CAS-цикл (WHERE id = ? AND meta = ?), чтобы параллельные LLM/TTS/STT/Decisions не перезаписывали meta друг друга. */
export async function recordTurnSpendTx(env, { userId, turnId, credits, balAfter, unlimited, now, part }) {
  const tid = normVoiceTurn(turnId);
  if (!tid) {
    const meta = Object.assign({}, part || {});
    delete meta.kind;
    delete meta.chatId;
    delete meta.chatTitle;
    applyPartToMeta(meta, part, credits, unlimited);
    await env.DB.prepare(
      "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'spend', ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, -credits, balAfter, JSON.stringify(meta), now).run();
    return;
  }

  const txId = "vt:" + userId + ":" + tid;
  const initMeta = {};
  if (part && (part.kind === "stt" || part.kind === "tts")) initMeta.voice = true;
  if (unlimited) initMeta.unlimited = true;
  const initCid = part ? normChatId(part.chat_id || part.chatId || "") : "";
  const initTitle = part ? normChatTitle(part.chat_title || part.chatTitle || "") : "";
  if (initCid) initMeta.chat_id = initCid;
  if (initTitle) initMeta.chat_title = initTitle;

  await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'spend', 0, ?, ?, ?)"
  ).bind(txId, userId, balAfter, JSON.stringify(initMeta), now).run();

  for (let attempt = 0; attempt < 10; attempt++) {
    const row = await env.DB.prepare("SELECT meta FROM credit_transactions WHERE id = ?").bind(txId).first();
    const rawMeta = (row && typeof row.meta === "string") ? row.meta : "{}";
    let curMeta = {};
    try { curMeta = JSON.parse(rawMeta) || {}; } catch {}

    const nextMeta = Object.assign({}, curMeta);
    applyPartToMeta(nextMeta, part, credits, unlimited);
    const nextMetaStr = JSON.stringify(nextMeta);

    const upd = await env.DB.prepare(
      "UPDATE credit_transactions SET amount = amount - ?, balance_after = ?, meta = ?, created_at = CASE WHEN created_at > ? THEN created_at ELSE ? END WHERE id = ? AND meta = ?"
    ).bind(credits, balAfter, nextMetaStr, now, now, txId, rawMeta).run();

    if (upd && upd.meta && upd.meta.changes > 0) return;
  }

  // Последний fallback, если все 10 CAS-попыток столкнулись с конкурентной записью
  let curMeta = {};
  try {
    const row = await env.DB.prepare("SELECT meta FROM credit_transactions WHERE id = ?").bind(txId).first();
    if (row && row.meta) curMeta = JSON.parse(row.meta) || {};
  } catch {}
  const nextMeta = Object.assign({}, curMeta);
  applyPartToMeta(nextMeta, part, credits, unlimited);
  await env.DB.prepare(
    "UPDATE credit_transactions SET amount = amount - ?, balance_after = ?, meta = ?, created_at = CASE WHEN created_at > ? THEN created_at ELSE ? END WHERE id = ?"
  ).bind(credits, balAfter, JSON.stringify(nextMeta), now, now, txId).run();
}

export async function settleUsage(env, { userId, hold, unlimited, freeMode, tier, provider, model, promptTokens, completionTokens, cachedTokens = 0, reqChars, outChars, gotUsage, status, voiceTurn, slot, decisionModel, decisionEngine, chatId, chatTitle }) {
  try {
    let inTok = Math.max(0, Math.round(Number(promptTokens) || 0));
    let outTok = Math.max(0, Math.round(Number(completionTokens) || 0));
    const cachedIn = Math.max(0, Math.round(Number(cachedTokens) || 0));
    if (!gotUsage && inTok === 0 && outTok === 0) {
      if (!outChars) {
        await releaseHold(env, userId, hold);
        return;
      }
      inTok = Math.max(1, Math.ceil((reqChars || 0) / 3));
      outTok = Math.max(1, Math.ceil(outChars / 3.5));
    }
    // Базовый расход 1:1 × множитель модели × общий коэффициент тарифа за текст
    const effTier = normTierId(tier || (unlimited ? "infinity" : (freeMode ? "free" : "basic")), "basic");
    const [pr, tierMult] = await Promise.all([
      getModelPrice(env, model),
      getTierTextMultiplier(env, effTier)
    ]);
    const rawCredits = (inTok * pr.in + outTok * pr.out) * tierMult;
    const credits = tierMult > 0 ? Math.max(1, Math.ceil(rawCredits)) : 0;
    const pw = await getProviderWallet(env);
    const costUsd = ((inTok + outTok) * (pw.cost_per_1m_usd || 0)) / 1e6;
    const now = Date.now();

    let balAfter = -1;
    if (unlimited) {
      await env.DB.prepare(
        "UPDATE user_balances SET reserved = 0, total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(credits, now, userId).run();
    } else if (freeMode) {
      const dayKey = getUtcDayKey(now);
      const weekKey = getUtcWeekKey(now);
      await env.DB.prepare(`
        UPDATE user_balances
        SET free_day_key = ?,
            free_day_spent = CASE WHEN free_day_key = ? THEN free_day_spent + ? ELSE ? END,
            free_week_key = ?,
            free_week_spent = CASE WHEN free_week_key = ? THEN free_week_spent + ? ELSE ? END,
            reserved = MAX(0, reserved - ?),
            total_spent = total_spent + ?,
            updated_at = ?
        WHERE telegram_user_id = ?
      `).bind(dayKey, dayKey, credits, credits, weekKey, weekKey, credits, credits, Math.max(0, hold || 0), credits, now, userId).run();

      const [row, limits] = await Promise.all([
        env.DB.prepare(
          "SELECT balance, free_day_key, free_day_spent, free_week_key, free_week_spent FROM user_balances WHERE telegram_user_id = ?"
        ).bind(userId).first(),
        getFreeLimits(env)
      ]);
      const fq = computeFreeQuota(row, now, limits);
      balAfter = fq.available;
    } else {
      await env.DB.prepare(
        "UPDATE user_balances SET balance = MAX(0, balance - ?), reserved = MAX(0, reserved - ?), total_spent = total_spent + ?, tier = CASE WHEN MAX(0, balance - ?) <= 0 AND COALESCE(unlimited, 0) = 0 AND tier != 'infinity' THEN 'free' ELSE tier END, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(credits, Math.max(0, hold || 0), credits, credits, now, userId).run();

      const row = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
      balAfter = row ? Math.max(0, Number(row.balance) || 0) : 0;
    }

    await env.DB.prepare(
      "INSERT INTO usage_logs (id, user_id, provider, model, prompt_tokens, completion_tokens, credits_charged, cost_usd, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, String(provider || ""), String(model || ""), inTok, outTok, credits, costUsd, status || "ok", now).run();

    const part = Object.assign(
      { kind: "llm", provider, model, in: inTok, out: outTok },
      cachedIn > 0 ? { cached_in: cachedIn } : {},
      freeMode ? { free: true } : {},
      slot ? { slot } : {},
      decisionModel ? { decision_model: decisionModel } : {},
      decisionEngine ? { decision_engine: decisionEngine } : {},
      chatId ? { chat_id: normChatId(chatId) } : {},
      chatTitle ? { chat_title: normChatTitle(chatTitle) } : {}
    );
    await recordTurnSpendTx(env, {
      userId,
      turnId: voiceTurn,
      credits,
      balAfter,
      unlimited,
      now,
      part
    });
  } catch (e) {
    logErr("settleUsage", e);
    await releaseHold(env, userId, hold);
  }
}

/* Списание VC за облачный вызов Decisions (поддерживает платный баланс, квоту Free и Infinity). */
export async function chargeDecisionsCredits(env, userId, managedData, amount, metaObj, isAdmin = false) {
  const cost = Math.max(0, Math.round(Number(amount) || 0));
  if (isAdmin || cost <= 0) {
    return { ok: true, charged: 0, unlimited: true };
  }
  try {
    const cr = await getUserCredits(env, userId, managedData, false);
    if (!cr || !cr.enabled) return { ok: true, charged: 0, unlimited: false };
    const now = Date.now();
    const mObj = Object.assign({ kind: "decisions" }, metaObj || {});
    const turnId = normVoiceTurn(mObj.turn_id || mObj.turnId || "");
    delete mObj.turn_id;
    delete mObj.turnId;

    let balAfter = -1;
    if (cr.unlimited) {
      await env.DB.prepare(
        "UPDATE user_balances SET total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(cost, now, userId).run();
    } else if (cr.free_active) {
      const dayKey = getUtcDayKey(now);
      const weekKey = getUtcWeekKey(now);
      await env.DB.prepare(`
        UPDATE user_balances
        SET free_day_key = ?,
            free_day_spent = CASE WHEN free_day_key = ? THEN free_day_spent + ? ELSE ? END,
            free_week_key = ?,
            free_week_spent = CASE WHEN free_week_key = ? THEN free_week_spent + ? ELSE ? END,
            total_spent = total_spent + ?,
            updated_at = ?
        WHERE telegram_user_id = ?
      `).bind(dayKey, dayKey, cost, cost, weekKey, weekKey, cost, cost, cost, now, userId).run();
      const [row, limits] = await Promise.all([
        env.DB.prepare(
          "SELECT free_day_key, free_day_spent, free_week_key, free_week_spent FROM user_balances WHERE telegram_user_id = ?"
        ).bind(userId).first(),
        getFreeLimits(env)
      ]);
      balAfter = computeFreeQuota(row, now, limits).available;
    } else {
      await env.DB.prepare(
        "UPDATE user_balances SET balance = MAX(0, balance - ?), total_spent = total_spent + ?, tier = CASE WHEN MAX(0, balance - ?) <= 0 AND COALESCE(unlimited, 0) = 0 AND tier != 'infinity' THEN 'free' ELSE tier END, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(cost, cost, cost, now, userId).run();
      const row = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
      balAfter = row ? Math.max(0, Number(row.balance) || 0) : 0;
    }

    await env.DB.prepare(
      "INSERT INTO usage_logs (id, user_id, provider, model, prompt_tokens, completion_tokens, credits_charged, cost_usd, status, created_at) VALUES (?, ?, ?, ?, 0, 0, ?, 0, 'ok', ?)"
    ).bind(crypto.randomUUID(), userId, "decisions", String(mObj.decision_model || mObj.model || "decisions"), cost, now).run();

    await recordTurnSpendTx(env, {
      userId,
      turnId,
      credits: cost,
      balAfter,
      unlimited: !!cr.unlimited,
      now,
      part: mObj
    });
    return { ok: true, charged: cost, unlimited: !!cr.unlimited, balance: balAfter };
  } catch (e) {
    logErr("chargeDecisionsCredits", e);
    return { ok: false, charged: 0 };
  }
}

/* Атомарное списание фиксированного числа кредитов (веб-поиск, генерация изображений).
   Для админа и тарифа «Бесконечность» баланс не уменьшается. */
export async function chargeFixedCredits(env, userId, managedData, amount, metaObj, isAdmin = false) {
  const cost = Math.max(0, Math.round(Number(amount) || 0));
  if (isAdmin || cost <= 0) {
    return { ok: true, charged: 0, unlimited: true };
  }
  const cr = await getUserCredits(env, userId, managedData, false);
  const now = Date.now();
  const mObj = Object.assign({}, metaObj || {});
  const turnId = normVoiceTurn(mObj.turn_id || mObj.turnId || "");
  delete mObj.turn_id;
  delete mObj.turnId;
  if (cr.unlimited) {
    await env.DB.prepare(
      "UPDATE user_balances SET total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
    ).bind(cost, now, userId).run();
    if (turnId) {
      await recordTurnSpendTx(env, { userId, turnId, credits: cost, balAfter: -1, unlimited: true, now, part: mObj });
    } else {
      const mOut = Object.assign({}, mObj, { unlimited: true });
      applyPartToMeta(mOut, mObj, cost, true);
      await env.DB.prepare(
        "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'spend', ?, -1, ?, ?)"
      ).bind(crypto.randomUUID(), userId, -cost, JSON.stringify(mOut), now).run();
    }
    return { ok: true, charged: cost, unlimited: true, balance: -1 };
  }
  if (cr.free_active || cr.available < cost) {
    return { ok: false, insufficient: true, balance: cr.balance, available: cr.available, needed: cost };
  }
  const upd = await env.DB.prepare(
    "UPDATE user_balances SET balance = balance - ?, total_spent = total_spent + ?, tier = CASE WHEN (balance - ?) <= 0 AND COALESCE(unlimited, 0) = 0 AND tier != 'infinity' THEN 'free' ELSE tier END, updated_at = ? WHERE telegram_user_id = ? AND (balance - reserved) >= ?"
  ).bind(cost, cost, cost, now, userId, cost).run();
  if (!upd.meta || !upd.meta.changes) {
    return { ok: false, insufficient: true, balance: cr.balance, available: cr.available, needed: cost };
  }
  const row = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
  const balAfter = row ? Math.max(0, Number(row.balance) || 0) : 0;
  if (turnId) {
    await recordTurnSpendTx(env, { userId, turnId, credits: cost, balAfter, unlimited: false, now, part: mObj });
  } else {
    applyPartToMeta(mObj, mObj, cost, false);
    await env.DB.prepare(
      "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'spend', ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, -cost, balAfter, JSON.stringify(mObj), now).run();
  }
  return { ok: true, charged: cost, unlimited: false, balance: balAfter };
}
