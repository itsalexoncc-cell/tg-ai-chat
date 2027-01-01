import {
  ALLOWED_ORIGIN,
  CAPTION_MAX,
  CUSTOM_EMOJI_ID_RE,
  CUSTOM_EMOJI_SET_RE,
  DEFAULT_CUSTOM_EMOJI_SET,
  MAX_ENTITIES,
  TEXT_MAX
} from "../config/constants.js";
import { logErr } from "../core/http.js";
import { tgCall } from "./telegram.js";

const DB_BATCH_CHUNK = 50;

export function normalizeSetName(raw) {
  let s = String(raw || "").trim();
  if (!s) return DEFAULT_CUSTOM_EMOJI_SET;
  const linkMatch = s.match(/(?:https?:\/\/)?t\.me\/(?:addemoji|addstickers)\/([a-zA-Z0-9_]{1,64})/i);
  if (linkMatch) s = linkMatch[1];
  s = s.replace(/^@/, "").split(/[?#/]/)[0].trim();
  if (!s) return DEFAULT_CUSTOM_EMOJI_SET;
  if (!CUSTOM_EMOJI_SET_RE.test(s)) return null;
  return s;
}

export function diagnoseTelegramPackError(res, setName) {
  const code = Number((res && res.error_code) || 0);
  const desc = String((res && res.description) || "").trim();

  if (code === -1 || desc === "missing_token") {
    return {
      code: 503,
      error: "Не задан секрет TELEGRAM_BOT_TOKEN в Cloudflare Worker",
      reason: "Worker не может обратиться к Telegram Bot API без токена бота.",
      alternative: "Задайте секрет TELEGRAM_BOT_TOKEN через Cloudflare Dashboard или `wrangler secret put TELEGRAM_BOT_TOKEN`, затем повторите импорт."
    };
  }
  if (code === 401 || /unauthorized/i.test(desc)) {
    return {
      code: 401,
      error: "Telegram отклонил токен бота (401 Unauthorized)",
      reason: "Секрет TELEGRAM_BOT_TOKEN недействителен или был отозван в @BotFather.",
      alternative: "Обновите токен бота в @BotFather и перезапишите секрет TELEGRAM_BOT_TOKEN в Cloudflare Worker."
    };
  }
  if (/STICKERSET_INVALID|stickerset.*invalid|not found/i.test(desc)) {
    return {
      code: 404,
      error: "Набор эмодзи «" + setName + "» не найден или недоступен",
      reason: "Telegram Bot API (getStickerSet) не нашёл публичный набор с именем «" + setName + "» (имя чувствительно к регистру).",
      alternative: "Проверьте точное short name из ссылки https://t.me/addemoji/" + setName + " или создайте/продублируйте набор в @Stickers как Custom Emoji."
    };
  }
  if (code === 429 || /too many requests/i.test(desc)) {
    const retry = (res && res.parameters && res.parameters.retry_after) || 5;
    return {
      code: 429,
      error: "Превышен лимит запросов Telegram (429)",
      reason: "Telegram временно ограничил вызовы getStickerSet. Повторите через " + retry + " с.",
      alternative: "Подождите " + retry + " секунд и нажмите «Повторить»."
    };
  }
  if (code === 0 || /network/i.test(desc)) {
    return {
      code: 502,
      error: "Сетевая ошибка при обращении к api.telegram.org",
      reason: desc || "Не удалось установить соединение с Telegram Bot API.",
      alternative: "Проверьте доступность Telegram API и повторите импорт."
    };
  }
  return {
    code: code || 400,
    error: "Telegram: " + (desc || "не удалось импортировать набор"),
    reason: desc || "Неизвестный ответ метода getStickerSet.",
    alternative: "Проверьте права бота, имя набора «" + setName + "» и повторите попытку. При недоступности API можно загрузить список custom_emoji_id вручную через пересылку сообщения боту."
  };
}

function buildBotHint(botInfo) {
  const usernames = botInfo && Array.isArray(botInfo.active_usernames) ? botInfo.active_usernames : [];
  const hasExtraUsername = usernames.length > 1 || (botInfo && botInfo.username && usernames.some(u => u.toLowerCase() !== String(botInfo.username).toLowerCase()));
  if (hasExtraUsername) {
    return "У бота обнаружены дополнительные имена (вероятно Fragment). Custom Emoji разрешены для личных чатов, групп, супергрупп и каналов.";
  }
  return "Bot API 9.4: в личных чатах, группах и супергруппах Custom Emoji работают, если у владельца бота есть Telegram Premium. Для каналов требуется дополнительное имя бота на Fragment. При отказе API сообщение отправится с обычными Unicode-эмодзи.";
}

function mapSetRow(row) {
  if (!row) return null;
  return {
    name: row.name,
    title: row.title || row.name,
    sticker_type: row.sticker_type || "custom_emoji",
    emoji_count: Number(row.emoji_count) || 0,
    animated_count: Number(row.animated_count) || 0,
    video_count: Number(row.video_count) || 0,
    static_count: Number(row.static_count) || 0,
    status: row.status || "idle",
    last_error: row.last_error || "",
    last_error_code: Number(row.last_error_code) || 0,
    bot_can_use_hint: row.bot_can_use_hint || "",
    synced_at: Number(row.synced_at) || 0,
    updated_at: Number(row.updated_at) || 0
  };
}

function mapEmojiRow(row) {
  return {
    custom_emoji_id: row.custom_emoji_id,
    set_name: row.set_name,
    position: Number(row.position) || 0,
    file_id: row.file_id,
    file_unique_id: row.file_unique_id || "",
    thumbnail_file_id: row.thumbnail_file_id || "",
    emoji: row.emoji || "⭐",
    width: Number(row.width) || 100,
    height: Number(row.height) || 100,
    is_animated: !!row.is_animated,
    is_video: !!row.is_video,
    needs_repainting: !!row.needs_repainting,
    keywords: row.keywords || "",
    updated_at: Number(row.updated_at) || 0
  };
}

export async function getEmojiPackState(env, rawSetName) {
  const setName = normalizeSetName(rawSetName) || DEFAULT_CUSTOM_EMOJI_SET;
  const [setRow, emojisRes] = await Promise.all([
    env.DB.prepare("SELECT * FROM custom_emoji_sets WHERE name = ?").bind(setName).first(),
    env.DB.prepare("SELECT * FROM custom_emojis WHERE set_name = ? ORDER BY position ASC").bind(setName).all()
  ]);
  const items = (emojisRes && Array.isArray(emojisRes.results) ? emojisRes.results : []).map(mapEmojiRow);
  const set = setRow ? mapSetRow(setRow) : {
    name: setName,
    title: setName,
    sticker_type: "custom_emoji",
    emoji_count: items.length,
    animated_count: items.filter(x => x.is_animated).length,
    video_count: items.filter(x => x.is_video).length,
    static_count: items.filter(x => !x.is_animated && !x.is_video).length,
    status: "idle",
    last_error: "",
    last_error_code: 0,
    bot_can_use_hint: "",
    synced_at: 0,
    updated_at: 0
  };
  return {
    set,
    items,
    default_set: DEFAULT_CUSTOM_EMOJI_SET,
    limits: {
      max_entities: MAX_ENTITIES,
      caption_max: CAPTION_MAX,
      text_max: TEXT_MAX
    }
  };
}

async function saveSetError(env, setName, errCode, errMsg, now) {
  try {
    await env.DB.prepare(
      "INSERT INTO custom_emoji_sets (name, title, status, last_error, last_error_code, updated_at) " +
      "VALUES (?, ?, 'error', ?, ?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET status = 'error', last_error = excluded.last_error, last_error_code = excluded.last_error_code, updated_at = excluded.updated_at"
    ).bind(setName, setName, String(errMsg || "").slice(0, 500), Number(errCode) || 0, now).run();
  } catch (e) {
    logErr("customEmojis.saveSetError", e);
  }
}

export async function importEmojiPack(env, rawSetName) {
  const setName = normalizeSetName(rawSetName);
  if (!setName) {
    return {
      ok: false,
      status: 400,
      error: "Некорректное имя набора эмодзи",
      reason: "Допускаются только латинские буквы, цифры и знак подчёркивания (до 64 символов) или ссылка https://t.me/addemoji/<имя>.",
      alternative: "Укажите short name, например: " + DEFAULT_CUSTOM_EMOJI_SET,
      state: await getEmojiPackState(env, DEFAULT_CUSTOM_EMOJI_SET)
    };
  }

  const now = Date.now();
  if (!env || !env.TELEGRAM_BOT_TOKEN) {
    const diag = diagnoseTelegramPackError({ error_code: -1, description: "missing_token" }, setName);
    await saveSetError(env, setName, diag.code, diag.error, now);
    return Object.assign({ ok: false, status: 503 }, diag, { state: await getEmojiPackState(env, setName) });
  }

  const res = await tgCall(env, "getStickerSet", { name: setName });
  if (!res || !res.ok || !res.result) {
    const diag = diagnoseTelegramPackError(res, setName);
    await saveSetError(env, setName, diag.code, diag.error + (diag.reason ? " — " + diag.reason : ""), now);
    return Object.assign({ ok: false, status: diag.code === 429 ? 429 : (diag.code === 404 ? 404 : (diag.code === 401 ? 502 : 400)) }, diag, {
      state: await getEmojiPackState(env, setName)
    });
  }

  const pack = res.result;
  if (pack.sticker_type && pack.sticker_type !== "custom_emoji") {
    const msg = "Набор «" + setName + "» имеет тип «" + pack.sticker_type + "», а не «custom_emoji»";
    const diag = {
      code: 400,
      error: msg,
      reason: "Для вставки в текст сообщений и массовой рассылки Telegram принимает только наборы типа custom_emoji (ссылки вида t.me/addemoji/...).",
      alternative: "Используйте набор из раздела Custom Emoji (например, https://t.me/addemoji/" + DEFAULT_CUSTOM_EMOJI_SET + ") или пересоздайте набор с типом custom_emoji в @Stickers."
    };
    await saveSetError(env, setName, diag.code, msg, now);
    return Object.assign({ ok: false, status: 400 }, diag, { state: await getEmojiPackState(env, setName) });
  }

  const rawStickers = Array.isArray(pack.stickers) ? pack.stickers : [];
  const items = [];
  let animatedCount = 0;
  let videoCount = 0;
  let staticCount = 0;

  for (let i = 0; i < rawStickers.length; i++) {
    const st = rawStickers[i];
    if (!st || !st.custom_emoji_id || !st.file_id) continue;
    const ceId = String(st.custom_emoji_id).trim();
    if (!CUSTOM_EMOJI_ID_RE.test(ceId)) continue;
    const isAnimated = st.is_animated ? 1 : 0;
    const isVideo = st.is_video ? 1 : 0;
    if (isAnimated) animatedCount++;
    else if (isVideo) videoCount++;
    else staticCount++;

    const thumbId = (st.thumbnail && st.thumbnail.file_id)
      ? String(st.thumbnail.file_id)
      : (st.thumb && st.thumb.file_id ? String(st.thumb.file_id) : "");
    const kw = Array.isArray(st.keywords) ? st.keywords.join(" ").slice(0, 200) : "";

    items.push({
      custom_emoji_id: ceId,
      set_name: setName,
      position: items.length,
      file_id: String(st.file_id),
      file_unique_id: String(st.file_unique_id || ""),
      thumbnail_file_id: thumbId,
      emoji: String(st.emoji || "").trim() || "⭐",
      width: Number(st.width) || 100,
      height: Number(st.height) || 100,
      is_animated: isAnimated,
      is_video: isVideo,
      needs_repainting: st.needs_repainting ? 1 : 0,
      keywords: kw,
      updated_at: now
    });
  }

  if (!items.length) {
    const msg = "В наборе «" + setName + "» не найдено ни одного custom_emoji_id";
    const diag = {
      code: 400,
      error: msg,
      reason: "getStickerSet вернул пустой список стикеров или стикеры без поля custom_emoji_id.",
      alternative: "Убедитесь, что набор опубликован как Custom Emoji в @Stickers и содержит хотя бы один эмодзи."
    };
    await saveSetError(env, setName, diag.code, msg, now);
    return Object.assign({ ok: false, status: 400 }, diag, { state: await getEmojiPackState(env, setName) });
  }

  // Best-effort проверка бота через getMe (active_usernames для Fragment)
  let botInfo = null;
  try {
    const me = await tgCall(env, "getMe", {});
    if (me && me.ok && me.result) {
      botInfo = {
        username: me.result.username || "",
        active_usernames: Array.isArray(me.result.active_usernames) ? me.result.active_usernames : []
      };
    }
  } catch {}
  const botHint = buildBotHint(botInfo);

  const title = String(pack.title || setName).trim().slice(0, 120);
  const prevRes = await env.DB.prepare("SELECT custom_emoji_id FROM custom_emojis WHERE set_name = ?").bind(setName).all();
  const prevIds = new Set((prevRes && Array.isArray(prevRes.results) ? prevRes.results : []).map(r => String(r.custom_emoji_id)));
  const newIdsSet = new Set(items.map(it => it.custom_emoji_id));
  const addedIds = items.filter(it => !prevIds.has(it.custom_emoji_id)).map(it => it.custom_emoji_id);
  let removedCount = 0;
  for (const oldId of prevIds) {
    if (!newIdsSet.has(oldId)) removedCount++;
  }
  const rawCount = rawStickers.length;
  const skippedCount = Math.max(0, rawCount - items.length);

  const stmts = [
    env.DB.prepare("DELETE FROM custom_emojis WHERE set_name = ?").bind(setName),
    env.DB.prepare(
      "INSERT INTO custom_emoji_sets (name, title, sticker_type, emoji_count, animated_count, video_count, static_count, status, last_error, last_error_code, bot_can_use_hint, synced_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', '', 0, ?, ?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET title = excluded.title, sticker_type = excluded.sticker_type, emoji_count = excluded.emoji_count, animated_count = excluded.animated_count, video_count = excluded.video_count, static_count = excluded.static_count, status = 'ok', last_error = '', last_error_code = 0, bot_can_use_hint = excluded.bot_can_use_hint, synced_at = excluded.synced_at, updated_at = excluded.updated_at"
    ).bind(setName, title, "custom_emoji", items.length, animatedCount, videoCount, staticCount, botHint, now, now)
  ];

  for (const it of items) {
    stmts.push(
      env.DB.prepare(
        "INSERT OR REPLACE INTO custom_emojis (custom_emoji_id, set_name, position, file_id, file_unique_id, thumbnail_file_id, emoji, width, height, is_animated, is_video, needs_repainting, keywords, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(
        it.custom_emoji_id, it.set_name, it.position, it.file_id, it.file_unique_id,
        it.thumbnail_file_id, it.emoji, it.width, it.height, it.is_animated,
        it.is_video, it.needs_repainting, it.keywords, it.updated_at
      )
    );
  }

  for (let i = 0; i < stmts.length; i += DB_BATCH_CHUNK) {
    await env.DB.batch(stmts.slice(i, i + DB_BATCH_CHUNK));
  }

  const state = await getEmojiPackState(env, setName);
  return {
    ok: true,
    imported: items.length,
    prev_count: prevIds.size,
    added_count: addedIds.length,
    removed_count: removedCount,
    added_ids: addedIds,
    raw_count: rawCount,
    skipped_count: skippedCount,
    set: state.set,
    items: state.items,
    limits: state.limits,
    bot_info: botInfo
  };
}

function guessContentType(filePath, isVideo, isAnimated, decompressed) {
  if (decompressed) return "application/json; charset=utf-8";
  const fp = String(filePath || "").toLowerCase();
  if (fp.endsWith(".webp")) return "image/webp";
  if (fp.endsWith(".webm")) return "video/webm";
  if (fp.endsWith(".png")) return "image/png";
  if (fp.endsWith(".jpg") || fp.endsWith(".jpeg")) return "image/jpeg";
  if (fp.endsWith(".tgs")) return "application/gzip";
  if (isVideo) return "video/webm";
  if (isAnimated) return "application/gzip";
  return "application/octet-stream";
}

function assetHeaders(contentType) {
  return {
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=86400, s-maxage=86400",
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Vary": "Origin"
  };
}

async function gunzipToArrayBuffer(buf) {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).arrayBuffer();
}

export async function serveCustomEmojiAsset(request, env, customEmojiId, url, ctx) {
  const id = String(customEmojiId || "").trim();
  if (!CUSTOM_EMOJI_ID_RE.test(id)) {
    return new Response(JSON.stringify({ error: "Invalid custom_emoji_id" }), {
      status: 400,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": ALLOWED_ORIGIN, "Vary": "Origin" }
    });
  }

  let cache = null;
  let cacheKey = null;
  try {
    if (typeof caches !== "undefined" && caches.default) {
      cache = caches.default;
      cacheKey = new Request(url.toString(), { method: "GET" });
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    }
  } catch {}

  const row = await env.DB.prepare(
    "SELECT file_id, thumbnail_file_id, is_animated, is_video FROM custom_emojis WHERE custom_emoji_id = ?"
  ).bind(id).first();
  if (!row) {
    return new Response(JSON.stringify({ error: "Custom emoji not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": ALLOWED_ORIGIN, "Vary": "Origin" }
    });
  }

  const wantThumb = url.searchParams.get("thumb") === "1";
  const wantLottie = url.searchParams.get("format") === "lottie";
  const isAnim = !!row.is_animated;
  const isVid = !!row.is_video;

  let fileId = "";
  if (wantThumb) {
    fileId = row.thumbnail_file_id || ((!isAnim && !isVid) ? row.file_id : "");
    if (!fileId) {
      return new Response("Thumbnail not available", {
        status: 404,
        headers: { "Access-Control-Allow-Origin": ALLOWED_ORIGIN, "Cross-Origin-Resource-Policy": "cross-origin", "Vary": "Origin" }
      });
    }
  } else {
    fileId = row.file_id;
  }

  if (!env || !env.TELEGRAM_BOT_TOKEN) {
    return new Response("Bot token not configured", { status: 503 });
  }

  const gf = await tgCall(env, "getFile", { file_id: fileId });
  if (!gf || !gf.ok || !gf.result || !gf.result.file_path) {
    return new Response("File unavailable from Telegram", {
      status: 502,
      headers: { "Access-Control-Allow-Origin": ALLOWED_ORIGIN, "Cross-Origin-Resource-Policy": "cross-origin", "Vary": "Origin" }
    });
  }

  const filePath = String(gf.result.file_path);
  let upstream;
  try {
    upstream = await fetch("https://api.telegram.org/file/bot" + env.TELEGRAM_BOT_TOKEN + "/" + filePath);
  } catch {
    return new Response("Network error", { status: 502 });
  }
  if (!upstream || !upstream.ok) {
    return new Response("Upstream file error", { status: 502 });
  }

  let bodyBuf = await upstream.arrayBuffer();
  const isTgs = filePath.toLowerCase().endsWith(".tgs") || (isAnim && !wantThumb);
  let decompressed = false;
  if (isTgs && (wantLottie || !wantThumb)) {
    try {
      bodyBuf = await gunzipToArrayBuffer(bodyBuf);
      decompressed = true;
    } catch (e) {
      logErr("customEmojis.gunzip", e);
    }
  }

  const contentType = guessContentType(filePath, isVid && !wantThumb, isAnim && !wantThumb, decompressed);
  const res = new Response(bodyBuf, {
    status: 200,
    headers: assetHeaders(contentType)
  });

  if (cache && cacheKey) {
    const cloned = res.clone();
    try {
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(cache.put(cacheKey, cloned));
      else await cache.put(cacheKey, cloned);
    } catch {}
  }

  return res;
}
