import { NextRequest, NextResponse } from 'next/server';
import ZAI from 'z-ai-web-dev-sdk';
import { extractJson } from '@/lib/extract-json';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';

export interface ViralVideoItem {
  title: string;
  views: string;
  outlier_factor: string;
  published_days_ago: number;
  video_url: string;
}

export interface BreakoutChannel {
  id: string;
  channel_name: string;
  handle: string;
  avatar: string;
  channel_age_days: number;
  subscribers: string;
  video_count: number;
  niche: string;
  breakout_score: number;
  outlier_multiplier: string;
  growth_velocity: string;
  why_it_works: string;
  recommended_action: string;
  top_viral_videos: ViralVideoItem[];
}

// Datos falsos eliminados (bloque 2): getFallbackBreakoutChannels ya no existe.

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const niche = searchParams.get('niche') || 'General';
    const maxAge = searchParams.get('max_age') || '90';

    try {
      const zai = await ZAI.create();
      const prompt = `Actúa como un Algoritmo de Inteligencia Viral de Canales Ocultos (estilo Vanta / 1of10 / VidIQ Outliers).
Detecta canales de YouTube creados hace menos de ${maxAge} días que estén teniendo una explosión de visualizaciones anómalas (videos con 5x a 20x más vistas que su número de suscriptores) en el nicho "${niche}".

Devuelve entre 3 y 5 canales anómalos emergentes con análisis del truco de retención que usan y el desglose de su video más viral.

Responde ÚNICAMENTE en JSON con esta estructura exacta:
{
  "channels": [
    {
      "id": "chan_01",
      "channel_name": "Nombre del Canal",
      "handle": "@handle",
      "avatar": "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=100&h=100&fit=crop",
      "channel_age_days": 35,
      "subscribers": "9.5K",
      "video_count": 8,
      "niche": "${niche}",
      "breakout_score": 96,
      "outlier_multiplier": "14.2x",
      "growth_velocity": "+520 subs/día",
      "why_it_works": "Explicación del truco de retención, edición o gancho que lo hace viral",
      "recommended_action": "Cómo replicar el nicho y brecha detectada",
      "top_viral_videos": [
        {
          "title": "Título del video anómalo con más de 100k views",
          "views": "320K",
          "outlier_factor": "16x",
          "published_days_ago": 6,
          "video_url": "https://youtube.com"
        }
      ]
    }
  ]
}`;

      const aiRes = await zai.chat.completions.create({
        messages: [{ role: 'user', content: prompt }],
      });

      const raw = aiRes.choices[0]?.message?.content || '';
      const parsed = extractJson(raw);
      if (parsed && Array.isArray(parsed.channels) && parsed.channels.length > 0) {
        return NextResponse.json({ ok: true, source: 'ai_estimate', channels: parsed.channels });
      }
    } catch (aiErr) {
      logError('breakout-channels:ai-error', aiErr);
    }

    // Sin datos falsos: si la IA no está disponible se informa claramente (503).
    return NextResponse.json(
      { ok: false, error: 'IA no disponible para breakout-channels. Reintentá en unos segundos.', source: 'unavailable' },
      { status: 503 }
    );
  } catch (err: any) {
    logError('breakout-channels:unhandled', err);
    return NextResponse.json({ error: err.message || 'Error escaneando canales anómalos' }, { status: 500 });
  }
}
