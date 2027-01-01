import { WELCOME_BONUS_CREDITS, WELCOME_BONUS_TEXT, getAppUrl } from "../config/constants.js";
import { logErr, readJson, safeEq } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import { touchUser } from "../db/users.js";
import { notifyAdminFeedback } from "../services/notifications.js";
import { tgCall } from "../services/telegram.js";
import { handlePreCheckoutQuery, handleSuccessfulPayment } from "./payments.js";

const WELCOME_BONUS_FMT = String(WELCOME_BONUS_CREDITS).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/* Webhook бота: /start (приветственный бонус 50 000 токенов + кнопка «Получить доступ»),
   callback_query (заявка на бонус админу), my_chat_member (отслеживание блокировок).
   Включается, если задан секрет WEBHOOK_SECRET. */
async function sendStartMessage(env, chatId, user) {
  const uid = String(user.id);
  const appUrl = getAppUrl(env);
  const managed = await env.DB.prepare("SELECT 1 AS x FROM user_managed WHERE telegram_user_id = ?").bind(uid).first();
  const bal = await env.DB.prepare("SELECT balance, total_granted FROM user_balances WHERE telegram_user_id = ?").bind(uid).first();
  const hasAccess = !!managed || (bal && Number(bal.total_granted) > 0);

  if (hasAccess) {
    const lines = ["👋 <b>Добро пожаловать в VEYRA AI!</b>"];
    if (bal) lines.push("", "Ваш баланс: <b>" + Number(bal.balance || 0).toLocaleString("ru-RU") + " токенов</b>");
    lines.push("", "Нажмите кнопку ниже, чтобы открыть приложение.");
    await tgCall(env, "sendMessage", {
      chat_id: chatId,
      text: lines.join("\n"),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: appUrl } }]] }
    });
    return;
  }

  const pendingReq = await env.DB.prepare(
    "SELECT id FROM feedback WHERE user_id = ? AND type = 'code' AND status != 'read' LIMIT 1"
  ).bind(uid).first();

  if (pendingReq) {
    await tgCall(env, "sendMessage", {
      chat_id: chatId,
      text: "🎁 <b>Заявка на приветственный бонус " + WELCOME_BONUS_FMT + " токенов уже отправлена!</b>\n\nКак только доступ будет готов, бот пришлёт его сюда в чат.",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: appUrl } }]] }
    });
    return;
  }

  await tgCall(env, "sendMessage", {
    chat_id: chatId,
    text: "✨ <b>Добро пожаловать в VEYRA AI!</b>\n\nПолучи приветственный бонус — <b>" + WELCOME_BONUS_FMT + " токенов</b> (тариф <b>Basic</b>).\n\nНажми кнопку <b>«Получить доступ»</b> ниже, чтобы отправить заявку и получить персональную ссылку подключения.",
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: "🎁 Получить доступ", callback_data: "claim_welcome_bonus" }],
        [{ text: "Открыть VEYRA AI", web_app: { url: appUrl } }]
      ]
    }
  });
}

async function handleWelcomeBonusClaim(env, cq) {
  const u = cq.from;
  if (!u || !u.id) return;
  const uid = String(u.id);
  const appUrl = getAppUrl(env);
  await touchUser(env, u);

  const managed = await env.DB.prepare("SELECT 1 AS x FROM user_managed WHERE telegram_user_id = ?").bind(uid).first();
  const bal = await env.DB.prepare("SELECT total_granted FROM user_balances WHERE telegram_user_id = ?").bind(uid).first();
  if (managed || (bal && Number(bal.total_granted) > 0)) {
    await tgCall(env, "answerCallbackQuery", {
      callback_query_id: cq.id,
      text: "Приветственный бонус уже активирован на вашем аккаунте.",
      show_alert: true
    });
    return;
  }

  const existing = await env.DB.prepare(
    "SELECT id, created_at, status FROM feedback WHERE user_id = ? AND type = 'code' ORDER BY created_at DESC LIMIT 1"
  ).bind(uid).first();
  const now = Date.now();
  if (existing && (existing.status !== "read" || now - Number(existing.created_at) < 24 * 3600 * 1000)) {
    await tgCall(env, "answerCallbackQuery", {
      callback_query_id: cq.id,
      text: "Ваша заявка уже отправлена! Как только доступ будет готов, бот пришлёт его сюда.",
      show_alert: true
    });
    return;
  }

  const id = crypto.randomUUID();
  const fullName = [u.first_name, u.last_name].filter(Boolean).join(" ").slice(0, 120) || null;
  const username = u.username ? String(u.username).slice(0, 64) : null;

  await env.DB.prepare(
    "INSERT INTO feedback (id, user_id, first_name, username, type, text, anonymous, status, created_at) VALUES (?, ?, ?, ?, 'code', ?, 0, 'new', ?)"
  ).bind(id, uid, fullName, username, WELCOME_BONUS_TEXT, now).run();

  try {
    await notifyAdminFeedback(env, {
      type: "code",
      text: WELCOME_BONUS_TEXT,
      anonymous: false,
      userId: uid,
      fullName,
      username
    });
  } catch {}

  await tgCall(env, "answerCallbackQuery", {
    callback_query_id: cq.id,
    text: "Заявка на " + WELCOME_BONUS_FMT + " токенов отправлена!"
  });

  if (cq.message && cq.message.chat && cq.message.message_id) {
    await tgCall(env, "editMessageText", {
      chat_id: cq.message.chat.id,
      message_id: cq.message.message_id,
      text: "✅ <b>Заявка на приветственный бонус " + WELCOME_BONUS_FMT + " токенов отправлена!</b>\n\nОжидайте — скоро бот пришлёт вам персональный доступ прямо в этот чат.",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: appUrl } }]] }
    });
  }
}

export async function handleWebhook(request, env) {
  if (!env.WEBHOOK_SECRET || request.method !== "POST") return new Response("Not found", { status: 404 });
  if (!safeEq(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.WEBHOOK_SECRET)) {
    return new Response("Forbidden", { status: 403 });
  }
  const upd = await readJson(request);
  if (!upd) return new Response("Bad request", { status: 400 });
  try {
    await ensureSchema(env);

    const pcq = upd.pre_checkout_query;
    if (pcq && pcq.id) {
      await handlePreCheckoutQuery(env, pcq);
      return new Response("ok");
    }

    const cq = upd.callback_query;
    if (cq && cq.data === "claim_welcome_bonus") {
      await handleWelcomeBonusClaim(env, cq);
      return new Response("ok");
    }

    const msg = upd.message;
    if (msg && msg.chat && msg.chat.type === "private" && msg.from && !msg.from.is_bot) {
      try { await touchUser(env, msg.from); } catch (e) { logErr("webhook.touchUser", e); }
      if (msg.successful_payment) {
        try {
          await handleSuccessfulPayment(env, msg);
        } catch (e) {
          logErr("webhook.payment", e);
          return new Response("payment error", { status: 500 });   // Telegram повторит доставку; обработка идемпотентна
        }
        return new Response("ok");
      }
      if (typeof msg.text === "string" && /^\/start(?:@\w+)?(?:\s|$)/i.test(msg.text.trim())) {
        await sendStartMessage(env, msg.chat.id, msg.from);
      }
    }

    const mc = upd.my_chat_member;
    if (mc && mc.chat && mc.chat.type === "private" && mc.new_chat_member) {
      const st = mc.new_chat_member.status;
      if (st === "kicked") {
        const u = mc.from || {};
        const fn = [u.first_name, u.last_name].filter(Boolean).join(" ").slice(0, 120) || null;
        const un = u.username ? String(u.username).slice(0, 64) : null;
        const lc = u.language_code ? String(u.language_code).slice(0, 16) : null;
        await env.DB.prepare(`
          INSERT INTO users (telegram_user_id, first_name, username, language_code, blocked, created_at, last_seen)
          VALUES (?, ?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          ON CONFLICT(telegram_user_id) DO UPDATE SET
            blocked = 1,
            first_name = COALESCE(NULLIF(excluded.first_name, ''), users.first_name),
            username = COALESCE(NULLIF(excluded.username, ''), users.username),
            language_code = COALESCE(NULLIF(excluded.language_code, ''), users.language_code)
        `).bind(String(mc.chat.id), fn, un, lc).run();
      } else if (st === "member") {
        await touchUser(env, mc.from);
      }
    }
  } catch (e) {
    logErr("webhook", e);
    if (upd && upd.message && upd.message.successful_payment) return new Response("error", { status: 500 });
  }
  return new Response("ok");
}
