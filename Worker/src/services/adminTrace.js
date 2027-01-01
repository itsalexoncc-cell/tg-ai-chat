import { logErr } from "../core/http.js";

/* ==========================================================================
   Трассировка полного маршрута AI-запросов (СТРОГО ТОЛЬКО ДЛЯ АДМИНИСТРАТОРА)
   - Проверка роли выполняется на сервере (env.ADMIN_ID === String(userId)).
   - Запросы обычных пользователей физически не создают ни объектов трасс, ни записей в D1.
   - Секреты, API-ключи, токены и заголовки авторизации вырезаются санитайзером перед записью.
   ========================================================================== */

const TRACE_ID_RE = /^tr_[a-z0-9_-]{6,64}$/i;
const MAX_STORED_TRACES = 500;
const ALLOWED_SOURCE_MODES = new Set(["managed", "byok"]);
const ALLOWED_ROUTING_TYPES = new Set([
  "system_auto",
  "byok_auto",
  "manual",
  "explicit_tool",
  "voice"
]);
const ALLOWED_STATUSES = new Set([
  "in_progress",
  "ok",
  "error",
  "fallback",
  "retry",
  "skipped",
  "cancelled"
]);

const SECRET_KEY_RE = /(?:api[_-]?key|secret|token|authorization|password|init[_-]?data|encrypted_key|\biv\b|cookie)/i;
const SECRET_VALUE_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-(?:or-v1-|proj-|ant-)?[A-Za-z0-9_-]{12,}/gi,
  /\bgsk_[A-Za-z0-9_-]{12,}/gi,
  /\bAIza[0-9A-Za-z_-]{16,}/g,
  /\btvly-[A-Za-z0-9_-]{10,}/gi,
  /\bBSA[A-Za-z0-9_-]{12,}/g,
  /([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"']+/gi
];

export function isVerifiedAdmin(env, authCtx) {
  if (!env || !authCtx || authCtx.isAdmin !== true) return false;
  const adminId = String(env.ADMIN_ID || "").trim();
  const uid = String(authCtx.userId || "").trim();
  return Boolean(adminId && uid && adminId === uid);
}

export function generateTraceId() {
  const ts = Date.now().toString(36);
  let rnd = "";
  try {
    const buf = new Uint8Array(6);
    crypto.getRandomValues(buf);
    rnd = Array.from(buf, b => b.toString(16).padStart(2, "0")).join("");
  } catch {
    rnd = Math.random().toString(36).slice(2, 12);
  }
  return `tr_${ts}_${rnd}`;
}

export function normalizeTraceId(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  return TRACE_ID_RE.test(s) ? s : "";
}

export function extractRequestTraceId(request, url, body) {
  if (request && request.headers) {
    const h = normalizeTraceId(request.headers.get("X-Trace-Id"));
    if (h) return h;
  }
  if (url && url.searchParams) {
    const q = normalizeTraceId(url.searchParams.get("trace_id"));
    if (q) return q;
  }
  if (body && typeof body === "object") {
    const b = normalizeTraceId(body.trace_id);
    if (b) return b;
  }
  return "";
}

export function scrubSecrets(text, maxLen = 320) {
  let s = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  if (!s) return "";
  for (const re of SECRET_VALUE_PATTERNS) {
    s = s.replace(re, (_m, p1) => (p1 ? `${p1}[REDACTED]` : "[REDACTED]"));
  }
  if (s.length > maxLen) s = s.slice(0, Math.max(16, maxLen - 1)).trimEnd() + "…";
  return s;
}

export function sanitizeTraceMeta(rawMeta) {
  if (!rawMeta || typeof rawMeta !== "object" || Array.isArray(rawMeta)) return {};
  const out = {};
  const entries = Object.entries(rawMeta).slice(0, 20);
  for (const [k, v] of entries) {
    const key = String(k || "").trim().slice(0, 48);
    if (!key || SECRET_KEY_RE.test(key)) continue;
    if (v === null || v === undefined) continue;
    if (typeof v === "boolean") {
      out[key] = v;
    } else if (typeof v === "number") {
      if (Number.isFinite(v)) out[key] = Math.round(v * 10000) / 10000;
    } else if (typeof v === "string") {
      const clean = scrubSecrets(v, 240);
      if (clean) out[key] = clean;
    } else if (Array.isArray(v)) {
      const arr = v
        .slice(0, 10)
        .map(item => (typeof item === "string" || typeof item === "number") ? scrubSecrets(String(item), 80) : "")
        .filter(Boolean);
      if (arr.length) out[key] = arr;
    }
  }
  return out;
}

function normSourceMode(v, fallback = "managed") {
  const s = String(v || "").trim().toLowerCase();
  return ALLOWED_SOURCE_MODES.has(s) ? s : fallback;
}

function normRoutingType(v, fallback = "") {
  const s = String(v || "").trim().toLowerCase();
  return ALLOWED_ROUTING_TYPES.has(s) ? s : fallback;
}

function normStatus(v, fallback = "ok") {
  const s = String(v || "").trim().toLowerCase();
  return ALLOWED_STATUSES.has(s) ? s : fallback;
}

function makeEventId(traceId, seq) {
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${traceId}_${Date.now().toString(36)}_${seq}_${rnd}`;
}

async function pruneOldAdminTraces(env) {
  if (!env || !env.DB) return;
  try {
    const cntRow = await env.DB.prepare("SELECT COUNT(*) AS c FROM admin_traces").first();
    const total = Number(cntRow && cntRow.c) || 0;
    if (total <= MAX_STORED_TRACES + 30) return;
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM admin_traces WHERE trace_id NOT IN (SELECT trace_id FROM admin_traces ORDER BY created_at DESC LIMIT ${MAX_STORED_TRACES})`
      ),
      env.DB.prepare(
        "DELETE FROM admin_trace_events WHERE trace_id NOT IN (SELECT trace_id FROM admin_traces)"
      )
    ]);
  } catch (e) {
    logErr("admin_trace.prune", e);
  }
}

const ADMIN_TRACES_ENABLED_KEY = "admin_traces_enabled";
let _traceLogCache = { val: null, ts: 0 };

export async function isAdminTraceLoggingEnabled(env) {
  if (!env || !env.DB) return true;
  const now = Date.now();
  if (_traceLogCache.val !== null && now - _traceLogCache.ts < 8000) {
    return _traceLogCache.val;
  }
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(ADMIN_TRACES_ENABLED_KEY).first();
    const enabled = !row || String(row.value).trim() !== "0";
    _traceLogCache = { val: enabled, ts: now };
    return enabled;
  } catch {
    return true;
  }
}

export async function setAdminTraceLoggingEnabled(env, enabled) {
  const val = enabled ? "1" : "0";
  await env.DB.prepare(
    `INSERT INTO app_config (key, value, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key)
     DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`
  ).bind(ADMIN_TRACES_ENABLED_KEY, val).run();
  _traceLogCache = { val: !!enabled, ts: Date.now() };
  return !!enabled;
}

export async function flushAdminTrace(env, tracePayload) {
  // Повторная жёсткая серверная защита перед записью в D1
  if (!env || !env.DB || !tracePayload || !tracePayload.verifiedAdmin) return false;
  const adminId = String(env.ADMIN_ID || "").trim();
  const uid = String(tracePayload.adminUserId || "").trim();
  if (!adminId || !uid || adminId !== uid) return false;

  if (!(await isAdminTraceLoggingEnabled(env))) return false;

  const traceId = normalizeTraceId(tracePayload.traceId);
  if (!traceId) return false;

  const now = Date.now();
  const patch = tracePayload.summary || {};
  const events = Array.isArray(tracePayload.events) ? tracePayload.events : [];
  if (!events.length && !Object.keys(patch).length) return false;

  const sourceMode = normSourceMode(patch.source_mode, "");
  const routingType = normRoutingType(patch.routing_type, "");
  const classifierEngine = patch.classifier_engine ? scrubSecrets(patch.classifier_engine, 48) : "";
  const classifierSkipReason = patch.classifier_skip_reason ? scrubSecrets(patch.classifier_skip_reason, 220) : "";
  const initialProvider = patch.initial_provider ? scrubSecrets(patch.initial_provider, 48).toLowerCase() : "";
  const initialModel = patch.initial_model ? scrubSecrets(patch.initial_model, 140) : "";
  const finalProvider = patch.final_provider ? scrubSecrets(patch.final_provider, 48).toLowerCase() : "";
  const finalModel = patch.final_model ? scrubSecrets(patch.final_model, 140) : "";
  const status = patch.status ? normStatus(patch.status, "") : "";
  const totalMs = Number.isFinite(Number(patch.total_ms)) && Number(patch.total_ms) > 0 ? Math.round(Number(patch.total_ms)) : 0;
  const queryPreview = patch.query_preview ? scrubSecrets(patch.query_preview, 180) : "";
  const errorReason = patch.error_reason ? scrubSecrets(patch.error_reason, 260) : "";
  const hasFallback = patch.has_fallback || events.some(e => e.status === "fallback" || e.status === "retry" || e.stage === "model_switch" || e.stage === "fallback") ? 1 : 0;
  const createdAt = Number.isFinite(Number(patch.created_at)) && Number(patch.created_at) > 0 ? Math.round(Number(patch.created_at)) : now;

  const stmts = [
    env.DB.prepare(
      `INSERT INTO admin_traces (
        trace_id, admin_user_id, source_mode, routing_type, classifier_engine, classifier_skip_reason,
        initial_provider, initial_model, final_provider, final_model, status, total_ms,
        query_preview, error_reason, has_fallback, event_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(trace_id) DO UPDATE SET
        source_mode = CASE WHEN excluded.source_mode != '' THEN excluded.source_mode ELSE admin_traces.source_mode END,
        routing_type = CASE WHEN excluded.routing_type != '' THEN excluded.routing_type ELSE admin_traces.routing_type END,
        classifier_engine = CASE
          WHEN excluded.classifier_engine != '' AND (admin_traces.classifier_engine = '' OR admin_traces.classifier_engine = 'none') THEN excluded.classifier_engine
          WHEN excluded.classifier_engine NOT IN ('', 'none', 'skipped') THEN excluded.classifier_engine
          ELSE admin_traces.classifier_engine
        END,
        classifier_skip_reason = CASE WHEN excluded.classifier_skip_reason != '' THEN excluded.classifier_skip_reason ELSE admin_traces.classifier_skip_reason END,
        initial_provider = CASE WHEN admin_traces.initial_provider = '' AND excluded.initial_provider != '' THEN excluded.initial_provider ELSE admin_traces.initial_provider END,
        initial_model = CASE WHEN admin_traces.initial_model = '' AND excluded.initial_model != '' THEN excluded.initial_model ELSE admin_traces.initial_model END,
        final_provider = CASE WHEN excluded.final_provider != '' THEN excluded.final_provider ELSE admin_traces.final_provider END,
        final_model = CASE WHEN excluded.final_model != '' THEN excluded.final_model ELSE admin_traces.final_model END,
        status = CASE
          WHEN excluded.status IN ('ok', 'error', 'cancelled') THEN excluded.status
          WHEN admin_traces.status IN ('ok', 'error', 'cancelled') THEN admin_traces.status
          WHEN excluded.status != '' THEN excluded.status
          ELSE admin_traces.status
        END,
        total_ms = CASE WHEN excluded.total_ms > admin_traces.total_ms THEN excluded.total_ms ELSE admin_traces.total_ms END,
        query_preview = CASE WHEN admin_traces.query_preview = '' AND excluded.query_preview != '' THEN excluded.query_preview ELSE admin_traces.query_preview END,
        error_reason = CASE
          WHEN excluded.status = 'ok' AND excluded.error_reason = '' THEN ''
          WHEN excluded.error_reason != '' THEN excluded.error_reason
          ELSE admin_traces.error_reason
        END,
        has_fallback = MAX(admin_traces.has_fallback, excluded.has_fallback),
        event_count = admin_traces.event_count + excluded.event_count,
        updated_at = MAX(admin_traces.updated_at, excluded.updated_at)`
    ).bind(
      traceId,
      uid,
      sourceMode || "managed",
      routingType || "manual",
      classifierEngine || "none",
      classifierSkipReason,
      initialProvider,
      initialModel,
      finalProvider,
      finalModel,
      status || "in_progress",
      totalMs,
      queryPreview,
      errorReason,
      hasFallback,
      events.length,
      createdAt,
      now
    )
  ];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const seq = Number.isFinite(Number(ev.seq)) ? Math.round(Number(ev.seq)) : i;
    const evTime = Number.isFinite(Number(ev.created_at)) && Number(ev.created_at) > 0 ? Math.round(Number(ev.created_at)) : now;
    const evDur = Number.isFinite(Number(ev.duration_ms)) && Number(ev.duration_ms) >= 0 ? Math.round(Number(ev.duration_ms)) : 0;
    const evId = (typeof ev.id === "string" && /^[\w:-]{8,96}$/.test(ev.id)) ? ev.id : makeEventId(traceId, seq);
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO admin_trace_events (
          id, trace_id, seq, stage, operation, source_mode, provider, model, status, duration_ms, reason, meta, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        evId,
        traceId,
        seq,
        scrubSecrets(ev.stage || "step", 48),
        scrubSecrets(ev.operation || "", 64),
        normSourceMode(ev.source_mode, sourceMode || "managed"),
        scrubSecrets(ev.provider || "", 48).toLowerCase(),
        scrubSecrets(ev.model || "", 140),
        normStatus(ev.status, "ok"),
        evDur,
        scrubSecrets(ev.reason || "", 260),
        JSON.stringify(sanitizeTraceMeta(ev.meta)),
        evTime
      )
    );
  }

  try {
    await env.DB.batch(stmts);
    if (Math.random() < 0.08) {
      await pruneOldAdminTraces(env);
    }
    return true;
  } catch (e) {
    logErr("admin_trace.flush", e);
    return false;
  }
}

/* Создаёт серверный трекер ТОЛЬКО для верифицированного администратора.
   Для всех остальных пользователей возвращает `null` с нулевыми накладными расходами. */
export function createAdminTraceRecorder(env, authCtx, opts = {}) {
  if (!isVerifiedAdmin(env, authCtx)) return null;

  const traceId = normalizeTraceId(opts.traceId) || generateTraceId();
  const sourceMode = normSourceMode(opts.sourceMode, "managed");
  const startedAt = Date.now();
  let seqBase = Number.isFinite(Number(opts.seqBase)) ? Math.round(Number(opts.seqBase)) : 100;

  const state = {
    verifiedAdmin: true,
    adminUserId: String(authCtx.userId),
    traceId,
    summary: {
      source_mode: sourceMode,
      routing_type: normRoutingType(opts.routingType, ""),
      classifier_engine: opts.classifierEngine || "",
      classifier_skip_reason: opts.classifierSkipReason || "",
      initial_provider: opts.initialProvider || "",
      initial_model: opts.initialModel || "",
      final_provider: opts.finalProvider || "",
      final_model: opts.finalModel || "",
      status: opts.status || "",
      total_ms: 0,
      query_preview: opts.queryPreview ? scrubSecrets(opts.queryPreview, 180) : "",
      error_reason: "",
      has_fallback: false,
      created_at: startedAt
    },
    events: []
  };

  return {
    traceId,
    startedAt,
    setSummary(patch = {}) {
      if (!patch || typeof patch !== "object") return;
      for (const [k, v] of Object.entries(patch)) {
        if (v !== undefined && v !== null && v !== "") {
          state.summary[k] = v;
        } else if (k === "error_reason" && v === "") {
          state.summary.error_reason = "";
        }
      }
    },
    addEvent(ev = {}) {
      if (!ev || typeof ev !== "object") return;
      seqBase += 1;
      state.events.push({
        seq: ev.seq != null ? ev.seq : seqBase,
        stage: ev.stage || "step",
        operation: ev.operation || "",
        source_mode: ev.source_mode || state.summary.source_mode || sourceMode,
        provider: ev.provider || "",
        model: ev.model || "",
        status: ev.status || "ok",
        duration_ms: ev.duration_ms != null ? ev.duration_ms : 0,
        reason: ev.reason || "",
        meta: ev.meta || {},
        created_at: ev.created_at || Date.now()
      });
      if (ev.status === "fallback" || ev.status === "retry" || ev.stage === "model_switch" || ev.stage === "fallback") {
        state.summary.has_fallback = true;
      }
    },
    async flush(ctx) {
      if (!state.events.length && !state.summary.status) return false;
      const payload = {
        verifiedAdmin: true,
        adminUserId: state.adminUserId,
        traceId: state.traceId,
        summary: Object.assign({}, state.summary),
        events: state.events.splice(0, state.events.length)
      };
      const p = flushAdminTrace(env, payload);
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(p);
        return true;
      }
      return await p;
    }
  };
}
