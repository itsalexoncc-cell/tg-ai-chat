import { CAPTION_MAX, PHOTO_MAX, VIDEO_MAX } from "../config/constants.js";
import { response } from "../core/http.js";

const CUSTOM_EMOJI_ERR_RE = /custom.?emoji|DOCUMENT_INVALID|ENTITY_.*CUSTOM|PREMIUM/i;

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

function countDeliveredCustomEmoji(tgRes, field) {
  if (!tgRes || !tgRes.ok || !tgRes.result) return 0;
  const msg = Array.isArray(tgRes.result) ? tgRes.result[0] : tgRes.result;
  if (!msg || typeof msg !== "object") return 0;
  const list = Array.isArray(msg[field]) ? msg[field] : [];
  return list.filter(e => e && e.type === "custom_emoji").length;
}

async function callWithCustomEmojiFallback(env, method, baseBody, entityField, entities, requestedCount) {
  const body = Object.assign({}, baseBody);
  if (entities && entities.length) body[entityField] = entities;
  let r = await tgCall(env, method, body);
  let fallback = false;
  let fallbackReason = "";

  if (!r.ok && requestedCount > 0 && r.error_code === 400 && CUSTOM_EMOJI_ERR_RE.test(r.description || "")) {
    fallback = true;
    fallbackReason = r.description || "custom_emoji rejected";
    const stripped = entities.filter(e => e && e.type !== "custom_emoji");
    const retryBody = Object.assign({}, baseBody);
    if (stripped.length) retryBody[entityField] = stripped;
    r = await tgCall(env, method, retryBody);
  }

  return { r, fallback, fallbackReason };
}

/* Отправка одного уведомления в один чат: текст, одно медиа или альбом.
   Поддерживает как новый формат { text, entities }, так и обратную совместимость со строкой HTML. */
export async function sendToChat(env, chatId, payload, media) {
  const list = Array.isArray(media) ? media : [];

  // Обратная совместимость: если передана обычная HTML-строка
  if (typeof payload === "string") {
    const html = payload;
    if (!list.length) {
      return R(await tgCall(env, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" }));
    }
    const withCaption = !!html && html.length <= CAPTION_MAX;
    const cap = withCaption ? { caption: html, parse_mode: "HTML" } : {};
    let r;
    if (list.length === 1) {
      const m = list[0];
      r = await tgCall(env, m.type === "video" ? "sendVideo" : "sendPhoto",
        Object.assign({ chat_id: chatId, [m.type === "video" ? "video" : "photo"]: m.id }, cap));
    } else {
      r = await tgCall(env, "sendMediaGroup", {
        chat_id: chatId,
        media: list.map((m, i) => Object.assign({ type: m.type, media: m.id }, i === 0 ? cap : {}))
      });
    }
    let out = R(r);
    if (out.ok && html && !withCaption) {
      out = R(await tgCall(env, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" }));
    }
    return out;
  }

  // Структурированный формат: { text, entities } — parse_mode НИКОГДА не передаётся вместе с entities
  const text = String((payload && payload.text) || "");
  const entities = Array.isArray(payload && payload.entities) ? payload.entities : [];
  const requested = entities.filter(e => e && e.type === "custom_emoji").length;

  if (!list.length) {
    const { r, fallback, fallbackReason } = await callWithCustomEmojiFallback(
      env,
      "sendMessage",
      { chat_id: chatId, text },
      "entities",
      entities,
      requested
    );
    const out = R(r);
    out.custom_emoji_requested = requested;
    out.custom_emoji_delivered = out.ok && !fallback ? countDeliveredCustomEmoji(r, "entities") : 0;
    out.custom_emoji_fallback = fallback;
    if (fallbackReason) out.fallback_reason = fallbackReason;
    return out;
  }

  const withCaption = !!text && text.length <= CAPTION_MAX;
  let r;
  let fallback = false;
  let fallbackReason = "";

  if (list.length === 1) {
    const m = list[0];
    const method = m.type === "video" ? "sendVideo" : "sendPhoto";
    const field = m.type === "video" ? "video" : "photo";
    const base = { chat_id: chatId, [field]: m.id };
    if (withCaption) {
      base.caption = text;
      const res = await callWithCustomEmojiFallback(env, method, base, "caption_entities", entities, requested);
      r = res.r;
      fallback = res.fallback;
      fallbackReason = res.fallbackReason;
    } else {
      r = await tgCall(env, method, base);
    }
  } else {
    const buildMediaPayload = ents => list.map((m, i) => {
      const item = { type: m.type, media: m.id };
      if (i === 0 && withCaption) {
        item.caption = text;
        if (ents && ents.length) item.caption_entities = ents;
      }
      return item;
    });
    r = await tgCall(env, "sendMediaGroup", {
      chat_id: chatId,
      media: buildMediaPayload(entities)
    });
    if (!r.ok && withCaption && requested > 0 && r.error_code === 400 && CUSTOM_EMOJI_ERR_RE.test(r.description || "")) {
      fallback = true;
      fallbackReason = r.description || "custom_emoji rejected";
      r = await tgCall(env, "sendMediaGroup", {
        chat_id: chatId,
        media: buildMediaPayload(entities.filter(e => e && e.type !== "custom_emoji"))
      });
    }
  }

  let out = R(r);
  if (withCaption) {
    out.custom_emoji_requested = requested;
    out.custom_emoji_delivered = out.ok && !fallback ? countDeliveredCustomEmoji(r, "caption_entities") : 0;
    out.custom_emoji_fallback = fallback;
    if (fallbackReason) out.fallback_reason = fallbackReason;
  }

  if (out.ok && text && !withCaption) {
    const follow = await callWithCustomEmojiFallback(
      env,
      "sendMessage",
      { chat_id: chatId, text },
      "entities",
      entities,
      requested
    );
    out = R(follow.r);
    out.custom_emoji_requested = requested;
    out.custom_emoji_delivered = out.ok && !follow.fallback ? countDeliveredCustomEmoji(follow.r, "entities") : 0;
    out.custom_emoji_fallback = follow.fallback;
    if (follow.fallbackReason) out.fallback_reason = follow.fallbackReason;
  } else if (!withCaption && !text) {
    out.custom_emoji_requested = 0;
    out.custom_emoji_delivered = 0;
    out.custom_emoji_fallback = false;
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
