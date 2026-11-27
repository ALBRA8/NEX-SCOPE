import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * NexScope — /api/affiliate-offers (auth, bloque 4)
 *
 * Catálogo de ofertas de afiliados EDITABLE por el usuario (CRUD en
 * Prisma, modelo AffiliateOffer con userId). La primera vez que el
 * usuario abre la vista, se siembra una plantilla de ejemplo marcada
 * `is_template: true` — los campos gravity/EPC/ventas de la plantilla
 * son ILUSTRATIVOS, no medidos. La respuesta lo declara explícitamente
 * en `catalog_note`.
 *
 * Endpoints (mismo path, acciones via POST action=):
 *   GET                       → lista del usuario (semilla si vacío)
 *   POST {action:'create', offer}    → crea oferta propia
 *   POST {action:'update', id, updates} → edita
 *   POST {action:'delete', id}  → elimina
 *   POST {action:'delete-template'} → elimina todas las plantillas
 */

interface TemplateSeed {
  title: string; network: string; niche: string; price: string;
  payoutAvg: string; commissionPct: number | null; gravityScore: number | null;
  unitsSold: number | null; epc: string; vendor: string;
  affiliatePageUrl: string; salesPageUrl: string; hook: string;
}

const TEMPLATE_SEEDS: TemplateSeed[] = [
  {
    title: 'Ejemplo: Suite de Producción de Video IA (plantilla)',
    network: 'JVZoo', niche: 'AI & Software', price: '$67.00',
    payoutAvg: '$187.50', commissionPct: 50, gravityScore: 180, unitsSold: 1100,
    epc: '$2.10', vendor: 'Ejemplo Vendor',
    affiliatePageUrl: '', salesPageUrl: 'https://ejemplo.com/sales-page',
    hook: 'Ejemplo de gancho — reemplazá esta oferta por una real del marketplace.',
  },
  {
    title: 'Ejemplo: Curso de Trading con IA (plantilla)',
    network: 'ClickBank', niche: 'Finanzas & Trading', price: '$47.00',
    payoutAvg: '$120.00', commissionPct: 60, gravityScore: 95, unitsSold: 450,
    epc: '$1.35', vendor: 'Ejemplo Vendor 2',
    affiliatePageUrl: '', salesPageUrl: 'https://ejemplo.com/trading-curso',
    hook: 'Ejemplo de gancho para Finanzas & Trading.',
  },
];

const ALLOWED_NETWORKS = new Set(['JVZoo', 'ClickBank', 'Hotmart', 'Digistore24', 'Otro']);

function serializeOffer(o: {
  id: string; title: string; network: string; niche: string; price: string;
  payoutAvg: string; commissionPct: number | null; gravityScore: number | null;
  unitsSold: number | null; epc: string; vendor: string;
  affiliatePageUrl: string; salesPageUrl: string; hook: string;
  isTemplate: boolean; createdAt: Date; updatedAt: Date;
}) {
  return {
    id: o.id,
    title: o.title,
    network: o.network,
    niche: o.niche,
    price: o.price,
    payout_avg: o.payoutAvg,
    commission_pct: o.commissionPct,
    gravity_score: o.gravityScore,
    units_sold: o.unitsSold,
    epc: o.epc,
    vendor: o.vendor,
    affiliate_page_url: o.affiliatePageUrl,
    sales_page_url: o.salesPageUrl,
    hook: o.hook,
    is_template: o.isTemplate,
    created_at: o.createdAt.toISOString(),
    updated_at: o.updatedAt.toISOString(),
  };
}

async function seedTemplatesIfEmpty(userId: string): Promise<number> {
  const count = await db.affiliateOffer.count({ where: { userId } });
  if (count > 0) return 0;
  await db.affiliateOffer.createMany({
    data: TEMPLATE_SEEDS.map((t) => ({ ...t, userId, isTemplate: true })),
  });
  return TEMPLATE_SEEDS.length;
}

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  try {
    const seeded = await seedTemplatesIfEmpty(user.id);
    const offers = await db.affiliateOffer.findMany({
      where: { userId: user.id },
      orderBy: { updatedAt: 'desc' },
    });

    return NextResponse.json({
      status: 'ok',
      catalog_type: 'plantilla editable por el usuario',
      catalog_note:
        'Los campos gravity/EPC/ventas de las filas marcadas is_template son ILUSTRATIVOS, no medidos. Editá o borrá las plantillas y agregá tus ofertas reales.',
      seeded_count: seeded,
      total: offers.length,
      offers: offers.map(serializeOffer),
      stats: {
        template_count: offers.filter((o) => o.isTemplate).length,
        user_count: offers.filter((o) => !o.isTemplate).length,
      },
    });
  } catch (err: any) {
    logError('affiliate-offers:GET', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

function sanitizeOfferInput(raw: any) {
  const data: Record<string, unknown> = {};
  if (typeof raw.title === 'string' && raw.title.trim()) data.title = raw.title.trim().slice(0, 200);
  if (typeof raw.network === 'string' && ALLOWED_NETWORKS.has(raw.network)) data.network = raw.network;
  if (typeof raw.niche === 'string') data.niche = raw.niche.slice(0, 120);
  if (typeof raw.price === 'string') data.price = raw.price.slice(0, 30);
  if (typeof raw.payout_avg === 'string') data.payoutAvg = raw.payout_avg.slice(0, 30);
  if (raw.commission_pct === null || Number.isFinite(Number(raw.commission_pct))) {
    data.commissionPct = raw.commission_pct === null || raw.commission_pct === '' ? null : Math.min(Math.max(Number(raw.commission_pct), 0), 100);
  }
  if (raw.gravity_score === null || Number.isFinite(Number(raw.gravity_score))) {
    data.gravityScore = raw.gravity_score === null || raw.gravity_score === '' ? null : Number(raw.gravity_score);
  }
  if (raw.units_sold === null || Number.isFinite(Number(raw.units_sold))) {
    data.unitsSold = raw.units_sold === null || raw.units_sold === '' ? null : Math.max(0, Math.round(Number(raw.units_sold)));
  }
  if (typeof raw.epc === 'string') data.epc = raw.epc.slice(0, 30);
  if (typeof raw.vendor === 'string') data.vendor = raw.vendor.slice(0, 120);
  if (typeof raw.affiliate_page_url === 'string') data.affiliatePageUrl = raw.affiliate_page_url.slice(0, 500);
  if (typeof raw.sales_page_url === 'string') data.salesPageUrl = raw.sales_page_url.slice(0, 500);
  if (typeof raw.hook === 'string') data.hook = raw.hook.slice(0, 500);
  if (typeof raw.is_template === 'boolean') data.isTemplate = raw.is_template;
  return data;
}

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  try {
    const body = await request.json();
    const { action, id, offer, updates } = body;

    if (action === 'create' && offer) {
      const data = sanitizeOfferInput(offer);
      if (!data.title) {
        return NextResponse.json({ ok: false, error: 'title es requerido' }, { status: 400 });
      }
      if (data.affiliatePageUrl && typeof data.affiliatePageUrl === 'string') {
        const { assertSafeOutboundUrl } = await import('@/lib/ssrf');
        try {
          await assertSafeOutboundUrl(data.affiliatePageUrl);
        } catch (err: any) {
          const reason = err?.reason || err?.message || 'unknown';
          return NextResponse.json({ ok: false, error: `URL rechazada: ${reason}` }, { status: 400 });
        }
      }
      const created = await db.affiliateOffer.create({
        data: { ...(data as any), userId: user.id, isTemplate: false },
      });
      return NextResponse.json({ ok: true, offer: serializeOffer(created) });
    }

    if (action === 'update' && id && updates) {
      const existing = await db.affiliateOffer.findFirst({ where: { id, userId: user.id } });
      if (!existing) return NextResponse.json({ ok: false, error: 'Oferta no encontrada' }, { status: 404 });
      const data = sanitizeOfferInput(updates);
      const updated = await db.affiliateOffer.update({ where: { id }, data });
      return NextResponse.json({ ok: true, offer: serializeOffer(updated) });
    }

    if (action === 'delete' && id) {
      const deleted = await db.affiliateOffer.deleteMany({ where: { id, userId: user.id } });
      if (deleted.count === 0) return NextResponse.json({ ok: false, error: 'Oferta no encontrada' }, { status: 404 });
      return NextResponse.json({ ok: true });
    }

    if (action === 'delete-template') {
      const deleted = await db.affiliateOffer.deleteMany({ where: { userId: user.id, isTemplate: true } });
      return NextResponse.json({ ok: true, deleted: deleted.count });
    }

    return NextResponse.json({ ok: false, error: 'Acción desconocida' }, { status: 400 });
  } catch (err: any) {
    logError('affiliate-offers:POST', err);
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
