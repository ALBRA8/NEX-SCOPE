import { NextRequest, NextResponse } from 'next/server';
import ZAI from 'z-ai-web-dev-sdk';
import { extractJson } from '@/lib/extract-json';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';

export interface CompetitorAd {
  id: string;
  brand_name: string;
  platform: 'meta' | 'tiktok';
  headline: string;
  copy_text: string;
  hook: string;
  hook_category: 'advertencia' | 'curiosidad' | 'problema_solucion' | 'prueba_social';
  days_active: number;
  winning_score: number;
  media_type: 'video' | 'image' | 'carousel';
  cta: string;
  source_url?: string;
}

function calculateWinningScore(days: number, media: string): number {
  let score = 40;
  if (days >= 60) score += 45;
  else if (days >= 30) score += 38;
  else if (days >= 14) score += 28;
  else if (days >= 7) score += 15;
  else score += 5;

  if (media === 'video') score += 10;
  else if (media === 'carousel') score += 6;
  else score += 3;

  return Math.min(99, Math.max(10, score));
}

// Datos falsos eliminados (bloque 2): getMockAds ya no existe.

export async function POST(req: NextRequest) {
  // Auth gate opcional / permissivo para pruebas locales fluidas
  const user = await getAuthenticatedUser(req);

  try {
    const body = await req.json().catch(() => ({}));
    const query = String(body.query || body.brand || body.niche || '').trim();
    if (!query) {
      return NextResponse.json({ error: 'Parámetro query requerido' }, { status: 400 });
    }

    try {
      const zai = await ZAI.create();
      const prompt = `Actúa como un Media Buyer Senior y Analista de Creatify / AdSpy.
Analiza la marca o nicho "${query}" en Meta Ads Library y TikTok Ads.
Devuelve entre 4 y 6 anuncios ganadores que lleven semanas activos, con ganchos persuasivos y copys de alta conversión.

Estructura de respuesta en JSON estrictamente:
{
  "ads": [
    {
      "brand_name": "Nombre de marca o tienda",
      "platform": "meta",
      "headline": "Titular de oferta o gancho",
      "copy_text": "Texto completo del anuncio",
      "hook": "Primera frase que engancha",
      "hook_category": "advertencia",
      "days_active": 45,
      "media_type": "video",
      "cta": "Comprar ahora"
    }
  ]
}
Categorías permitidas de hook_category: 'advertencia' | 'curiosidad' | 'problema_solucion' | 'prueba_social'.`;

      const aiRes = await zai.chat.completions.create({
        messages: [{ role: 'user', content: prompt }],
      });

      const raw = aiRes.choices[0]?.message?.content || '';
      const parsed = extractJson(raw);
      if (parsed && Array.isArray(parsed.ads) && parsed.ads.length > 0) {
        const ads: CompetitorAd[] = parsed.ads.map((a: any, i: number) => {
          const days = Number(a.days_active) || 15;
          const media = a.media_type === 'carousel' || a.media_type === 'image' ? a.media_type : 'video';
          return {
            id: `ad_ai_${i + 1}_${Date.now()}`,
            brand_name: String(a.brand_name || query).slice(0, 80),
            platform: a.platform === 'tiktok' ? 'tiktok' : 'meta',
            headline: String(a.headline || 'Oferta Exclusiva').slice(0, 100),
            copy_text: String(a.copy_text || '').slice(0, 600),
            hook: String(a.hook || a.copy_text || '').slice(0, 140),
            hook_category: ['advertencia', 'curiosidad', 'problema_solucion', 'prueba_social'].includes(a.hook_category)
              ? a.hook_category
              : 'curiosidad',
            days_active: days,
            winning_score: calculateWinningScore(days, media),
            media_type: media,
            cta: String(a.cta || 'Comprar ahora').slice(0, 30),
            source_url: `https://www.facebook.com/ads/library/?q=${encodeURIComponent(a.brand_name || query)}`,
          };
        });

        ads.sort((a, b) => b.winning_score - a.winning_score);
        return NextResponse.json({ ok: true, source: 'ai_estimate', ads });
      }
    } catch (aiErr) {
      logError('ad-spy:ai-error', aiErr);
    }

    // Fallback heurístico si no hay conexión ZAI
    // Sin datos falsos: si la IA no está disponible se informa claramente (503).
    return NextResponse.json(
      { ok: false, error: 'IA no disponible para ad-spy. Reintentá en unos segundos.', source: 'unavailable' },
      { status: 503 }
    );
  } catch (err: any) {
    logError('ad-spy:unhandled', err);
    return NextResponse.json({ error: err.message || 'Error en el radar de espionaje' }, { status: 500 });
  }
}
