import { NextRequest, NextResponse } from 'next/server';
import ZAI from 'z-ai-web-dev-sdk';
import { extractJson } from '@/lib/extract-json';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';

export interface FocalPoint {
  x: number; // percentage 0 - 100
  y: number; // percentage 0 - 100
  radius: number; // percentage
  intensity: number; // 0.0 - 1.0
  label: string;
}

export interface TitleOption {
  title: string;
  ctr_boost: string;
  angle: string;
}

export interface ThumbnailAnalysisResult {
  predicted_ctr: number;
  mobile_readability: number;
  facial_emotion: number;
  contrast_score: number;
  verdict: 'Viral Escalable' | 'Buen Rendimiento' | 'Requiere Ajustes';
  critique: string;
  focal_points: FocalPoint[];
  high_ctr_titles: TitleOption[];
}

// Datos falsos eliminados (bloque 2): getFallbackAnalysis ya no existe.

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { image_url, title, niche } = body;

    const currentNiche = niche || 'General';
    const currentTitle = title || 'Video Viral de Alto Impacto';

    try {
      const zai = await ZAI.create();
      const prompt = `Actúa como el Algoritmo de Visión y Predicción de CTR de YouTube (estilo 1of10 / Vanta Thumbnail AI / MrBeast Thumbnail Team).
Analiza una miniatura y título del nicho "${currentNiche}" con el título preliminar "${currentTitle}".

Evalúa:
1. predicted_ctr (0-100)
2. mobile_readability (0-100)
3. facial_emotion (0-100)
4. contrast_score (0-100)
5. verdict: "Viral Escalable" | "Buen Rendimiento" | "Requiere Ajustes"
6. critique: recomendación accionable de qué cambiar para ganar clics
7. focal_points: 3 puntos porcentuales (x: 0-100, y: 0-100, radius: 15-28, intensity: 0.7-1.0, label) donde los ojos humanos se fijarán en los primeros 0.8s
8. high_ctr_titles: 3 títulos alternativos con brechas de curiosidad y su predicción de aumento de CTR (+15% a +35%)

Responde ÚNICAMENTE en JSON con esta estructura exacta:
{
  "predicted_ctr": 88,
  "mobile_readability": 90,
  "facial_emotion": 85,
  "contrast_score": 92,
  "verdict": "Viral Escalable",
  "critique": "Explicación concisa y técnica",
  "focal_points": [
    {"x": 40, "y": 40, "radius": 22, "intensity": 0.95, "label": "Foco 1"},
    {"x": 70, "y": 50, "radius": 20, "intensity": 0.85, "label": "Foco 2"},
    {"x": 50, "y": 80, "radius": 20, "intensity": 0.75, "label": "Foco 3"}
  ],
  "high_ctr_titles": [
    {"title": "Título sugerido 1", "ctr_boost": "+26% CTR", "angle": "Curiosidad"},
    {"title": "Título sugerido 2", "ctr_boost": "+21% CTR", "angle": "Alerta"},
    {"title": "Título sugerido 3", "ctr_boost": "+17% CTR", "angle": "Historia"}
  ]
}`;

      const aiRes = await zai.chat.completions.create({
        messages: [{ role: 'user', content: prompt }],
      });

      const raw = aiRes.choices[0]?.message?.content || '';
      const parsed = extractJson(raw);
      if (parsed && typeof parsed.predicted_ctr === 'number') {
        return NextResponse.json({ ok: true, source: 'ai_estimate', analysis: parsed });
      }
    } catch (aiErr) {
      logError('thumbnail-analyzer:ai-error', aiErr);
    }

    // Sin datos falsos: si la IA no está disponible se informa claramente (503).
    return NextResponse.json(
      { ok: false, error: 'IA no disponible para thumbnail-analyzer. Reintentá en unos segundos.', source: 'unavailable' },
      { status: 503 }
    );
  } catch (err: any) {
    logError('thumbnail-analyzer:unhandled', err);
    return NextResponse.json({ error: err.message || 'Error en análisis de miniatura' }, { status: 500 });
  }
}
