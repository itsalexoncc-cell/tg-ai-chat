import { FILE_SEND_MAX } from "../config/constants.js";
import { authUser } from "../core/auth.js";
import { logErr, response } from "../core/http.js";
import { rateLimited } from "../core/rateLimit.js";
import { tgCall } from "../services/telegram.js";

export function cleanFileName(name) {
  const n = String(name || "file").replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/^\.+/, "").slice(0, 120);
  return n || "file";
}

async function sendFile(request, env, userId) {
  const len = parseInt(request.headers.get("Content-Length") || "0");
  if (len > FILE_SEND_MAX + 1024 * 1024) {
    return response({ error: "Файл слишком большой для отправки (максимум " + Math.round(FILE_SEND_MAX / 1048576) + " МБ)", code: "too_large" }, 413);
  }
  let form;
  try { form = await request.formData(); } catch { return response({ error: "Не удалось прочитать файл", code: "bad_request" }, 400); }
  const file = form.get("file");
  if (!file || typeof file !== "object" || typeof file.size !== "number" || !file.size) {
    return response({ error: "Файл не получен", code: "bad_request" }, 400);
  }
  if (file.size > FILE_SEND_MAX) {
    return response({ error: "Файл слишком большой для отправки (максимум " + Math.round(FILE_SEND_MAX / 1048576) + " МБ)", code: "too_large" }, 413);
  }

  const fd = new FormData();
  fd.append("chat_id", userId);
  fd.append("disable_content_type_detection", "true");
  fd.append("document", file, cleanFileName(file.name));
  const r = await tgCall(env, "sendDocument", fd);
  if (r.ok) return response({ ok: true });

  const code = r.error_code || 0, desc = String(r.description || "");
  if (code === 403 || (code === 400 && /chat not found|user is deactivated|PEER_ID_INVALID/i.test(desc))) {
    return response({ error: "Telegram не разрешил боту написать вам. Откройте чат с ботом и нажмите «Запустить».", code: "bot_blocked" }, 403);
  }
  if (code === 429) return response({ error: "Слишком много отправок. Подождите минуту.", code: "rate" }, 429);
  if (code === 413 || /too large|too big/i.test(desc)) return response({ error: "Telegram не принял такой большой файл", code: "too_large" }, 413);
  return response({ error: "Не удалось отправить файл через Telegram", code: "server" }, 502);
}

export async function handleFiles(request, env) {
  try {
    if (request.method !== "POST") return response({ error: "Method not allowed" }, 405);
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (await rateLimited(env, "files:" + a.userId)) return response({ error: "Слишком много отправок. Подождите минуту.", code: "rate" }, 429);
    return await sendFile(request, env, a.userId);
  } catch (e) {
    logErr("http", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
