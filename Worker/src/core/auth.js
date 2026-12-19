import { encoder, response } from "./http.js";
import { hmac, toHex } from "./crypto.js";

/* Возвращает объект пользователя Telegram (с id) или null */
export async function verifyTelegram(initData, botToken) {
  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  const userText = params.get("user");

  if (!receivedHash || !authDate || !userText) return null;
  if (!Number.isFinite(authDate)) return null;

  const now = Math.floor(Date.now() / 1000);
  if (authDate > now + 60 || now - authDate > 604800) return null;

  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = await hmac(
    encoder.encode("WebAppData"),
    encoder.encode(botToken)
  );

  const calculatedHash = toHex(
    await hmac(secretKey, encoder.encode(dataCheckString))
  );

  if (calculatedHash.length !== receivedHash.length) return null;

  let difference = 0;
  for (let i = 0; i < calculatedHash.length; i++) {
    difference |= calculatedHash.charCodeAt(i) ^ receivedHash.charCodeAt(i);
  }
  if (difference !== 0) return null;

  try {
    const user = JSON.parse(userText);
    return user && user.id ? user : null;
  } catch {
    return null;
  }
}

export async function authUser(request, env) {
  const initData = request.headers.get("X-Telegram-Init-Data");
  if (!initData) return { error: response({ error: "Откройте приложение через Telegram", code: "need_telegram" }, 401) };
  const user = await verifyTelegram(initData, env.TELEGRAM_BOT_TOKEN);
  if (!user) return { error: response({ error: "Сессия Telegram устарела. Закройте приложение и откройте заново.", code: "session" }, 401) };
  const userId = String(user.id);
  // администратор определяется только здесь: ADMIN_ID задаётся в настройках воркера
  const isAdmin = !!env.ADMIN_ID && userId === String(env.ADMIN_ID).trim();
  return { user, userId, isAdmin };
}
