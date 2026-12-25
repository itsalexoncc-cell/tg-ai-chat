import { PROVIDER_META } from "./providers.js";

/* Единые имена секретов Cloudflare Worker по провайдерам.
   Первым всегда идёт каноничное имя (<PROVIDER>_API_KEY), далее — обратная совместимость со старыми именами. */
export const PROVIDER_SECRET_KEYS = {
  openrouter: ["OPENROUTER_API_KEY", "VOICE_OPENROUTER_KEY"],
  groq:       ["GROQ_API_KEY", "VOICE_GROQ_KEY"],
  deepgram:   ["DEEPGRAM_API_KEY", "VOICE_DEEPGRAM_KEY"],
  openai:     ["OPENAI_API_KEY"],
  anthropic:  ["ANTHROPIC_API_KEY"],
  gemini:     ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  deepseek:   ["DEEPSEEK_API_KEY"],
  xai:        ["XAI_API_KEY"],
  mistral:    ["MISTRAL_API_KEY"],
  tavily:     ["TAVILY_API_KEY"],
  brave:      ["BRAVE_API_KEY"],
  exa:        ["EXA_API_KEY"],
  serper:     ["SERPER_API_KEY"],
  perplexity: ["PERPLEXITY_API_KEY"]
};

export function getProviderSecret(env, provider) {
  if (!env || !provider) return "";
  const id = String(provider).trim().toLowerCase();
  const names = PROVIDER_SECRET_KEYS[id];
  if (names) {
    for (const k of names) {
      const v = env[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return "";
  }
  // Для будущих провайдеров: автоматический поиск <PROVIDER>_API_KEY
  if (/^[a-z0-9_]{2,32}$/.test(id)) {
    const dyn = id.toUpperCase() + "_API_KEY";
    const v = env[dyn];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

export function hasProviderSecret(env, provider) {
  return !!getProviderSecret(env, provider);
}

/* Список провайдеров чата из PROVIDER_META, для которых задан секрет в Worker (без раскрытия самих ключей). */
export function getConfiguredAdminProviders(env) {
  return Object.keys(PROVIDER_META).filter(pid => hasProviderSecret(env, pid));
}

export function getSecretStatusMap(env) {
  const out = {};
  for (const pid of Object.keys(PROVIDER_SECRET_KEYS)) {
    out[pid] = hasProviderSecret(env, pid);
  }
  return out;
}
