import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * NexScope — /api/scheduler (auth required, bloque 3)
 *
 * Configuración persistida en Prisma (modelo SchedulerConfig). Todos los
 * contadores empiezan en 0 — nada de cifras inventadas. El estado "active"
 * del cron depende del heartbeat del worker (scripts/scheduler-worker.js):
 * si el worker no reporta vida en los últimos 5 minutos, la UI muestra
 * "Programador detenido" aunque enabled=true.
 */

const WORKER_HEARTBEAT_WINDOW_MS = 5 * 60_000;

function frequencyToIntervalMs(frequency: string): number {
  switch (frequency) {
    case 'every_6h': return 6 * 3600_000;
    case 'every_12h': return 12 * 3600_000;
    case 'daily_08am':
    default: return 24 * 3600_000;
  }
}

function serializeConfig(cfg: {
  enabled: boolean;
  frequency: string;
  preferredNiche: string;
  targetFormat: string;
  maxVideosPerCycle: number;
  notifyWebhook: string;
  totalCyclesRun: number;
  totalVideosProduced: number;
  successfulRuns: number;
  failedRuns: number;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  workerSeenAt: Date | null;
}) {
  const now = Date.now();
  const workerAlive = Boolean(
    cfg.workerSeenAt && now - cfg.workerSeenAt.getTime() < WORKER_HEARTBEAT_WINDOW_MS
  );
  const frequencyLabel =
    cfg.frequency === 'every_6h' ? 'Cada 6 horas'
    : cfg.frequency === 'every_12h' ? 'Cada 12 horas'
    : 'Diario a las 08:00 AM';

  return {
    enabled: cfg.enabled,
    frequency: cfg.frequency,
    frequency_label: frequencyLabel,
    preferred_niche: cfg.preferredNiche,
    target_format: cfg.targetFormat,
    max_videos_per_cycle: cfg.maxVideosPerCycle,
    notify_webhook: cfg.notifyWebhook,
    stats: {
      total_cycles_run: cfg.totalCyclesRun,
      total_videos_produced: cfg.totalVideosProduced,
      successful_runs: cfg.successfulRuns,
      failed_runs: cfg.failedRuns,
    },
    last_run_at: cfg.lastRunAt?.toISOString() || null,
    next_run_timestamp: cfg.nextRunAt?.toISOString() || null,
    worker: {
      alive: workerAlive,
      last_seen_at: cfg.workerSeenAt?.toISOString() || null,
    },
  };
}

async function getOrCreateConfig(userId: string) {
  const existing = await db.schedulerConfig.findUnique({ where: { userId } });
  if (existing) return existing;
  return db.schedulerConfig.create({
    data: { userId, enabled: false },
  });
}

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  try {
    const cfg = await getOrCreateConfig(user.id);
    const serialized = serializeConfig(cfg);
    return NextResponse.json({
      ok: true,
      config: serialized,
      cron_status: cfg.enabled && serialized.worker.alive ? 'active' : 'stopped',
      cron_status_detail: !cfg.enabled
        ? 'Desactivado'
        : serialized.worker.alive
          ? 'Activo (worker reportando)'
          : 'Programador detenido — worker no activo',
    });
  } catch (err: any) {
    logError('scheduler:GET', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  try {
    const body = await request.json();
    const { action, updates } = body;
    const cfg = await getOrCreateConfig(user.id);

    if (action === 'toggle') {
      const updated = await db.schedulerConfig.update({
        where: { userId: user.id },
        data: {
          enabled: !cfg.enabled,
          nextRunAt: !cfg.enabled ? new Date(Date.now() + frequencyToIntervalMs(cfg.frequency)) : null,
        },
      });
      return NextResponse.json({ ok: true, config: serializeConfig(updated) });
    }

    if (action === 'update' && updates) {
      const data: Record<string, unknown> = {};
      if (typeof updates.frequency === 'string' && ['daily_08am', 'every_12h', 'every_6h'].includes(updates.frequency)) {
        data.frequency = updates.frequency;
        data.nextRunAt = new Date(Date.now() + frequencyToIntervalMs(updates.frequency));
      }
      if (typeof updates.preferred_niche === 'string') data.preferredNiche = updates.preferred_niche.slice(0, 120);
      if (typeof updates.target_format === 'string' && ['short', 'long'].includes(updates.target_format)) data.targetFormat = updates.target_format;
      if (Number.isFinite(Number(updates.max_videos_per_cycle))) {
        data.maxVideosPerCycle = Math.min(Math.max(1, Math.round(Number(updates.max_videos_per_cycle))), 10);
      }
      if (typeof updates.notify_webhook === 'string') data.notifyWebhook = updates.notify_webhook.slice(0, 500);

      const updated = await db.schedulerConfig.update({
        where: { userId: user.id },
        data,
      });
      return NextResponse.json({ ok: true, config: serializeConfig(updated) });
    }

    return NextResponse.json({ ok: true, config: serializeConfig(cfg) });
  } catch (err: any) {
    logError('scheduler:POST', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

/** Heartbeat del worker — lo llama scripts/scheduler-worker.js cada ciclo. */
export async function PUT(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  try {
    await getOrCreateConfig(user.id);
    const updated = await db.schedulerConfig.update({
      where: { userId: user.id },
      data: { workerSeenAt: new Date() },
    });
    return NextResponse.json({ ok: true, worker_seen_at: updated.workerSeenAt });
  } catch (err: any) {
    logError('scheduler:heartbeat', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
