import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';
import { safeFetch, UnsafeUrlError } from '@/lib/ssrf';

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const startTime = Date.now();
  try {
    const body = await request.json();
    const { rule_id, rule_name, target_url, payload } = body;

    const url = target_url || 'http://127.0.0.1:8000/api/factory/ideas';
    const samplePayload = payload || {
      source: 'nex_scope_automation_engine',
      event: 'winning_lead_detected',
      title: 'Disparo de Prueba de Automatización',
      hook: 'Este producto está explotando en TikTok con más de 60% de margen.',
      timestamp: new Date().toISOString(),
    };

    let statusCode = 200;
    let message = 'Webhook despachado correctamente.';
    let deliveryStatus: 'success' | 'failed' | 'unreachable' = 'success';

    // SSRF pre-flight + safe fetch (redirect:'manual', per-hop re-check).
    // The factory allowlist (127.0.0.1:8000) is honored, but EVERY other
    // private/loopback/metadata destination is refused.
    try {
      const res = await safeFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(samplePayload),
        signal: AbortSignal.timeout(4000),
      });

      if (res.status >= 300 && res.status < 400) {
        // safeFetch caps redirects at 5 and returns the final 3xx if
        // exhausted. We surface this as a failed delivery — the caller
        // should not be silently redirected to an unknown destination.
        statusCode = res.status;
        deliveryStatus = 'failed';
        message = `Redirección no seguida (código ${res.status}).`;
      } else if (res.ok) {
        statusCode = 200;
        deliveryStatus = 'success';
        message = 'Webhook recibió el payload correctamente.';
      } else {
        statusCode = res.status;
        deliveryStatus = res.status >= 500 ? 'unreachable' : 'failed';
        message = `Webhook respondió con código HTTP ${res.status}`;
      }
    } catch (err: any) {
      if (err instanceof UnsafeUrlError) {
        // SSRF block — never deliver the payload.
        statusCode = 403;
        deliveryStatus = 'failed';
        message = `SSRF bloqueado: ${err.reason}`;
      } else {
        statusCode = 503;
        deliveryStatus = 'unreachable';
        message = `Webhook inalcanzable: ${err?.message || 'network error'}`;
      }
    }

    const responseTime = Date.now() - startTime;

    const dispatchLog = {
      id: `log_${Date.now()}`,
      rule_id: rule_id || 'manual_test',
      rule_name: rule_name || 'Disparo Manual de Prueba',
      target_url: url,
      status: deliveryStatus,
      status_code: statusCode,
      response_time_ms: responseTime,
      message,
      payload_summary: samplePayload.title || JSON.stringify(samplePayload).slice(0, 70),
      timestamp: new Date().toISOString(),
    };

    return NextResponse.json({
      ok: status === 'success',
      dispatch: {
        id: log.id,
        rule_id: log.ruleId,
        rule_name: log.ruleName,
        target_url: log.targetUrl,
        status: log.status,
        status_code: log.statusCode,
        response_time_ms: log.responseTimeMs,
        message: log.message,
        payload_summary: log.payloadSummary,
        timestamp: log.createdAt.toISOString(),
      },
    });
  } catch (err: any) {
    logError('automations:dispatch', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
