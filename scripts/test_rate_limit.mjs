#!/usr/bin/env node
/**
 * NEX-SCOPE — Rate limit unit tests.
 *
 * Verifies:
 *   1. checkRateLimit allows up to `limit` requests in a window.
 *   2. The (limit+1)-th request is denied with a positive retryAfterSec.
 *   3. getClientIp honors X-Forwarded-For ONLY when TRUST_PROXY=true.
 *   4. With TRUST_PROXY unset, XFF is ignored and the socket IP is used.
 *   5. The leftmost PUBLIC IP from XFF is picked (private IPs skipped).
 *
 * Run: node --experimental-strip-types scripts/test_rate_limit.mjs
 */

import assert from 'node:assert/strict';

const rl = await import('../src/lib/rate-limit.ts');
const {
  checkRateLimit,
  getClientIp,
  rateLimitAuth,
  __resetRateLimitForTests,
  __rateLimitInternals,
} = rl;

let passed = 0;
let failed = 0;

function pass(name) { passed += 1; console.log(`  [PASS] ${name}`); }
function fail(name, err) { failed += 1; console.error(`  [FAIL] ${name}: ${err?.message || err}`); }

async function test(name, fn) {
  try { await fn(); pass(name); } catch (err) { fail(name, err); }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

await test('allows up to limit requests in window', () => {
  __resetRateLimitForTests();
  for (let i = 0; i < 5; i++) {
    const r = checkRateLimit('test:allow', 5, 60_000);
    assert.equal(r.allowed, true, `attempt ${i + 1} should be allowed`);
  }
});

await test('denies the (limit+1)-th request', () => {
  __resetRateLimitForTests();
  for (let i = 0; i < 5; i++) checkRateLimit('test:deny', 5, 60_000);
  const r = checkRateLimit('test:deny', 5, 60_000);
  assert.equal(r.allowed, false);
  assert.ok(r.retryAfterSec > 0, 'retryAfterSec should be positive');
  assert.equal(r.remaining, 0);
});

await test('isolates buckets by key (per-IP+email)', () => {
  __resetRateLimitForTests();
  for (let i = 0; i < 5; i++) checkRateLimit('login:1.2.3.4:victim@x.com', 5, 60_000);
  // Same IP, different email -> different bucket
  const r2 = checkRateLimit('login:1.2.3.4:other@x.com', 5, 60_000);
  assert.equal(r2.allowed, true);
  // Same email, different IP -> different bucket
  const r3 = checkRateLimit('login:5.6.7.8:victim@x.com', 5, 60_000);
  assert.equal(r3.allowed, true);
});

await test('expired timestamps are evicted from the bucket', async () => {
  __resetRateLimitForTests();
  // Use a 1ms window — the timestamps expire almost immediately.
  checkRateLimit('test:expire', 1, 1);
  // Wait 5ms so the previous timestamp falls outside the window.
  await new Promise((r) => setTimeout(r, 5));
  const r = checkRateLimit('test:expire', 1, 1);
  assert.equal(r.allowed, true, 'expired entries should not count');
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// getClientIp — TRUST_PROXY behavior
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function mockReq({ xff, ip } = {}) {
  const headers = new Headers();
  if (xff) headers.set('x-forwarded-for', xff);
  return {
    headers,
    ip,
  };
}

// We need to read TRUST_PROXY at the time of import, so the test
// runs with whatever the env was set to BEFORE import. We'll just
// check what the lib saw and assert the corresponding behavior.
const tp = __rateLimitInternals.TRUST_PROXY;
console.log(`  [INFO] TRUST_PROXY at import time = ${tp}`);

if (tp) {
  await test('TRUST_PROXY=true: honors X-Forwarded-For, picks leftmost public IP', () => {
    const req = mockReq({ xff: '8.8.8.8, 10.0.0.1, 127.0.0.1' });
    const ip = getClientIp(req);
    assert.equal(ip, '8.8.8.8');
  });

  await test('TRUST_PROXY=true: skips private IPs in XFF, picks first public', () => {
    const req = mockReq({ xff: '10.0.0.1, 127.0.0.1, 1.1.1.1' });
    const ip = getClientIp(req);
    assert.equal(ip, '1.1.1.1');
  });

  await test('TRUST_PROXY=true: falls back to request.ip if all XFF are private', () => {
    const req = mockReq({ xff: '10.0.0.1, 127.0.0.1', ip: '203.0.113.5' });
    const ip = getClientIp(req);
    assert.equal(ip, '203.0.113.5');
  });
} else {
  await test('TRUST_PROXY=false: ignores X-Forwarded-For, uses request.ip', () => {
    // Spoofed XFF — should be ignored.
    const req = mockReq({ xff: '8.8.8.8, 1.1.1.1', ip: '127.0.0.1' });
    const ip = getClientIp(req);
    assert.equal(ip, '127.0.0.1', 'should NOT trust XFF without TRUST_PROXY');
  });

  await test('TRUST_PROXY=false: returns "unknown" if no request.ip', () => {
    const req = mockReq({ xff: '8.8.8.8' });
    const ip = getClientIp(req);
    assert.equal(ip, 'unknown');
  });
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// rateLimitAuth — high-level wrapper
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

await test('rateLimitAuth: 5 allowed, 6th denied', () => {
  __resetRateLimitForTests();
  const req = mockReq({ ip: '203.0.113.10' });
  for (let i = 0; i < 5; i++) {
    const r = rateLimitAuth(req, 'login', 'victim@example.com');
    assert.equal(r.allowed, true, `attempt ${i + 1} should be allowed`);
  }
  const r6 = rateLimitAuth(req, 'login', 'victim@example.com');
  assert.equal(r6.allowed, false);
  assert.ok(r6.retryAfterSec > 0);
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

console.log('');
console.log(`Rate-limit unit tests: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
