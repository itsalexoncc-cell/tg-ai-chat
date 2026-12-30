import {
  DEFAULT_PACKAGES,
  DEFAULT_STAR_USD_RATE,
  DEFAULT_TIER_PRICING,
  FREE_DAILY_LIMIT,
  FREE_WEEKLY_LIMIT,
  PACKAGES_CONFIG_KEY,
  PROVIDER_WALLET_KEY,
  STAR_USD_RATE_KEY,
  TIERS_CONFIG_KEY
} from "../config/constants.js";

export function sanitizeTierPricing(raw) {
  const d = DEFAULT_TIER_PRICING;
  const o = raw && typeof raw === "object" ? raw : {};
  const step_tokens = Math.max(10000, Math.min(500000, Math.round((Number(o.step_tokens) || d.step_tokens) / 10000) * 10000));
  const rawMin = Math.max(step_tokens, Math.min(5000000, Math.round(Number(o.min_tokens) || d.min_tokens)));
  const min_tokens = Math.max(step_tokens, Math.round(rawMin / step_tokens) * step_tokens);
  const rawMax = Math.max(min_tokens + step_tokens, Math.min(50000000, Math.round(Number(o.max_tokens) || d.max_tokens)));
  const max_tokens = Math.max(min_tokens + step_tokens, Math.round(rawMax / step_tokens) * step_tokens);
  const rawDisc = Number(o.max_discount != null ? o.max_discount : d.max_discount);
  const max_discount = Number.isFinite(rawDisc) ? Math.max(0, Math.min(0.6, Math.round(rawDisc * 1000) / 1000)) : d.max_discount;

  const rawDaily = o.free_daily_limit != null ? Number(o.free_daily_limit) : FREE_DAILY_LIMIT;
  const free_daily_limit = Number.isFinite(rawDaily) ? Math.max(0, Math.min(10000000, Math.round(rawDaily))) : FREE_DAILY_LIMIT;
  const rawWeekly = o.free_weekly_limit != null ? Number(o.free_weekly_limit) : FREE_WEEKLY_LIMIT;
  const parsedWeekly = Number.isFinite(rawWeekly) ? Math.max(0, Math.min(50000000, Math.round(rawWeekly))) : FREE_WEEKLY_LIMIT;
  const free_weekly_limit = free_daily_limit > 0 ? Math.max(free_daily_limit, parsedWeekly) : parsedWeekly;

  const rt = o.tiers && typeof o.tiers === "object" ? o.tiers : {};
  const tiers = {};
  for (const id of ["basic", "pro", "ultra"]) {
    const def = d.tiers[id];
    const src = rt[id] && typeof rt[id] === "object" ? rt[id] : {};
    const rateNum = Number(src.baseRate != null ? src.baseRate : def.baseRate);
    const baseRate = Number.isFinite(rateNum) && rateNum > 0 ? Math.min(10000, Math.round(rateNum * 100) / 100) : def.baseRate;
    const minStars = Math.max(1, Math.ceil((min_tokens / step_tokens) * baseRate));
    tiers[id] = {
      id,
      title: String(src.title || def.title).trim().slice(0, 24) || def.title,
      desc: String(src.desc != null ? src.desc : def.desc).trim().slice(0, 80) || def.desc,
      badge: String(src.badge != null ? src.badge : def.badge).trim().slice(0, 24),
      baseRate,
      minStars
    };
  }
  return { min_tokens, max_tokens, step_tokens, max_discount, free_daily_limit, free_weekly_limit, tiers };
}

export async function getTierPricing(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(TIERS_CONFIG_KEY).first();
    if (row && row.value) return sanitizeTierPricing(JSON.parse(row.value));
  } catch {}
  return sanitizeTierPricing(DEFAULT_TIER_PRICING);
}

export async function getFreeLimits(env) {
  const tp = await getTierPricing(env);
  return {
    daily: tp.free_daily_limit,
    weekly: tp.free_weekly_limit
  };
}

export function sanitizePackages(raw) {
  if (!Array.isArray(raw) || !raw.length) return DEFAULT_PACKAGES.map(x => Object.assign({}, x));
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length && out.length < 12; i++) {
    const p = raw[i];
    if (!p || typeof p !== "object") continue;
    let id = String(p.id || ("pack_" + (i + 1))).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
    if (!id || seen.has(id)) id = "pack_" + (i + 1) + "_" + Math.floor(Math.random() * 999);
    seen.add(id);
    const credits = Math.max(1000, Math.min(1000000000, Math.round(Number(p.credits) || 0)));
    const stars = Math.max(1, Math.min(1000000, Math.round(Number(p.stars) || 0)));
    const title = String(p.title || "").trim().slice(0, 40) || (credits.toLocaleString("ru-RU") + " tok.");
    const badge = String(p.badge || "").trim().slice(0, 24);
    const active = p.active !== false;
    out.push({ id, title, credits, stars, badge, active });
  }
  return out.length ? out : DEFAULT_PACKAGES.map(x => Object.assign({}, x));
}

export async function getPackages(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(PACKAGES_CONFIG_KEY).first();
    if (row && row.value) return sanitizePackages(JSON.parse(row.value));
  } catch {}
  return DEFAULT_PACKAGES.map(x => Object.assign({}, x));
}

export async function getStarUsdRate(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(STAR_USD_RATE_KEY).first();
    const v = row ? Number(row.value) : NaN;
    if (Number.isFinite(v) && v > 0 && v < 10) return v;
  } catch {}
  return DEFAULT_STAR_USD_RATE;
}

export async function getProviderWallet(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(PROVIDER_WALLET_KEY).first();
    if (row && row.value) {
      const j = JSON.parse(row.value);
      return {
        base_tokens: Math.max(0, Math.round(Number(j.base_tokens) || 0)),
        set_at: Math.max(0, Number(j.set_at) || 0),
        cost_per_1m_usd: Math.max(0, Number(j.cost_per_1m_usd) || 0)
      };
    }
  } catch {}
  return { base_tokens: 0, set_at: 0, cost_per_1m_usd: 0 };
}
