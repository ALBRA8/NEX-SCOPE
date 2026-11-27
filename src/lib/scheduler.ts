/**
 * NexScope — Scheduler persistence & next-run computation.
 *
 * Replaces the old in-memory `SCHEDULER_STATE` with a Prisma-backed
 * SchedulerConfig row per user. The worker reads ALL rows with
 * `enabled = true` and processes those whose `nextRunAt` has passed.
 *
 * The /api/scheduler route reads/writes the requesting user's row.
 * The worker (scripts/scheduler-worker.js) authenticates via
 * X-Worker-Secret (constant-time compare) and is allowed to iterate
 * all users — see `listEnabledSchedulableUsers`.
 */

import { db } from '@/lib/db';
import { logError } from '@/lib/errors';
import {
  computeNextRunAt,
  frequencyLabel,
  type SchedulerFrequency,
} from '@/lib/scheduler-utils';

// Re-export the pure helpers so callers can import them from '@/lib/scheduler'.
export { computeNextRunAt, frequencyLabel, type SchedulerFrequency };

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// TYPES
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export interface SchedulerConfigDTO {
  enabled: boolean;
  frequency: SchedulerFrequency;
  preferred_niche: string;
  target_format: 'short' | 'long';
  max_videos_per_cycle: number;
  notify_webhook: string | null;
  next_run_timestamp: string | null;
  last_run_timestamp: string | null;
  last_status: string | null;
  last_cycle_id: string | null;
  stats: {
    total_cycles_run: number;
    total_videos_produced: number;
    successful_runs: number;
    failed_runs: number;
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// DTO CONVERSION
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function toDTO(row: any): SchedulerConfigDTO {
  return {
    enabled: Boolean(row?.enabled),
    frequency: (row?.frequency || 'daily_08am') as SchedulerFrequency,
    preferred_niche: row?.preferredNiche || 'all',
    target_format: (row?.targetFormat || 'short') as 'short' | 'long',
    max_videos_per_cycle: Number(row?.maxVideosPerCycle || 2),
    notify_webhook: row?.notifyWebhook ?? null,
    next_run_timestamp: row?.nextRunAt ? new Date(row.nextRunAt).toISOString() : null,
    last_run_timestamp: row?.lastRunAt ? new Date(row.lastRunAt).toISOString() : null,
    last_status: row?.lastStatus ?? null,
    last_cycle_id: row?.lastCycleId ?? null,
    stats: {
      total_cycles_run: Number(row?.totalCyclesRun || 0),
      total_videos_produced: Number(row?.totalVideosProduced || 0),
      successful_runs: Number(row?.successfulRuns || 0),
      failed_runs: Number(row?.failedRuns || 0),
    },
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// PUBLIC API
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Get (or lazily create) the SchedulerConfig row for `userId`.
 * The row is created lazily on first access so existing users don't
 * need a migration step.
 */
export async function getSchedulerConfig(userId: string): Promise<SchedulerConfigDTO> {
  if (!userId) {
    return toDTO(null);
  }
  let row = await db.schedulerConfig.findUnique({ where: { userId } });
  if (!row) {
    // Lazy-create with disabled=true and a computed nextRunAt as if
    // the user had just enabled daily_08am (this is informational; the
    // worker only fires when enabled=true).
    row = await db.schedulerConfig.create({
      data: {
        userId,
        enabled: false,
        frequency: 'daily_08am',
        preferredNiche: 'all',
        targetFormat: 'short',
        maxVideosPerCycle: 2,
        notifyWebhook: null,
        nextRunAt: computeNextRunAt('daily_08am'),
      },
    });
  }
  return toDTO(row);
}

/**
 * Update the SchedulerConfig row for `userId` with the given partial
 * updates. Returns the updated DTO.
 *
 * Side effects:
 *   - If `enabled` flips to true AND `nextRunAt` is null or in the
 *     past, recompute `nextRunAt` based on the (possibly new) frequency.
 *   - If `enabled` flips to false, leave `nextRunAt` as-is (the worker
 *     won't pick it up because enabled=false).
 */
export async function updateSchedulerConfig(
  userId: string,
  updates: Partial<{
    enabled: boolean;
    frequency: SchedulerFrequency;
    preferred_niche: string;
    target_format: 'short' | 'long';
    max_videos_per_cycle: number;
    notify_webhook: string | null;
  }>
): Promise<SchedulerConfigDTO> {
  if (!userId) throw new Error('updateSchedulerConfig: userId required');

  // Make sure the row exists.
  await getSchedulerConfig(userId);

  const data: any = {};
  if (typeof updates.enabled === 'boolean') data.enabled = updates.enabled;
  if (typeof updates.frequency === 'string') data.frequency = updates.frequency;
  if (typeof updates.preferred_niche === 'string') data.preferredNiche = updates.preferred_niche;
  if (typeof updates.target_format === 'string') data.targetFormat = updates.target_format;
  if (typeof updates.max_videos_per_cycle === 'number') data.maxVideosPerCycle = updates.max_videos_per_cycle;
  if (updates.notify_webhook !== undefined) {
    data.notifyWebhook = updates.notify_webhook === '' ? null : updates.notify_webhook;
  }

  // Recompute nextRunAt if enabling, or if frequency changed while enabled.
  const current = await db.schedulerConfig.findUnique({ where: { userId } });
  const willBeEnabled = updates.enabled !== undefined ? updates.enabled : current?.enabled;
  const newFreq = updates.frequency || current?.frequency || 'daily_08am';
  if (willBeEnabled) {
    const needsRecompute =
      !current?.nextRunAt ||
      current.nextRunAt.getTime() < Date.now() ||
      (updates.frequency && updates.frequency !== current?.frequency);
    if (needsRecompute) {
      data.nextRunAt = computeNextRunAt(newFreq);
    }
  }

  const row = await db.schedulerConfig.update({
    where: { userId },
    data,
  });
  return toDTO(row);
}

/**
 * Toggle enabled on the user's SchedulerConfig row. Returns the new DTO.
 */
export async function toggleScheduler(userId: string): Promise<SchedulerConfigDTO> {
  const current = await getSchedulerConfig(userId);
  return updateSchedulerConfig(userId, { enabled: !current.enabled });
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// WORKER API
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Returns all SchedulerConfig rows where enabled=true AND nextRunAt is
 * in the past (or null). Called by the worker on every tick.
 *
 * The worker then iterates these rows and runs one cycle per user,
 * limited by `maxConcurrent` to avoid hammering the factory.
 */
export async function listEnabledSchedulableUsers(maxConcurrent = 5): Promise<any[]> {
  const now = new Date();
  return db.schedulerConfig.findMany({
    where: {
      enabled: true,
      OR: [{ nextRunAt: null }, { nextRunAt: { lte: now } }],
    },
    take: maxConcurrent,
    orderBy: { nextRunAt: 'asc' },
    include: { user: { select: { id: true, email: true } } },
  });
}

/**
 * Record the result of a cycle execution against the user's SchedulerConfig
 * and create a new AutomationLog row.
 */
export async function recordCycleResult(
  userId: string,
  cycleId: string,
  result: {
    mode: string;
    opportunityTitle?: string;
    opportunityNiche?: string;
    opportunityAngle?: string;
    factoryStatus: string;
    factoryStatusCode?: number;
    factoryMessage: string;
    factoryEndpoint?: string;
    notifyStatus?: string;
    notifyStatusCode?: number;
    notifyMessage?: string;
    executionTimeMs: number;
    status: 'completed' | 'failed';
  }
): Promise<void> {
  if (!userId) return;

  const success = result.status === 'completed' && result.factoryStatus === 'success';

  // Update SchedulerConfig stats + lastRun fields.
  await db.schedulerConfig.update({
    where: { userId },
    data: {
      lastRunAt: new Date(),
      lastStatus: result.factoryStatus,
      lastCycleId: cycleId,
      totalCyclesRun: { increment: 1 },
      totalVideosProduced: success ? { increment: 1 } : undefined,
      successfulRuns: success ? { increment: 1 } : undefined,
      failedRuns: !success ? { increment: 1 } : undefined,
      // Compute next run based on current frequency.
      nextRunAt: computeNextRunAt(
        (await db.schedulerConfig.findUnique({
          where: { userId },
          select: { frequency: true },
        }))?.frequency || 'daily_08am'
      ),
    },
  }).catch((err) => {
    // Don't fail the whole cycle just because the stat update failed.
    logError('scheduler:record-result-update-failed', err);
  });

  // Create AutomationLog row.
  await db.automationLog.create({
    data: {
      userId,
      cycleId,
      mode: result.mode,
      opportunityTitle: result.opportunityTitle || null,
      opportunityNiche: result.opportunityNiche || null,
      opportunityAngle: result.opportunityAngle || null,
      factoryStatus: result.factoryStatus,
      factoryStatusCode: result.factoryStatusCode || null,
      factoryMessage: result.factoryMessage,
      factoryEndpoint: result.factoryEndpoint || null,
      notifyStatus: result.notifyStatus || null,
      notifyStatusCode: result.notifyStatusCode || null,
      notifyMessage: result.notifyMessage || null,
      executionTimeMs: result.executionTimeMs,
      status: result.status,
    },
  }).catch((err) => {
    logError('scheduler:record-result-log-failed', err);
  });
}

/**
 * Get the most recent AutomationLog rows for `userId`, newest first.
 * Used by the SchedulerView UI to show real execution history.
 */
export async function getRecentAutomationLogs(
  userId: string,
  limit = 5
): Promise<any[]> {
  if (!userId) return [];
  return db.automationLog.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 20),
  });
}
