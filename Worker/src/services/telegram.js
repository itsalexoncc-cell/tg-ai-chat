import { CAPTION_MAX, PHOTO_MAX, VIDEO_MAX } from "../config/constants.js";
import { response } from "../core/http.js";

export async function tgCall(env, method, body) {
  let res;
  try {
    res = await fetch("https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN + "/" + method,
      body instanceof FormData
        ? { method: "POST", body }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { ok: false, error_code: 0, description: "network error" };
  }
  try {
    return await res.json();
  } catch {
    return { ok: false, error_code: res.status, description: "bad response" };
  }
}

export const R = r => ({
  ok: !!r.ok,
  code: r.error_code || 0,
  desc: r.description || "",
  retry: (r.parameters && r.parameters.retry_after) || 0
});

/* Отправка одного уведомления в один чат: текст, одно медиа или альбом */
export async function sendToChat(env, chatId, html, media) {
  if (!media.length) {
    return R(await tgCall(env, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" }));
  }
  const withCaption = !!html && html.length <= CAPTION_MAX;
  const cap = withCaption ? { caption: html, parse_mode: "HTML" } : {};
  let r;
  if (media.length === 1) {
    const m = media[0];
    r = await tgCall(env, m.type === "video" ? "sendVideo" : "sendPhoto",
      Object.assign({ chat_id: chatId, [m.type === "video" ? "video" : "photo"]: m.id }, cap));
  } else {
    r = await tgCall(env, "sendMediaGroup", {
      chat_id: chatId,
      media: media.map((m, i) => Object.assign({ type: m.type, media: m.id }, i === 0 ? cap : {}))
    });
  }
  let out = R(r);
  if (out.ok && html && !withCaption) {
    out = R(await tgCall(env, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" }));
  }
  return out;
}

export async function uploadMedia(request, env, adminId) {
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file !== "object" || !file.size) return response({ error: "Файл не получен" }, 400);

  const isVideo = /^video\//.test(file.type);
  const isPhoto = /^image\/(jpeg|png)$/.test(file.type);
  if (!isVideo && !isPhoto) return response({ error: "Поддерживаются JPEG, PNG и MP4" }, 400);
  if (file.size > (isVideo ? VIDEO_MAX : PHOTO_MAX)) {
    return response({ error: isVideo ? "Видео больше 45 МБ" : "Фото больше 10 МБ" }, 400);
  }

  // Загружаем файл в чат администратора, чтобы получить file_id, и сразу удаляем сообщение.
  // Дальше рассылка использует только file_id — файл не передаётся повторно.
  const fd = new FormData();
  fd.append("chat_id", adminId);
  fd.append("disable_notification", "true");
  fd.append(isVideo ? "video" : "photo", file, file.name || (isVideo ? "video.mp4" : "photo.jpg"));
  if (isVideo) fd.append("supports_streaming", "true");

  const r = await tgCall(env, isVideo ? "sendVideo" : "sendPhoto", fd);
  if (!r.ok) return response({ error: "Telegram: " + (r.description || "ошибка загрузки") }, 400);

  const msg = r.result;
  const fileId = isVideo ? msg.video.file_id : msg.photo[msg.photo.length - 1].file_id;
  await tgCall(env, "deleteMessage", { chat_id: adminId, message_id: msg.message_id });
  return response({ id: fileId, type: isVideo ? "video" : "photo" });
}
