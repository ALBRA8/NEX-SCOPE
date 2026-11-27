import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/errors';
import { timingSafeEqual } from 'node:crypto';
import { safeFetch, UnsafeUrlError } from '@/lib/ssrf';
import {
  getSchedulerConfig,
  recordCycleResult,
} from '@/lib/scheduler';

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// AUTH — worker OR authenticated user
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function workerSecretMatches(headerValue: string | null): boolean {
  const expected = process.env.SCHEDULER_WORKER_SECRET;
  if (!expected || typeof expected !== 'string' || expected.length < 16 || expected.startsWith('cambia-esto')) {
    return false;
  }
  if (!headerValue) return false;
  const a = Buffer.from(headerValue);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function authenticate(request: NextRequest): Promise<
  | { kind: 'worker'; userId?: string }
  | { kind: 'user'; userId: string }
  | { kind: 'none' }
> {
  if (workerSecretMatches(request.headers.get('x-worker-secret'))) {
    // Worker can pass ?userId=... to run a cycle for a specific user.
    const userId = request.nextUrl.searchParams.get('userId') || undefined;
    return { kind: 'worker', userId };
  }
  const { getAuthenticatedUser } = await import('@/lib/auth');
  const user = await getAuthenticatedUser(request);
  if (!user) return { kind: 'none' };
  return { kind: 'user', userId: user.id };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// HELPERS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

function getFactoryUrl(): string {
  const fromEnv = process.env.FACTORY_URL;
  if (fromEnv && typeof fromEnv === 'string' && /^https?:\/\//.test(fromEnv)) {
    return fromEnv.replace(/\/$/, '');
  }
  return 'http://127.0.0.1:8000';
}

async function sendNotifyWebhook(
  webhookUrl: string | null,
  payload: Record<string, unknown>
): Promise<{
  status: string;
  statusCode?: number;
  message: string;
}> {
  if (!webhookUrl) {
    return { status: 'not_configured', message: 'Webhook no configurado.' };
  }
  try {
    const res = await safeFetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      // User-supplied webhooks must NOT get the loopback factory allowlist.
      // This is the strict-mode flag in safeFetch that refuses any private
      // IP including 127.0.0.1:8000.
      allowLoopbackFactory: false,
      signal: AbortSignal.timeout(5000),
    });
    if (res.status >= 300 && res.status < 400) {
      return {
        status: 'failed',
        statusCode: res.status,
        message: `Webhook respondió con redirección ${res.status} — no seguida.`,
      };
    }
    if (res.ok) {
      return { status: 'success', statusCode: res.status, message: 'Webhook recibió la notificación.' };
    }
    return {
      status: 'failed',
      statusCode: res.status,
      message: `Webhook respondió HTTP ${res.status}`,
    };
  } catch (err: any) {
    if (err instanceof UnsafeUrlError) {
      return { status: 'failed', statusCode: 403, message: `SSRF bloqueado: ${err.reason}` };
    }
    return { status: 'failed', message: `Webhook inalcanzable: ${err?.message || 'network error'}` };
  }
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// POST — run one scheduler cycle
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export async function POST(request: NextRequest) {
  const startMs = Date.now();
  const auth = await authenticate(request);
  if (auth.kind === 'none') {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  // Worker mode REQUIRES a userId (the worker iterates users and calls
  // run-cycle once per user with ?userId=...).
  if (auth.kind === 'worker' && !auth.userId) {
    return NextResponse.json(
      { ok: false, error: 'worker mode requires ?userId=<id>' },
      { status: 400 }
    );
  }

  const userId = auth.kind === 'worker' ? auth.userId! : auth.userId;

  try {
    const body = await request.json().catch(() => ({}));
    const mode: 'affiliate' | 'ecommerce' = body.mode === 'ecommerce' ? 'ecommerce' : 'affiliate';
    const forcedNiche = body.niche || 'AI & Software';

    // Pull the user's config so we can honor their preferred niche and
    // notify webhook.
    const config = await getSchedulerConfig(userId);

    let selectedOpportunity: any;

    if (mode === 'affiliate') {
      // Pull the user's top affiliate offer from their editable catalog.
      // The catalog is seeded with template rows on first access; rows
      // marked isTemplate=true have ILLUSTRATIVE gravity_score values,
      // which we surface in the response so the UI can show an
      // "(estimación)" badge for template-sourced opportunities.
      const { db } = await import('@/lib/db');
      const offers = await db.affiliateOffer.findMany({
        where: { userId },
        orderBy: { updatedAt: 'desc' },
        take: 50,
      });
      // Sort client-side by gravity_score desc (nullable → treat as 0).
      const sorted = [...offers].sort((a, b) => {
        const ga = a.gravityScore ?? 0;
        const gb = b.gravityScore ?? 0;
        return gb - ga;
      });
      const topOffer = sorted[0];

      if (!topOffer) {
        return NextResponse.json({
          ok: false,
          error: 'No hay ofertas de afiliados en el catálogo. Agrega una desde la vista Ofertas Afiliadas.',
        }, { status: 400 });
      }

      const isEstimate = topOffer.isTemplate;
      selectedOpportunity = {
        title: topOffer.title,
        niche: topOffer.niche || forcedNiche,
        angle: topOffer.hook || `Review: ${topOffer.title}`,
        winning_score: Math.min(
          99,
          Math.round((topOffer.gravityScore ?? 0) / 2) + 20
        ),
        margin: `Comisión ${topOffer.commissionPct ?? '?'}% · Payout ${topOffer.payoutAvg || '?'}`,
        format: config.target_format || 'short',
        visual_style: 'neon_studio_pip',
        affiliate_url: topOffer.affiliatePageUrl,
        timestamp: new Date().toISOString(),
        source: isEstimate ? 'ai_estimate' : 'user_catalog',
        is_template: isEstimate,
      };
    } else {
      selectedOpportunity = {
        title: 'Cafetera Espresso Portátil OutIn (Trend +380%)',
        niche: forcedNiche,
        angle: 'Problema vs Solución (Arcads Hook: ¡Deja de gastar $5 todos los días en café!)',
        winning_score: 96,
        margin: '62% (~$40 ganancia por unidad)',
        format: config.target_format || 'short',
        visual_style: 'luxury_dark',
        timestamp: new Date().toISOString(),
      };
    }

    // Dispatch to the factory.
    const factoryBase = getFactoryUrl();
    const factoryIdeasUrl = `${factoryBase}/api/factory/ideas`;
    const ideaPayload = {
      idea: `Review: ${selectedOpportunity.title} | Gancho: ${selectedOpportunity.angle} | Formato: ${selectedOpportunity.format}`,
    };

    let factoryStatus: 'success' | 'failed' | 'unreachable' = 'success';
    let factoryStatusCode: number | undefined;
    let factoryMessage = 'Video encolado y listo para producción.';

    try {
      const res = await safeFetch(factoryIdeasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ideaPayload),
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        factoryStatus = 'success';
        factoryStatusCode = res.status;
        factoryMessage = 'Conectado a YouTube Automation. Orden encolada en la fábrica exitosamente.';
      } else if (res.status >= 300 && res.status < 400) {
        factoryStatus = 'failed';
        factoryStatusCode = res.status;
        factoryMessage = `Fábrica respondió con redirección ${res.status} — no seguida.`;
      } else {
        factoryStatus = res.status >= 500 ? 'unreachable' : 'failed';
        factoryStatusCode = res.status;
        factoryMessage = `Fábrica local respondió con código HTTP ${res.status}`;
      }
    } catch (err: any) {
      if (err instanceof UnsafeUrlError) {
        factoryStatus = 'failed';
        factoryStatusCode = 403;
        factoryMessage = `SSRF bloqueado: ${err.reason}`;
      } else {
        factoryStatus = 'unreachable';
        factoryStatusCode = 503;
        factoryMessage = 'Fábrica en espera: no responde. Orden registrada localmente para el siguiente ciclo.';
      }
    }

    // Notify webhook (user-supplied URL — strict SSRF mode).
    const cycleId = `cycle_${Date.now()}_${userId.slice(-6)}`;
    const notifyPayload = {
      event: 'autonomous_cycle_completed',
      cycle_id: cycleId,
      user_id: userId,
      title: `🎉 [Piloto Automático] Video Encolado: ${selectedOpportunity.title}`,
      details: `Nicho: ${selectedOpportunity.niche} | ${selectedOpportunity.margin}`,
      hook: selectedOpportunity.angle,
      factory_status: factoryStatus,
      duration_ms: Date.now() - startMs,
    };
    const notifyResult = await sendNotifyWebhook(config.notify_webhook, notifyPayload);

    // Record the cycle result (updates stats + creates AutomationLog row).
    await recordCycleResult(userId, cycleId, {
      mode,
      opportunityTitle: selectedOpportunity.title,
      opportunityNiche: selectedOpportunity.niche,
      opportunityAngle: selectedOpportunity.angle,
      factoryStatus,
      factoryStatusCode,
      factoryMessage,
      factoryEndpoint: factoryIdeasUrl,
      notifyStatus: notifyResult.status,
      notifyStatusCode: notifyResult.statusCode,
      notifyMessage: notifyResult.message,
      executionTimeMs: Date.now() - startMs,
      status: factoryStatus === 'success' ? 'completed' : 'failed',
    });

    return NextResponse.json({
      ok: true,
      cycle_id: cycleId,
      mode: auth.kind,
      user_id: userId,
      execution_time_ms: Date.now() - startMs,
      opportunity: selectedOpportunity,
      automation_bridge: {
        status: factoryStatus,
        status_code: factoryStatusCode,
        message: factoryMessage,
        target_endpoint: factoryIdeasUrl,
      },
      notification: {
        status: notifyResult.status,
        status_code: notifyResult.statusCode,
        message: notifyResult.message,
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
