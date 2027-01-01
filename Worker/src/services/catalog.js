import { getProviderSecret, hasProviderSecret } from "../config/secrets.js";
import { logErr } from "../core/http.js";

export const COEFF_CFG_KEY = "coefficients_config";
export const VOICE_CFG_KEY = "voice_billing";
export const CATALOG_SYNC_KEY = "catalog_sync_meta";
const CATALOG_SEED_FLAG = "catalog_seeded_v4";
const DAILY_SYNC_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_FISH_VOICE = "6d23d3209d6849e0b24ddae6f734afe9";
export const DEFAULT_DG_VOICE = "flux-olga-ru";

export const MODEL_TYPES = new Set(["text", "stt", "tts", "image", "decision", "search"]);
export const PRICE_UNITS = new Set(["1m_tokens", "1k_chars", "per_min", "per_image", "per_req"]);

export const SLOT_DEFS = [
  { id: "simple_chat",    label: "Простой чат",               types: ["text"],             defaultModel: "auto", defaultFallback: "google/gemini-2.5-flash" },
  { id: "coding",         label: "Код и разработка",          types: ["text"],             defaultModel: "auto", defaultFallback: "anthropic/claude-sonnet-4" },
  { id: "deep_reasoning", label: "Глубокое рассуждение",      types: ["text"],             defaultModel: "auto", defaultFallback: "deepseek/deepseek-r1" },
  { id: "decisions",      label: "Decisions (маршрутизация)", types: ["decision", "text"], defaultModel: "auto", defaultFallback: "google/gemini-2.5-flash-lite" },
  { id: "stt",            label: "Распознавание речи (STT)",  types: ["stt"],              defaultModel: "auto", defaultFallback: "whisper-large-v3-turbo" },
  { id: "tts",            label: "Озвучка речи (TTS)",        types: ["tts"],              defaultModel: "auto", defaultFallback: "fish-audio/s3-pro:free" },
  { id: "image",          label: "Генерация изображений",     types: ["image"],            defaultModel: "auto", defaultFallback: "google/gemini-2.5-flash-image" },
  { id: "image_edit",     label: "Редактирование изображений",types: ["image"],            defaultModel: "auto", defaultFallback: "google/gemini-2.5-flash-image" }
];

export const DEFAULT_COEFF_CFG = {
  tier_multipliers: {
    free: 1,
    basic: 1,
    pro: 1,
    ultra: 1,
    infinity: 0
  },
  voice: {
    enabled: true,
    stt_base: 50,
    tts_per_100: 50,
    multiplier: 1,
    tts_speed: 1.15,
    voice_id: DEFAULT_FISH_VOICE,
    dg_voice: DEFAULT_DG_VOICE
  },
  image_billing: {
    base_credits: 500,
    multiplier: 1
  },
  image_edit_billing: {
    base_credits: 750,
    multiplier: 1,
    pro_daily_limit: 4,
    ultra_daily_limit: 20
  },
  decisions_billing: {
    base_credits: 10,
    multiplier: 1
  },
  search: {
    enabled: false,
    provider: "auto",
    fallback: "",
    base_credits: 100,
    multiplier: 1,
    max_results: 5,
    max_tokens: 2400
  },
  routing: {
    classifier_mode: "hybrid", // 'hybrid' (облачная Decisions + локальный fallback) | 'local' (только локальный классификатор)
    allow_free_fallback: true  // если ни одна платная модель не попадает в max_price — переключиться на openrouter/free
  },
  guardrails: {
    enabled: false,
    max_chars: 32000,
    blocked_patterns: ""
  },
  slots: {
    simple_chat:    { mode: "auto", model: "auto", fallback: "google/gemini-2.5-flash", max_price: null },
    coding:         { mode: "auto", model: "auto", fallback: "anthropic/claude-sonnet-4", max_price: null },
    deep_reasoning: { mode: "auto", model: "auto", fallback: "deepseek/deepseek-r1", max_price: null },
    decisions:      { mode: "auto", model: "auto", fallback: "google/gemini-2.5-flash-lite", max_price: null },
    stt:            { mode: "auto", model: "auto", fallback: "whisper-large-v3-turbo", max_price: null },
    tts:            { mode: "auto", model: "auto", fallback: "fish-audio/s3-pro:free", max_price: null },
    image:          { mode: "auto", model: "auto", fallback: "google/gemini-2.5-flash-image", max_price: null },
    image_edit:     { mode: "auto", model: "auto", fallback: "google/gemini-2.5-flash-image", max_price: null }
  }
};

/* Актуальный базовый каталог системных моделей (OpenRouter, Gemini, Groq, Deepgram, OpenAI, Search).
   Обновляется и дополняется динамически при синхронизации с API провайдеров. */
export const SEED_MODELS = [
  // ---- Text ----
  { id: "openrouter/free", provider: "openrouter", type: "text", name: "OpenRouter Free Router", price_input: 0, price_output: 0, price_unit: "1m_tokens", is_free: 1, meta: { input_modalities: ["text"], output_modalities: ["text"] } },
  { id: "meta-llama/llama-3.3-70b-instruct:free", provider: "openrouter", type: "text", name: "Llama 3.3 70B Instruct (Free)", price_input: 0, price_output: 0, price_unit: "1m_tokens", is_free: 1, meta: { input_modalities: ["text"], output_modalities: ["text"] } },
  { id: "qwen/qwen3-coder:free", provider: "openrouter", type: "text", name: "Qwen3 Coder (Free)", price_input: 0, price_output: 0, price_unit: "1m_tokens", is_free: 1, meta: { input_modalities: ["text"], output_modalities: ["text"] } },
  { id: "google/gemini-2.5-flash-lite", provider: "openrouter", type: "text", name: "Gemini 2.5 Flash-Lite", price_input: 0.1, price_output: 0.4, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "audio", "video", "file"], output_modalities: ["text"] } },
  { id: "openai/gpt-4o-mini", provider: "openrouter", type: "text", name: "GPT-4o mini", price_input: 0.15, price_output: 0.6, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] } },
  { id: "google/gemini-2.5-flash", provider: "openrouter", type: "text", name: "Gemini 2.5 Flash", price_input: 0.3, price_output: 2.5, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "audio", "video", "file"], output_modalities: ["text"] } },
  { id: "deepseek/deepseek-chat-v3-0324", provider: "openrouter", type: "text", name: "DeepSeek V3", price_input: 0.27, price_output: 1.1, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["text"] } },
  { id: "openai/gpt-4.1-mini", provider: "openrouter", type: "text", name: "GPT-4.1 mini", price_input: 0.4, price_output: 1.6, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] } },
  { id: "deepseek/deepseek-r1", provider: "openrouter", type: "text", name: "DeepSeek R1", price_input: 0.55, price_output: 2.19, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["text"] } },
  { id: "anthropic/claude-haiku-4.5", provider: "openrouter", type: "text", name: "Claude Haiku 4.5", price_input: 1.0, price_output: 5.0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] } },
  { id: "google/gemini-2.5-pro", provider: "openrouter", type: "text", name: "Gemini 2.5 Pro", price_input: 1.25, price_output: 10.0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "audio", "video", "file"], output_modalities: ["text"] } },
  { id: "openai/gpt-4.1", provider: "openrouter", type: "text", name: "GPT-4.1", price_input: 2.0, price_output: 8.0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] } },
  { id: "anthropic/claude-sonnet-4", provider: "openrouter", type: "text", name: "Claude Sonnet 4", price_input: 3.0, price_output: 15.0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] } },
  { id: "gemini-2.5-flash", provider: "gemini", type: "text", name: "Gemini 2.5 Flash (Direct)", price_input: 0.3, price_output: 2.5, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "audio", "video", "file"], output_modalities: ["text"] } },
  { id: "gemini-2.5-pro", provider: "gemini", type: "text", name: "Gemini 2.5 Pro (Direct)", price_input: 1.25, price_output: 10.0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text", "image", "audio", "video", "file"], output_modalities: ["text"] } },
  { id: "llama-3.3-70b-versatile", provider: "groq", type: "text", name: "Llama 3.3 70B Versatile (Groq)", price_input: 0.59, price_output: 0.79, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["text"] } },

  // ---- Decisions (OpenRouter Decisions API /api/v1/decisions + роутер) ----
  { id: "cloudflare/clef-flash", provider: "openrouter", type: "decision", name: "Cloudflare Clef Flash (Decisions)", price_input: 0.04, price_output: 0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["decisions"], note: "Быстрая маршрутизация Decisions API" } },
  { id: "inception/mercury-decide", provider: "openrouter", type: "decision", name: "Inception Mercury Decide", price_input: 0.05, price_output: 0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["decisions"], note: "Классификация текста Decisions API" } },
  { id: "liquid/d1.2", provider: "openrouter", type: "decision", name: "Liquid D1.2 (Decisions)", price_input: 0.06, price_output: 0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["decisions"], note: "Триаж и маршрутизация Decisions API" } },
  { id: "typesafe/jev-1.14", provider: "openrouter", type: "decision", name: "TypeSafe Jev 1.14 (Decisions)", price_input: 0.08, price_output: 0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["decisions"], note: "Точная System One модель Decisions API" } },
  { id: "antdigital/lingdt-decision-fast-1.0:free", provider: "openrouter", type: "decision", name: "LingDT Decision Fast 1.0 (Free)", price_input: 0, price_output: 0, price_unit: "1m_tokens", is_free: 1, meta: { input_modalities: ["text"], output_modalities: ["decisions"], note: "Бесплатная модель Decisions API" } },
  { id: "openrouter/auto", provider: "openrouter", type: "decision", name: "OpenRouter Auto Router", price_input: -1, price_output: -1, price_unit: "1m_tokens", is_free: 0, meta: { dynamic_price: true, note: "Динамическая цена OpenRouter" } },

  // ---- STT (распознавание речи) ----
  { id: "fish-audio/transcribe-2-pro:free", provider: "openrouter", type: "stt", name: "Transcribe 2 Pro (Free)", price_input: 0, price_output: 0, price_unit: "per_min", is_free: 1, meta: { input_modalities: ["audio"], output_modalities: ["text"] } },
  { id: "whisper-large-v3-turbo", provider: "groq", type: "stt", name: "Groq Whisper Large v3 Turbo", price_input: 0.00067, price_output: 0, price_unit: "per_min", is_free: 0, meta: { input_modalities: ["audio"], output_modalities: ["text"], note: "$0.04/час" } },
  { id: "whisper-large-v3", provider: "groq", type: "stt", name: "Groq Whisper Large v3", price_input: 0.00185, price_output: 0, price_unit: "per_min", is_free: 0, meta: { input_modalities: ["audio"], output_modalities: ["text"], note: "$0.111/час" } },
  { id: "deepgram:nova-3", provider: "deepgram", type: "stt", name: "Deepgram Nova-3", price_input: 0.0043, price_output: 0, price_unit: "per_min", is_free: 0, meta: { input_modalities: ["audio"], output_modalities: ["text"], note: "Низкая задержка, русский" } },
  { id: "deepgram:nova-2", provider: "deepgram", type: "stt", name: "Deepgram Nova-2", price_input: 0.0043, price_output: 0, price_unit: "per_min", is_free: 0, meta: { input_modalities: ["audio"], output_modalities: ["text"], note: "Стабильный STT, русский" } },
  { id: "fish-audio/transcribe-2-pro", provider: "openrouter", type: "stt", name: "Transcribe 2 Pro", price_input: 0.003, price_output: 0, price_unit: "per_min", is_free: 0, meta: { input_modalities: ["audio"], output_modalities: ["text"] } },
  { id: "openai/whisper-large-v3-turbo", provider: "openrouter", type: "stt", name: "Whisper Large v3 Turbo (OR)", price_input: 0.001, price_output: 0, price_unit: "per_min", is_free: 0, meta: { input_modalities: ["audio"], output_modalities: ["text"] } },
  { id: "openai/whisper-1", provider: "openrouter", type: "stt", name: "Whisper-1 (OR)", price_input: 0.006, price_output: 0, price_unit: "per_min", is_free: 0, meta: { input_modalities: ["audio"], output_modalities: ["text"] } },
  { id: "gpt-4o-mini-transcribe", provider: "openai", type: "stt", name: "GPT-4o mini Transcribe", price_input: 1.25, price_output: 5.0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["audio"], output_modalities: ["text"] } },

  // ---- TTS (озвучка речи) ----
  { id: "fish-audio/s3-pro:free", provider: "openrouter", type: "tts", name: "Fish Audio S3 Pro (Free)", price_input: 0, price_output: 0, price_unit: "1k_chars", is_free: 1, meta: { input_modalities: ["text"], output_modalities: ["audio"] } },
  { id: "fish-audio/s2.1-pro-free:free", provider: "openrouter", type: "tts", name: "Fish Audio S2.1 Pro (Free)", price_input: 0, price_output: 0, price_unit: "1k_chars", is_free: 1, meta: { input_modalities: ["text"], output_modalities: ["audio"] } },
  { id: "fish-audio/s3-pro", provider: "openrouter", type: "tts", name: "Fish Audio S3 Pro", price_input: 0.015, price_output: 0, price_unit: "1k_chars", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["audio"] } },
  { id: "fish-audio/s2.1-pro", provider: "openrouter", type: "tts", name: "Fish Audio S2.1 Pro", price_input: 0.012, price_output: 0, price_unit: "1k_chars", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["audio"] } },
  { id: "deepgram:aura-2", provider: "deepgram", type: "tts", name: "Deepgram Aura-2", price_input: 0.03, price_output: 0, price_unit: "1k_chars", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["audio"] } },
  { id: "deepgram:flux", provider: "deepgram", type: "tts", name: "Deepgram Flux TTS", price_input: 0.045, price_output: 0, price_unit: "1k_chars", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["audio"] } },
  { id: "gemini-2.5-flash-preview-tts", provider: "gemini", type: "tts", name: "Gemini 2.5 Flash TTS", price_input: 0.5, price_output: 10.0, price_unit: "1m_tokens", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["audio"] } },

  // ---- Image (генерация изображений) ----
  { id: "meta/muse-image-2", provider: "openrouter", type: "image", name: "Meta: Muse Image 2", price_input: 0.01, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text", "image"], output_modalities: ["image"], image_endpoint: "images", supports_input_references: true } },
  { id: "google/gemini-2.5-flash-image", provider: "openrouter", type: "image", name: "Gemini 2.5 Flash Image (Nano Banana)", price_input: 0.039, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text", "image"], output_modalities: ["image", "text"], image_endpoint: "images", supports_input_references: true } },
  { id: "google/gemini-3.1-flash-image", provider: "openrouter", type: "image", name: "Gemini 3.1 Flash Image (Nano Banana 2)", price_input: 0.067, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text", "image"], output_modalities: ["image", "text"], image_endpoint: "images", supports_input_references: true } },
  { id: "google/gemini-3-pro-image", provider: "openrouter", type: "image", name: "Gemini 3 Pro Image", price_input: 0.139, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text", "image"], output_modalities: ["image", "text"], image_endpoint: "images", supports_input_references: true } },
  { id: "black-forest-labs/flux.2-flex", provider: "openrouter", type: "image", name: "FLUX.2 Flex", price_input: 0.06, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["image"], image_endpoint: "images", supports_input_references: false } },
  { id: "black-forest-labs/flux.2-max", provider: "openrouter", type: "image", name: "FLUX.2 Max", price_input: 0.07, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text"], output_modalities: ["image"], image_endpoint: "images", supports_input_references: false } },
  { id: "openai/gpt-image-1", provider: "openrouter", type: "image", name: "GPT Image 1 (OpenRouter)", price_input: 0.04, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text", "image"], output_modalities: ["image", "text"], image_endpoint: "images", supports_input_references: true } },
  { id: "openai/gpt-5-image", provider: "openrouter", type: "image", name: "GPT-5 Image", price_input: 0.2, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text", "image"], output_modalities: ["image", "text"], image_endpoint: "chat" } },
  { id: "gemini-2.5-flash-image", provider: "gemini", type: "image", name: "Gemini 2.5 Flash Image (Direct)", price_input: 0.039, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] } },
  { id: "gpt-image-1-mini", provider: "openai", type: "image", name: "GPT Image 1 Mini (Direct)", price_input: 0.015, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] } },
  { id: "gpt-image-1", provider: "openai", type: "image", name: "GPT Image 1 (Direct)", price_input: 0.04, price_output: 0, price_unit: "per_image", is_free: 0, meta: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] } },

  // ---- Search (единый поисковый шлюз: специализированные API + модели провайдеров) ----
  { id: "serper:google", provider: "serper", type: "search", name: "Serper (Google SERP)", price_input: 0.001, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "brave:web", provider: "brave", type: "search", name: "Brave Search API", price_input: 0.005, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "exa:search", provider: "exa", type: "search", name: "Exa AI Search", price_input: 0.005, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "tavily:basic", provider: "tavily", type: "search", name: "Tavily Search", price_input: 0.008, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "openrouter:google/gemini-2.5-flash:online", provider: "openrouter", type: "search", name: "Gemini 2.5 Flash Online (OpenRouter)", price_input: 0.004, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "openrouter:openai/gpt-4o-mini:online", provider: "openrouter", type: "search", name: "GPT-4o Mini Online (OpenRouter)", price_input: 0.004, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "openrouter:perplexity/sonar", provider: "openrouter", type: "search", name: "Perplexity Sonar (OpenRouter)", price_input: 0.006, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "openrouter:perplexity/sonar-pro", provider: "openrouter", type: "search", name: "Perplexity Sonar Pro (OpenRouter)", price_input: 0.015, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "gemini:gemini-2.5-flash", provider: "gemini", type: "search", name: "Google Gemini 2.5 Flash (Google Search)", price_input: 0.005, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "gemini:gemini-2.5-pro", provider: "gemini", type: "search", name: "Google Gemini 2.5 Pro (Google Search)", price_input: 0.015, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "openai:gpt-4o-mini", provider: "openai", type: "search", name: "OpenAI GPT-4o Mini (Web Search)", price_input: 0.01, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "openai:gpt-4.1-mini", provider: "openai", type: "search", name: "OpenAI GPT-4.1 Mini (Web Search)", price_input: 0.012, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "perplexity:sonar", provider: "perplexity", type: "search", name: "Perplexity Sonar (Direct)", price_input: 0.006, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "xai:grok-4", provider: "xai", type: "search", name: "xAI Grok 4 (Web Search)", price_input: 0.015, price_output: 0, price_unit: "per_req", is_free: 0 },
  { id: "anthropic:claude-haiku-4-5", provider: "anthropic", type: "search", name: "Anthropic Claude Haiku (Web Search)", price_input: 0.012, price_output: 0, price_unit: "per_req", is_free: 0 }
];

/* Динамические роутеры с ценой -1 (например openrouter/auto) получают высокий price_sort,
   чтобы никогда не попадать в сортировку «самые дешёвые» выше реальных дешёвых моделей. */
export const DYNAMIC_PRICE_SORT = 999999;

export function computePriceSort(priceInput, priceOutput, priceUnit, isFree) {
  if (isFree) return 0;
  const rawIn = Number(priceInput);
  const rawOut = Number(priceOutput);
  if ((Number.isFinite(rawIn) && rawIn < 0) || (Number.isFinite(rawOut) && rawOut < 0)) {
    return DYNAMIC_PRICE_SORT;
  }
  const pi = Math.max(0, Number.isFinite(rawIn) ? rawIn : 0);
  const po = Math.max(0, Number.isFinite(rawOut) ? rawOut : 0);
  if (pi === 0 && po === 0) return DYNAMIC_PRICE_SORT - 1;
  if (priceUnit === "1m_tokens") return Number((pi + po).toFixed(6));
  return Number(pi.toFixed(6));
}

function clampNum(v, def, min, max) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
}

function normMaxPrice(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(1000, Math.round(n * 10000) / 10000);
}

function cleanModelId(v, maxLen = 140) {
  return String(v || "").trim().slice(0, maxLen);
}

export function normCoeffConfig(raw, legacyVoice) {
  const o = raw && typeof raw === "object" ? raw : {};
  const lv = legacyVoice && typeof legacyVoice === "object" ? legacyVoice : {};
  const rv = o.voice && typeof o.voice === "object" ? o.voice : {};
  const rtm = o.tier_multipliers && typeof o.tier_multipliers === "object" ? o.tier_multipliers : {};
  const rib = o.image_billing && typeof o.image_billing === "object" ? o.image_billing : {};
  const rdb = o.decisions_billing && typeof o.decisions_billing === "object" ? o.decisions_billing : {};
  const rsr = o.search && typeof o.search === "object" ? o.search : {};
  const rrt = o.routing && typeof o.routing === "object" ? o.routing : {};
  const rgr = o.guardrails && typeof o.guardrails === "object" ? o.guardrails : {};
  const rsl = o.slots && typeof o.slots === "object" ? o.slots : {};

  const round2 = v => Math.round(v * 100) / 100;
  const tier_multipliers = {
    free:     round2(clampNum(rtm.free,     DEFAULT_COEFF_CFG.tier_multipliers.free,     0, 100)),
    basic:    round2(clampNum(rtm.basic,    DEFAULT_COEFF_CFG.tier_multipliers.basic,    0, 100)),
    pro:      round2(clampNum(rtm.pro,      DEFAULT_COEFF_CFG.tier_multipliers.pro,      0, 100)),
    ultra:    round2(clampNum(rtm.ultra,    DEFAULT_COEFF_CFG.tier_multipliers.ultra,    0, 100)),
    infinity: round2(clampNum(rtm.infinity, DEFAULT_COEFF_CFG.tier_multipliers.infinity, 0, 100))
  };

  const rawVid = typeof (rv.voice_id ?? lv.voice_id) === "string"
    ? String(rv.voice_id ?? lv.voice_id).trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64)
    : DEFAULT_FISH_VOICE;
  const rawDgV = typeof (rv.dg_voice ?? lv.dg_voice) === "string"
    ? String(rv.dg_voice ?? lv.dg_voice).trim()
    : DEFAULT_DG_VOICE;
  const dgVoice = /^flux-[a-z0-9-]{2,48}$/i.test(rawDgV) ? rawDgV.toLowerCase() : DEFAULT_DG_VOICE;

  const voice = {
    enabled: (rv.enabled !== undefined ? rv.enabled : lv.enabled) !== false,
    stt_base: Math.round(clampNum(rv.stt_base ?? lv.stt_base, DEFAULT_COEFF_CFG.voice.stt_base, 0, 100000)),
    tts_per_100: Math.round(clampNum(rv.tts_per_100 ?? lv.tts_per_100, DEFAULT_COEFF_CFG.voice.tts_per_100, 0, 100000)),
    multiplier: round2(clampNum(rv.multiplier ?? lv.multiplier, DEFAULT_COEFF_CFG.voice.multiplier, 0, 100)),
    tts_speed: round2(clampNum(rv.tts_speed ?? lv.tts_speed, DEFAULT_COEFF_CFG.voice.tts_speed, 0.8, 1.6)),
    voice_id: rawVid,
    dg_voice: dgVoice
  };

  const rieb = o.image_edit_billing && typeof o.image_edit_billing === "object" ? o.image_edit_billing : {};
  const image_billing = {
    base_credits: Math.round(clampNum(rib.base_credits, DEFAULT_COEFF_CFG.image_billing.base_credits, 0, 1000000)),
    multiplier: round2(clampNum(rib.multiplier, DEFAULT_COEFF_CFG.image_billing.multiplier, 0, 100))
  };

  const image_edit_billing = {
    base_credits: Math.round(clampNum(rieb.base_credits, DEFAULT_COEFF_CFG.image_edit_billing.base_credits, 0, 1000000)),
    multiplier: round2(clampNum(rieb.multiplier, DEFAULT_COEFF_CFG.image_edit_billing.multiplier, 0, 100)),
    pro_daily_limit: Math.round(clampNum(rieb.pro_daily_limit, DEFAULT_COEFF_CFG.image_edit_billing.pro_daily_limit, 0, 1000)),
    ultra_daily_limit: Math.round(clampNum(rieb.ultra_daily_limit, DEFAULT_COEFF_CFG.image_edit_billing.ultra_daily_limit, 0, 1000))
  };

  const decisions_billing = {
    base_credits: Math.round(clampNum(rdb.base_credits, DEFAULT_COEFF_CFG.decisions_billing.base_credits, 0, 100000)),
    multiplier: round2(clampNum(rdb.multiplier, DEFAULT_COEFF_CFG.decisions_billing.multiplier, 0, 100))
  };

  const sProv = cleanModelId(rsr.provider, 120) || "auto";
  const sMode = sProv === "auto" ? "auto" : (rsr.mode === "auto" ? "auto" : "manual");
  const search = {
    enabled: !!rsr.enabled,
    mode: sMode,
    provider: sProv,
    fallback: cleanModelId(rsr.fallback, 120) || "",
    base_credits: Math.round(clampNum(rsr.base_credits, DEFAULT_COEFF_CFG.search.base_credits, 0, 100000)),
    multiplier: round2(clampNum(rsr.multiplier, DEFAULT_COEFF_CFG.search.multiplier, 0, 100)),
    max_results: Math.round(clampNum(rsr.max_results, DEFAULT_COEFF_CFG.search.max_results, 1, 20)),
    max_tokens: Math.round(clampNum(rsr.max_tokens, DEFAULT_COEFF_CFG.search.max_tokens, 400, 12000))
  };

  const routing = {
    classifier_mode: rrt.classifier_mode === "local" ? "local" : "hybrid",
    allow_free_fallback: rrt.allow_free_fallback !== false
  };

  const guardrails = {
    enabled: !!rgr.enabled,
    max_chars: Math.round(clampNum(rgr.max_chars, DEFAULT_COEFF_CFG.guardrails.max_chars, 2000, 200000)),
    blocked_patterns: typeof rgr.blocked_patterns === "string" ? rgr.blocked_patterns.slice(0, 1000) : ""
  };

  const slots = {};
  for (const def of SLOT_DEFS) {
    const rawSlot = rsl[def.id] && typeof rsl[def.id] === "object" ? rsl[def.id] : {};
    let model = cleanModelId(rawSlot.model);
    if (!model) {
      if (def.id === "stt" && typeof lv.stt_model === "string" && lv.stt_model.trim()) model = lv.stt_model.trim();
      else if (def.id === "tts" && typeof lv.tts_model === "string" && lv.tts_model.trim()) model = lv.tts_model.trim();
      else model = def.defaultModel;
    }
    if (def.id === "stt" && /^deepgram:flux/i.test(model)) model = "deepgram:nova-3";
    const mode = rawSlot.mode === "manual" && model && model !== "auto"
      ? "manual"
      : (rawSlot.mode === "auto" || model === "auto" || !model ? "auto" : "manual");
    if (mode === "auto") model = "auto";
    let fallback = cleanModelId(rawSlot.fallback);
    if (!fallback && rawSlot.fallback === undefined) {
      if (def.id === "stt" && typeof lv.stt_fallback === "string" && lv.stt_fallback.trim()) fallback = lv.stt_fallback.trim();
      else if (def.id === "tts" && typeof lv.tts_fallback === "string" && lv.tts_fallback.trim()) fallback = lv.tts_fallback.trim();
      else fallback = def.defaultFallback;
    }
    if (def.id === "stt" && /^deepgram:flux/i.test(fallback)) fallback = "deepgram:nova-3";
    const max_price = normMaxPrice(rawSlot.max_price);
    slots[def.id] = { mode, model, fallback, max_price };
  }

  return { tier_multipliers, voice, image_billing, image_edit_billing, decisions_billing, search, routing, guardrails, slots };
}

export function invalidateCoeffCache() {}

/* Всегда читаем актуальную конфигурацию напрямую из D1, чтобы правки админа мгновенно
   применялись во всех изолятах Cloudflare Worker без 30-секундного устаревшего кеша. */
export async function getCoefficientsConfig(env) {
  let coeffRaw = null;
  let voiceRaw = null;
  try {
    const { results } = await env.DB.prepare(
      "SELECT key, value FROM app_config WHERE key IN (?, ?)"
    ).bind(COEFF_CFG_KEY, VOICE_CFG_KEY).all();
    for (const r of (results || [])) {
      try {
        if (r.key === COEFF_CFG_KEY) coeffRaw = JSON.parse(r.value);
        else if (r.key === VOICE_CFG_KEY) voiceRaw = JSON.parse(r.value);
      } catch {}
    }
  } catch (e) {
    logErr("coeff_read", e);
  }
  return normCoeffConfig(coeffRaw, voiceRaw);
}

export async function getTierTextMultiplier(env, tierId) {
  const cfg = await getCoefficientsConfig(env);
  const k = String(tierId || "basic").trim().toLowerCase();
  const map = cfg && cfg.tier_multipliers ? cfg.tier_multipliers : DEFAULT_COEFF_CFG.tier_multipliers;
  const v = Number(map[k]);
  return Number.isFinite(v) && v >= 0 ? v : 1;
}

export async function saveCoefficientsConfig(env, raw) {
  const prev = await getCoefficientsConfig(env);
  const mergedSlots = {};
  for (const def of SLOT_DEFS) {
    const prevSl = (prev.slots && prev.slots[def.id]) || {};
    const rawSl = (raw && raw.slots && raw.slots[def.id]) || {};
    mergedSlots[def.id] = Object.assign({}, prevSl, rawSl);
  }
  const merged = Object.assign({}, prev, raw || {}, {
    tier_multipliers: Object.assign({}, prev.tier_multipliers, (raw && raw.tier_multipliers) || {}),
    voice: Object.assign({}, prev.voice, (raw && raw.voice) || {}),
    image_billing: Object.assign({}, prev.image_billing, (raw && raw.image_billing) || {}),
    image_edit_billing: Object.assign({}, prev.image_edit_billing, (raw && raw.image_edit_billing) || {}),
    decisions_billing: Object.assign({}, prev.decisions_billing, (raw && raw.decisions_billing) || {}),
    search: Object.assign({}, prev.search, (raw && raw.search) || {}),
    routing: Object.assign({}, prev.routing, (raw && raw.routing) || {}),
    guardrails: Object.assign({}, prev.guardrails, (raw && raw.guardrails) || {}),
    slots: mergedSlots
  });
  const cfg = normCoeffConfig(merged, null);

  // Синхронизируем voice_billing, чтобы голосовой режим (/voice/stt, /voice/tts, /config) всегда использовал актуальные настройки
  const voiceMirror = {
    enabled: cfg.voice.enabled,
    stt_base: cfg.voice.stt_base,
    tts_per_100: cfg.voice.tts_per_100,
    multiplier: cfg.voice.multiplier,
    tts_speed: cfg.voice.tts_speed,
    stt_model: cfg.slots.stt.mode === "auto" ? "auto" : cfg.slots.stt.model,
    tts_model: cfg.slots.tts.mode === "auto" ? "auto" : cfg.slots.tts.model,
    stt_fallback: cfg.slots.stt.fallback || "",
    tts_fallback: cfg.slots.tts.fallback || "",
    voice_id: cfg.voice.voice_id,
    dg_voice: cfg.voice.dg_voice
  };

  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
    `).bind(COEFF_CFG_KEY, JSON.stringify(cfg)),
    env.DB.prepare(`
      INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
    `).bind(VOICE_CFG_KEY, JSON.stringify(voiceMirror))
  ]);

  return cfg;
}

let _seeded = false;

export async function ensureSeedModels(env) {
  if (_seeded) return;
  try {
    const flag = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(CATALOG_SEED_FLAG).first();
    if (flag) {
      const cnt = await env.DB.prepare("SELECT COUNT(*) AS c FROM system_models").first();
      if (cnt && Number(cnt.c) > 0) {
        _seeded = true;
        return;
      }
    }
    const now = Date.now();
    const ops = SEED_MODELS.map(m => {
      const pSort = computePriceSort(m.price_input, m.price_output, m.price_unit, m.is_free);
      return env.DB.prepare(`
        INSERT OR IGNORE INTO system_models
        (id, provider, type, name, price_input, price_output, price_unit, price_sort, is_free, status, source, price_manual, meta, last_seen_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'seed', 0, ?, ?, ?)
      `).bind(
        m.id, m.provider, m.type, m.name || m.id,
        m.price_input || 0, m.price_output || 0, m.price_unit || "1m_tokens",
        pSort, m.is_free ? 1 : 0,
        JSON.stringify(m.meta || {}), now, now
      );
    });
    ops.push(
      env.DB.prepare("INSERT OR REPLACE INTO app_config (key, value, updated_at) VALUES (?, '1', CURRENT_TIMESTAMP)").bind(CATALOG_SEED_FLAG)
    );
    await env.DB.batch(ops);
    _seeded = true;
  } catch (e) {
    logErr("catalog_seed", e);
  }
}

export async function listCatalogModels(env, opts = {}) {
  await ensureSeedModels(env);
  const where = [];
  const binds = [];
  if (opts.type && MODEL_TYPES.has(opts.type)) {
    where.push("type = ?");
    binds.push(opts.type);
  }
  if (opts.provider) {
    where.push("provider = ?");
    binds.push(String(opts.provider).trim().toLowerCase());
  }
  if (opts.onlyActive) {
    where.push("status = 'active'");
  }
  const sql = "SELECT id, provider, type, name, price_input, price_output, price_unit, price_sort, is_free, status, source, price_manual, meta, last_seen_at, updated_at FROM system_models" +
    (where.length ? " WHERE " + where.join(" AND ") : "") +
    " ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC, is_free DESC, price_sort ASC, id ASC";
  const stmt = binds.length ? env.DB.prepare(sql).bind(...binds) : env.DB.prepare(sql);
  const { results } = await stmt.all();
  return (results || []).map(r => {
    let meta = {};
    try { meta = JSON.parse(r.meta || "{}") || {}; } catch {}
    return {
      id: r.id,
      provider: r.provider,
      type: r.type,
      name: r.name || r.id,
      price_input: Number(r.price_input) || 0,
      price_output: Number(r.price_output) || 0,
      price_unit: r.price_unit || "1m_tokens",
      price_sort: Number(r.price_sort) || 0,
      is_free: !!Number(r.is_free),
      status: r.status === "deprecated" ? "deprecated" : "active",
      source: r.source || "seed",
      price_manual: !!Number(r.price_manual),
      meta,
      last_seen_at: Number(r.last_seen_at) || 0,
      updated_at: Number(r.updated_at) || 0
    };
  });
}

export async function getCatalogSyncMeta(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = ?").bind(CATALOG_SYNC_KEY).first();
    if (row && row.value) return JSON.parse(row.value);
  } catch {}
  return { last_sync_at: 0, providers: {}, counts: {} };
}

export function evaluateSlotWarnings(cfg, models) {
  const byId = new Map();
  for (const m of (models || [])) byId.set(m.id, m);

  const bySlot = {};
  const issues = [];
  const checkField = (slotId, slotLabel, field, idVal) => {
    if (!idVal || idVal === "auto") return null;
    const hit = byId.get(idVal);
    if (!hit) {
      const w = { slot: slotId, label: slotLabel, field, code: "missing", model: idVal, message: "Модель отсутствует в каталоге API" };
      issues.push(w);
      return w;
    }
    if (hit.status === "deprecated") {
      const w = { slot: slotId, label: slotLabel, field, code: "deprecated", model: idVal, message: "Модель устарела или пропала из API" };
      issues.push(w);
      return w;
    }
    return null;
  };

  for (const def of SLOT_DEFS) {
    const sl = (cfg.slots && cfg.slots[def.id]) || { mode: "auto", model: "auto", fallback: "" };
    const modelWarning = sl.mode === "manual" ? checkField(def.id, def.label, "model", sl.model) : null;
    const fallbackWarning = checkField(def.id, def.label, "fallback", sl.fallback);
    if (modelWarning || fallbackWarning) {
      bySlot[def.id] = { model: modelWarning, fallback: fallbackWarning };
    }
  }

  if (cfg.search && cfg.search.enabled) {
    const sw = cfg.search.provider !== "auto" ? checkField("search", "Поиск", "model", cfg.search.provider) : null;
    const sfw = checkField("search", "Поиск", "fallback", cfg.search.fallback);
    if (sw || sfw) bySlot.search = { model: sw, fallback: sfw };
  }

  return { bySlot, issues };
}

export async function upsertManualModel(env, body) {
  await ensureSeedModels(env);
  const id = cleanModelId(body && body.id, 140);
  if (!id || id === "auto" || !/^[a-zA-Z0-9._:/-]{2,140}$/.test(id)) {
    throw Object.assign(new Error("Некорректный ID модели (допустимы латиница, цифры, ., _, -, /, :)"), { status: 400 });
  }
  const provider = String((body && body.provider) || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);
  if (!provider) {
    throw Object.assign(new Error("Укажите провайдера"), { status: 400 });
  }
  const type = String((body && body.type) || "").trim().toLowerCase();
  if (!MODEL_TYPES.has(type)) {
    throw Object.assign(new Error("Некорректный тип модели (text, stt, tts, image, decision, search)"), { status: 400 });
  }
  const name = String((body && body.name) || id).trim().slice(0, 120) || id;
  const price_unit = PRICE_UNITS.has(body && body.price_unit) ? body.price_unit : (type === "image" ? "per_image" : (type === "stt" ? "per_min" : (type === "tts" ? "1k_chars" : (type === "search" ? "per_req" : "1m_tokens"))));
  const is_free = body && body.is_free ? 1 : 0;
  const price_input = is_free ? 0 : Math.max(0, Number(body && body.price_input) || 0);
  const price_output = is_free ? 0 : Math.max(0, Number(body && body.price_output) || 0);
  const price_sort = computePriceSort(price_input, price_output, price_unit, is_free);
  const note = String((body && body.note) || "").trim().slice(0, 160);
  const meta = note ? { note } : {};
  const now = Date.now();

  await env.DB.prepare(`
    INSERT INTO system_models
    (id, provider, type, name, price_input, price_output, price_unit, price_sort, is_free, status, source, price_manual, meta, last_seen_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'manual', 1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      provider = excluded.provider,
      type = excluded.type,
      name = excluded.name,
      price_input = excluded.price_input,
      price_output = excluded.price_output,
      price_unit = excluded.price_unit,
      price_sort = excluded.price_sort,
      is_free = excluded.is_free,
      status = 'active',
      price_manual = 1,
      meta = excluded.meta,
      updated_at = excluded.updated_at
  `).bind(id, provider, type, name, price_input, price_output, price_unit, price_sort, is_free, JSON.stringify(meta), now, now).run();

  return { id, provider, type, name, price_input, price_output, price_unit, price_sort, is_free: !!is_free, status: "active", source: "manual", price_manual: true, meta, last_seen_at: now, updated_at: now };
}

export async function updateCatalogModel(env, id, body) {
  await ensureSeedModels(env);
  const cur = await env.DB.prepare("SELECT * FROM system_models WHERE id = ?").bind(id).first();
  if (!cur) throw Object.assign(new Error("Модель не найдена"), { status: 404 });

  const name = body && typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : cur.name;
  const price_unit = body && PRICE_UNITS.has(body.price_unit) ? body.price_unit : cur.price_unit;
  const is_free = body && body.is_free !== undefined ? (body.is_free ? 1 : 0) : Number(cur.is_free);
  const price_input = is_free ? 0 : (body && body.price_input !== undefined ? Math.max(0, Number(body.price_input) || 0) : Number(cur.price_input));
  const price_output = is_free ? 0 : (body && body.price_output !== undefined ? Math.max(0, Number(body.price_output) || 0) : Number(cur.price_output));
  const price_sort = computePriceSort(price_input, price_output, price_unit, is_free);
  const status = body && (body.status === "active" || body.status === "deprecated") ? body.status : cur.status;
  const priceTouched = body && (body.price_input !== undefined || body.price_output !== undefined || body.price_unit !== undefined || body.is_free !== undefined);
  const price_manual = body && body.reset_manual_price ? 0 : (priceTouched ? 1 : Number(cur.price_manual));
  const now = Date.now();

  await env.DB.prepare(`
    UPDATE system_models
    SET name = ?, price_input = ?, price_output = ?, price_unit = ?, price_sort = ?, is_free = ?, status = ?, price_manual = ?, updated_at = ?
    WHERE id = ?
  `).bind(name, price_input, price_output, price_unit, price_sort, is_free, status, price_manual, now, id).run();

  return { id, provider: cur.provider, type: cur.type, name, price_input, price_output, price_unit, price_sort, is_free: !!is_free, status, source: cur.source, price_manual: !!price_manual, updated_at: now };
}

export async function deleteCatalogModel(env, id) {
  await ensureSeedModels(env);
  const cur = await env.DB.prepare("SELECT source FROM system_models WHERE id = ?").bind(id).first();
  if (!cur) throw Object.assign(new Error("Модель не найдена"), { status: 404 });
  if (cur.source !== "manual") {
    throw Object.assign(new Error("Удалить можно только вручную добавленную модель. Системную модель можно перевести в статус «Устарела»."), { status: 400 });
  }
  await env.DB.prepare("DELETE FROM system_models WHERE id = ?").bind(id).run();
  return { ok: true, id };
}

/* ---------- Синхронизация каталога с API провайдеров ---------- */

/* Искусственные нижние пороги цен отключены: используем точные цены OpenRouter как есть. */
export function knownImagePriceFloor() {
  return 0;
}

export function isImageEditCapable(m) {
  if (!m) return false;
  const meta = (m.meta && typeof m.meta === "object") ? m.meta : {};
  if (typeof meta.supports_input_references === "boolean") return meta.supports_input_references;
  if (Array.isArray(meta.input_modalities) && meta.input_modalities.length) {
    return meta.input_modalities.map(x => String(x || "").trim().toLowerCase()).includes("image");
  }
  if (typeof meta.modality === "string" && meta.modality.includes("->")) {
    return meta.modality.split("->")[0].toLowerCase().includes("image");
  }
  const prov = String(m.provider || "").toLowerCase();
  if (prov === "gemini") return true;
  if (prov === "openai") return !/^dall-e-3/i.test(String(m.id || ""));
  return false;
}

/* OpenRouter иногда кодирует фиксированную цену за 1 картинку в pricing.image_output
   как price_per_image / 4175 (USD за 1 токен). Отличаем её от «честных» цен за 1M токенов. */
export function tryRecoverOpenRouterFlatPerImage(perTokenUsd) {
  const p = Number(perTokenUsd);
  if (!Number.isFinite(p) || p <= 0 || p >= 0.001) return 0;
  const per1M = p * 1e6;
  const isExactPer1M = Math.abs(per1M - Math.round(per1M * 1000) / 1000) < 1e-6;
  const perImg4175 = p * 4175;
  const roundedImg = Math.round(perImg4175 * 100000) / 100000;
  if (!isExactPer1M && roundedImg >= 0.001 && Math.abs(perImg4175 - roundedImg) < 1e-7) {
    return roundedImg;
  }
  return 0;
}

export function estimatePerImageFromTokenRate(_modelId, priceInput1M, priceOutput1M, isImageOutputToken) {
  const pi = Math.max(0, Number(priceInput1M) || 0);
  const po = Math.max(0, Number(priceOutput1M) || 0);
  if (isImageOutputToken && po > 0) {
    const outTokens = po < 20 ? 4175 : 1680;
    return roundPrice((pi * 500 + po * outTokens) / 1e6);
  }
  if (po >= 15) {
    return roundPrice((pi * 500 + po * 1290) / 1e6);
  }
  return 0;
}

export function isOpenRouterChatOnlyImageModel(modelId) {
  return /^openai\/gpt-5(?:\.\d+)?-image/i.test(String(modelId || "").trim());
}

export function isOpenRouterImagesOnlyModel(modelId, meta) {
  const id = String(modelId || "").trim();
  if (isOpenRouterChatOnlyImageModel(id)) return false;
  const outMod = Array.isArray(meta)
    ? meta
    : (meta && Array.isArray(meta.output_modalities) ? meta.output_modalities : []);
  if (outMod.includes("image") && !outMod.includes("text")) return true;
  return /(?:^|\/)(?:muse-image|flux(?:\.|[-_ ]|\d|$)|seedream|riverflow|gpt-image-|imagen|qwen-image|hy-image|grok-imagine|minimax-[a-z0-9-]*image|mai-image|recraft|krea|ideogram|stable-diffusion|sdxl|dall-e)/i.test(id);
}

export function resolveOpenRouterImageEndpoint(modelId, meta) {
  if (meta && typeof meta === "object" && !Array.isArray(meta)) {
    if (meta.image_endpoint === "images") return "images";
    if (meta.image_endpoint === "chat") return "chat";
  }
  if (isOpenRouterChatOnlyImageModel(modelId)) return "chat";
  if (isOpenRouterImagesOnlyModel(modelId, meta)) return "images";
  return "chat";
}

function extractModalityList(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .map(x => (typeof x === "string" ? x : (x && typeof x.type === "string" ? x.type : "")))
    .map(x => x.trim().toLowerCase())
    .filter(Boolean);
}

function roundPrice(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 0.0001) return Number(n.toFixed(6));
  return Number(n.toPrecision(4));
}

function parseOpenRouterEntry(m, forcedType) {
  const id = cleanModelId(m && m.id, 140);
  if (!id) return null;
  const name = String((m && m.name) || id).trim().slice(0, 120);
  const arch = (m && m.architecture) || {};
  const parseModStr = (str, side) => {
    const parts = String(str || "").split("->");
    const raw = side === "in" ? parts[0] : (parts[1] || "");
    return raw.split(/[+,/\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
  };
  const archIn = extractModalityList(arch.input_modalities);
  const topIn = extractModalityList(m && m.input_modalities);
  const inMod = Array.from(new Set(
    (archIn.length ? archIn : (topIn.length ? topIn : parseModStr(arch.modality, "in"))).filter(Boolean)
  ));
  const archOut = extractModalityList(arch.output_modalities);
  const topOut = extractModalityList(m && m.output_modalities);
  const outMod = Array.from(new Set(
    (archOut.length ? archOut : (topOut.length ? topOut : parseModStr(arch.modality, "out"))).filter(Boolean)
  ));
  let type = forcedType || "text";
  if (!forcedType) {
    if (outMod.includes("decisions")) type = "decision";
    else if (outMod.includes("transcription")) type = "stt";
    else if (outMod.includes("speech")) type = "tts";
    else if (outMod.includes("image")) type = "image";
    else type = "text";
  }

  const pr = (m && m.pricing) || {};
  const rawPrompt = Number(pr.prompt);
  const rawComp = Number(pr.completion);
  const rawReason = Number(pr.internal_reasoning);
  const rawImg = Number(pr.image);
  const rawImgOut = Number(pr.image_output ?? pr.output_image);
  const rawImgTok = Number(pr.image_token);
  const rawAudio = Number(pr.audio ?? pr.input_audio);
  const rawAudioOut = Number(pr.audio_output ?? pr.output_audio);
  const rawReq = Number(pr.request);
  const rawWebSearch = Number(pr.web_search);
  const isDynamic = (Number.isFinite(rawPrompt) && rawPrompt < 0) ||
    (Number.isFinite(rawComp) && rawComp < 0) ||
    id === "openrouter/auto";

  const pPrompt = Math.max(0, Number.isFinite(rawPrompt) ? rawPrompt : 0);
  const pComp = Math.max(0, Number.isFinite(rawComp) ? rawComp : 0);
  const pReason = Math.max(0, Number.isFinite(rawReason) ? rawReason : 0);
  const pImg = Math.max(0, Number.isFinite(rawImg) ? rawImg : 0);
  const pImgOut = Math.max(0, Number.isFinite(rawImgOut) ? rawImgOut : 0);
  const pImgTok = Math.max(0, Number.isFinite(rawImgTok) ? rawImgTok : 0);
  const pAudio = Math.max(0, Number.isFinite(rawAudio) ? rawAudio : 0);
  const pAudioOut = Math.max(0, Number.isFinite(rawAudioOut) ? rawAudioOut : 0);
  const pReq = Math.max(0, Number.isFinite(rawReq) ? rawReq : 0);
  const pWebSearch = Math.max(0, Number.isFinite(rawWebSearch) ? rawWebSearch : 0);

  let price_input = 0;
  let price_output = 0;
  let price_unit = "1m_tokens";
  let imagePriceUnknown = false;
  let imageOutputPerToken = false;
  const PER_TOKEN_THRESHOLD = 0.001;

  if (isDynamic) {
    price_input = -1;
    price_output = -1;
    price_unit = type === "image" ? "per_image" : "1m_tokens";
  } else if (type === "image") {
    const isMultimodalText = outMod.includes("text");
    price_unit = "per_image";
    if (pImgOut > 0 && pImgOut < PER_TOKEN_THRESHOLD) {
      const recoveredFlat = tryRecoverOpenRouterFlatPerImage(pImgOut);
      if (recoveredFlat > 0) {
        // OpenRouter передаёт фиксированную цену за картинку как price_per_image / 4175
        price_unit = "per_image";
        price_input = roundPrice(recoveredFlat);
        price_output = 0;
      } else {
        // Реальная цена за 1 токен изображения (например 0.0000016 = $1.60/1M)
        price_unit = "1m_tokens";
        const inTokUsd = pPrompt > 0 ? pPrompt : (pImg > 0 && pImg < PER_TOKEN_THRESHOLD ? pImg : 0);
        price_input = roundPrice(inTokUsd * 1e6);
        price_output = roundPrice(pImgOut * 1e6);
        imageOutputPerToken = true;
      }
    } else if (pImgOut >= PER_TOKEN_THRESHOLD) {
      price_input = roundPrice(pImgOut);
    } else if (pImgTok > 0) {
      const recoveredFlat = tryRecoverOpenRouterFlatPerImage(pImgTok);
      if (recoveredFlat > 0) {
        price_unit = "per_image";
        price_input = roundPrice(recoveredFlat);
        price_output = 0;
      } else {
        price_unit = "1m_tokens";
        price_input = roundPrice(pPrompt * 1e6);
        price_output = roundPrice(pImgTok * 1e6);
        imageOutputPerToken = true;
      }
    } else if (pReq > 0) {
      price_input = roundPrice(pReq);
    } else if (pImg >= PER_TOKEN_THRESHOLD && !isMultimodalText) {
      // Для image-only моделей (FLUX/Seedream) pricing.image >= $0.001 отражает цену генерации;
      // для multimodal (Gemini/GPT) pricing.image — это цена ВХОДНОГО фото, её нельзя принимать за генерацию.
      price_input = roundPrice(pImg);
    } else if (pComp >= 15 / 1e6) {
      // Completion >= $15/1M характерен для моделей, где image-output токены включены в completion
      price_unit = "1m_tokens";
      price_input = roundPrice(pPrompt * 1e6);
      price_output = roundPrice(pComp * 1e6);
    } else if (pImg >= PER_TOKEN_THRESHOLD) {
      price_input = roundPrice(pImg);
    } else if (pPrompt > 0 || pComp > 0 || pReason > 0 || (pImg > 0 && pImg < PER_TOKEN_THRESHOLD)) {
      price_unit = "1m_tokens";
      const inTokUsd = pPrompt > 0 ? pPrompt : (pImg > 0 && pImg < PER_TOKEN_THRESHOLD ? pImg : 0);
      price_input = roundPrice(inTokUsd * 1e6);
      price_output = roundPrice(Math.max(pComp, pReason) * 1e6);
      imagePriceUnknown = !/:free$/i.test(id) && price_output < 15;
    } else {
      price_input = 0;
      imagePriceUnknown = !/:free$/i.test(id);
    }
  } else if (type === "stt") {
    if (pAudio > 0) {
      price_input = roundPrice(pAudio * 60);
      price_unit = "per_min";
    } else if (pReq > 0) {
      price_input = roundPrice(pReq);
      price_unit = "per_req";
    } else if (pPrompt > 0 || pComp > 0 || pReason > 0) {
      price_input = roundPrice(pPrompt * 1e6);
      price_output = roundPrice(Math.max(pComp, pReason) * 1e6);
      price_unit = "1m_tokens";
    } else {
      price_unit = "per_min";
    }
  } else if (type === "tts") {
    if (pAudioOut > 0) {
      price_input = roundPrice(pAudioOut);
      price_unit = "1k_chars";
    } else if (pAudio > 0) {
      price_input = roundPrice(pAudio);
      price_unit = "1k_chars";
    } else if (pReq > 0) {
      price_input = roundPrice(pReq);
      price_unit = "per_req";
    } else if (pPrompt > 0 || pComp > 0 || pReason > 0) {
      price_input = roundPrice(pPrompt * 1e6);
      price_output = roundPrice(Math.max(pComp, pReason) * 1e6);
      price_unit = "1m_tokens";
    } else {
      price_unit = "1k_chars";
    }
  } else {
    // Для текстовых / reasoning-моделей учитываем max(completion, internal_reasoning),
    // чтобы thinking-токены не проскакивали мимо max_price
    if (pPrompt > 0 || pComp > 0 || pReason > 0) {
      price_input = roundPrice(pPrompt * 1e6);
      price_output = roundPrice(Math.max(pComp, pReason) * 1e6);
      price_unit = "1m_tokens";
    } else if (pReq > 0) {
      price_input = roundPrice(pReq);
      price_unit = "per_req";
    } else if (pWebSearch > 0) {
      price_input = roundPrice(pWebSearch);
      price_unit = "per_req";
    } else if (pImg > 0) {
      price_input = roundPrice(pImg);
      price_unit = "per_image";
    } else if (pAudio > 0) {
      price_input = roundPrice(pAudio * 60);
      price_unit = "per_min";
    } else {
      price_unit = "1m_tokens";
    }
  }

  // Image-модель считается бесплатной ТОЛЬКО по явному суффиксу :free (у платных image-моделей prompt/completion часто = 0)
  const is_free = isDynamic
    ? 0
    : (type === "image"
      ? (/:free$/i.test(id) ? 1 : 0)
      : ((/:free$/i.test(id) || (pPrompt === 0 && pComp === 0 && pReason === 0 && pImg === 0 && pImgOut === 0 && pImgTok === 0 && pAudio === 0 && pAudioOut === 0 && pReq === 0 && pWebSearch === 0)) ? 1 : 0));
  let price_sort = computePriceSort(price_input, price_output, price_unit, is_free);
  // Для изображений ставим модели с фиксированной ценой за картинку выше моделей с ценой за 1M токенов
  if (type === "image" && price_unit === "1m_tokens" && !is_free && price_sort < DYNAMIC_PRICE_SORT - 1000) {
    price_sort = Number((price_sort + 1000).toFixed(6));
  }
  const meta = {};
  if (isDynamic) meta.dynamic_price = true;
  if (imagePriceUnknown) meta.image_price_unknown = true;
  if (imageOutputPerToken) meta.image_output_per_token = true;
  if (m && m.context_length) meta.context_length = Number(m.context_length) || 0;
  if (inMod.length) meta.input_modalities = inMod;
  if (outMod.length) meta.output_modalities = outMod;
  if (typeof arch.modality === "string" && arch.modality.trim()) meta.modality = arch.modality.trim();
  if (type === "image" && !meta.image_endpoint) meta.image_endpoint = resolveOpenRouterImageEndpoint(id, meta);

  return { id, provider: "openrouter", type, name, price_input, price_output, price_unit, price_sort, is_free, meta };
}

async function fetchJsonSafe(url, headers) {
  try {
    const r = await fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) return { ok: false, status: r.status, data: null };
    const j = await r.json();
    return { ok: true, status: r.status, data: j };
  } catch (e) {
    return { ok: false, status: 0, error: e && e.message ? e.message : "network" };
  }
}

async function batchUpsertApiModels(env, list, now, preservePositivePrice = false) {
  if (!list.length) return;
  const CHUNK = 75;
  const sql = preservePositivePrice
    ? `INSERT INTO system_models
       (id, provider, type, name, price_input, price_output, price_unit, price_sort, is_free, status, source, price_manual, meta, last_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'api', 0, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         provider = excluded.provider,
         type = CASE WHEN system_models.source = 'manual' THEN system_models.type ELSE excluded.type END,
         name = CASE WHEN excluded.name != '' THEN excluded.name ELSE system_models.name END,
         status = 'active',
         source = CASE WHEN system_models.source = 'manual' THEN 'manual' ELSE 'api' END,
         meta = excluded.meta,
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at`
    : `INSERT INTO system_models
       (id, provider, type, name, price_input, price_output, price_unit, price_sort, is_free, status, source, price_manual, meta, last_seen_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'api', 0, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         provider = excluded.provider,
         type = CASE WHEN system_models.source = 'manual' THEN system_models.type ELSE excluded.type END,
         name = CASE WHEN excluded.name != '' THEN excluded.name ELSE system_models.name END,
         price_input = CASE WHEN system_models.price_manual = 1 THEN system_models.price_input ELSE excluded.price_input END,
         price_output = CASE WHEN system_models.price_manual = 1 THEN system_models.price_output ELSE excluded.price_output END,
         price_unit = CASE WHEN system_models.price_manual = 1 THEN system_models.price_unit ELSE excluded.price_unit END,
         price_sort = CASE WHEN system_models.price_manual = 1 THEN system_models.price_sort ELSE excluded.price_sort END,
         is_free = CASE WHEN system_models.price_manual = 1 THEN system_models.is_free ELSE excluded.is_free END,
         status = 'active',
         source = CASE WHEN system_models.source = 'manual' THEN 'manual' ELSE 'api' END,
         meta = excluded.meta,
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at`;

  for (let i = 0; i < list.length; i += CHUNK) {
    const slice = list.slice(i, i + CHUNK);
    const ops = slice.map(m =>
      env.DB.prepare(sql).bind(
        m.id, m.provider, m.type, m.name || m.id,
        m.price_input || 0, m.price_output || 0, m.price_unit || "1m_tokens",
        m.price_sort || 0, m.is_free ? 1 : 0,
        JSON.stringify(m.meta || {}), now, now
      )
    );
    await env.DB.batch(ops);
  }
}

export async function syncModelCatalog(env) {
  await ensureSeedModels(env);
  const now = Date.now();
  const providersReport = {};

  // 1. OpenRouter (поддерживает автоцены и все модальности: text, image, speech/tts, transcription/stt, decisions)
  try {
    const orKey = getProviderSecret(env, "openrouter");
    const headers = {};
    if (orKey) headers.Authorization = "Bearer " + orKey;
    if (env.APP_URL) {
      headers["HTTP-Referer"] = env.APP_URL;
      headers["X-Title"] = "AI Chat";
    }
    const [rText, rImg, rImgApi, rTts, rStt, rDec] = await Promise.all([
      fetchJsonSafe("https://openrouter.ai/api/v1/models", headers),
      fetchJsonSafe("https://openrouter.ai/api/v1/models?output_modalities=image", headers),
      fetchJsonSafe("https://openrouter.ai/api/v1/images/models", headers),
      fetchJsonSafe("https://openrouter.ai/api/v1/models?output_modalities=speech", headers),
      fetchJsonSafe("https://openrouter.ai/api/v1/models?output_modalities=transcription", headers),
      fetchJsonSafe("https://openrouter.ai/api/v1/models?output_modalities=decisions", headers)
    ]);

    const seen = new Map();
    const ingest = (res, forcedType) => {
      if (!res || !res.ok || !res.data) return 0;
      const arr = Array.isArray(res.data.data) ? res.data.data : [];
      let n = 0;
      for (const raw of arr) {
        const parsed = parseOpenRouterEntry(raw, forcedType);
        if (!parsed) continue;
        // Специализированные модальности (stt/tts/image/decision) имеют приоритет над общим text
        if (!seen.has(parsed.id) || forcedType) {
          seen.set(parsed.id, parsed);
          n++;
        }
      }
      return n;
    };

    const nText = ingest(rText, null);
    const nImg = ingest(rImg, "image");
    const nTts = ingest(rTts, "tts");
    const nStt = ingest(rStt, "stt");
    const nDec = ingest(rDec, "decision");

    const imagesApiIds = new Set();
    if (rImgApi && rImgApi.ok && rImgApi.data && Array.isArray(rImgApi.data.data)) {
      for (const raw of rImgApi.data.data) {
        const id = cleanModelId(raw && raw.id, 140);
        if (!id) continue;
        imagesApiIds.add(id);
        const supportsParamRef = Boolean(raw.supported_parameters && raw.supported_parameters.input_references != null);
        const arch = (raw && raw.architecture) || {};
        const archIn = extractModalityList(arch.input_modalities);
        const topIn = extractModalityList(raw && raw.input_modalities);
        const inMod = Array.from(new Set((archIn.length ? archIn : topIn).filter(Boolean)));
        const archOut = extractModalityList(arch.output_modalities);
        const topOut = extractModalityList(raw && raw.output_modalities);
        const outMod = Array.from(new Set((archOut.length ? archOut : topOut).filter(Boolean)));
        const supportsRef = supportsParamRef || inMod.includes("image");
        if (seen.has(id)) {
          const existing = seen.get(id);
          existing.type = "image";
          existing.meta = existing.meta && typeof existing.meta === "object" ? existing.meta : {};
          existing.meta.image_endpoint = "images";
          existing.meta.supports_input_references = supportsRef;
          if ((!Array.isArray(existing.meta.input_modalities) || !existing.meta.input_modalities.length) && inMod.length) {
            existing.meta.input_modalities = inMod;
          }
          if ((!Array.isArray(existing.meta.output_modalities) || !existing.meta.output_modalities.length) && outMod.length) {
            existing.meta.output_modalities = outMod;
          }
        } else {
          const parsed = parseOpenRouterEntry(raw, "image");
          if (parsed) {
            parsed.meta = parsed.meta && typeof parsed.meta === "object" ? parsed.meta : {};
            parsed.meta.image_endpoint = "images";
            parsed.meta.supports_input_references = supportsRef;
            seen.set(parsed.id, parsed);
          }
        }
      }
      if (imagesApiIds.size > 0) {
        for (const entry of seen.values()) {
          if (entry.type === "image" && !imagesApiIds.has(entry.id)) {
            entry.meta = entry.meta && typeof entry.meta === "object" ? entry.meta : {};
            entry.meta.image_endpoint = isOpenRouterImagesOnlyModel(entry.id, entry.meta) ? "images" : "chat";
          }
        }
      }
    }

    const allOr = Array.from(seen.values());
    if (allOr.length > 0) {
      await batchUpsertApiModels(env, allOr, now, false);
      // Удаляем пропавшие из API OpenRouter не-ручные модели (если основной список успешно загрузился)
      if (rText.ok && nText > 20) {
        await env.DB.prepare(
          "DELETE FROM system_models WHERE provider = 'openrouter' AND source != 'manual' AND type != 'search' AND last_seen_at < ?"
        ).bind(now).run();
      }
      providersReport.openrouter = { ok: true, count: allOr.length, text: nText, image: nImg, images_api: imagesApiIds.size, tts: nTts, stt: nStt, decision: nDec };
    } else {
      providersReport.openrouter = { ok: false, error: rText.error || ("HTTP " + (rText.status || 0)) };
    }
  } catch (e) {
    logErr("catalog_sync_openrouter", e);
    providersReport.openrouter = { ok: false, error: e && e.message ? e.message : "error" };
  }

  // 2. Google Gemini (если задан GEMINI_API_KEY; цены сохраняются из seed/ручного ввода)
  const gemKey = getProviderSecret(env, "gemini");
  if (gemKey) {
    try {
      const r = await fetchJsonSafe("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { "x-goog-api-key": gemKey });
      if (r.ok && r.data && Array.isArray(r.data.models)) {
        const list = [];
        for (const m of r.data.models) {
          const id = String(m.name || "").replace(/^models\//, "").trim();
          if (!id || /embedding|aqa|bisociat|learnlm/i.test(id)) continue;
          const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
          if (!methods.includes("generateContent") && !/imagen|image|tts/i.test(id)) continue;
          let type = "text";
          let price_unit = "1m_tokens";
          if (/imagen|image/i.test(id)) { type = "image"; price_unit = "per_image"; }
          else if (/tts/i.test(id)) { type = "tts"; price_unit = "1m_tokens"; }
          list.push({
            id,
            provider: "gemini",
            type,
            name: String(m.displayName || id).slice(0, 120),
            price_input: 0,
            price_output: 0,
            price_unit,
            price_sort: computePriceSort(0, 0, price_unit, 0),
            is_free: 0,
            meta: { context_length: Number(m.inputTokenLimit) || 0 }
          });
        }
        if (list.length > 0) {
          await batchUpsertApiModels(env, list, now, true);
          await env.DB.prepare(
            "DELETE FROM system_models WHERE provider = 'gemini' AND source = 'api' AND last_seen_at < ?"
          ).bind(now).run();
        }
        providersReport.gemini = { ok: true, count: list.length };
      } else {
        providersReport.gemini = { ok: false, error: r.error || ("HTTP " + (r.status || 0)) };
      }
    } catch (e) {
      logErr("catalog_sync_gemini", e);
      providersReport.gemini = { ok: false, error: "error" };
    }
  }

  // 3. Groq (если задан GROQ_API_KEY)
  const groqKey = getProviderSecret(env, "groq");
  if (groqKey) {
    try {
      const r = await fetchJsonSafe("https://api.groq.com/openai/v1/models", { Authorization: "Bearer " + groqKey });
      if (r.ok && r.data && Array.isArray(r.data.data)) {
        const list = [];
        for (const m of r.data.data) {
          const id = cleanModelId(m && m.id, 140);
          if (!id || /guard|safeguard|prompt-guard/i.test(id)) continue;
          let type = "text";
          let price_unit = "1m_tokens";
          if (/whisper/i.test(id)) { type = "stt"; price_unit = "per_min"; }
          else if (/tts|orpheus|playai/i.test(id)) { type = "tts"; price_unit = "1k_chars"; }
          list.push({
            id,
            provider: "groq",
            type,
            name: id,
            price_input: 0,
            price_output: 0,
            price_unit,
            price_sort: computePriceSort(0, 0, price_unit, 0),
            is_free: 0,
            meta: { context_length: Number(m.context_window) || 0 }
          });
        }
        if (list.length > 0) {
          await batchUpsertApiModels(env, list, now, true);
          await env.DB.prepare(
            "DELETE FROM system_models WHERE provider = 'groq' AND source = 'api' AND last_seen_at < ?"
          ).bind(now).run();
        }
        providersReport.groq = { ok: true, count: list.length };
      } else {
        providersReport.groq = { ok: false, error: r.error || ("HTTP " + (r.status || 0)) };
      }
    } catch (e) {
      logErr("catalog_sync_groq", e);
      providersReport.groq = { ok: false, error: "error" };
    }
  }

  // 4. OpenAI (если задан OPENAI_API_KEY)
  const oaiKey = getProviderSecret(env, "openai");
  if (oaiKey) {
    try {
      const r = await fetchJsonSafe("https://api.openai.com/v1/models", { Authorization: "Bearer " + oaiKey });
      if (r.ok && r.data && Array.isArray(r.data.data)) {
        const list = [];
        for (const m of r.data.data) {
          const id = cleanModelId(m && m.id, 140);
          if (!id || !/^(gpt-|o1|o3|o4|whisper|tts-|dall-e|chatgpt-4o)/i.test(id)) continue;
          if (/realtime|audio-preview|instruct|search-preview/i.test(id)) continue;
          let type = "text";
          let price_unit = "1m_tokens";
          if (/transcribe|^whisper/i.test(id)) { type = "stt"; price_unit = "per_min"; }
          else if (/tts/i.test(id)) { type = "tts"; price_unit = "1k_chars"; }
          else if (/image|dall-e/i.test(id)) { type = "image"; price_unit = "per_image"; }
          list.push({
            id,
            provider: "openai",
            type,
            name: id,
            price_input: 0,
            price_output: 0,
            price_unit,
            price_sort: computePriceSort(0, 0, price_unit, 0),
            is_free: 0,
            meta: {}
          });
        }
        if (list.length > 0) {
          await batchUpsertApiModels(env, list, now, true);
          await env.DB.prepare(
            "DELETE FROM system_models WHERE provider = 'openai' AND source = 'api' AND last_seen_at < ?"
          ).bind(now).run();
        }
        providersReport.openai = { ok: true, count: list.length };
      } else {
        providersReport.openai = { ok: false, error: r.error || ("HTTP " + (r.status || 0)) };
      }
    } catch (e) {
      logErr("catalog_sync_openai", e);
      providersReport.openai = { ok: false, error: "error" };
    }
  }

  // Удаляем ранее накопленные не-ручные устаревшие модели (manual-записи админа не трогаем)
  await env.DB.prepare(
    "DELETE FROM system_models WHERE status = 'deprecated' AND source != 'manual'"
  ).run();

  // Подсчитываем итоги по каталогу
  const { results: cntRows } = await env.DB.prepare(
    "SELECT status, COUNT(*) AS c FROM system_models GROUP BY status"
  ).all();
  const counts = { active: 0, deprecated: 0, total: 0 };
  for (const r of (cntRows || [])) {
    const c = Number(r.c) || 0;
    if (r.status === "deprecated") counts.deprecated += c;
    else counts.active += c;
    counts.total += c;
  }

  const syncMeta = {
    last_sync_at: now,
    providers: providersReport,
    counts
  };
  await env.DB.prepare(`
    INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
  `).bind(CATALOG_SYNC_KEY, JSON.stringify(syncMeta)).run();

  return syncMeta;
}

export async function maybeSyncCatalogDaily(env) {
  try {
    const meta = await getCatalogSyncMeta(env);
    if (!meta.last_sync_at || Date.now() - Number(meta.last_sync_at) >= DAILY_SYNC_MS) {
      return await syncModelCatalog(env);
    }
  } catch (e) {
    logErr("catalog_daily_sync", e);
  }
  return null;
}

export async function isCatalogModelAllowed(env, modelId, type) {
  await ensureSeedModels(env);
  if (!modelId || modelId === "auto") return true;
  const row = await env.DB.prepare("SELECT id, type FROM system_models WHERE id = ?").bind(modelId).first();
  if (!row) return false;
  return !type || row.type === type;
}
