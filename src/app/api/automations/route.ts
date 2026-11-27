import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';
import { assertSafeOutboundUrl } from '@/lib/ssrf';

export const dynamic = 'force-dynamic';

/**
 * NexScope — /api/automations (auth, bloque 3)
 *
 * Reglas de automatización PERSISTIDAS en Prisma (modelo AutomationRule).
 * El estado en memoria (RULES_DB / LOGS_DB) y las cifras inventadas
 * (total_dispatches: 14, 8, 3 — logs de ejemplo con URLs mock-*) fueron
 * eliminados. Todo empieza en 0 y el historial es real.
 *
 * La URL de la fábrica es configurable: FACTORY_URL (default 127.0.0.1:8000).
 */

const FACTORY_URL = (process.env.FACTORY_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');

const ALLOWED_TRIGGERS = new Set(['winning_products', 'breakout_channels', 'ad_spy', 'viral_sounds']);
const ALLOWED_TARGETS = new Set(['youtube_automation', 'external_webhook']);

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  try {
    const [rules, logs] = await Promise.all([
      db.automationRule.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
      }),
      db.automationLog.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);

    return NextResponse.json({
      ok: true,
      rules: rules.map(serializeRule),
      recent_logs: logs.map(serializeLog),
      automation_engine_status: 'online',
    });
  } catch (err: any) {
    logError('automations:GET', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  try {
    const body = await request.json();
    const { action, rule_id, rule } = body;

    if (action === 'toggle' && rule_id) {
      const existing = await db.automationRule.findFirst({ where: { id: rule_id, userId: user.id } });
      if (!existing) return NextResponse.json({ ok: false, error: 'Regla no encontrada' }, { status: 404 });
      const updated = await db.automationRule.update({
        where: { id: rule_id },
        data: { enabled: !existing.enabled },
      });
      return NextResponse.json({ ok: true, rule: serializeRule(updated) });
    }

    if (action === 'create' && rule) {
      const targetType = ALLOWED_TARGETS.has(rule.target_type) ? rule.target_type : 'youtube_automation';
      const triggerSource = ALLOWED_TRIGGERS.has(rule.trigger_source) ? rule.trigger_source : 'winning_products';
      let targetUrl = String(rule.target_url || '').trim();

      if (!targetUrl) {
        targetUrl = targetType === 'youtube_automation'
          ? `${FACTORY_URL}/api/factory/ideas`
          : '';
      }

      // SSRF guard también al crear reglas (no solo al despachar).
      // assertSafeOutboundUrl is async (DNS-lookup based) — we await it
      // and catch UnsafeUrlError for the rejection path.
      if (targetUrl) {
        try {
          await assertSafeOutboundUrl(targetUrl);
        } catch (err: any) {
          const reason = err?.reason || err?.message || 'unknown';
          return NextResponse.json(
            { ok: false, error: `target_url rechazado por política SSRF: ${reason}` },
            { status: 400 }
          );
        }
      }

      const created = await db.automationRule.create({
        data: {
          userId: user.id,
          name: String(rule.name || 'Nueva Regla Automatizada').slice(0, 140),
          enabled: true,
          triggerSource,
          conditionLabel: String(rule.condition_label || 'Condición personalizada').slice(0, 200),
          targetType,
          targetUrl,
          targetFormat: ['short', 'long'].includes(rule.target_format) ? rule.target_format : 'short',
        },
      });
      return NextResponse.json({ ok: true, rule: serializeRule(created) });
    }

    if (action === 'delete' && rule_id) {
      const deleted = await db.automationRule.deleteMany({
        where: { id: rule_id, userId: user.id },
      });
      if (deleted.count === 0) {
        return NextResponse.json({ ok: false, error: 'Regla no encontrada' }, { status: 404 });
      }
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ ok: false, error: 'Acción desconocida' }, { status: 400 });
  } catch (err: any) {
    logError('automations:POST', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

function serializeRule(r: {
  id: string; name: string; enabled: boolean; triggerSource: string;
  conditionLabel: string; targetType: string; targetUrl: string;
  targetFormat: string; totalDispatches: number; lastDispatchedAt: Date | null; createdAt: Date;
}) {
  return {
    id: r.id,
    name: r.name,
    enabled: r.enabled,
    trigger_source: r.triggerSource,
    condition_label: r.conditionLabel,
    target_type: r.targetType,
    target_url: r.targetUrl,
    target_format: r.targetFormat,
    total_dispatches: r.totalDispatches,
    last_dispatched_at: r.lastDispatchedAt?.toISOString() || null,
    created_at: r.createdAt.toISOString(),
  };
}

function serializeLog(l: {
  id: string; userId: string | null; cycleId: string; mode: string;
  opportunityTitle: string | null; opportunityNiche: string | null;
  opportunityAngle: string | null; factoryStatus: string; factoryStatusCode: number | null;
  factoryMessage: string | null; factoryEndpoint: string | null; notifyStatus: string | null;
  notifyStatusCode: number | null; notifyMessage: string | null;
  executionTimeMs: number; status: string; createdAt: Date;
}) {
  return {
    id: l.id,
    cycle_id: l.cycleId,
    mode: l.mode,
    opportunity_title: l.opportunityTitle,
    opportunity_niche: l.opportunityNiche,
    opportunity_angle: l.opportunityAngle,
    factory_status: l.factoryStatus,
    factory_status_code: l.factoryStatusCode,
    factory_message: l.factoryMessage,
    factory_endpoint: l.factoryEndpoint,
    notify_status: l.notifyStatus,
    notify_status_code: l.notifyStatusCode,
    notify_message: l.notifyMessage,
    execution_time_ms: l.executionTimeMs,
    status: l.status,
    timestamp: l.createdAt.toISOString(),
  };
}
