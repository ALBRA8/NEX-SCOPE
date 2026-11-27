/**
 * NexScope — Scheduler pure helpers (no Prisma, no I/O).
 *
 * Extracted from scheduler.ts so they can be unit-tested in isolation
 * without loading the Prisma client (which can't run in plain Node ESM
 * because of the `@/lib/db` path alias).
 */

export type SchedulerFrequency = 'daily_08am' | 'every_12h' | 'every_6h';

/**
 * Compute the next run timestamp for the given frequency.
 *
 * - daily_08am: the next 08:00 LOCAL time. If "today 08:00" hasn't
 *   happened yet, return today 08:00; otherwise return tomorrow 08:00.
 * - every_12h: from + 12 hours.
 * - every_6h:  from + 6 hours.
 *
 * For invalid input we default to daily_08am.
 */
export function computeNextRunAt(
  frequency: string,
  fromMs: number = Date.now()
): Date {
  const from = new Date(fromMs);
  if (frequency === 'every_12h') {
    return new Date(fromMs + 12 * 60 * 60 * 1000);
  }
  if (frequency === 'every_6h') {
    return new Date(fromMs + 6 * 60 * 60 * 1000);
  }
  // daily_08am
  const today8am = new Date(from);
  today8am.setHours(8, 0, 0, 0);
  if (from.getTime() < today8am.getTime()) {
    return today8am;
  }
  const tomorrow8am = new Date(today8am);
  tomorrow8am.setDate(tomorrow8am.getDate() + 1);
  return tomorrow8am;
}

/**
 * Human-readable label for the frequency select in the UI.
 */
export function frequencyLabel(frequency: string): string {
  switch (frequency) {
    case 'daily_08am':
      return 'Diario a las 08:00 AM';
    case 'every_12h':
      return 'Cada 12 Horas';
    case 'every_6h':
      return 'Cada 6 Horas';
    default:
      return 'Diario a las 08:00 AM';
  }
}
