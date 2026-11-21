import { NextRequest, NextResponse } from 'next/server';
import ZAI from 'z-ai-web-dev-sdk';
import { extractJson } from '@/lib/extract-json';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';

export interface ViralSound {
  id: string;
  title: string;
  artist: string;
  growth: string;
  video_count: string;
  mood: string;
  best_niche: string;
  suggested_pacing: 'fast' | 'normal' | 'slow';
  preview_url: string;
}

// Datos falsos eliminados (bloque 2): getFallbackSounds ya no existe.

export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser(req);

  try {
    const body = await req.json().catch(() => ({}));
    const mood = String(body.mood || 'Todos').trim();

    try {
      const zai = await ZAI.create();
      const prompt = `Actúa como un Curador de Tendencias de TikTok Creative Center y Analista de Música Viral.
Analiza los audios y canciones que están en tendencia esta semana en TikTok Reels y Shorts para el estilo "${mood}".
Devuelve entre 4 y 6 pistas virales con alta velocidad de crecimiento y recomendación de nicho.

Responde ÚNICAMENTE en JSON con esta estructura:
{
  "sounds": [
    {
      "id": "sound_1",
      "title": "Nombre de la pista o canción",
      "artist": "Artista o remixer",
      "growth": "+350% esta semana",
      "video_count": "450K videos",
      "mood": "Misterio / Advertencia",
      "best_niche": "Nichos recomendados",
      "suggested_pacing": "fast",
      "preview_url": "https://www.tiktok.com/music/popular"
    }
  ]
}
Valores de suggested_pacing permitidos: 'fast' | 'normal' | 'slow'.`;

      const aiRes = await zai.chat.completions.create({
        messages: [{ role: 'user', content: prompt }],
      });

      const raw = aiRes.choices[0]?.message?.content || '';
      const parsed = extractJson(raw);
      if (parsed && Array.isArray(parsed.sounds) && parsed.sounds.length > 0) {
        return NextResponse.json({ ok: true, source: 'ai_estimate', sounds: parsed.sounds });
      }
    } catch (aiErr) {
      logError('viral-sounds:ai-error', aiErr);
    }

    // Sin datos falsos: si la IA no está disponible se informa claramente (503).
    return NextResponse.json(
      { ok: false, error: 'IA no disponible para viral-sounds. Reintentá en unos segundos.', source: 'unavailable' },
      { status: 503 }
    );
  } catch (err: any) {
    logError('viral-sounds:unhandled', err);
    return NextResponse.json({ error: err.message || 'Error escaneando audios virales' }, { status: 500 });
  }
}
