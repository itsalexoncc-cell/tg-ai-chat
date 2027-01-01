import { getSecretStatusMap } from "../config/secrets.js";
import { authUser } from "../core/auth.js";
import { logErr, readJson, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import {
  SLOT_DEFS,
  deleteCatalogModel,
  evaluateSlotWarnings,
  getCatalogSyncMeta,
  getCoefficientsConfig,
  listCatalogModels,
  maybeSyncCatalogDaily,
  saveCoefficientsConfig,
  syncModelCatalog,
  updateCatalogModel,
  upsertManualModel
} from "../services/catalog.js";
import { invalidateVoiceCache } from "./voice.js";

function extractModelId(url, body) {
  const qId = url.searchParams.get("id");
  if (qId && qId.trim()) return qId.trim();
  if (body && typeof body.id === "string" && body.id.trim()) return body.id.trim();
  const prefix = "/admin/catalog/models/";
  if (url.pathname.startsWith(prefix)) {
    const rest = url.pathname.slice(prefix.length);
    try { return decodeURIComponent(rest).trim(); } catch { return rest.trim(); }
  }
  return "";
}

export async function handleCatalog(request, env, url, ctx) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (!a.isAdmin) return response({ error: "Forbidden" }, 403);
    await ensureSchema(env);

    const p = url.pathname;
    const m = request.method;

    // Единый эндпоинт раздела «Коэффициенты»
    if (p === "/admin/coefficients") {
      if (m === "GET") {
        const [cfg, models, sync] = await Promise.all([
          getCoefficientsConfig(env, true),
          listCatalogModels(env),
          getCatalogSyncMeta(env)
        ]);
        // Если автообновление ещё не выполнялось более суток — мягко запускаем фоново;
        // также обновляем старый каталог без input_modalities, image_endpoint, с устаревшей ценой per_image < $0.001 или оставшимися не-ручными deprecated (не чаще раза в 10 минут)
        const syncAge = Date.now() - Number((sync && sync.last_sync_at) || 0);
        const missingInMod = Array.isArray(models) && models.some(x =>
          x && (
            (x.status === "deprecated" && x.source !== "manual") ||
            (x.provider === "openrouter" && x.source === "api" && (
              !x.meta || !Array.isArray(x.meta.input_modalities) || !x.meta.input_modalities.length ||
              (x.type === "image" && (
                !x.meta.image_endpoint ||
                x.meta.est_per_image != null ||
                (x.price_unit === "per_image" && Number(x.price_input) > 0 && Number(x.price_input) < 0.001)
              ))
            ))
          )
        );
        if ((syncAge > 24 * 60 * 60 * 1000 || (missingInMod && syncAge > 10 * 60 * 1000)) && ctx && ctx.waitUntil) {
          ctx.waitUntil(syncModelCatalog(env));
        }
        const warnings = evaluateSlotWarnings(cfg, models);
        return response({
          config: cfg,
          keys: getSecretStatusMap(env),
          slots_meta: SLOT_DEFS,
          models,
          warnings,
          sync
        });
      }
      if (m === "PUT") {
        const body = await readJson(request);
        if (!body) return response({ error: "Некорректный формат запроса" }, 400);
        const cfg = await saveCoefficientsConfig(env, body);
        invalidateVoiceCache();
        const models = await listCatalogModels(env);
        const warnings = evaluateSlotWarnings(cfg, models);
        return response({
          ok: true,
          config: cfg,
          keys: getSecretStatusMap(env),
          warnings
        });
      }
      return response({ error: "Method not allowed" }, 405);
    }

    // Ручное обновление каталога моделей и цен с API провайдеров
    if (p === "/admin/catalog/sync" && m === "POST") {
      const sync = await syncModelCatalog(env);
      const [cfg, models] = await Promise.all([
        getCoefficientsConfig(env, true),
        listCatalogModels(env)
      ]);
      const warnings = evaluateSlotWarnings(cfg, models);
      return response({
        ok: true,
        sync,
        models,
        warnings,
        keys: getSecretStatusMap(env)
      });
    }

    // Список / добавление / редактирование / удаление моделей каталога
    if (p === "/admin/catalog/models" || p.startsWith("/admin/catalog/models/")) {
      if (m === "GET") {
        const type = url.searchParams.get("type") || "";
        const provider = url.searchParams.get("provider") || "";
        const onlyActive = url.searchParams.get("active") === "1";
        const models = await listCatalogModels(env, { type, provider, onlyActive });
        return response({ items: models });
      }
      if (m === "POST") {
        const body = await readJson(request);
        if (!body) return response({ error: "Некорректный формат запроса" }, 400);
        try {
          const item = await upsertManualModel(env, body);
          const [cfg, models] = await Promise.all([
            getCoefficientsConfig(env),
            listCatalogModels(env)
          ]);
          return response({ ok: true, item, models, warnings: evaluateSlotWarnings(cfg, models) });
        } catch (err) {
          return response({ error: err.message || "Некорректные данные модели" }, err.status || 400);
        }
      }
      if (m === "PUT") {
        const body = await readJson(request);
        if (!body) return response({ error: "Некорректный формат запроса" }, 400);
        const id = extractModelId(url, body);
        if (!id) return response({ error: "Не указан ID модели" }, 400);
        try {
          const item = await updateCatalogModel(env, id, body);
          const [cfg, models] = await Promise.all([
            getCoefficientsConfig(env),
            listCatalogModels(env)
          ]);
          return response({ ok: true, item, models, warnings: evaluateSlotWarnings(cfg, models) });
        } catch (err) {
          return response({ error: err.message || "Не удалось обновить модель" }, err.status || 400);
        }
      }
      if (m === "DELETE") {
        const id = extractModelId(url, null);
        if (!id) return response({ error: "Не указан ID модели" }, 400);
        try {
          await deleteCatalogModel(env, id);
          const [cfg, models] = await Promise.all([
            getCoefficientsConfig(env),
            listCatalogModels(env)
          ]);
          return response({ ok: true, id, models, warnings: evaluateSlotWarnings(cfg, models) });
        } catch (err) {
          return response({ error: err.message || "Не удалось удалить модель" }, err.status || 400);
        }
      }
      return response({ error: "Method not allowed" }, 405);
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("catalog", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
