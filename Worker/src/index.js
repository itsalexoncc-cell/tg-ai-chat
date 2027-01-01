/* VEYRA worker v25 (modularized into Worker/src/)
   Обновление: полная облачная синхронизация через D1 (таблицы user_state и user_chats) —
               настройки, списки моделей, свои endpoint-ы, тумблеры веб-поиска и текстовая история чатов.
   Переключатели (Variables в Cloudflare, все необязательные):
     STRICT_HOLD=0            — вернуть старый резерв 2000 кредитов без оценки запроса
     ENFORCE_MODELS=0         — не проверять белый список моделей
     ENFORCE_CODE_TARGET=1    — персональный код может применить только указанный пользователь
     CRON_BATCHES=N           — сколько пачек рассылки обрабатывать за один запуск cron (по умолчанию 1)
     RATE_LIMITER             — необязательный ratelimit-биндинг Cloudflare */
import { ALLOWED_ORIGIN, CORS_METHODS } from "./config/constants.js";
import { logErr, response } from "./core/http.js";
import { ensureSchema } from "./db/schema.js";
import { runBatch } from "./services/broadcasts.js";
import { maybeSyncCatalogDaily } from "./services/catalog.js";
import { handleAdmin } from "./handlers/broadcasts.js";
import { handleCatalog } from "./handlers/catalog.js";
import { handleConfig } from "./handlers/config.js";
import { handleCustomEmojis } from "./handlers/customEmojis.js";
import { handleFeedback } from "./handlers/feedback.js";
import { handleFiles } from "./handlers/files.js";
import { handleFinance } from "./handlers/finance.js";
import { handleKeys } from "./handlers/keys.js";
import { handleMemory } from "./handlers/memory.js";
import { handlePatches } from "./handlers/patches.js";
import { handlePayments } from "./handlers/payments.js";
import { handleRouting } from "./handlers/routing.js";
import { handleSetup } from "./handlers/setup.js";
import { handleSync } from "./handlers/sync.js";
import { handleThemes } from "./handlers/themes.js";
import { handleTraces } from "./handlers/traces.js";
import { handleVoice } from "./handlers/voice.js";
import { handleWebhook } from "./handlers/webhook.js";

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin");

    if (origin && origin !== ALLOWED_ORIGIN) {
      return new Response("Forbidden", { status: 403 });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
          "Access-Control-Allow-Methods": CORS_METHODS,
          "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data, X-Trace-Id",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin"
        }
      });
    }

    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1").first();
        return response({ ok: true, database: true });
      } catch {
        return response({ ok: false, error: "Database unavailable" }, 500);
      }
    }

    if (url.pathname === "/webhook") return handleWebhook(request, env);

    if (url.pathname === "/files/send") return handleFiles(request, env);

    if (url.pathname === "/route/decide" || url.pathname === "/search/web" || url.pathname === "/byok/search" || url.pathname === "/byok/voice/stt" || url.pathname === "/byok/voice/tts" || url.pathname === "/images/generate") {
      return handleRouting(request, env, url, ctx);
    }

    if (url.pathname === "/admin/traces" || url.pathname.startsWith("/admin/traces/")) {
      return handleTraces(request, env, url, ctx);
    }

    if (url.pathname === "/admin/coefficients" || url.pathname === "/admin/catalog" || url.pathname.startsWith("/admin/catalog/")) {
      return handleCatalog(request, env, url, ctx);
    }

    if (url.pathname === "/voice/stt" || url.pathname === "/voice/tts" || url.pathname === "/admin/voice-config") {
      return handleVoice(request, env, url, ctx);
    }

    if (url.pathname === "/config" || url.pathname === "/admin/system-prompt" || url.pathname === "/admin/notify") {
      return handleConfig(request, env, url);
    }

    if (url.pathname === "/admin/themes") {
      return handleThemes(request, env, url);
    }

    if (url.pathname === "/admin/patches" || url.pathname.startsWith("/admin/patches/")) {
      return handlePatches(request, env, url);
    }

    if (url.pathname === "/feedback" || url.pathname === "/admin/feedback" || url.pathname.startsWith("/admin/feedback/")) {
      return handleFeedback(request, env, url);
    }

    if (url.pathname.startsWith("/custom-emojis/asset/") || url.pathname === "/admin/custom-emojis" || url.pathname.startsWith("/admin/custom-emojis/")) {
      return handleCustomEmojis(request, env, url, ctx);
    }

    if (url.pathname === "/admin/media" || url.pathname.startsWith("/admin/broadcasts")) {
      return handleAdmin(request, env, url);
    }

    if (url.pathname.startsWith("/payments/")) {
      return handlePayments(request, env, url);
    }

    if (url.pathname.startsWith("/admin/finance/")) {
      return handleFinance(request, env, url);
    }

    if (url.pathname === "/memory" || url.pathname.startsWith("/memory/")) {
      return handleMemory(request, env, url);
    }

    if (url.pathname === "/sync" || url.pathname.startsWith("/sync/")) {
      return handleSync(request, env, url);
    }

    if (url.pathname === "/credits" || url.pathname === "/admin/users" || url.pathname.startsWith("/setup/") || url.pathname.startsWith("/managed") || url.pathname.startsWith("/admin/setup-codes")) {
      return handleSetup(request, env, url, ctx);
    }

    if (url.pathname !== "/keys") {
      return response({ error: "Not found" }, 404);
    }

    return handleKeys(request, env, url);
  },

  /* Cron Trigger: дорассылка незавершённых рассылок + автообновление каталога моделей и цен раз в сутки */
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        await ensureSchema(env);
        const { results } = await env.DB.prepare("SELECT id FROM broadcasts WHERE status = 'sending'").all();
        const rounds = Math.max(1, Math.min(20, parseInt(env.CRON_BATCHES) || 1));
        for (const r of results) {
          for (let i = 0; i < rounds; i++) {
            const st = await runBatch(env, r.id);
            if (!st || st.status !== "sending" || st.busy || st.retry_after) break;
          }
        }
        await maybeSyncCatalogDaily(env);
      } catch (e) { logErr("cron", e); }
    })());
  }
};
