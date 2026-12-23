import { WELCOME_BONUS_TEXT, getAppUrl } from "../config/constants.js";
import { logErr, readJson, safeEq } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import { touchUser } from "../db/users.js";
import { notifyAdminFeedback } from "../services/notifications.js";
import { tgCall } from "../services/telegram.js";
import { grantWelcomeBonus } from "../services/credits.js";
import { handlePreCheckoutQuery, handleSuccessfulPayment } from "./payments.js";

/* Webhook бота: /start (приветственный бонус 50 000 VEYRA Credits + кнопка «Получить»),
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
    if (bal) lines.push("", "Ваш баланс: <b>" + Number(bal.balance || 0).toLocaleString("ru-RU") + " VEYRA Credits</b>");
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
      text: "🎁 <b>Приветственный бонус уже активирован.</b>\n\nТекущий бонусный доступ BASIC действует до исчерпания начисленных кредитов.",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "Открыть VEYRA AI", web_app: { url: appUrl } }]] }
    });
    return;
  }

  await tgCall(env, "sendMessage", {
    chat_id: chatId,
    text: "✨ <b>Добро пожаловать в VEYRA AI!</b>\n\nПолучите приветственный бонус — <b>50 000 VEYRA Credits</b> и тариф <b>BASIC</b>.\n\nНажмите <b>«Получить»</b> ниже.",
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: "🎁 Получить", callback_data: "claim_welcome_bonus" }],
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

  const bal = await env.DB.prepare("SELECT total_granted FROM user_balances WHERE telegram_user_id = ?").bind(uid).first();
  if (bal && (await env.DB.prepare("SELECT 1 AS x FROM credit_transactions WHERE id = ?").bind("welcome:" + uid).first())) {
    await tgCall(env, "answerCallbackQuery", {
      callback_query_id: cq.id,
      text: "Приветственный бонус уже активирован на вашем аккаунте.",
      show_alert: true
    });
    return;
  }

  await grantWelcomeBonus(env, uid, 50000);

  await tgCall(env, "answerCallbackQuery", {
    callback_query_id: cq.id,
    text: "Начислено 50 000 VEYRA Credits с тарифом BASIC."
  });

  if (cq.message && cq.message.chat && cq.message.message_id) {
    await tgCall(env, "editMessageText", {
      chat_id: cq.message.chat.id,
      message_id: cq.message.message_id,
      text: "✅ <b>Начислено 50 000 VEYRA Credits.</b>\n\nАктивирован тариф <b>BASIC</b>. Кредиты списываются только за платные операции.",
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
      if (typeof msg.text === "string" && /^\/start(\s|$)/i.test(msg.text.trim())) {
        await sendStartMessage(env, msg.chat.id, msg.from);
      }
    }

    const mc = upd.my_chat_member;
    if (mc && mc.chat && mc.chat.type === "private" && mc.new_chat_member) {
      const st = mc.new_chat_member.status;
      if (st === "kicked") {
        await env.DB.prepare("UPDATE users SET blocked = 1 WHERE telegram_user_id = ?").bind(String(mc.chat.id)).run();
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
