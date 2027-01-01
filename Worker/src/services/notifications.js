import { ADMIN_NOTIFY_KEY, DEF_CODE_REQ_TEXT, getAppUrl } from "../config/constants.js";
import { escHtml } from "../core/html.js";
import { tgCall } from "./telegram.js";

export async function getAdminNotify(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT value FROM app_config WHERE key = ?"
    ).bind(ADMIN_NOTIFY_KEY).first();
    if (!row || !row.value) return { req: true, rev: true };
    const j = JSON.parse(row.value);
    return { req: j.req !== false, rev: j.rev !== false };
  } catch {
    return { req: true, rev: true };
  }
}

export async function notifyAdminFeedback(env, { type, text, anonymous, userId, fullName, username }) {
  const adminId = env.ADMIN_ID ? String(env.ADMIN_ID).trim() : "";
  if (!adminId) return;
  const cfg = await getAdminNotify(env);
  const isReq = type === "code";
  if (isReq && !cfg.req) return;
  if (!isReq && !cfg.rev) return;

  const head = isReq
    ? "🔑 <b>Новая заявка на доступ</b>"
    : type === "bug"
      ? "🐞 <b>Сообщение об ошибке</b>"
      : type === "idea"
        ? "💡 <b>Новое предложение</b>"
        : "💬 <b>Новый отзыв</b>";

  let who = "Анонимно";
  if (!anonymous) {
    const parts = [];
    if (fullName) parts.push(escHtml(fullName));
    if (username) parts.push("@" + escHtml(String(username).replace(/^@/, "")));
    if (userId) parts.push("ID <code>" + escHtml(userId) + "</code>");
    who = parts.length ? parts.join(" · ") : "Пользователь";
  }

  const lines = [head, "👤 " + who];
  const cleanText = String(text || "").trim();
  if (cleanText && (!isReq || cleanText !== DEF_CODE_REQ_TEXT)) {
    const cut = cleanText.length > 1200 ? cleanText.slice(0, 1200) + "…" : cleanText;
    lines.push("", escHtml(cut));
  }

  const webAppUrl = getAppUrl(env) + "?startapp=" + (isReq ? "admin_req" : "admin_rev");
  const btnText = isReq ? "Открыть заявки" : "Открыть отзывы";

  await tgCall(env, "sendMessage", {
    chat_id: adminId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: btnText, web_app: { url: webAppUrl } }]]
    }
  });
}
