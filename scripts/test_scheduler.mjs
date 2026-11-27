#!/usr/bin/env node
/**
 * NEX-SCOPE — Scheduler persistence unit tests.
 *
 * Verifies:
 *   1. computeNextRunAt('daily_08am') returns a date at 08:00 local.
 *   2. computeNextRunAt('every_12h') returns now + 12h.
 *   3. computeNextRunAt('every_6h') returns now + 6h.
 *   4. frequencyLabel returns human-readable labels.
 *
 * The DB-backed functions (getSchedulerConfig, updateSchedulerConfig,
 * recordCycleResult, listEnabledSchedulableUsers) are exercised by the
 * E2E script scripts/e2e_hardening.py — they need a running server.
 *
 * Run: node --experimental-strip-types scripts/test_scheduler.mjs
 */

import assert from 'node:assert/strict';

const sched = await import('../src/lib/scheduler-utils.ts');
const { computeNextRunAt, frequencyLabel } = sched;

let passed = 0;
let failed = 0;

function pass(name) { passed += 1; console.log(`  [PASS] ${name}`); }
function fail(name, err) { failed += 1; console.error(`  [FAIL] ${name}: ${err?.message || err}`); }

async function test(name, fn) {
  try { await fn(); pass(name); } catch (err) { fail(name, err); }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

await test('daily_08am returns a date at hour 08:00 local', () => {
  const now = new Date('2026-11-27T10:30:00'); // 10:30 local
  const next = computeNextRunAt('daily_08am', now.getTime());
  assert.equal(next.getHours(), 8, 'should be 08:00 local');
  assert.equal(next.getMinutes(), 0);
  // Since 10:30 > 08:00 today, it should be tomorrow.
  assert.ok(next.getTime() > now.getTime(), 'should be in the future');
  const diffH = (next.getTime() - now.getTime()) / (60 * 60 * 1000);
  assert.ok(diffH > 20 && diffH < 22, `expected ~21.5h ahead, got ${diffH.toFixed(1)}h`);
});

await test('daily_08am before 08:00 returns today 08:00', () => {
  const now = new Date('2026-11-27T05:00:00'); // 05:00 local
  const next = computeNextRunAt('daily_08am', now.getTime());
  assert.equal(next.getHours(), 8);
  assert.ok(next.getTime() > now.getTime());
  const diffH = (next.getTime() - now.getTime()) / (60 * 60 * 1000);
  assert.ok(diffH > 2 && diffH < 4, `expected ~3h ahead, got ${diffH.toFixed(1)}h`);
});

await test('every_12h returns now + 12 hours', () => {
  const now = Date.now();
  const next = computeNextRunAt('every_12h', now);
  const diffH = (next.getTime() - now) / (60 * 60 * 1000);
  assert.ok(diffH >= 11.99 && diffH <= 12.01, `expected 12h ahead, got ${diffH.toFixed(3)}h`);
});

await test('every_6h returns now + 6 hours', () => {
  const now = Date.now();
  const next = computeNextRunAt('every_6h', now);
  const diffH = (next.getTime() - now) / (60 * 60 * 1000);
  assert.ok(diffH >= 5.99 && diffH <= 6.01, `expected 6h ahead, got ${diffH.toFixed(3)}h`);
});

await test('invalid frequency falls back to daily_08am', () => {
  const now = Date.now();
  const next = computeNextRunAt('garbage', now);
  // Should be 08:00 local — either today or tomorrow.
  assert.equal(next.getHours(), 8);
});

await test('frequencyLabel returns expected strings', () => {
  assert.equal(frequencyLabel('daily_08am'), 'Diario a las 08:00 AM');
  assert.equal(frequencyLabel('every_12h'), 'Cada 12 Horas');
  assert.equal(frequencyLabel('every_6h'), 'Cada 6 Horas');
  assert.equal(frequencyLabel('garbage'), 'Diario a las 08:00 AM');
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

console.log('');
console.log(`Scheduler unit tests: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
