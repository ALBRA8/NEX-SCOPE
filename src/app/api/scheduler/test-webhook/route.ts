import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors';
import { safeFetch, UnsafeUrlError } from '@/lib/ssrf';
import { getSchedulerConfig } from '@/lib/scheduler';
import { getAuthenticatedUser } from '@/lib/auth';

/**
 * POST /api/scheduler/test-webhook
 *
 * Sends a small test payload to the user's configured notify webhook
 * and reports the REAL result (status code, message, timing). The
 * webhook URL is validated with the SSRF guard BEFORE sending —
 * user-supplied URLs must NOT resolve to private/loopback/metadata IPs.
 *
 * Body (optional):
 *   { webhook_url?: string }  — override the saved URL for a one-off test.
 *                              Still validated with assertSafeOutboundUrl.
 *
 * Returns:
 *   200 { ok: true, result: { status, status_code?, message, response_time_ms } }
 *   400 { ok: false, error: '...' }   — URL invalid / SSRF blocked
 *   401 { ok: false, error: 'unauthorized' }
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    let webhookUrl: string | null = null;

    if (typeof body.webhook_url === 'string' && body.webhook_url.length > 0) {
      webhookUrl = body.webhook_url;
    } else {
      const config = await getSchedulerConfig(user.id);
      webhookUrl = config.notify_webhook;
    }

    if (!webhookUrl) {
      return NextResponse.json(
        {
          ok: false,
          error: 'No hay webhook configurado. Guarda una URL en el campo de notificación primero.',
        },
        { status: 400 }
      );
    }

    // Pre-flight SSRF check — refuse private/loopback/metadata IPs.
    // User-supplied webhooks go through strict mode (no factory allowlist).
    const { assertSafeOutboundUrl } = await import('@/lib/ssrf');
    try {
      await assertSafeOutboundUrl(webhookUrl);
    } catch (err: any) {
      if (err instanceof UnsafeUrlError) {
        return NextResponse.json(
          {
            ok: false,
            error: `URL rechazada por SSRF guard: ${err.reason}`,
            result: { status: 'failed', status_code: 403, message: err.reason },
          },
          { status: 400 }
        );
      }
      throw err;
    }

    const testPayload = {
      event: 'scheduler_test_notification',
      user_id: user.id,
      sent_at: new Date().toISOString(),
      message: '🧪 Prueba de webhook desde NEX-SCOPE — si ves esto, tu webhook está configurado correctamente.',
    };

    const startMs = Date.now();
    let status: 'success' | 'failed' = 'success';
    let statusCode: number | undefined;
    let message = 'Webhook recibió la notificación correctamente.';

    try {
      const res = await safeFetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(testPayload),
        // User-supplied webhook — strict SSRF mode (no loopback allowlist).
        allowLoopbackFactory: false,
        signal: AbortSignal.timeout(5000),
      });
      statusCode = res.status;
      if (res.status >= 300 && res.status < 400) {
        status = 'failed';
        message = `Webhook respondió con redirección ${res.status} — no seguida.`;
      } else if (res.ok) {
        status = 'success';
        message = `Webhook recibió la notificación (HTTP ${res.status}).`;
      } else {
        status = 'failed';
        message = `Webhook respondió HTTP ${res.status}.`;
      }
    } catch (err: any) {
      status = 'failed';
      if (err instanceof UnsafeUrlError) {
        statusCode = 403;
        message = `SSRF bloqueado en salto intermedio: ${err.reason}`;
      } else {
        message = `Webhook inalcanzable: ${err?.message || 'network error'}`;
      }
    }

    return NextResponse.json({
      ok: true,
      result: {
        status,
        status_code: statusCode,
        message,
        response_time_ms: Date.now() - startMs,
      },
    });
  } catch (err: any) {
    logError('scheduler:test-webhook-error', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
