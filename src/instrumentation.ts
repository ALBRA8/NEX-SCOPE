/**
 * NexScope — Next.js instrumentation hook.
 *
 * Called once when the Next.js server boots. Used here as a SAFETY NET
 * for the scheduler: if SCHEDULER_WORKER_SECRET is configured AND the
 * worker wasn't already started as a separate process (i.e. no
 * SCHEDULER_WORKER_PID env var), spawn scripts/scheduler-worker.js
 * in-process.
 *
 * This means:
 *   - Production with the launcher (.bat/.vbs/start-server.sh): the
 *     worker runs as a separate OS process; instrumentation.ts detects
 *     that and does NOT spawn a second one (avoids double-execution).
 *   - `npm run dev` / `npm start` without the launcher: instrumentation
 *     spawns the worker in-process so cycles still run.
 *
 * The worker secret MUST be set — if not, the worker would refuse to
 * start anyway, so we skip the spawn entirely and log a warning.
 */

export async function register() {
  // Only run in the Node.js runtime, not in the edge runtime.
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  const secret = process.env.SCHEDULER_WORKER_SECRET;
  if (!secret || secret.length < 16 || secret.startsWith('cambia-esto')) {
    console.warn(
      '[instrumentation] SCHEDULER_WORKER_SECRET not set, too short, or placeholder ("cambia-esto...") — scheduler worker will NOT run. ' +
        'Set it in .env.local (>= 16 chars) and restart.'
    );
    return;
  }

  // If the launcher already started the worker as a separate process,
  // it sets SCHEDULER_WORKER_EXTERNAL=1 so we don't double-spawn.
  if (process.env.SCHEDULER_WORKER_EXTERNAL === '1') {
    console.log('[instrumentation] scheduler worker is managed externally — skipping in-process spawn');
    return;
  }

  // Spawn the worker as a child process.
  try {
    const { spawn } = await import('node:child_process');
    const { resolve } = await import('node:path');
    const workerPath = resolve(process.cwd(), 'scripts', 'scheduler-worker.js');
    const { existsSync } = await import('node:fs');
    if (!existsSync(workerPath)) {
      console.warn(`[instrumentation] scheduler worker script not found at ${workerPath} — skipping spawn`);
      return;
    }

    const child = spawn(process.execPath, [workerPath], {
      stdio: 'inherit',
      env: {
        ...process.env,
        // Mark that this worker was spawned by instrumentation so any
        // future register() calls (HMR in dev) can detect it.
        SCHEDULER_WORKER_SPAWNED_BY: 'instrumentation',
      },
      detached: false,
    });

    child.on('error', (err) => {
      console.error('[instrumentation] scheduler worker spawn error:', err);
    });
    child.on('exit', (code, signal) => {
      if (!process.env.SCHEDULER_WORKER_SPAWNED_BY) return; // already cleaned up
      console.warn(
        `[instrumentation] scheduler worker exited (code=${code}, signal=${signal}). ` +
          'Cycles will not run until the server is restarted.'
      );
    });

    // Don't keep the event loop alive just for the worker — the server
    // itself is the long-lived process.
    child.unref();

    console.log(
      `[instrumentation] scheduler worker spawned in-process (pid=${child.pid}). ` +
        'For production, prefer the launcher (launchers/start-server.sh) which manages it as a separate process.'
    );
  } catch (err) {
    console.error('[instrumentation] failed to spawn scheduler worker:', err);
  }
}
