export const ALLOWED_ORIGIN = "https://itsalexoncc-cell.github.io";
export const APP_URL = "https://itsalexoncc-cell.github.io/tg-ai-chat/";
export const DEV_APP_URL = "https://itsalexoncc-cell.github.io/tg-ai-chat-dev/";
export const CORS_METHODS = "GET, POST, PUT, DELETE, OPTIONS";

/* Возвращает адрес Mini App для текущего окружения (env.APP_URL или dev/prod по GITHUB_BRANCH) с завершающим '/'. */
export function getAppUrl(env) {
  const raw = env && typeof env.APP_URL === "string" ? env.APP_URL.trim() : "";
  if (raw) return raw.replace(/\/+$/, "") + "/";
  if (env && String(env.GITHUB_BRANCH || "").trim() === "dev") return DEV_APP_URL;
  return APP_URL;
}

/* ---------- базовый системный промпт и настройки уведомлений админа ---------- */
export const SYSTEM_PROMPT_KEY = "system_prompt";
export const SYSTEM_PROMPT_MAX = 4000;
export const ADMIN_NOTIFY_KEY = "admin_notify";
export const DEF_CODE_REQ_TEXT = "Заявка на получение кода быстрой настройки";

/* ---------- сезонное оформление (автоподхват *.css из папки themes/ на GitHub) ---------- */
export const GITHUB_REPO = "itsalexoncc-cell/tg-ai-chat";
export const THEME_DIR = "themes";
export const SEASON_THEME_KEY = "seasonal_theme";
export const THEMES_CACHE_KEY = "seasonal_themes_cache";
export const THEME_FILE_RE = /^(?:themes\/[a-z0-9_-]{1,50}\.css|theme-[a-z0-9_-]{1,50}\.css)$/i;
export const THEME_DIR_BASENAME_RE = /^[a-z0-9_-]{1,50}\.css$/i;
export const THEME_ROOT_BASENAME_RE = /^theme-[a-z0-9_-]{1,50}\.css$/i;
export const THEME_EFFECTS = new Set([
  "none", "snow", "petals", "leaves", "stars", "rain",
  "halloween", "easter", "solstice"
]);

/* ---------- рассылки ---------- */
export const MAX_MEDIA = 10;
export const PHOTO_MAX = 10 * 1024 * 1024;
export const VIDEO_MAX = 45 * 1024 * 1024;
export const CAPTION_MAX = 1024;
export const TEXT_MAX = 4000;
export const CHUNK = 10;            // сколько пользователей обрабатываем параллельно
export const MSG_PER_SEC = 25;      // запас от лимита Telegram (~30 сообщений/с)
export const BATCH_DEFAULT = 20;    // пользователей за один вызов /run (укладывается в 50 подзапросов бесплатного плана)
export const DEFAULT_CUSTOM_EMOJI_SET = "ruvchat";
export const CUSTOM_EMOJI_SET_RE = /^[a-zA-Z0-9_]{1,64}$/;
export const CUSTOM_EMOJI_ID_RE = /^-?\d{1,30}$/;
export const MAX_ENTITIES = 100;
export const BROADCAST_DRAFT_KEY = "broadcast_draft";

/* ---------- приветственный бонус и промокоды ---------- */
export const WELCOME_BONUS_CREDITS = 200000;
export const WELCOME_BONUS_TEXT = "Заявка на приветственный бонус 200 000 токенов";
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/* ---------- AI Gateway и баланс VEYRA Credits ---------- */
export const PROXY_MAX_BODY = 30 * 1024 * 1024;
export const HOLD_AMOUNT = 2000;
export const STALE_HOLD_MS = 600000;
export const PARSE_MAX = 2 * 1024 * 1024;     // тело больше этого размера не разбирается целиком (вложения)
export const BIG_BODY_EST_TOKENS = 20000;     // оценка входа для больших запросов с вложениями
export const DEFAULT_OUT_EST = 2000;          // оценка вывода, если клиент не передал max_tokens

/* ---------- отправка файлов ---------- */
export const FILE_SEND_MAX = 25 * 1024 * 1024;

/* ---------- пакеты кредитов, Telegram Stars и финансы ---------- */
export const PACKAGES_CONFIG_KEY = "credit_packages";
export const TIERS_CONFIG_KEY = "tier_pricing";
export const STAR_USD_RATE_KEY = "star_usd_rate";
export const PROVIDER_WALLET_KEY = "provider_wallet";
export const DEFAULT_STAR_USD_RATE = 0.013;

export const DEFAULT_PACKAGES = [
  { id: "pack_200k", title: "Стартовый", credits: 200000, stars: 50, badge: "Базовый", active: true },
  { id: "pack_500k", title: "Оптимальный", credits: 500000, stars: 100, badge: "Популярный", active: true },
  { id: "pack_1500k", title: "Про", credits: 1500000, stars: 250, badge: "Выгода 17%", active: true },
  { id: "pack_5000k", title: "Максимум", credits: 5000000, stars: 750, badge: "Выгода 40%", active: true }
];

export const TIER_MIN_TOKENS = 200000;
export const TIER_MAX_TOKENS = 5000000;
export const TIER_STEP_TOKENS = 50000;
export const TIER_MAX_DISCOUNT = 0.10;

export const FREE_DAILY_LIMIT = 5000;
export const FREE_WEEKLY_LIMIT = 15000;
export const VALID_TIERS = new Set(["free", "basic", "pro", "ultra", "infinity"]);
export const ALL_TIERS = {
  free:     { id: "free",     title: "Free",          dailyLimit: FREE_DAILY_LIMIT, weeklyLimit: FREE_WEEKLY_LIMIT },
  basic:    { id: "basic",    title: "Basic",         baseRate: 6 },
  pro:      { id: "pro",      title: "Pro",           baseRate: 15 },
  ultra:    { id: "ultra",    title: "Ultra",         baseRate: 60 },
  infinity: { id: "infinity", title: "Бесконечность", adminOnly: true }
};
export const HIDDEN_WALLET_TX_TYPES = ["admin_debit", "admin_tier", "admin_unlimited", "admin_limited"];

export const CREDIT_TIERS = {
  basic: { id: "basic", title: "Basic", desc: "Базовые модели", badge: "", baseRate: 6 },
  pro: { id: "pro", title: "Pro", desc: "Быстрые и стабильные модели", badge: "Популярный", baseRate: 15 },
  ultra: { id: "ultra", title: "Ultra", desc: "Флагманские модели", badge: "", baseRate: 60 }
};

export const DEFAULT_TIER_PRICING = {
  min_tokens: TIER_MIN_TOKENS,
  max_tokens: TIER_MAX_TOKENS,
  step_tokens: TIER_STEP_TOKENS,
  max_discount: TIER_MAX_DISCOUNT,
  free_daily_limit: FREE_DAILY_LIMIT,
  free_weekly_limit: FREE_WEEKLY_LIMIT,
  tiers: {
    basic: { id: "basic", title: "Basic", desc: "Базовые модели", badge: "", baseRate: 6 },
    pro: { id: "pro", title: "Pro", desc: "Быстрые и стабильные модели", badge: "Популярный", baseRate: 15 },
    ultra: { id: "ultra", title: "Ultra", desc: "Флагманские модели", badge: "", baseRate: 60 }
  }
};

export function calcTierPrice(tierId, rawTokens, pricingCfg) {
  const cfg = pricingCfg && typeof pricingCfg === "object" ? pricingCfg : DEFAULT_TIER_PRICING;
  const tiersMap = (cfg.tiers && typeof cfg.tiers === "object") ? cfg.tiers : CREDIT_TIERS;
  const key = String(tierId || "").trim().toLowerCase();
  const tier = tiersMap[key] || CREDIT_TIERS[key];
  if (!tier) return null;
  const minT = Math.max(10000, Math.round(Number(cfg.min_tokens) || TIER_MIN_TOKENS));
  const maxT = Math.max(minT, Math.round(Number(cfg.max_tokens) || TIER_MAX_TOKENS));
  const stepT = Math.max(1000, Math.round(Number(cfg.step_tokens) || TIER_STEP_TOKENS));
  const maxDisc = Math.max(0, Math.min(0.8, Number(cfg.max_discount != null ? cfg.max_discount : TIER_MAX_DISCOUNT) || 0));
  const tokens = Number(rawTokens);
  if (
    !Number.isInteger(tokens) ||
    tokens < minT ||
    tokens > maxT ||
    (tokens - minT) % stepT !== 0
  ) {
    return null;
  }
  const steps = tokens / stepT;
  const span = maxT - minT;
  const discount = span > 0 ? (maxDisc * (tokens - minT) / span) : 0;
  const rate = Math.max(0.1, Number(tier.baseRate) || 1);
  const stars = Math.max(1, Math.ceil(steps * rate * (1 - discount)));
  return { tier: tier.id || key, title: tier.title || key, tokens, stars, discount };
}

/* ---------- отзывы и предложения ---------- */
export const FEEDBACK_TYPES = new Set(["review", "idea", "bug", "code"]);
export const FEEDBACK_MAX_LEN = 2000;
export const FEEDBACK_COOLDOWN_MS = 30000;

/* ---------- патчер GitHub ---------- */
export const PATCH_MAX_OPS = 60;
export const PATCH_MAX_FILES = 30;
export const PATCH_ALLOWED_PATH_RE = /^(index\.html|README\.md|theme-[a-z0-9_-]{1,50}\.css|themes\/[a-z0-9_-]{1,50}\.css|(?:css|js)\/[a-z0-9._-]{1,60}\.(?:css|js))$/i;
export const PATCH_PROTECTED_DELETE = new Set(["index.html", "js/core.js", "js/admin.js", "js/init.js", "css/core.css"]);

/* ---------- облачная синхронизация ---------- */
export const SYNC_SETTINGS_MAX = 200 * 1024;
export const SYNC_CHAT_MAX = 400 * 1024;
export const SYNC_MAX_CHATS = 100;
export const SYNC_TOMBSTONE_TTL = 30 * 86400000;
