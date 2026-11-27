#!/usr/bin/env node
/**
 * NEX-SCOPE — Scheduler Worker (real).
 *
 * Runs as a separate process alongside the Next.js server. The Windows
 * launcher (launchers/start-nexscope.vbs) and the Linux launcher
 * (start-server.sh) BOTH start this script in the background.
 *
 * Behavior:
 *   - Polls the local /api/scheduler endpoint every POLL_INTERVAL_SEC
 *     (default: 60s) with the X-Worker-Secret header to fetch the list
 *     of users whose SchedulerConfig.enabled = true AND nextRunAt is
 *     in the past.
 *   - For each user, calls POST /api/scheduler/run-cycle?userId=<id>
 *     with the same X-Worker-Secret. The route records the cycle result
 *     (AutomationLog row, stat increment, nextRunAt recomputed).
 *   - The factory call inside run-cycle uses safeFetch (SSRF-guarded).
 *     If the factory is unreachable, the cycle is recorded as
 *     `failed` with status `unreachable`, and nextRunAt is recomputed
 *     for the next attempt — no silent mock-success.
 *
 * Required env:
 *   - SCHEDULER_WORKER_SECRET  (>= 16 chars) — shared with /api/scheduler
 *   - NEXSCOPE_BASE_URL        (default: http://127.0.0.1:3000)
 *
 * Optional env:
 *   - POLL_INTERVAL_SEC        (default: 60)
 *   - WORKER_LOG_LEVEL         (default: info; one of: error|warn|info|debug)
 *
 * Exit codes:
 *   - 0 on clean shutdown (SIGTERM/SIGINT)
 *   - 1 on missing config (SCHEDULER_WORKER_SECRET)
 */

const POLL_INTERVAL_SEC = Number(process.env.POLL_INTERVAL_SEC || 60);
const BASE_URL = (process.env.NEXSCOPE_BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const WORKER_SECRET = process.env.SCHEDULER_WORKER_SECRET;
const LOG_LEVEL = process.env.WORKER_LOG_LEVEL || 'info';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
function log(level, msg, extra) {
  if (LEVELS[level] > LEVELS[LOG_LEVEL]) return;
  const ts = new Date().toISOString();
  const line = extra ? `[${ts}] [worker:${level}] ${msg} ${JSON.stringify(extra)}` : `[${ts}] [worker:${level}] ${msg}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

if (!WORKER_SECRET || WORKER_SECRET.length < 16 || WORKER_SECRET.startsWith('cambia-esto')) {
  console.error('[worker:error] SCHEDULER_WORKER_SECRET is missing, too short (need >= 16 chars), or still set to placeholder ("cambia-esto..."). Worker will not start.');
  process.exit(1);
}

log('info', `NEX-SCOPE scheduler worker starting (base=${BASE_URL}, poll=${POLL_INTERVAL_SEC}s)`);

let shuttingDown = false;

async function tick() {
  if (shuttingDown) return;
  log('debug', 'tick: fetching enabled schedulable users');

  let users = [];
  try {
    const res = await fetch(`${BASE_URL}/api/scheduler`, {
      headers: { 'X-Worker-Secret': WORKER_SECRET },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      log('warn', `GET /api/scheduler returned HTTP ${res.status}`);
      return;
    }
    const data = await res.json();
    if (!data?.ok) {
      log('warn', 'GET /api/scheduler returned ok=false', data);
      return;
    }
    users = Array.isArray(data.enabled_users) ? data.enabled_users : [];
    log('debug', `tick: ${users.length} user(s) due for a cycle`);
  } catch (err) {
    log('warn', `tick: failed to fetch schedulable users: ${err?.message || err}`);
    return;
  }

  // Run cycles sequentially — the factory is single-instance and we
  // don't want to overwhelm it. The /api/scheduler route caps the
  // list at 5 users per tick (maxConcurrent in listEnabledSchedulableUsers).
  for (const user of users) {
    if (shuttingDown) break;
    const userId = user.userId;
    if (!userId) continue;
    log('info', `running cycle for user ${userId} (email=${user.email || '?'}, freq=${user.frequency})`);
    try {
      const res = await fetch(`${BASE_URL}/api/scheduler/run-cycle?userId=${encodeURIComponent(userId)}`, {
        method: 'POST',
        headers: {
          'X-Worker-Secret': WORKER_SECRET,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ mode: 'affiliate' }),
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        log('warn', `run-cycle for user ${userId} failed: HTTP ${res.status}`, data);
      } else {
        log('info', `run-cycle for user ${userId} ok: factory=${data.automation_bridge?.status} notify=${data.notification?.status}`);
      }
    } catch (err) {
      log('warn', `run-cycle for user ${userId} threw: ${err?.message || err}`);
    }
  }
}

const interval = setInterval(tick, POLL_INTERVAL_SEC * 1000);

// Run one immediate tick on startup so we don't wait a full interval
// before the first execution. This is what makes the "Probar ciclo"
// button feel instant in dev.
tick().catch((err) => log('error', `initial tick failed: ${err?.message || err}`));

function shutdown(signal) {
  log('info', `received ${signal}, shutting down`);
  shuttingDown = true;
  clearInterval(interval);
  // Give in-flight fetches a moment to finish.
  setTimeout(() => process.exit(0), 1000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
