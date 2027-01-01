import { authUser } from "../core/auth.js";
import { logErr, readJson, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import {
  getEmojiPackState,
  importEmojiPack,
  serveCustomEmojiAsset
} from "../services/customEmojis.js";
import { DEFAULT_CUSTOM_EMOJI_SET } from "../config/constants.js";

export async function handleCustomEmojis(request, env, url, ctx) {
  try {
    const p = url.pathname;
    const m = request.method;

    // Публичный (но строго ограниченный D1 allowlist) прокси файлов эмодзи для <img>/<video>/Lottie без утечки токена
    const assetMatch = p.match(/^\/custom-emojis\/asset\/([^/]+)$/);
    if (assetMatch && m === "GET") {
      await ensureSchema(env);
      return await serveCustomEmojiAsset(request, env, decodeURIComponent(assetMatch[1]), url, ctx);
    }

    // Админ-эндпоинты управления набором
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);
    await ensureSchema(env);

    if (p === "/admin/custom-emojis" && m === "GET") {
      const setName = url.searchParams.get("set") || DEFAULT_CUSTOM_EMOJI_SET;
      const state = await getEmojiPackState(env, setName);
      const res = response(state);
      res.headers.set("Cache-Control", "no-store");
      return res;
    }

    if (p === "/admin/custom-emojis/import" && m === "POST") {
      const body = await readJson(request);
      const setName = (body && body.set_name) || url.searchParams.get("set") || DEFAULT_CUSTOM_EMOJI_SET;
      const result = await importEmojiPack(env, setName);
      if (!result.ok) {
        const res = response({
          ok: false,
          error: result.error,
          reason: result.reason,
          alternative: result.alternative,
          state: result.state
        }, result.status || 400);
        res.headers.set("Cache-Control", "no-store");
        return res;
      }
      const res = response(result);
      res.headers.set("Cache-Control", "no-store");
      return res;
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("customEmojis.handler", e);
    return response({ error: "Server error: " + ((e && e.message) || "unknown"), code: "server" }, 500);
  }
}
