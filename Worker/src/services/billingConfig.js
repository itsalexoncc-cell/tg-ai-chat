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
