import {
  DEFAULT_PACKAGES,
  DEFAULT_STAR_USD_RATE,
  PACKAGES_CONFIG_KEY,
  PROVIDER_WALLET_KEY,
  STAR_USD_RATE_KEY
} from "../config/constants.js";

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
    const title = String(p.title || "").trim().slice(0, 40) || (credits.toLocaleString("ru-RU") + " Cr");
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

export const CREDIT_COEFFICIENTS_KEY = "credit_coefficients";
export const CREDIT_CONVERSION_KEY = "credit_conversion";
export const OPENROUTER_BUDGET_KEY = "openrouter_budget";

export function sanitizeCreditCoefficients(raw) {
  const tiers = ["free", "basic", "pro", "ultra"];
  const categories = ["general", "voice", "image"];
  const defaults = {
    free: { general: 1, voice: 1, image: 1 },
    basic: { general: 3, voice: 3, image: 3 },
    pro: { general: 2, voice: 2, image: 2 },
    ultra: { general: 1, voice: 1, image: 1 }
  };
  const out = {};
  for (const tier of tiers) {
    out[tier] = {};
    for (const category of categories) {
      const v = raw && raw[tier] ? Number(raw[tier][category]) : NaN;
      out[tier][category] = Number.isFinite(v) && v > 0 && v <= 100
        ? Number(v.toFixed(4))
        : defaults[tier][category];
    }
  }
  return out;
}

export async function getCreditCoefficients(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(CREDIT_COEFFICIENTS_KEY).first();
    if (row && row.value) return sanitizeCreditCoefficients(JSON.parse(row.value));
  } catch {}
  return sanitizeCreditCoefficients(null);
}

export async function getCreditConversion(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(CREDIT_CONVERSION_KEY).first();
    if (row && row.value) {
      const j = JSON.parse(row.value);
      const creditsPerUsd = Number(j.credits_per_usd);
      if (Number.isFinite(creditsPerUsd) && creditsPerUsd > 0) {
        return {
          credits_per_usd: Number(creditsPerUsd),
          mode: j.mode === "fixed" ? "fixed" : "usd_to_credits",
          updated_at: Number(j.updated_at) || 0
        };
      }
    }
  } catch {}
  return { credits_per_usd: 100000, mode: "usd_to_credits", updated_at: 0 };
}

export async function getOpenRouterBudget(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(OPENROUTER_BUDGET_KEY).first();
    if (row && row.value) {
      const j = JSON.parse(row.value);
      return {
        daily_usd: Math.max(0, Number(j.daily_usd) || 0),
        monthly_usd: Math.max(0, Number(j.monthly_usd) || 0),
        max_request_usd: Math.max(0, Number(j.max_request_usd) || 0)
      };
    }
  } catch {}
  return { daily_usd: 0, monthly_usd: 0, max_request_usd: 0 };
}
