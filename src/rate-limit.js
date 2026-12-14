const rate = new Map();
export function rateLimit(key, limit = 90, windowMs = 60_000) {
  const current = rate.get(key), now = Date.now();
  if (!current || current.reset < now) { rate.set(key, { count: 1, reset: now + windowMs }); return; }
  current.count += 1;
  if (current.count > limit) throw Object.assign(new Error('Слишком много запросов'), { status: 429 });
}
