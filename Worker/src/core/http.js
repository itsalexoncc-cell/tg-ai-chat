import { ALLOWED_ORIGIN, CORS_METHODS } from "../config/constants.js";

export const encoder = new TextEncoder();
export const decoder = new TextDecoder();
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function logErr(where, e) {
  try { console.error("[" + where + "]", (e && e.stack) || (e && e.message) || String(e)); } catch {}
}

export function safeEq(a, b) {
  a = String(a || ""); b = String(b || "");
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function response(data, status = 200, origin = ALLOWED_ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": CORS_METHODS,
      "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data, X-Trace-Id",
      "Vary": "Origin"
    }
  });
}

export function validProvider(provider) {
  return typeof provider === "string" &&
    /^[a-z0-9_-]{1,40}$/.test(provider);
}

/* Читает JSON-тело запроса и гарантирует plain-объект; при ошибке парсинга возвращает null. */
export async function readJson(request) {
  try {
    const data = await request.json();
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/* Читает тело запроса, не превышая max байт. Возвращает ArrayBuffer или null, если тело больше лимита. */
export async function readLimited(request, max) {
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { try { await reader.cancel(); } catch {} return null; }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out.buffer;
}
