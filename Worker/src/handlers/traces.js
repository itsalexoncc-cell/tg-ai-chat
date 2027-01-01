import { authUser } from "../core/auth.js";
import { logErr, readJson, response } from "../core/http.js";
import { ensureSchema } from "../db/schema.js";
import {
  flushAdminTrace,
  generateTraceId,
  isAdminTraceLoggingEnabled,
  isVerifiedAdmin,
  normalizeTraceId,
  sanitizeTraceMeta,
  scrubSecrets,
  setAdminTraceLoggingEnabled
} from "../services/adminTrace.js";

/* ==========================================================================
   Админские эндпоинты истории маршрутизации AI-запросов:
   - GET    /admin/traces             — список трасс с поиском по trace_id и фильтрами + списки провайдеров/моделей
   - PUT    /admin/traces/config      — включить / отключить запись логов администратора
   - GET    /admin/traces/:trace_id   — полная цепочка событий конкретного запроса
   - POST   /admin/traces/events      — дозапись клиентских/BYOK событий запроса администратора по trace_id
   - DELETE /admin/traces             — полная очистка истории трасс администратора
   - DELETE /admin/traces/:trace_id   — удаление одной трассы
   Жёсткая проверка `isVerifiedAdmin(env, a)` на сервере: любой не-админ получает 403 Forbidden без записи в БД.
   ========================================================================== */

export async function handleTraces(request, env, url, ctx) {
  try {
    const a = await authUser(request, env);
    if (a.error) return a.error;
    if (!isVerifiedAdmin(env, a)) {
      return response({ error: "Forbidden" }, 403);
    }
    await ensureSchema(env);

    const p = url.pathname;
    const m = request.method;

    /* ---------- PUT /admin/traces/config — включить или отключить запись логов ---------- */
    if (p === "/admin/traces/config" && m === "PUT") {
      const body = await readJson(request);
      if (!body || typeof body !== "object") {
        return response({ error: "Некорректный формат запроса" }, 400);
      }
      const enabled = await setAdminTraceLoggingEnabled(env, body.enabled !== false);
      return response({ ok: true, logging_enabled: enabled });
    }

    /* ---------- POST /admin/traces/events — дозапись реальных клиентских/BYOK этапов запроса самого админа ---------- */
    if (p === "/admin/traces/events" && m === "POST") {
      if (!(await isAdminTraceLoggingEnabled(env))) {
        return response({ ok: true, skipped: true, logging_enabled: false });
      }
      const body = await readJson(request);
      if (!body || typeof body !== "object") {
        return response({ error: "Некорректный формат запроса" }, 400);
      }
      const traceId = normalizeTraceId(body.trace_id) || generateTraceId();
      const rawEvents = Array.isArray(body.events) ? body.events.slice(0, 40) : [];
      const summary = (body.summary && typeof body.summary === "object") ? body.summary : {};

      const cleanEvents = rawEvents
        .filter(ev => ev && typeof ev === "object")
        .map((ev, idx) => ({
          id: typeof ev.id === "string" ? ev.id : "",
          seq: Number.isFinite(Number(ev.seq)) ? Math.round(Number(ev.seq)) : idx,
          stage: scrubSecrets(ev.stage || "client_step", 48),
          operation: scrubSecrets(ev.operation || "", 64),
          source_mode: ev.source_mode === "byok" ? "byok" : "managed",
          provider: scrubSecrets(ev.provider || "", 48).toLowerCase(),
          model: scrubSecrets(ev.model || "", 140),
          status: scrubSecrets(ev.status || "ok", 24).toLowerCase(),
          duration_ms: Number.isFinite(Number(ev.duration_ms)) && Number(ev.duration_ms) >= 0 ? Math.round(Number(ev.duration_ms)) : 0,
          reason: scrubSecrets(ev.reason || "", 260),
          meta: sanitizeTraceMeta(ev.meta),
          created_at: Number.isFinite(Number(ev.created_at)) && Number(ev.created_at) > 0 ? Math.round(Number(ev.created_at)) : Date.now()
        }));

      const writeP = flushAdminTrace(env, {
        verifiedAdmin: true,
        adminUserId: String(a.userId),
        traceId,
        summary,
        events: cleanEvents
      });
      if (ctx && typeof ctx.waitUntil === "function" && body.sync !== true) {
        ctx.waitUntil(writeP);
      } else {
        await writeP;
      }
      return response({ ok: true, trace_id: traceId });
    }

    /* ---------- GET /admin/traces — список трасс с фильтрами ---------- */
    if (p === "/admin/traces" && m === "GET") {
      const q = String(url.searchParams.get("q") || "").trim();
      const sourceMode = String(url.searchParams.get("source_mode") || "").trim().toLowerCase();
      const routingType = String(url.searchParams.get("routing_type") || "").trim().toLowerCase();
      const status = String(url.searchParams.get("status") || "").trim().toLowerCase();
      const provider = String(url.searchParams.get("provider") || "").trim().toLowerCase();
      const model = String(url.searchParams.get("model") || "").trim();
      const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get("limit")) || 80));

      const where = ["admin_user_id = ?"];
      const binds = [String(a.userId)];

      if (q) {
        const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
        where.push("(trace_id LIKE ? ESCAPE '\\' OR query_preview LIKE ? ESCAPE '\\' OR final_model LIKE ? ESCAPE '\\' OR initial_model LIKE ? ESCAPE '\\' OR error_reason LIKE ? ESCAPE '\\')");
        binds.push(like, like, like, like, like);
      }
      if (sourceMode === "managed" || sourceMode === "byok") {
        where.push("source_mode = ?");
        binds.push(sourceMode);
      }
      if (routingType && routingType !== "all") {
        where.push("routing_type = ?");
        binds.push(routingType);
      }
      if (status && status !== "all") {
        if (status === "fallback") {
          where.push("has_fallback = 1");
        } else {
          where.push("status = ?");
          binds.push(status);
        }
      }
      if (provider && provider !== "all") {
        where.push("(final_provider = ? OR initial_provider = ? OR EXISTS (SELECT 1 FROM admin_trace_events e WHERE e.trace_id = admin_traces.trace_id AND e.provider = ?))");
        binds.push(provider, provider, provider);
      }
      if (model && model !== "all") {
        const mLike = `%${model.replace(/[\\%_]/g, "\\$&")}%`;
        where.push("(final_model LIKE ? ESCAPE '\\' OR initial_model LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM admin_trace_events e WHERE e.trace_id = admin_traces.trace_id AND e.model LIKE ? ESCAPE '\\'))");
        binds.push(mLike, mLike, mLike);
      }

      const sql =
        `SELECT trace_id, source_mode, routing_type, classifier_engine, classifier_skip_reason, ` +
        `initial_provider, initial_model, final_provider, final_model, status, total_ms, ` +
        `query_preview, error_reason, has_fallback, event_count, created_at, updated_at, ` +
        `(SELECT e.operation FROM admin_trace_events e WHERE e.trace_id = admin_traces.trace_id AND (e.operation LIKE 'slot:%' OR e.operation LIKE 'byok_slot:%') ORDER BY e.seq ASC, e.created_at ASC LIMIT 1) AS slot_operation, ` +
        `(SELECT e.provider FROM admin_trace_events e WHERE e.trace_id = admin_traces.trace_id AND (e.operation LIKE 'slot:%' OR e.operation LIKE 'byok_slot:%') ORDER BY e.seq ASC, e.created_at ASC LIMIT 1) AS slot_provider, ` +
        `(SELECT e.model FROM admin_trace_events e WHERE e.trace_id = admin_traces.trace_id AND (e.operation LIKE 'slot:%' OR e.operation LIKE 'byok_slot:%') ORDER BY e.seq ASC, e.created_at ASC LIMIT 1) AS slot_model, ` +
        `(SELECT GROUP_CONCAT(DISTINCT e.operation) FROM admin_trace_events e WHERE e.trace_id = admin_traces.trace_id AND e.operation != '' AND e.operation NOT IN ('finalize', '/route/decide', '/search/web', '/byok/search', '/images/generate', 'preflight_guardrails', 'chat_message', 'voice_turn') AND e.operation NOT LIKE 'slot:%' AND e.operation NOT LIKE 'byok_slot:%' AND e.operation NOT LIKE 'tool:%') AS aux_ops ` +
        `FROM admin_traces WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?`;

      const [listRes, provRes, modelRes, countsRes, loggingEnabled] = await Promise.all([
        env.DB.prepare(sql).bind(...binds, limit).all(),
        env.DB.prepare(
          "SELECT DISTINCT final_provider AS p FROM admin_traces WHERE admin_user_id = ? AND final_provider != '' " +
          "UNION SELECT DISTINCT initial_provider AS p FROM admin_traces WHERE admin_user_id = ? AND initial_provider != '' " +
          "UNION SELECT DISTINCT e.provider AS p FROM admin_trace_events e " +
          "INNER JOIN admin_traces t ON t.trace_id = e.trace_id WHERE t.admin_user_id = ? AND e.provider != '' LIMIT 40"
        ).bind(String(a.userId), String(a.userId), String(a.userId)).all(),
        env.DB.prepare(
          "SELECT DISTINCT m FROM (" +
          "SELECT initial_model AS m FROM admin_traces WHERE admin_user_id = ? AND initial_model != '' " +
          "UNION SELECT final_model AS m FROM admin_traces WHERE admin_user_id = ? AND final_model != ''" +
          ") ORDER BY m ASC LIMIT 80"
        ).bind(String(a.userId), String(a.userId)).all(),
        env.DB.prepare(
          "SELECT COUNT(*) AS total, " +
          "SUM(CASE WHEN source_mode = 'managed' THEN 1 ELSE 0 END) AS managed_cnt, " +
          "SUM(CASE WHEN source_mode = 'byok' THEN 1 ELSE 0 END) AS byok_cnt, " +
          "SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS err_cnt, " +
          "SUM(CASE WHEN has_fallback = 1 THEN 1 ELSE 0 END) AS fb_cnt " +
          "FROM admin_traces WHERE admin_user_id = ?"
        ).bind(String(a.userId)).first(),
        isAdminTraceLoggingEnabled(env)
      ]);

      return response({
        ok: true,
        logging_enabled: loggingEnabled,
        items: listRes.results || [],
        facets: {
          providers: (provRes.results || []).map(r => r.p).filter(Boolean).sort(),
          models: (modelRes.results || []).map(r => r.m).filter(Boolean)
        },
        stats: {
          total: Number(countsRes && countsRes.total) || 0,
          managed: Number(countsRes && countsRes.managed_cnt) || 0,
          byok: Number(countsRes && countsRes.byok_cnt) || 0,
          errors: Number(countsRes && countsRes.err_cnt) || 0,
          fallbacks: Number(countsRes && countsRes.fb_cnt) || 0
        }
      });
    }

    /* ---------- DELETE /admin/traces — очистить всю историю трасс админа ---------- */
    if (p === "/admin/traces" && m === "DELETE") {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM admin_trace_events WHERE trace_id IN (SELECT trace_id FROM admin_traces WHERE admin_user_id = ?)").bind(String(a.userId)),
        env.DB.prepare("DELETE FROM admin_traces WHERE admin_user_id = ?").bind(String(a.userId))
      ]);
      return response({ ok: true });
    }

    /* ---------- GET / DELETE /admin/traces/:trace_id ---------- */
    const match = p.match(/^\/admin\/traces\/([a-zA-Z0-9_-]{6,72})$/);
    if (match) {
      const traceId = normalizeTraceId(match[1]);
      if (!traceId) return response({ error: "Некорректный trace_id" }, 400);

      if (m === "GET") {
        const [traceRow, evRes] = await Promise.all([
          env.DB.prepare(
            "SELECT trace_id, admin_user_id, source_mode, routing_type, classifier_engine, classifier_skip_reason, " +
            "initial_provider, initial_model, final_provider, final_model, status, total_ms, " +
            "query_preview, error_reason, has_fallback, event_count, created_at, updated_at, " +
            "(SELECT e.operation FROM admin_trace_events e WHERE e.trace_id = admin_traces.trace_id AND (e.operation LIKE 'slot:%' OR e.operation LIKE 'byok_slot:%') ORDER BY e.seq ASC, e.created_at ASC LIMIT 1) AS slot_operation, " +
            "(SELECT e.provider FROM admin_trace_events e WHERE e.trace_id = admin_traces.trace_id AND (e.operation LIKE 'slot:%' OR e.operation LIKE 'byok_slot:%') ORDER BY e.seq ASC, e.created_at ASC LIMIT 1) AS slot_provider, " +
            "(SELECT e.model FROM admin_trace_events e WHERE e.trace_id = admin_traces.trace_id AND (e.operation LIKE 'slot:%' OR e.operation LIKE 'byok_slot:%') ORDER BY e.seq ASC, e.created_at ASC LIMIT 1) AS slot_model " +
            "FROM admin_traces WHERE trace_id = ? AND admin_user_id = ?"
          ).bind(traceId, String(a.userId)).first(),
          env.DB.prepare(
            "SELECT id, trace_id, seq, stage, operation, source_mode, provider, model, status, duration_ms, reason, meta, created_at " +
            "FROM admin_trace_events WHERE trace_id = ? ORDER BY created_at ASC, seq ASC"
          ).bind(traceId).all()
        ]);
        if (!traceRow) return response({ error: "Трассировка не найдена" }, 404);
        const events = (evRes.results || []).map(ev => {
          let parsedMeta = {};
          try { parsedMeta = ev.meta ? JSON.parse(ev.meta) : {}; } catch {}
          return Object.assign({}, ev, { meta: parsedMeta });
        });
        return response({ ok: true, trace: traceRow, events });
      }

      if (m === "DELETE") {
        await env.DB.batch([
          env.DB.prepare("DELETE FROM admin_trace_events WHERE trace_id = ?").bind(traceId),
          env.DB.prepare("DELETE FROM admin_traces WHERE trace_id = ? AND admin_user_id = ?").bind(traceId, String(a.userId))
        ]);
        return response({ ok: true });
      }
    }

    return response({ error: "Not found" }, 404);
  } catch (e) {
    logErr("admin.traces", e);
    return response({ error: "Server error", code: "server" }, 500);
  }
}
