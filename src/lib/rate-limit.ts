/**
 * NexScope — In-memory rate limiter (per key: IP + email bucket).
 *
 * Fixed-window counter with automatic expiry. Good enough for single-
 * instance SQLite deployments (PM2 / Docker / standalone). For multi-
 * instance deployments swap the Map for Redis — the API is intentionally
 * tiny so that swap is 10 lines.
 *
 * Used by: /api/auth/login, /api/auth/register (5 attempts / 15 min).
 */

interface RateLimitEntry {
  count: number;
  windowStart: number;
  ttlMs: number;
}

const store = new Map<string, RateLimitEntry>();

// Lazy cleanup: every N inserts sweep expired entries to avoid unbounded growth.
let insertsSinceSweep = 0;
const SWEEP_INTERVAL = 100;

function sweep(now: number): void {
  for (const [key, entry] of store) {
    if (now - entry.windowStart >= entry.ttlMs) store.delete(key);
  }
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Consume one attempt from the bucket identified by `key`.
 * @param key     stable bucket id, e.g. `login:1.2.3.4:user@mail.com`
 * @param limit   max attempts per window (e.g. 5)
 * @param windowMs window length in ms (e.g. 15 * 60_000)
 */
export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();

  if (++insertsSinceSweep >= SWEEP_INTERVAL) {
    insertsSinceSweep = 0;
    sweep(now);
  }

  const entry = store.get(key);
  if (!entry || now - entry.windowStart >= windowMs) {
    store.set(key, { count: 1, windowStart: now, ttlMs: windowMs });
    return { allowed: true, remaining: limit - 1, retryAfterSec: 0 };
  }

  if (entry.count >= limit) {
    const retryAfterSec = Math.ceil((entry.windowStart + windowMs - now) / 1000);
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  entry.count += 1;
  return {
    allowed: true,
    remaining: limit - entry.count,
    retryAfterSec: 0,
  };
}

/** Extract best-effort client IP from Next request headers. */
export function clientIpFrom(headers: Headers): string {
  return (
    headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    headers.get('x-real-ip') ||
    'unknown'
  );
}
