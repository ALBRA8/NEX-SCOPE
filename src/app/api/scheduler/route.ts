import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';
import { timingSafeEqual } from 'node:crypto';
import { db } from '@/lib/db';
import {
  getSchedulerConfig,
  updateSchedulerConfig,
  toggleScheduler,
  getRecentAutomationLogs,
  frequencyLabel,
} from '@/lib/scheduler';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// WORKER AUTH — X-Worker-Secret (constant-time compare)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// The worker (scripts/scheduler-worker.js) authenticates with a
// dedicated secret in the X-Worker-Secret header. This is separate
// from user JWTs so the worker can iterate ALL users without holding
// a session token for each. The secret is compared in constant time
// to avoid timing attacks.

function workerSecretMatches(headerValue: string | null): boolean {
  const expected = process.env.SCHEDULER_WORKER_SECRET;
  if (!expected || typeof expected !== 'string' || expected.length < 16) {
    // Secret not configured or too short — refuse all worker requests.
    return false;
  }
  if (!headerValue) return false;
  const a = Buffer.from(headerValue);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Authenticate the request as EITHER:
 *   (a) a worker (X-Worker-Secret header) — used by scripts/scheduler-worker.js
 *   (b) an authenticated user (JWT cookie) — used by the UI
 *
 * Returns { kind: 'worker' } or { kind: 'user', userId } or
 * { kind: 'none' } when neither auth path matches.
 */
async function authenticate(request: NextRequest): Promise<
  | { kind: 'worker' }
  | { kind: 'user'; userId: string }
  | { kind: 'none' }
> {
  // Worker auth.
  if (workerSecretMatches(request.headers.get('x-worker-secret'))) {
    return { kind: 'worker' };
  }

  // User auth — read JWT from cookie.
  const token = request.cookies.get('nexscope_token')?.value;
  if (!token) return { kind: 'none' };

  // Verify via the existing auth helper.
  const { getAuthenticatedUser } = await import('@/lib/auth');
  const user = await getAuthenticatedUser(request);
  if (!user) return { kind: 'none' };
  return { kind: 'user', userId: user.id };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// GET — read config + recent logs
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Worker: GET without userId query → list ALL enabled schedulable users.
//         GET with ?userId=... → that user's config (worker mode only).
// User:   GET → own config + recent logs.

export async function GET(request: NextRequest) {
  const auth = await authenticate(request);
  if (auth.kind === 'none') {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  try {
    // Worker mode: list enabled schedulable users.
    if (auth.kind === 'worker') {
      const requestedUserId = request.nextUrl.searchParams.get('userId');
      if (requestedUserId) {
        const config = await getSchedulerConfig(requestedUserId);
        return NextResponse.json({ ok: true, config, mode: 'worker' });
      }
      const { listEnabledSchedulableUsers } = await import('@/lib/scheduler');
      const users = await listEnabledSchedulableUsers();
      return NextResponse.json({
        ok: true,
        mode: 'worker',
        enabled_users: users.map((u: any) => ({
          userId: u.userId,
          email: u.user?.email,
          frequency: u.frequency,
          nextRunAt: u.nextRunAt,
          preferredNiche: u.preferredNiche,
          targetFormat: u.targetFormat,
          maxVideosPerCycle: u.maxVideosPerCycle,
          notifyWebhook: u.notifyWebhook,
        })),
        cron_status: users.length > 0 ? 'active' : 'idle',
      });
    }

    // User mode: own config + recent logs.
    const userId = auth.userId;
    const config = await getSchedulerConfig(userId);
    const logs = await getRecentAutomationLogs(userId, 5);
    return NextResponse.json({
      ok: true,
      config: {
        ...config,
        frequency_label: frequencyLabel(config.frequency),
      },
      recent_cycles: logs,
      cron_status: config.enabled ? 'active' : 'paused',
    });
  } catch (err: any) {
    logError('scheduler:get-error', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// POST — toggle / update / heartbeat
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export async function POST(request: NextRequest) {
  const auth = await authenticate(request);
  if (auth.kind === 'none') {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  if (auth.kind === 'worker') {
    // Worker can only send a heartbeat or update lastRun fields — not
    // toggle the user's enabled state. This is intentional: the user
    // owns their enabled flag.
    return NextResponse.json({ ok: true, mode: 'worker', message: 'heartbeat acknowledged' });
  }

  try {
    const userId = auth.userId;
    const body = await request.json();
    const { action, updates } = body;
    const cfg = await getOrCreateConfig(user.id);

    if (action === 'toggle') {
      const config = await toggleScheduler(userId);
      return NextResponse.json({
        ok: true,
        config: {
          ...config,
          frequency_label: frequencyLabel(config.frequency),
        },
      });
    }

    if (action === 'update' && updates) {
      // Map snake_case → schema field names + validate.
      const mapped: any = {};
      if (typeof updates.enabled === 'boolean') mapped.enabled = updates.enabled;
      if (typeof updates.frequency === 'string') mapped.frequency = updates.frequency;
      if (typeof updates.preferred_niche === 'string') mapped.preferred_niche = updates.preferred_niche;
      if (typeof updates.target_format === 'string') mapped.target_format = updates.target_format;
      if (typeof updates.max_videos_per_cycle === 'number') mapped.max_videos_per_cycle = updates.max_videos_per_cycle;
      if (updates.notify_webhook !== undefined) {
        // Validate via SSRF guard if non-empty — refuse to save a webhook
        // URL that resolves to a private/loopback/metadata IP.
        if (typeof updates.notify_webhook === 'string' && updates.notify_webhook.length > 0) {
          const { assertSafeOutboundUrl } = await import('@/lib/ssrf');
          try {
            await assertSafeOutboundUrl(updates.notify_webhook);
          } catch {
            return NextResponse.json(
              { ok: false, error: 'La URL de webhook no es válida (SSRF bloqueado).' },
              { status: 400 }
            );
          }
        }
        mapped.notify_webhook = updates.notify_webhook;
      }

      const config = await updateSchedulerConfig(userId, mapped);
      return NextResponse.json({
        ok: true,
        config: {
          ...config,
          frequency_label: frequencyLabel(config.frequency),
        },
      });
    }

    // Default: just return current config.
    const config = await getSchedulerConfig(userId);
    return NextResponse.json({
      ok: true,
      config: {
        ...config,
        frequency_label: frequencyLabel(config.frequency),
      },
    });
  } catch (err: any) {
    logError('scheduler:post-error', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

// silence unused import in some build paths
void db;
