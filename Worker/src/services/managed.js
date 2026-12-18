import { CODE_ALPHABET } from "../config/constants.js";
import { decryptKey } from "../core/crypto.js";

export function genCode() {
  const b = crypto.getRandomValues(new Uint8Array(10));
  let s = "";
  for (const x of b) s += CODE_ALPHABET[x % 32];
  return s.slice(0, 5) + "-" + s.slice(5);
}

export function normCode(v) {
  const s = String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length === 10 ? s.slice(0, 5) + "-" + s.slice(5) : "";
}

/* то, что можно показать клиенту: без ключа и без адреса */
export function managedMeta(d) {
  const ic = Math.max(0, Number(d.initial_credits != null ? d.initial_credits : d.limit) || 0);
  return {
    provider: d.provider,
    name: d.name || "",
    limit: ic,
    initial_credits: ic,
    models: Array.isArray(d.models) ? d.models : []
  };
}

export async function loadManaged(env, userId) {
  const row = await env.DB.prepare(
    "SELECT payload, iv FROM user_managed WHERE telegram_user_id = ?"
  ).bind(userId).first();
  if (!row) return null;
  try {
    return JSON.parse(await decryptKey(row.payload, row.iv, env.ENCRYPTION_SECRET));
  } catch {
    return null;
  }
}
