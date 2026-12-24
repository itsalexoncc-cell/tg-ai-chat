import { HOLD_AMOUNT, STALE_HOLD_MS } from "../config/constants.js";
import { logErr } from "../core/http.js";
import { getCreditCoefficients, getCreditConversion, getProviderWallet } from "./billingConfig.js";

export async function getUserCredits(env, userId, managedData) {
  const row = await env.DB.prepare(
    "SELECT balance, reserved, total_granted, total_spent, COALESCE(unlimited, 0) AS unlimited, COALESCE(NULLIF(tier, ''), 'basic') AS tier, updated_at FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();
  if (row) {
    const unlimited = Number(row.unlimited) === 1;
    const stale = Number(row.reserved) > 0 && Date.now() - Number(row.updated_at || 0) > STALE_HOLD_MS;
    const reserved = unlimited || stale ? 0 : Math.max(0, Number(row.reserved) || 0);
    const balance = Math.max(0, Number(row.balance) || 0);
    const rawTier = String(row.tier || "basic").toLowerCase();
    const tier = ["free", "basic", "pro", "ultra"].includes(rawTier) ? rawTier : "basic";
    return {
      enabled: true,
      unlimited,
      tier,
      balance,
      reserved,
      available: unlimited ? 0 : Math.max(0, balance - reserved),
      total_granted: Math.max(0, Number(row.total_granted) || 0),
      total_spent: Math.max(0, Number(row.total_spent) || 0)
    };
  }
  const initCr = managedData ? Math.max(0, Number(managedData.initial_credits != null ? managedData.initial_credits : managedData.limit) || 0) : 0;
  if (managedData) {
    return { enabled: true, unlimited: false, tier: "basic", balance: initCr, reserved: 0, available: initCr, total_granted: initCr, total_spent: 0 };
  }
  return { enabled: false, unlimited: false, tier: "basic", balance: 0, reserved: 0, available: 0, total_granted: 0, total_spent: 0 };
}

export async function grantUserCredits(env, userId, amount, type, metaObj) {
  const add = Math.max(0, Math.round(Number(amount) || 0));
  if (!add) return await getUserCredits(env, userId, null);
  const now = Date.now();
  // баланс и запись в журнал — одной транзакцией
  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, updated_at)
      VALUES (?, ?, 0, ?, 0, 0, ?)
      ON CONFLICT(telegram_user_id) DO UPDATE SET
        balance = balance + excluded.balance,
        total_granted = total_granted + excluded.total_granted,
        updated_at = excluded.updated_at
    `).bind(userId, add, add, now),
    env.DB.prepare(
      "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, ?, ?, (SELECT CASE WHEN COALESCE(unlimited, 0) = 1 THEN -1 ELSE balance END FROM user_balances WHERE telegram_user_id = ?), ?, ?)"
    ).bind(crypto.randomUUID(), userId, type || "grant", add, userId, JSON.stringify(metaObj || {}), now)
  ]);
  return await getUserCredits(env, userId, null);
}

export async function grantWelcomeBonus(env, userId, amount) {
  const add = Math.max(0, Math.round(Number(amount) || 0));
  if (!add) return await getUserCredits(env, userId, null);
  const now = Date.now();
  const txId = "welcome:" + userId;
  const ins = await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'welcome_bonus', 0, 0, ?, ?)"
  ).bind(txId, userId, JSON.stringify({ tier: "basic", welcome_bonus: add }), now).run();
  if (!ins.meta || ins.meta.changes) {
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, tier, tier_source, updated_at)
        VALUES (?, ?, 0, ?, 0, 0, 'basic', 'welcome', ?)
        ON CONFLICT(telegram_user_id) DO UPDATE SET
          balance = balance + excluded.balance,
          total_granted = total_granted + excluded.total_granted,
          tier = CASE WHEN user_balances.tier = 'free' THEN 'basic' ELSE user_balances.tier END,
          tier_source = CASE WHEN user_balances.tier = 'free' OR user_balances.tier_source = '' THEN 'welcome' ELSE user_balances.tier_source END,
          updated_at = excluded.updated_at
      `).bind(userId, add, add, now),
      env.DB.prepare(
        "UPDATE credit_transactions SET amount = ?, balance_after = (SELECT CASE WHEN COALESCE(unlimited,0)=1 THEN -1 ELSE balance END FROM user_balances WHERE telegram_user_id = ?), meta = ? WHERE id = ?"
      ).bind(add, userId, JSON.stringify({ tier: "basic", welcome_bonus: add }), txId)
    ]);
  }
  return await getUserCredits(env, userId, null);
}

/* BASIC, выданный только приветственным бонусом, действует до исчерпания кредитов.
   После обнуления баланса пользователь переходит на FREE (тариф, назначенный администратором, не трогаем). */
export async function expireWelcomeTier(env, userId) {
  try {
    await env.DB.prepare(
      "UPDATE user_balances SET tier = 'free', tier_source = '', updated_at = ? " +
      "WHERE telegram_user_id = ? AND tier_source = 'welcome' AND COALESCE(unlimited, 0) = 0 AND balance <= 0"
    ).bind(Date.now(), userId).run();
  } catch (e) { logErr("expireWelcomeTier", e); }
}

export async function setUserUnlimited(env, userId, unlimited, metaObj) {
  const flag = unlimited ? 1 : 0;
  const now = Date.now();
  await env.DB.prepare(`
    INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, updated_at)
    VALUES (?, 0, 0, 0, 0, ?, ?)
    ON CONFLICT(telegram_user_id) DO UPDATE SET
      unlimited = excluded.unlimited,
      reserved = CASE WHEN excluded.unlimited = 1 THEN 0 ELSE reserved END,
      updated_at = excluded.updated_at
  `).bind(userId, flag, now).run();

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
    JSON.stringify(Object.assign({}, metaObj || {}, { unlimited: !!flag })),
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
  const keepUnlimited = row && Number(row.unlimited) === 1 && d > 0 ? 1 : 0;

  if (!row) {
    await env.DB.prepare(
      "INSERT INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, updated_at) VALUES (?, ?, 0, ?, 0, 0, ?)"
    ).bind(userId, newBal, actualDelta > 0 ? actualDelta : 0, now).run();
  } else {
    await env.DB.prepare(
      "UPDATE user_balances SET balance = ?, total_granted = MAX(0, total_granted + ?), unlimited = ?, updated_at = ? WHERE telegram_user_id = ?"
    ).bind(newBal, actualDelta, keepUnlimited, now, userId).run();
  }

  const txType = type || (actualDelta >= 0 ? "admin_grant" : "admin_debit");
  await env.DB.prepare(
    "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, txType, actualDelta, keepUnlimited ? -1 : newBal, JSON.stringify(metaObj || {}), now).run();

  return await getUserCredits(env, userId, null);
}

export async function reserveCredits(env, userId, managedData, want, minNeeded) {
  const now = Date.now();
  let row = await env.DB.prepare(
    "SELECT balance, reserved, COALESCE(unlimited, 0) AS unlimited, updated_at FROM user_balances WHERE telegram_user_id = ?"
  ).bind(userId).first();

  if (!row) {
    const initCr = Math.max(0, Number(managedData.initial_credits != null ? managedData.initial_credits : managedData.limit) || 0);
    await env.DB.prepare(
      "INSERT OR IGNORE INTO user_balances (telegram_user_id, balance, reserved, total_granted, total_spent, unlimited, updated_at) VALUES (?, ?, 0, ?, 0, 0, ?)"
    ).bind(userId, initCr, initCr, now).run();
    row = await env.DB.prepare(
      "SELECT balance, reserved, COALESCE(unlimited, 0) AS unlimited, updated_at FROM user_balances WHERE telegram_user_id = ?"
    ).bind(userId).first();
  }
  if (!row) return { enabled: true, unlimited: false, insufficient: true, balance: 0, hold: 0 };

  // безлимитный режим: никаких ограничений и списаний с баланса
  if (Number(row.unlimited) === 1) {
    return { enabled: true, unlimited: true, insufficient: false, balance: 0, hold: 0, available: Number.MAX_SAFE_INTEGER };
  }

  // сбрасываем зависший резерв, если предыдущий поток оборвался аварийно
  if (Number(row.reserved) > 0 && now - Number(row.updated_at || 0) > STALE_HOLD_MS) {
    await env.DB.prepare("UPDATE user_balances SET reserved = 0, updated_at = ? WHERE telegram_user_id = ?").bind(now, userId).run();
    row.reserved = 0;
  }

  const balance = Math.max(0, Number(row.balance) || 0);
  const avail = balance - Math.max(0, Number(row.reserved) || 0);
  if (balance <= 0 || avail <= 0) return { enabled: true, unlimited: false, insufficient: true, balance, hold: 0 };

  // не хватает даже на вход запроса — отказываем заранее, а не уходим в минус за счёт владельца ключа
  if (minNeeded > 0 && avail < minNeeded) return { enabled: true, unlimited: false, insufficient: true, balance, hold: 0 };
  const hold = Math.min(Math.max(HOLD_AMOUNT, Number(want) || 0), Math.max(1, avail));
  const claim = await env.DB.prepare(
    "UPDATE user_balances SET reserved = reserved + ?, updated_at = ? WHERE telegram_user_id = ? AND (balance - reserved) >= ?"
  ).bind(hold, now, userId, hold).run();

  if (!claim.meta || !claim.meta.changes) {
    const fresh = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
    return { enabled: true, unlimited: false, insufficient: true, balance: fresh ? Math.max(0, Number(fresh.balance) || 0) : 0, hold: 0 };
  }
  return { enabled: true, unlimited: false, insufficient: false, balance, hold, available: avail };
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

/* Объединяет списания одного голосового хода (STT + LLM + TTS) в одну строку credit_transactions.
   Если turnId пустой — создаёт обычную отдельную запись. */
export async function recordTurnSpendTx(env, { userId, turnId, credits, balAfter, unlimited, now, part }) {
  const tid = normVoiceTurn(turnId);
  if (!tid) {
    const meta = Object.assign({}, part || {});
    delete meta.kind;
    if (unlimited) meta.unlimited = true;
    await env.DB.prepare(
      "INSERT INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'spend', ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, -credits, balAfter, JSON.stringify(meta), now).run();
    return;
  }

  const txId = "vt:" + userId + ":" + tid;
  const initMeta = { voice: true };
  if (unlimited) initMeta.unlimited = true;
  await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_transactions (id, user_id, type, amount, balance_after, meta, created_at) VALUES (?, ?, 'spend', 0, ?, ?, ?)"
  ).bind(txId, userId, balAfter, JSON.stringify(initMeta), now).run();

  let curMeta = {};
  try {
    const row = await env.DB.prepare("SELECT meta FROM credit_transactions WHERE id = ?").bind(txId).first();
    if (row && row.meta) curMeta = JSON.parse(row.meta) || {};
  } catch {}

  const nextMeta = Object.assign({}, curMeta, { voice: true });
  if (unlimited) nextMeta.unlimited = true;

  if (part && part.kind === "llm") {
    nextMeta.has_llm = true;
    nextMeta.provider = part.provider || nextMeta.provider || "";
    nextMeta.model = part.model || nextMeta.model || "";
    nextMeta.in = (Number(nextMeta.in) || 0) + (Number(part.in) || 0);
    nextMeta.out = (Number(nextMeta.out) || 0) + (Number(part.out) || 0);
    nextMeta.llm_credits = (Number(nextMeta.llm_credits) || 0) + credits;
    nextMeta.api_cost_usd = part.api_cost_usd != null ? part.api_cost_usd : null;
    nextMeta.api_cost_estimate = !!part.api_cost_estimate;
    nextMeta.conversion_rate = part.conversion_rate || null;
    nextMeta.base_credits = (Number(nextMeta.base_credits) || 0) + (Number(part.base_credits) || 0);
    nextMeta.coefficient = part.coefficient || 1;
    nextMeta.tier = part.tier || "basic";
    nextMeta.category = part.category || "general";
    nextMeta.own_key = !!part.own_key;
  } else if (part && part.kind === "stt") {
    nextMeta.voice_stt = (Number(nextMeta.voice_stt) || 0) + credits;
    nextMeta.stt_model = part.model || nextMeta.stt_model || "";
    if (!nextMeta.has_llm && !nextMeta.model) nextMeta.model = "Голосовой ассистент";
  } else if (part && part.kind === "tts") {
    nextMeta.voice_tts = (Number(nextMeta.voice_tts) || 0) + credits;
    nextMeta.tts_model = part.model || nextMeta.tts_model || "";
    if (!nextMeta.has_llm && !nextMeta.model) nextMeta.model = "Голосовой ассистент";
  }

  await env.DB.prepare(
    "UPDATE credit_transactions SET amount = amount - ?, balance_after = ?, meta = ?, created_at = CASE WHEN created_at > ? THEN created_at ELSE ? END WHERE id = ?"
  ).bind(credits, balAfter, JSON.stringify(nextMeta), now, now, txId).run();
}

export async function settleUsage(env, { userId, hold, unlimited, provider, model, promptTokens, completionTokens, reqChars, outChars, gotUsage, status, voiceTurn, category, apiCostUsd, ownKey, fixedCredits }) {
  try {
    let inTok = Math.max(0, Math.round(Number(promptTokens) || 0));
    let outTok = Math.max(0, Math.round(Number(completionTokens) || 0));
    if (!gotUsage && inTok === 0 && outTok === 0) {
      if (!fixedCredits && !outChars) {
        await releaseHold(env, userId, hold);
        return;
      }
      inTok = Math.max(1, Math.ceil((reqChars || 0) / 4));
      outTok = Math.max(1, Math.ceil(outChars / 4));
    }
    const pr = await getModelPrice(env, model);
    const conversion = await getCreditConversion(env);
    const actualCost = Number.isFinite(Number(apiCostUsd)) && Number(apiCostUsd) > 0 ? Number(apiCostUsd) : null;
    const estimatedCostUsd = ((inTok + outTok) * (await getProviderWallet(env)).cost_per_1m_usd || 0) / 1e6;
    const costUsd = actualCost != null ? actualCost : estimatedCostUsd;
    const prBase = fixedCredits > 0
      ? fixedCredits
      : provider === "openrouter" && actualCost != null
      ? Math.ceil(actualCost * conversion.credits_per_usd)
      : Math.ceil(inTok * pr.in + outTok * pr.out);
    const coeffs = await getCreditCoefficients(env);
    const creditRow = await env.DB.prepare(
      "SELECT COALESCE(NULLIF(tier, ''), 'basic') AS tier FROM user_balances WHERE telegram_user_id = ?"
    ).bind(userId).first();
    const rawTier = String(creditRow && creditRow.tier || "basic").toLowerCase();
    const tier = ["free", "basic", "pro", "ultra"].includes(rawTier) ? rawTier : "basic";
    const cat = category === "voice" ? "voice" : category === "image" ? "image" : "general";
    const coefficient = Number(coeffs[tier][cat]) || 1;
    const credits = ownKey ? 0 : Math.max(1, Math.ceil(Math.max(1, prBase) * coefficient));
    const now = Date.now();

    let balAfter = -1;
    if (unlimited) {
      await env.DB.prepare(
        "UPDATE user_balances SET reserved = 0, total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(credits, now, userId).run();
    } else {
      await env.DB.prepare(
        "UPDATE user_balances SET balance = MAX(0, balance - ?), reserved = MAX(0, reserved - ?), total_spent = total_spent + ?, updated_at = ? WHERE telegram_user_id = ?"
      ).bind(credits, Math.max(0, hold || 0), credits, now, userId).run();

      const row = await env.DB.prepare("SELECT balance FROM user_balances WHERE telegram_user_id = ?").bind(userId).first();
      balAfter = row ? Math.max(0, Number(row.balance) || 0) : 0;
    }

    await env.DB.prepare(
      "INSERT INTO usage_logs (id, user_id, provider, model, prompt_tokens, completion_tokens, credits_charged, cost_usd, status, created_at, category, tier, coefficient, base_credits, conversion_rate, api_cost_usd, own_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      crypto.randomUUID(), userId, String(provider || ""), String(model || ""), inTok, outTok, credits,
      costUsd, status || "ok", now, cat, tier, coefficient, prBase, conversion.credits_per_usd,
      actualCost != null ? actualCost : 0, ownKey ? 1 : 0
    ).run();

    await expireWelcomeTier(env, userId);
    await recordTurnSpendTx(env, {
      userId,
      turnId: voiceTurn,
      credits,
      balAfter,
      unlimited,
      now,
      part: {
        kind: "llm",
        provider,
        model,
        in: inTok,
        out: outTok,
        api_cost_usd: costUsd,
        api_cost_estimate: actualCost == null,
        conversion_rate: conversion.credits_per_usd,
        base_credits: prBase,
        coefficient,
        tier,
        category: cat,
        charged_credits: credits,
        own_key: !!ownKey
      }
    });
  } catch (e) {
    logErr("settleUsage", e);
    await releaseHold(env, userId, hold);
  }
}
