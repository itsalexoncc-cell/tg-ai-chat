/* Необязательный лимитер: работает только если в wrangler добавлен ratelimit-биндинг RATE_LIMITER, иначе ничего не ограничивает */
export async function rateLimited(env, key) {
  try {
    if (!env.RATE_LIMITER || typeof env.RATE_LIMITER.limit !== "function") return false;
    const r = await env.RATE_LIMITER.limit({ key });
    return !!r && r.success === false;
  } catch { return false; }
}
