/* Pre-flight Guardrails — точка расширения для бинарной проверки запросов на спам/абьюз
   до отправки на мастер-ключи Worker. По умолчанию работает в лёгком режиме, может
   включаться/настраиваться администратором в разделе «Коэффициенты». */

const REPEAT_CHAR_RE = /(.)\1{45,}/u;
const REPEAT_TOKEN_RE = /(\b\S{2,24}\b)(?:\s+\1){18,}/iu;
const SECRET_EXFIL_RE = /(?:OPENROUTER_API_KEY|GROQ_API_KEY|DEEPGRAM_API_KEY|ENCRYPTION_SECRET|TELEGRAM_BOT_TOKEN|process\.env|env\.OPENROUTER)/i;

export function runPreflightGuardrails(text, cfg = {}) {
  const g = cfg && typeof cfg === "object" ? cfg : {};
  if (!g.enabled) {
    return { allowed: true, reason: "", code: "" };
  }
  const s = String(text || "").trim();
  if (!s) return { allowed: true, reason: "", code: "" };

  const maxChars = Math.max(2000, Math.min(200000, Number(g.max_chars) || 32000));
  if (s.length > maxChars) {
    return {
      allowed: false,
      code: "guardrail_blocked",
      reason: "Запрос превышает допустимый размер (" + maxChars + " символов)."
    };
  }

  if (REPEAT_CHAR_RE.test(s) || REPEAT_TOKEN_RE.test(s)) {
    return {
      allowed: false,
      code: "guardrail_blocked",
      reason: "Запрос отклонён защитой от спама (обнаружен повторяющийся флуд)."
    };
  }

  if (SECRET_EXFIL_RE.test(s)) {
    return {
      allowed: false,
      code: "guardrail_blocked",
      reason: "Запрос отклонён системой безопасности."
    };
  }

  // Опциональные пользовательские стоп-слова из админки (через запятую или новую строку)
  const rawBlocked = typeof g.blocked_patterns === "string" ? g.blocked_patterns : "";
  if (rawBlocked.trim()) {
    const low = s.toLowerCase();
    const list = rawBlocked.split(/[\n,]+/).map(x => x.trim().toLowerCase()).filter(x => x.length >= 3).slice(0, 50);
    for (const phrase of list) {
      if (low.includes(phrase)) {
        return {
          allowed: false,
          code: "guardrail_blocked",
          reason: "Запрос отклонён фильтром безопасности."
        };
      }
    }
  }

  return { allowed: true, reason: "", code: "" };
}
