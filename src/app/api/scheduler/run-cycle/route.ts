import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * NexScope — /api/scheduler/run-cycle (auth, bloque 3)
 *
 * Ejecuta UN ciclo real del piloto automático:
 *   1. Lee SchedulerConfig persistida (nicho preferido, formato, límite).
 *   2. Elige una oportunidad del catálogo REAL del usuario
 *      (AffiliateOffer en DB) — nunca siempre la misma oferta: rota entre
 *      las que matchean el nicho preferido, priorizando no repetir la
 *      última enviada (por lastDispatchedAt de AutomationRule si existe).
 *   3. Despacha a la fábrica (FACTORY_URL, default http://127.0.0.1:8000)
 *      en POST /api/factory/ideas con {"idea": "<texto>"}.
 *   4. Si la fábrica no responde → ciclo 'failed' + reintento programado.
 *      NUNCA reporta éxito falso.
 *   5. Persiste contadores reales en SchedulerConfig y AutomationLog.
 *
 * El modo 'ecommerce' hardcodeado fue eliminado (bloque 3, item 10).
 */

const FACTORY_URL = (process.env.FACTORY_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');

function frequencyToIntervalMs(frequency: string): number {
  switch (frequency) {
    case 'every_6h': return 6 * 3600_000;
    case 'every_12h': return 12 * 3600_000;
    case 'daily_08am':
    default: return 24 * 3600_000;
  }
}

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const startMs = Date.now();

  try {
    const body = await request.json().catch(() => ({}));
    const forcedNiche = typeof body.niche === 'string' ? body.niche.slice(0, 120) : '';

    // 1. Config persistida
    const cfg = await db.schedulerConfig.findUnique({ where: { userId: user.id } });
    if (!cfg) {
      return NextResponse.json(
        { ok: false, error: 'No hay configuración del scheduler. Guardala primero en la vista Piloto Automático.' },
        { status: 400 }
      );
    }

    const preferredNiche = forcedNiche || cfg.preferredNiche || '';

    // 2. Oportunidades del catálogo REAL del usuario (no inventadas)
    const catalog = await db.affiliateOffer.findMany({
      where: { userId: user.id, ...(preferredNiche ? { niche: { contains: preferredNiche } } : {}) },
      orderBy: { updatedAt: 'desc' },
    });

    // Fallback al catálogo completo si el nicho no matchea nada
    const pool = catalog.length > 0
      ? catalog
      : await db.affiliateOffer.findMany({ where: { userId: user.id }, orderBy: { updatedAt: 'desc' } });

    if (pool.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          status: 'failed',
          error: 'Catálogo de ofertas vacío. Agregá ofertas en "Ofertas de Afiliados" para que el piloto pueda elegir.',
        },
        { status: 400 }
      );
    }

    // Rotación real: evitar repetir la última oferta despachada
    const lastLog = await db.automationLog.findFirst({
      where: { userId: user.id, ruleName: { contains: 'Piloto Automático' } },
      orderBy: { createdAt: 'desc' },
    });
    const lastTitle = lastLog ? extractTitleFromPayload(lastLog.payloadSummary) : null;
    const candidates = pool.filter((o) => o.title !== lastTitle);
    const chosen = (candidates.length > 0 ? candidates : pool)[Math.floor(Math.random() * (candidates.length > 0 ? candidates.length : pool.length))];

    const idea = `Review: ${chosen.title} | Nicho: ${chosen.niche || 'General'} | Gancho: ${chosen.hook || chosen.title} | Formato: ${cfg.targetFormat}`;

    // 3. Despacho REAL a la fábrica
    let factoryOk = false;
    let factoryStatus: number | null = null;
    let factoryMessage = '';
    try {
      const res = await fetch(`${FACTORY_URL}/api/factory/ideas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea }),
        signal: AbortSignal.timeout(8000),
      });
      factoryStatus = res.status;
      factoryOk = res.ok;
      factoryMessage = factoryOk
        ? `Fábrica aceptó la idea (HTTP ${res.status}).`
        : `Fábrica respondió con código HTTP ${res.status}.`;
    } catch (err: any) {
      factoryMessage = `Fábrica no accesible en ${FACTORY_URL}: ${err?.message || 'sin respuesta'}`;
    }

    // 4. Registro REAL del ciclo — sin éxito falso
    const cycleStatus = factoryOk ? 'success' : 'failed';
    const now = new Date();

    await db.automationLog.create({
      data: {
        userId: user.id,
        ruleId: null,
        ruleName: `Piloto Automático — ciclo ${cfg.totalCyclesRun + 1}`,
        targetUrl: `${FACTORY_URL}/api/factory/ideas`,
        status: cycleStatus,
        statusCode: factoryStatus,
        responseTimeMs: Date.now() - startMs,
        message: factoryMessage,
        payloadSummary: `Oferta: ${chosen.title} · Nicho: ${chosen.niche || 'General'} · ${cfg.targetFormat}`,
      },
    });

    await db.schedulerConfig.update({
      where: { userId: user.id },
      data: {
        totalCyclesRun: { increment: 1 },
        totalVideosProduced: factoryOk ? { increment: 1 } : { increment: 0 },
        successfulRuns: factoryOk ? { increment: 1 } : { increment: 0 },
        failedRuns: factoryOk ? { increment: 0 } : { increment: 1 },
        lastRunAt: now,
        // Reintento programado si falló; siguiente ciclo normal si OK
        nextRunAt: new Date(now.getTime() + (factoryOk ? frequencyToIntervalMs(cfg.frequency) : 15 * 60_000)),
      },
    });

    // Notificación opcional al webhook configurado (si hay)
    if (cfg.notifyWebhook) {
      try {
        const ssrfMod = await import('@/lib/ssrf');
        const ssrf = ssrfMod.assertSafeOutboundUrl(cfg.notifyWebhook);
        if (ssrf.ok) {
          await fetch(cfg.notifyWebhook, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event: 'autonomous_cycle_completed',
              status: cycleStatus,
              title: chosen.title,
              niche: chosen.niche,
              message: factoryMessage,
              duration_ms: Date.now() - startMs,
            }),
            signal: AbortSignal.timeout(5000),
          });
        }
      } catch {
        // notificación best-effort — no afecta el resultado del ciclo
      }
    }

    return NextResponse.json({
      ok: factoryOk,
      status: cycleStatus,
      cycle_id: `cycle_${now.getTime()}`,
      execution_time_ms: Date.now() - startMs,
      opportunity: {
        title: chosen.title,
        niche: chosen.niche,
        hook: chosen.hook,
        format: cfg.targetFormat,
        affiliate_url: chosen.affiliatePageUrl,
        is_template: chosen.isTemplate,
      },
      automation_bridge: {
        status: cycleStatus,
        status_code: factoryStatus,
        message: factoryMessage,
        target_endpoint: `${FACTORY_URL}/api/factory/ideas`,
      },
      stats: {
        total_cycles_run: cfg.totalCyclesRun + 1,
        successful_runs: cfg.successfulRuns + (factoryOk ? 1 : 0),
        failed_runs: cfg.failedRuns + (factoryOk ? 0 : 1),
      },
    });
  } catch (err: any) {
    logError('scheduler:run-cycle-error', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

function extractTitleFromPayload(payloadSummary: string): string | null {
  const m = payloadSummary.match(/Oferta: ([^·]+)/);
  return m ? m[1].trim() : null;
}
