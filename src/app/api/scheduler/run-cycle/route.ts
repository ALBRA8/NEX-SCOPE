import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';
import { safeFetch, UnsafeUrlError } from '@/lib/ssrf';
import { TOP_AFFILIATE_OFFERS } from '@/app/api/affiliate-offers/route';

/**
 * Read factory URL from env (configurable) with safe default.
 * The default points at the local video factory, which is on the SSRF
 * allowlist for 127.0.0.1:8000.
 */
function getFactoryUrl(): string {
  const fromEnv = process.env.FACTORY_URL;
  if (fromEnv && typeof fromEnv === 'string' && /^https?:\/\//.test(fromEnv)) {
    return fromEnv.replace(/\/$/, '');
  }
  return 'http://127.0.0.1:8000';
}

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const startMs = Date.now();

  try {
    const body = await request.json().catch(() => ({}));
    const forcedNiche = typeof body.niche === 'string' ? body.niche.slice(0, 120) : '';

    let selectedOpportunity: any;

    if (mode === 'affiliate') {
      // 1. Tomar la oferta de afiliados con mayor gravedad del catálogo JVZoo/ClickBank
      const sortedOffers = [...TOP_AFFILIATE_OFFERS].sort((a, b) => b.gravity_score - a.gravity_score);
      const topOffer = sortedOffers[0];

      selectedOpportunity = {
        title: topOffer.title,
        niche: topOffer.niche,
        angle: topOffer.hook,
        winning_score: Math.min(99, Math.round(topOffer.gravity_score / 2) + 20),
        margin: `Comisión ${topOffer.commission_pct}% · Payout ${topOffer.payout_avg}`,
        format: 'short',
        visual_style: 'neon_studio_pip',
        affiliate_url: topOffer.affiliate_page_url,
        timestamp: new Date().toISOString(),
      };
    } else {
      selectedOpportunity = {
        title: 'Cafetera Espresso Portátil OutIn (Trend +380%)',
        niche: forcedNiche,
        angle: 'Problema vs Solución (Arcads Hook: ¡Deja de gastar $5 todos los días en café!)',
        winning_score: 96,
        margin: '62% (~$40 ganancia por unidad)',
        format: 'short',
        visual_style: 'luxury_dark',
        timestamp: new Date().toISOString(),
      };
    }

    // 2. Despacho al endpoint de ideas de YouTube Automation (real, vía SSRF-safe fetch).
    const factoryBase = getFactoryUrl();
    const factoryIdeasUrl = `${factoryBase}/api/factory/ideas`;
    const ideaPayload = {
      idea: `Review: ${selectedOpportunity.title} | Gancho: ${selectedOpportunity.angle} | Formato: ${selectedOpportunity.format}`,
    };

    let automationStatus: 'success' | 'failed' | 'unreachable' = 'success';
    let automationMessage = 'Video encolado y listo para producción.';
    let automationStatusCode = 200;

    try {
      const res = await safeFetch(factoryIdeasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ideaPayload),
        signal: AbortSignal.timeout(4000),
      });

      if (res.ok) {
        automationStatus = 'success';
        automationMessage = 'Conectado a YouTube Automation. Orden encolada en la fábrica exitosamente.';
        automationStatusCode = res.status;
      } else if (res.status >= 300 && res.status < 400) {
        automationStatus = 'failed';
        automationStatusCode = res.status;
        automationMessage = `Fábrica respondió con redirección ${res.status} — no seguida.`;
      } else {
        automationStatus = res.status >= 500 ? 'unreachable' : 'failed';
        automationStatusCode = res.status;
        automationMessage = `Fábrica local respondió con código HTTP ${res.status}`;
      }
    } catch (err: any) {
      if (err instanceof UnsafeUrlError) {
        automationStatus = 'failed';
        automationStatusCode = 403;
        automationMessage = `SSRF bloqueado: ${err.reason}`;
      } else {
        automationStatus = 'unreachable';
        automationStatusCode = 503;
        automationMessage = 'Fábrica en espera: no responde. Orden registrada localmente para el siguiente ciclo.';
      }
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
      opportunity: selectedOpportunity,
      automation_bridge: {
        status: automationStatus,
        status_code: automationStatusCode,
        message: automationMessage,
        target_endpoint: factoryIdeasUrl,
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
