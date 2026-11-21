/**
 * NexScope — Scheduler Worker (bloque 3, item 9)
 *
 * Worker REAL del piloto automático. Lee la SchedulerConfig de cada
 * usuario (enabled=true), respeta la frecuencia configurada y ejecuta
 * el ciclo llamando a /api/scheduler/run-cycle del propio servidor.
 *
 * Uso:
 *   node scripts/scheduler-worker.js
 * Variables:
 *   NEXSCOPE_BASE_URL   (default http://localhost:3000)
 *   SCHEDULER_WORKER_TOKEN  — JWT de un usuario (el worker actúa como ese usuario)
 *   SCHEDULER_POLL_INTERVAL_MS (default 60000)
 *
 * El worker escribe un heartbeat (PUT /api/scheduler {action:'heartbeat'}
 * vía token) para que la UI muestre "Activo (worker reportando)". Sin
 * heartbeat reciente la UI muestra "Programador detenido".
 *
 * Los launchers (start-nexscope.bat / start-server.sh) pueden lanzarlo
 * en paralelo al servidor. Es OPCIONAL: sin worker, el scheduler queda
 * detenido (nunca "activo" de mentira).
 */

const NEXSCOPE_BASE_URL = (process.env.NEXSCOPE_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const POLL_INTERVAL_MS = Number(process.env.SCHEDULER_POLL_INTERVAL_MS || 60_000);
const TOKEN = process.env.SCHEDULER_WORKER_TOKEN || '';

let lastRunByUser = new Map(); // userId -> timestamp del último ciclo

async function heartbeat() {
  if (!TOKEN) return;
  try {
    await fetch(`${NEXSCOPE_BASE_URL}/api/scheduler`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: `nexscope_token=${TOKEN}` },
      body: JSON.stringify({ action: 'heartbeat' }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // el servidor puede no estar aún
  }
}

async function readConfig(token) {
  const res = await fetch(`${NEXSCOPE_BASE_URL}/api/scheduler`, {
    headers: { Cookie: `nexscope_token=${token}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`scheduler GET ${res.status}`);
  return res.json();
}

async function runCycle(token) {
  const res = await fetch(`${NEXSCOPE_BASE_URL}/api/scheduler/run-cycle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: `nexscope_token=${token}` },
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

function intervalMs(frequency) {
  switch (frequency) {
    case 'every_6h': return 6 * 3600_000;
    case 'every_12h': return 12 * 3600_000;
    case 'daily_08am':
    default: return 24 * 3600_000;
  }
}

async function tick() {
  try {
    await heartbeat();
    if (!TOKEN) {
      console.log('[scheduler-worker] SCHEDULER_WORKER_TOKEN no seteado — heartbeat-only mode');
      return;
    }
    const data = await readConfig(TOKEN);
    const cfg = data.config;
    if (!cfg || !cfg.enabled) return;

    const last = lastRunByUser.get('me') || 0;
    const due = cfg.last_run_at
      ? Date.now() - new Date(cfg.last_run_at).getTime() >= intervalMs(cfg.frequency)
      : Date.now() - last >= intervalMs(cfg.frequency);

    if (!due) return;

    console.log('[scheduler-worker] Ejecutando ciclo programado...');
    const result = await runCycle(TOKEN);
    lastRunByUser.set('me', Date.now());
    console.log(`[scheduler-worker] Ciclo → HTTP ${result.status} · status=${result.body?.status || 'unknown'} · ${result.body?.automation_bridge?.message || ''}`);
  } catch (err) {
    console.error('[scheduler-worker] Error:', err.message);
  }
}

console.log(`[scheduler-worker] Iniciando → ${NEXSCOPE_BASE_URL} (poll ${POLL_INTERVAL_MS}ms, token ${TOKEN ? 'seteado' : 'NO SETEADO — solo heartbeat'})`);
tick();
setInterval(tick, POLL_INTERVAL_MS);
