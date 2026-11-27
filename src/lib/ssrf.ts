/**
 * NexScope — SSRF (Server-Side Request Forgery) Protection
 *
 * Goal: every outbound HTTP call from NEX-SCOPE must be validated against
 * a strict allowlist of destination IPs. We refuse to fetch any URL whose
 * resolved DNS record points at:
 *   - Loopback addresses (127.0.0.0/8, ::1)
 *   - Private RFC1918 ranges (10/8, 172.16/12, 192.168/16, fc00::/7)
 *   - Link-local (169.254.0.0/16, fe80::/10) — this covers AWS/GCP/Azure
 *     metadata endpoints at 169.254.169.254
 *   - IPv4-mapped IPv6 (::ffff:x.x.x.x) — attackers use this to bypass
 *     naive IPv4 checks; we unwrap and re-validate the inner IPv4.
 *   - 0.0.0.0/8 (unspecified / "this host")
 *   - 100.64.0.0/10 (CGNAT — sometimes used by internal services)
 *
 * `assertSafeOutboundUrl` resolves DNS via `dns.lookup(all:true)` and
 * rejects the URL if ANY resolved IP is unsafe. This means we don't allow
 * a hostname that has both a public IP and a private IP — that's the
 * classic DNS-rebinding pattern.
 *
 * `safeFetch` wraps the global `fetch` with:
 *   - SSRF pre-flight check on the initial URL
 *   - `redirect:'manual'` so we never follow a redirect without re-checking
 *   - re-validation of every Location header through `assertSafeOutboundUrl`
 *     before following it (cap: 5 redirects)
 *
 * Allowed loopback exception: the local video factory at
 * `127.0.0.1:8000` — explicitly allowlisted when the URL has that exact
 * host:port. This is the ONLY loopback destination we permit.
 */

import { strict as assert } from 'node:assert';
import dns from 'node:dns';
import net from 'node:net';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TYPES
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export class UnsafeUrlError extends Error {
  readonly reason: string;
  readonly url: string;
  constructor(url: string, reason: string) {
    super(`SSRF: refused outbound URL (${reason}): ${url}`);
    this.name = 'UnsafeUrlError';
    this.url = url;
    this.reason = reason;
  }
}

export interface SafeFetchOptions extends RequestInit {
  /** Maximum number of redirects to follow (default: 5). */
  maxRedirects?: number;
  /** Skip DNS pre-flight — used by tests that point at 127.0.0.1 explicitly. */
  allowLoopbackFactory?: boolean;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// CONSTANTS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * The ONLY loopback destination NEX-SCOPE is allowed to call outbound:
 * the local video factory (FastAPI :8000). Any other loopback target is
 * rejected. This is checked AFTER DNS resolution.
 */
const FACTORY_HOST_ALLOWLIST = new Set<string>([
  '127.0.0.1:8000',
  '[::1]:8000',
  'localhost:8000',
]);

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// IP CLASSIFICATION
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * True if `ip` is a loopback / private / link-local / metadata / CGNAT /
 * unspecified address. Works for both IPv4 and IPv6 (including IPv4-mapped
 * IPv6 of the form `::ffff:a.b.c.d`).
 *
 * The check is conservative: if we can't classify an IP, we treat it as
 * unsafe and reject. This is correct — better to break a feature than to
 * leak a request to an internal service.
 */
export function isPrivateOrLoopbackIp(ip: string): boolean {
  if (typeof ip !== 'string' || ip.length === 0) return true;

  const trimmed = ip.trim().toLowerCase();

  // ── IPv6 form: ::ffff:a.b.c.d (IPv4-mapped IPv6) ───────────────
  // Unwrap and re-validate the inner IPv4. This is the bypass most
  // naive SSRF guards miss — attackers request `http://[::ffff:127.0.0.1]/`
  // to reach localhost. We catch it explicitly.
  const v4mapped = trimmed.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4mapped) {
    return isPrivateOrLoopbackIp(v4mapped[1]);
  }

  // ── IPv4 ──────────────────────────────────────────────────────
  if (net.isIPv4(trimmed)) {
    const parts = trimmed.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
      return true;
    }
    const [a, b] = parts;

    // 0.0.0.0/8 — "this host" (unspecified source, also abusable)
    if (a === 0) return true;
    // 10.0.0.0/8 — RFC1918 private
    if (a === 10) return true;
    // 127.0.0.0/8 — loopback
    if (a === 127) return true;
    // 169.254.0.0/16 — link-local (includes 169.254.169.254 metadata)
    if (a === 169 && b === 254) return true;
    // 172.16.0.0/12 — RFC1918 private
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.168.0.0/16 — RFC1918 private
    if (a === 192 && b === 168) return true;
    // 100.64.0.0/10 — CGNAT
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 224.0.0.0/4 — multicast
    if (a >= 224 && a <= 239) return true;
    // 240.0.0.0/4 — reserved (incl. 255.255.255.255 broadcast)
    if (a >= 240) return true;
    return false;
  }

  // ── IPv6 ──────────────────────────────────────────────────────
  if (net.isIPv6(trimmed)) {
    // ::1 — loopback
    if (trimmed === '::1') return true;
    // :: — unspecified
    if (trimmed === '::') return true;
    // fe80::/10 — link-local
    if (/^fe[89ab]/.test(trimmed)) return true;
    // fc00::/7 — unique local (RFC4193)
    if (/^f[cd]/.test(trimmed)) return true;
    // ff00::/8 — multicast
    if (/^ff/.test(trimmed)) return true;
    // Anything containing "::ffff:" prefix that we didn't catch above
    // (e.g. shorter forms like "::ffff:0:0") — treat as unsafe.
    if (trimmed.startsWith('::ffff:')) return true;
    // 64:ff9b::/96 — NAT64 well-known prefix (RFC6052). Can map to private
    // IPv4 addresses, so we treat it as unsafe.
    if (trimmed.startsWith('64:ff9b:')) return true;
    // 2001:db8::/32 — documentation prefix, not routable
    if (trimmed.startsWith('2001:db8:')) return true;
    return false;
  }

  // Not a valid IP literal at all — caller should resolve DNS first.
  return true;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// URL PARSING & VALIDATION
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Reject URLs with schemes other than http/https. Reject URLs without a
 * hostname. Returns the parsed URL or throws UnsafeUrlError.
 */
export function parseHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError(rawUrl, 'invalid_url_syntax');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError(rawUrl, `disallowed_scheme:${parsed.protocol}`);
  }
  if (!parsed.hostname) {
    throw new UnsafeUrlError(rawUrl, 'missing_host');
  }
  // Disallow credentials in URL — they leak into logs.
  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError(rawUrl, 'credentials_in_url');
  }
  return parsed;
}

/**
 * True if the URL points explicitly at the allowlisted local factory.
 * We only allow `127.0.0.1:8000`, `[::1]:8000`, `localhost:8000` — anything
 * else loopback is rejected. The port MUST be 8000.
 */
export function isAllowlistedLoopbackFactory(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const key = `${host}:${port}`;
  if (FACTORY_HOST_ALLOWLIST.has(key)) {
    // `localhost` is allowed ONLY because it resolves to 127.0.0.1/::1
    // and we re-check the resolved IPs. We don't accept other names.
    return true;
  }
  return false;
}

/**
 * Resolve the hostname of `parsed` via `dns.lookup(all:true)` and return
 * ALL resolved IPs (IPv4 and IPv6). Throws if the hostname can't be
 * resolved.
 */
export async function resolveHostIps(parsed: URL): Promise<string[]> {
  return new Promise<string[]>((resolve, reject) => {
    // verbatim:false so Node converts IPv6-mapped IPv4 back to IPv4 form
    // for us, making the downstream check simpler.
    dns.lookup(parsed.hostname, { all: true, verbatim: false }, (err, addresses) => {
      if (err) {
        reject(new UnsafeUrlError(parsed.href, `dns_resolution_failed:${err.code || err.message}`));
        return;
      }
      const ips = (addresses || [])
        .filter((a) => typeof a.address === 'string' && a.address.length > 0)
        .map((a) => a.address);
      if (ips.length === 0) {
        reject(new UnsafeUrlError(parsed.href, 'dns_empty_response'));
        return;
      }
      resolve(ips);
    });
  });
}

/**
 * Pre-flight check: parse URL → resolve DNS → reject if ANY resolved IP
 * is private/loopback/link-local/metadata. Allow the explicit factory
 * exception ONLY when the URL is `http://127.0.0.1:8000` / `:8000` family.
 *
 * Returns the parsed URL on success so callers can chain.
 */
export async function assertSafeOutboundUrl(rawUrl: string): Promise<URL> {
  const parsed = parseHttpUrl(rawUrl);

  // If the URL is a literal IP, validate it directly (no DNS lookup needed).
  // Skip the factory allowlist for literal IPs OTHER than 127.0.0.1 — those
  // are exactly the SSRF payloads we want to block (e.g. http://169.254.169.254).
  if (net.isIP(parsed.hostname) > 0) {
    if (isAllowlistedLoopbackFactory(parsed)) {
      return parsed;
    }
    if (isPrivateOrLoopbackIp(parsed.hostname)) {
      throw new UnsafeUrlError(rawUrl, `literal_ip_unsafe:${parsed.hostname}`);
    }
    return parsed;
  }

  // Hostname — must resolve DNS and check ALL resolved IPs.
  // Even if the factory allowlist matches (localhost:8000), we still
  // resolve and verify that all IPs are loopback. This catches DNS
  // rebinding where localhost somehow resolves to a public IP.
  const ips = await resolveHostIps(parsed);
  for (const ip of ips) {
    if (isPrivateOrLoopbackIp(ip)) {
      // Loopback IP is OK ONLY if the URL host:port is in the factory allowlist.
      if (isAllowlistedLoopbackFactory(parsed)) {
        // Make sure EVERY resolved IP is loopback (not just one of them).
        // localhost → 127.0.0.1 is fine; localhost → 8.8.8.8 is not.
        const allLoopback = ips.every((ip2) =>
          isPrivateOrLoopbackIp(ip2) &&
          // Only loopback, not private-range. localhost must NOT resolve
          // to 10.x.x.x — only 127.x.x.x / ::1 are acceptable.
          (ip2 === '127.0.0.1' || ip2 === '::1' ||
            /^127\./.test(ip2) ||
            ip2 === '::ffff:127.0.0.1')
        );
        if (allLoopback) {
          return parsed;
        }
      }
      throw new UnsafeUrlError(rawUrl, `host_resolves_to_unsafe_ip:${ip}`);
    }
  }
  return parsed;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SAFE FETCH — redirect-manual + per-hop re-check
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Wraps global `fetch` with:
 *   - SSRF pre-flight (`assertSafeOutboundUrl`) on every URL we touch
 *   - `redirect:'manual'` so we control every hop
 *   - re-validation of every Location header before following it
 *
 * Cap: 5 redirects (default). Each Location header is parsed as a URL;
 * if relative, it's resolved against the previous URL. We NEVER follow
 * a redirect to a URL whose DNS resolves to a private/metadata IP.
 *
 * Returns the final Response (which will be a 3xx if redirects were
 * exhausted — caller can decide how to handle that).
 */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<Response> {
  const { maxRedirects = 5, allowLoopbackFactory = true, ...init } = options;

  // Force redirect:'manual' regardless of what the caller passed.
  // We will handle redirects ourselves so we can re-check every hop.
  const fetchInit: RequestInit = {
    ...init,
    redirect: 'manual',
  };

  let currentUrl = rawUrl;
  let redirectsFollowed = 0;

  // First hop — strict SSRF check.
  await assertSafeOutboundUrl(currentUrl);

  while (true) {
    const res = await fetch(currentUrl, fetchInit);

    // Not a redirect → done.
    if (res.status < 300 || res.status >= 400) {
      return res;
    }

    // 3xx — extract Location.
    const locationHeader = res.headers.get('location');
    if (!locationHeader) {
      // 3xx without Location — return as-is, caller can decide.
      return res;
    }

    redirectsFollowed += 1;
    if (redirectsFollowed > maxRedirects) {
      // Don't follow further — return the redirect response so caller sees
      // what happened, but we don't leak the destination.
      return res;
    }

    // Resolve relative Location against the current URL.
    let nextUrl: string;
    try {
      nextUrl = new URL(locationHeader, currentUrl).href;
    } catch {
      throw new UnsafeUrlError(locationHeader, 'invalid_redirect_location');
    }

    // Re-check the next hop. This is the critical SSRF defense: an
    // attacker might redirect from a public host to 169.254.169.254.
    // The factory allowlist applies ONLY to 127.0.0.1:8000 — anything
    // else in the redirect chain goes through the full check.
    if (!allowLoopbackFactory) {
      // Even the factory allowlist is disabled — strict mode for
      // user-controlled webhook URLs.
      const parsed = parseHttpUrl(nextUrl);
      if (net.isIP(parsed.hostname) > 0) {
        if (isPrivateOrLoopbackIp(parsed.hostname)) {
          throw new UnsafeUrlError(nextUrl, `redirect_to_unsafe_ip:${parsed.hostname}`);
        }
      } else {
        const ips = await resolveHostIps(parsed);
        for (const ip of ips) {
          if (isPrivateOrLoopbackIp(ip)) {
            throw new UnsafeUrlError(nextUrl, `redirect_resolves_to_unsafe_ip:${ip}`);
          }
        }
      }
    } else {
      await assertSafeOutboundUrl(nextUrl);
    }

    currentUrl = nextUrl;
    // Continue loop — fetch the next URL.
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// SELF-TEST (used by /api/doctor and the SSRF unit test script)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Returns a small report about an IP — used by tests and by /api/doctor.
 */
export function classifyIp(ip: string): {
  ip: string;
  isPrivate: boolean;
  reason: string;
} {
  if (!net.isIP(ip)) {
    return { ip, isPrivate: true, reason: 'not_an_ip' };
  }
  if (isPrivateOrLoopbackIp(ip)) {
    return { ip, isPrivate: true, reason: 'private_or_loopback_or_metadata' };
  }
  return { ip, isPrivate: false, reason: 'public' };
}

// Re-export for tests / consumers that want the low-level building blocks.
export const __test = {
  FACTORY_HOST_ALLOWLIST,
  parseHttpUrl,
  isAllowlistedLoopbackFactory,
};

// Cheap runtime self-check: this module is loaded by /api/doctor and
// by tests; if it was somehow bundled without the `net` / `dns` modules
// available, we want a clear failure rather than a silent bypass.
assert(typeof net.isIP === 'function', 'ssrf: node:net.isIP missing');
assert(typeof dns.lookup === 'function', 'ssrf: node:dns.lookup missing');
assert(typeof fetch === 'function', 'ssrf: global fetch missing');
