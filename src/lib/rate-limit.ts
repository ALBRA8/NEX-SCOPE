/**
 * NexScope — IP-based rate limiter with TRUST_PROXY awareness.
 *
 * Design:
 *   - In-process Map<key, number[]> of request timestamps within the
 *     rolling window. FIFO eviction when the Map exceeds MAX_KEYS (1000)
 *     to bound memory in long-running processes.
 *   - The "key" is composed of (actionNamespace, ip, email?) — so
 *     `login:127.0.0.1:user@example.com` and
 *     `register:127.0.0.1:user@example.com` are tracked separately.
 *   - IP extraction:
 *       * If TRUST_PROXY=true (env), trust the leftmost public IP in
 *         `x-forwarded-for`. This is the standard convention behind a
 *         known reverse proxy (Caddy, Nginx, Cloudflare).
 *       * Otherwise, ignore X-Forwarded-For entirely and fall back to
 *         the Next.js `request.ip` (set by the Node server) or the
 *         socket address.
 *     This prevents spoofing via XFF when NEX-SCOPE runs without a
 *     trusted proxy in front.
 *
 * Usage:
 *   const ip = getClientIp(request);
 *   const allowed = checkRateLimit(`login:${ip}:${email}`, 5, 15 * 60 * 1000);
 *   if (!allowed) return NextResponse.json({error:'too many attempts'}, {status:429, headers:{'Retry-After': String(allowed.retryAfterSec)}});
 */

import type { NextRequest } from 'next/server';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CONSTANTS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const MAX_KEYS = 1000; // Bound memory in long-running processes.
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// STATE (per-process in-memory)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Note: this is per-process. If NEX-SCOPE ever runs with multiple
// Node workers (cluster mode), each worker has its own counter — the
// effective limit becomes `limit * numWorkers`. For the current
// standalone single-worker deployment this is fine. If we move to
// multi-worker, swap this Map for an external store (Redis).

const buckets = new Map<string, number[]>();

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// IP EXTRACTION
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Decide whether `ip` is a private/loopback address. We use this to
 * filter out private IPs from X-Forwarded-For (the leftmost public IP
 * is the real client when behind a trusted proxy).
 */
function isPrivateIp(ip: string): boolean {
  if (!ip) return true;
  // Cheap check — full classification lives in src/lib/ssrf.ts but we
  // duplicate the minimal logic here to avoid a circular import.
  if (/^127\./.test(ip)) return true;
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^169\.254\./.test(ip)) return true;
  if (/^0\./.test(ip)) return true;
  if (ip === '::1' || ip === '::') return true;
  if (/^fe[89ab]/i.test(ip)) return true;
  if (/^f[cd]/i.test(ip)) return true;
  if (/^::ffff:/.test(ip)) {
    // IPv4-mapped IPv6 — unwrap.
    const inner = ip.slice('::ffff:'.length);
    return isPrivateIp(inner);
  }
  return false;
}

/**
 * Extract the client IP from a Next.js request.
 *
 * If `TRUST_PROXY=true` is set in the environment:
 *   - Read `x-forwarded-for`, take the LEFTMOST PUBLIC IP.
 *   - If all XFF IPs are private (or XFF is missing), fall back to
 *     `request.ip` or `'unknown'`.
 *
 * If `TRUST_PROXY` is not 'true':
 *   - Ignore `x-forwarded-for` entirely (it's client-controllable and
 *     MUST NOT be trusted without a known proxy in front).
 *   - Use `request.ip` (Next.js sets this from the socket) or fall
 *     back to `'unknown'`.
 *
 * Returning 'unknown' is intentional — it lets the rate limiter still
 * apply a single bucket to all anonymous traffic rather than bypassing
 * the limit entirely.
 */
export function getClientIp(request: NextRequest | Request): string {
  if (TRUST_PROXY) {
    const xff = request.headers.get('x-forwarded-for');
    if (xff) {
      // XFF can be a comma-separated list: "client, proxy1, proxy2".
      // The leftmost PUBLIC IP is the real client.
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      for (const candidate of parts) {
        if (!isPrivateIp(candidate)) {
          return candidate;
        }
      }
      // All XFF entries are private — fall through to request.ip.
    }
  }
  // Next.js types `ip` on NextRequest but it's only populated when
  // running behind a proxy that sets it. In standalone mode without
  // a proxy, request.ip is undefined.
  const reqAny = request as NextRequest & { ip?: string };
  if (reqAny.ip && typeof reqAny.ip === 'string') {
    return reqAny.ip;
  }
  return 'unknown';
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CORE: ROLLING-WINDOW CHECK
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
  remaining: number;
  limit: number;
}

/**
 * Returns {allowed:true, remaining, ...} if the caller is under the
 * limit; otherwise {allowed:false, retryAfterSec, remaining:0, ...}.
 *
 * Side-effect: records the current timestamp on `key` (only when allowed).
 * We do NOT record rejected requests — that would let an attacker
 * self-extend their own ban by hammering the endpoint.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  const cutoff = now - windowMs;

  // Get or create bucket; evict old timestamps.
  let bucket = buckets.get(key);
  if (bucket) {
    // Drop timestamps outside the rolling window.
    if (bucket.length > 0 && bucket[0] < cutoff) {
      // Find the first index inside the window.
      let i = 0;
      while (i < bucket.length && bucket[i] < cutoff) i++;
      bucket = i === 0 ? bucket : bucket.slice(i);
      buckets.set(key, bucket);
    }
  } else {
    bucket = [];
    buckets.set(key, bucket);

    // Bound the Map size — FIFO eviction of the oldest key.
    if (buckets.size > MAX_KEYS) {
      const firstKey = buckets.keys().next().value;
      if (firstKey) buckets.delete(firstKey);
    }
  }

  if (bucket.length >= limit) {
    // Denied — compute retry-after based on the oldest timestamp in window.
    const oldestInWindow = bucket[0];
    const retryAfterMs = Math.max(0, oldestInWindow + windowMs - now);
    return {
      allowed: false,
      retryAfterSec: Math.ceil(retryAfterMs / 1000),
      remaining: 0,
      limit,
    };
  }

  // Allowed — record this attempt.
  bucket.push(now);
  return {
    allowed: true,
    retryAfterSec: 0,
    remaining: limit - bucket.length,
    limit,
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// HELPERS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Convenience wrapper for auth endpoints: rate-limits by IP+email with
 * a sensible default (5 attempts per 15 minutes).
 *
 * Returns null if the request is allowed (no action needed), or a
 * NextResponse-ready 429 object if it should be rejected.
 */
export function rateLimitAuth(
  request: NextRequest | Request,
  action: 'login' | 'register',
  email: string,
  limit = 5,
  windowMs = 15 * 60 * 1000
): { allowed: true } | { allowed: false; retryAfterSec: number; limit: number } {
  const ip = getClientIp(request);
  const key = `${action}:${ip}:${(email || '').toLowerCase()}`;
  const result = checkRateLimit(key, limit, windowMs);
  if (result.allowed) return { allowed: true };
  return { allowed: false, retryAfterSec: result.retryAfterSec, limit: result.limit };
}

/**
 * Test-only: clear all rate-limit state. Used by unit tests.
 */
export function __resetRateLimitForTests(): void {
  buckets.clear();
}

/**
 * Test-only: inspect the current bucket for `key`. Used by unit tests.
 */
export function __getBucketForTests(key: string): number[] | undefined {
  return buckets.get(key);
}

// Expose for tests / doctor endpoint introspection.
export const __rateLimitInternals = {
  MAX_KEYS,
  TRUST_PROXY,
  buckets,
  isPrivateIp,
};
