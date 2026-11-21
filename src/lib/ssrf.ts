/**
 * NexScope — SSRF guard for outbound URLs (automations/dispatch, webhooks).
 *
 * Blocks:
 *  - non-http(s) protocols (file:, gopher:, ftp:, …)
 *  - private / link-local / loopback / metadata IP ranges
 *      10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, ::1, fc00::/7
 *  - internal hostnames (localhost, *.local, *.internal, *.lan)
 *  - userinfo in URL (user:pass@host)
 *
 * EXCEPTIONS (allowlist): the local video factory
 *      http://127.0.0.1:8000  /  http://localhost:8000
 * which is the sanctioned bridge to YOUTUBE-AUTOMATION.
 *
 * NOTE: static check only — no DNS resolution here. A hostname that
 * resolves to a private IP at runtime (DNS rebinding) is not caught;
 * for the mesh/webhook surface the operator controls the targets, so
 * static validation + allowlist is the accepted trade-off.
 */

import { isIP } from 'node:net';

const FACTORY_HOSTS = new Set(['127.0.0.1', 'localhost']);

export interface SsrfResult {
  ok: boolean;
  reason?: string;
  safeUrl?: URL;
  /** true when the URL is the sanctioned local factory endpoint */
  isFactory?: boolean;
}

function isPrivateIPv4(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10) return true;                       // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true;          // 192.168.0.0/16
  if (a === 169 && b === 254) return true;          // 169.254.0.0/16 link-local (incl. cloud metadata)
  if (a === 127) return true;                       // loopback v4
  if (a === 0) return true;                         // 0.0.0.0/8
  return false;
}

function isPrivateIPv6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === '::1' || h === '::') return true;
  if (h.startsWith('fc') || h.startsWith('fd')) return true; // fc00::/7 unique-local
  if (h.startsWith('fe80')) return true;                     // link-local
  return false;
}

export function assertSafeOutboundUrl(rawUrl: string): SsrfResult {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'URL inválida' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `Protocolo ${url.protocol} no permitido (solo http/https)` };
  }

  if (url.username || url.password) {
    return { ok: false, reason: 'URL con userinfo (user:pass@) no permitida' };
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  // Fábrica local: excepción documentada (YOUTUBE-AUTOMATION en :8000).
  const isFactoryHost = FACTORY_HOSTS.has(host) && url.port === '8000';
  if (isFactoryHost) {
    return { ok: true, safeUrl: url, isFactory: true };
  }

  if (host === 'localhost' || host.endsWith('.localhost')) {
    return { ok: false, reason: 'Host localhost no permitido (excepto fábrica :8000)' };
  }
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) {
    return { ok: false, reason: 'Hostname interno no permitido' };
  }

  const ip = isIP(host);
  if (ip === 4 && isPrivateIPv4(host)) {
    return { ok: false, reason: `IP privada/link-local no permitida: ${host}` };
  }
  if (ip === 6 && isPrivateIPv6(host)) {
    return { ok: false, reason: `IP privada v6 no permitida: ${host}` };
  }

  // Public cloud metadata by hostname (defensive — also covered by 169.254 range)
  if (host === 'metadata.google.internal' || host.endsWith('.internal')) {
    return { ok: false, reason: 'Hostname de metadata interna no permitido' };
  }

  return { ok: true, safeUrl: url };
}
