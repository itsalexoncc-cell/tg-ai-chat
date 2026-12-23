export function extractUsageFromEvent(j, providerType, acc) {
  if (!j || typeof j !== "object") return;
  const cost = j.cost != null ? j.cost : (j.usage && (j.usage.cost != null ? j.usage.cost : j.usage.total_cost));
  if (cost != null && Number.isFinite(Number(cost))) acc.costUsd = Math.max(0, Number(cost));
  if (providerType === "anthropic") {
    if (j.type === "message_start" && j.message && j.message.usage) {
      const u = j.message.usage;
      acc.inTok = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
      acc.got = true;
    } else if (j.type === "message_delta" && j.usage) {
      acc.outTok = Number(j.usage.output_tokens) || acc.outTok;
      acc.got = true;
    } else if (j.type === "content_block_delta" && j.delta && typeof j.delta.text === "string") {
      acc.outChars += j.delta.text.length;
    }
  } else if (providerType === "gemini") {
    if (j.usageMetadata) {
      acc.inTok = Number(j.usageMetadata.promptTokenCount) || acc.inTok;
      acc.outTok = (Number(j.usageMetadata.candidatesTokenCount) || 0) + (Number(j.usageMetadata.thoughtsTokenCount) || 0);
      acc.got = true;
    }
    const parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
    if (Array.isArray(parts)) {
      for (const p of parts) if (p && typeof p.text === "string") acc.outChars += p.text.length;
    }
  } else {
    if (j.usage && (j.usage.prompt_tokens != null || j.usage.input_tokens != null)) {
      acc.inTok = Number(j.usage.prompt_tokens != null ? j.usage.prompt_tokens : j.usage.input_tokens) || acc.inTok;
      acc.outTok = Number(j.usage.completion_tokens != null ? j.usage.completion_tokens : j.usage.output_tokens) || acc.outTok;
      acc.got = true;
    }
    if (j.type === "response.completed" && j.response && j.response.usage) {
      const u = j.response.usage;
      acc.inTok = Number(u.input_tokens != null ? u.input_tokens : u.prompt_tokens) || acc.inTok;
      acc.outTok = Number(u.output_tokens != null ? u.output_tokens : u.completion_tokens) || acc.outTok;
      acc.got = true;
    } else if (j.type === "response.output_text.delta" && typeof j.delta === "string") {
      acc.outChars += j.delta.length;
    } else if (j.type === "message.output.delta" && j.content != null) {
      if (typeof j.content === "string") acc.outChars += j.content.length;
      else if (Array.isArray(j.content)) {
        for (const x of j.content) if (x && typeof x.text === "string") acc.outChars += x.text.length;
      } else if (typeof j.content.text === "string") acc.outChars += j.content.text.length;
    }
    if (Array.isArray(j.outputs)) {
      for (const o of j.outputs) {
        if (!o || o.type !== "message.output") continue;
        if (typeof o.content === "string") acc.outChars += o.content.length;
        else if (Array.isArray(o.content)) {
          for (const x of o.content) if (x && typeof x.text === "string") acc.outChars += x.text.length;
        }
      }
    }
    if (Array.isArray(j.output)) {
      for (const o of j.output) {
        if (!o || !Array.isArray(o.content)) continue;
        for (const x of o.content) if (x && typeof x.text === "string") acc.outChars += x.text.length;
      }
    }
    const ch = j.choices && j.choices[0];
    if (ch) {
      const dl = ch.delta || ch.message || {};
      if (typeof dl.content === "string") acc.outChars += dl.content.length;
      else if (Array.isArray(dl.content)) {
        for (const x of dl.content) if (x && typeof x.text === "string") acc.outChars += x.text.length;
      }
      if (typeof dl.reasoning_content === "string") acc.outChars += dl.reasoning_content.length;
    }
  }
}

/* ---- оценка запроса для резерва кредитов ---- */
export function isBlobString(s) {
  return /^(?:data:[^,]{0,100},)?[A-Za-z0-9+\/=\r\n]{200,}$/.test(s.slice(0, 300));
}

/* Грубая оценка входных токенов: текст / 3 символа, каждое вложение (base64) считается как 2000 токенов */
export function estimateInputTokens(obj) {
  let chars = 0, blobs = 0, nodes = 0;
  const walk = v => {
    if (++nodes > 200000) return;
    if (typeof v === "string") {
      if (v.length > 4000 && isBlobString(v)) blobs++;
      else chars += v.length;
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x);
    } else if (v && typeof v === "object") {
      for (const k in v) walk(v[k]);
    }
  };
  walk(obj);
  return Math.ceil(chars / 3) + blobs * 2000;
}

export function requestedMaxOut(p) {
  const g = p && p.generationConfig, ca = p && p.completion_args;
  const v = [p && p.max_tokens, p && p.max_completion_tokens, p && p.max_output_tokens, g && g.maxOutputTokens, ca && ca.max_tokens]
    .map(Number).find(x => x > 0);
  return v ? Math.min(Math.round(v), 200000) : 0;
}

/* Ужимает max_tokens клиента до cap, только если он уже задан. Ничего не добавляет. Возвращает true, если тело изменено. */
export function clampMaxOut(p, cap) {
  let changed = false;
  const fix = (o, k) => { if (o && Number(o[k]) > cap) { o[k] = cap; changed = true; } };
  fix(p, "max_tokens"); fix(p, "max_completion_tokens"); fix(p, "max_output_tokens");
  fix(p && p.generationConfig, "maxOutputTokens");
  fix(p && p.completion_args, "max_tokens");
  return changed;
}

/* Имена моделей из «сырого» тела (для больших запросов, которые не разбираются целиком) */
export function extractModelNames(txt) {
  const out = [];
  const re = /"model"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(txt)) !== null) { out.push(m[1]); if (out.length > 50) break; }
  return out;
}
