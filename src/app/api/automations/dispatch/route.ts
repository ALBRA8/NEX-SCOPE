import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';
import { assertSafeOutboundUrl } from '@/lib/ssrf';

export const dynamic = 'force-dynamic';

/**
 * NexScope — /api/automations/dispatch (auth, bloque 3)
 *
 * Despacho REAL de webhooks. El comportamiento mock ("Payload emulado",
 * "Webhook simulado con éxito", isMock:true) fue ELIMINADO: si el destino
 * no responde, el log se persiste como `failed` con el código/estado real.
 *
 * Destinos:
 *  - youtube_automation → POST {FACTORY_URL}/api/factory/ideas
 *    con {"idea": "<texto>"} (endpoint REAL de YOUTUBE-AUTOMATION; el
 *    /api/quick-create que se usaba antes NO existe en la fábrica).
 *  - external_webhook → POST a la URL de la regla (guard SSRF aplicado).
 *
 * FACTORY_URL es configurable (default http://127.0.0.1:8000).
 */

const FACTORY_URL = (process.env.FACTORY_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const startTime = Date.now();
  try {
    const body = await request.json();
    const { rule_id, rule_name, target_url, payload } = body;

    // Resolver la regla (si viene rule_id) para target real + contador
    let rule: Awaited<ReturnType<typeof db.automationRule.findFirst>> = null;
    if (rule_id) {
      rule = await db.automationRule.findFirst({
        where: { id: rule_id, userId: user.id },
      });
      if (!rule) {
        return NextResponse.json({ ok: false, error: 'Regla no encontrada' }, { status: 404 });
      }
    }

    const targetType = rule?.targetType || 'external_webhook';
    const ruleName = rule?.name || rule_name || 'Disparo Manual de Prueba';

    // URL destino según tipo
    let url: string;
    if (rule && rule.targetType === 'youtube_automation') {
      url = `${FACTORY_URL}/api/factory/ideas`;
    } else {
      url = target_url || rule?.targetUrl || '';
    }

    if (!url) {
      return NextResponse.json({ ok: false, error: 'target_url requerido' }, { status: 400 });
    }

    // SSRF guard (bloque 1) — excepción única: fábrica local :8000
    const ssrf = assertSafeOutboundUrl(url);
    if (!ssrf.ok) {
      await db.automationLog.create({
        data: {
          userId: user.id,
          ruleId: rule?.id || null,
          ruleName,
          targetUrl: url,
          status: 'failed',
          statusCode: null,
          responseTimeMs: Date.now() - startTime,
          message: `Destino rechazado por política SSRF: ${ssrf.reason}`,
          payloadSummary: JSON.stringify(payload || {}).slice(0, 200),
        },
      });
      return NextResponse.json(
        { ok: false, error: `Destino rechazado por política SSRF: ${ssrf.reason}` },
        { status: 400 }
      );
    }

    // Payload según destino: fábrica espera {"idea": "<texto>"}
    let payloadBody: string;
    if ((rule?.targetType === 'youtube_automation' || url.endsWith('/api/factory/ideas')) && !payload) {
      const ideaText = `Automatización NEX-SCOPE: ${payload?.title || payload?.hook || rule?.name || ruleName}`;
      payloadBody = JSON.stringify({ idea: ideaText });
    } else {
      payloadBody = JSON.stringify(payload || {
        source: 'nex_scope_automation_engine',
        event: 'manual_test',
        title: ruleName,
        timestamp: new Date().toISOString(),
      });
    }

    // Despacho REAL — sin simulación
    let statusCode: number | null = null;
    let status: 'success' | 'failed' = 'failed';
    let message = '';
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadBody,
        signal: AbortSignal.timeout(8000),
      });
      statusCode = res.status;
      status = res.ok ? 'success' : 'failed';
      message = res.ok
        ? `Entregado correctamente (HTTP ${res.status}).`
        : `El destino respondió con código HTTP ${res.status} — entrega fallida.`;
    } catch (err: any) {
      statusCode = null;
      status = 'failed';
      message = `Destino no accesible: ${err?.message || 'sin respuesta'}`;
    }

    const responseTime = Date.now() - startTime;

    // Log PERSISTIDO con el resultado real
    const log = await db.automationLog.create({
      data: {
        userId: user.id,
        ruleId: rule?.id || null,
        ruleName,
        targetUrl: url,
        status,
        statusCode,
        responseTimeMs: responseTime,
        message,
        payloadSummary: JSON.stringify(JSON.parse(payloadBody)).slice(0, 200),
      },
    });

    // Contador real de la regla
    if (rule) {
      await db.automationRule.update({
        where: { id: rule.id },
        data: {
          totalDispatches: { increment: 1 },
          lastDispatchedAt: new Date(),
        },
      });
    }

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
