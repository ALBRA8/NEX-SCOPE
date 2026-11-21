import { NextRequest, NextResponse } from 'next/server';
import ZAI from 'z-ai-web-dev-sdk';
import { extractJson } from '@/lib/extract-json';
import { getAuthenticatedUser } from '@/lib/auth';
import { logError } from '@/lib/errors';

export interface WinningProduct {
  id: string;
  name: string;
  category: string;
  velocity: string;
  price: string;
  profit_margin: string;
  saturation: 'Baja' | 'Media' | 'Alta';
  viral_hook: string;
  audience: string;
  source_url: string;
  image_url?: string;
  selling_points: string[];
}

// Datos falsos eliminados (bloque 2): getFallbackProducts ya no existe.

export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser(req);

  try {
    const body = await req.json().catch(() => ({}));
    const category = String(body.category || 'Todas').trim();

    try {
      const zai = await ZAI.create();
      const prompt = `Actúa como un Experto en E-Commerce y Dropshipping Scout de TikTok Shop y Amazon Movers & Shakers.
Analiza productos que actualmente están explotando en ventas y demanda para la categoría "${category}".
Devuelve entre 4 y 6 productos ganadores con alta velocidad de venta, márgenes de ganancia atractivos y ganchos virales para videos cortos 9:16.

Responde ÚNICAMENTE en JSON con esta estructura:
{
  "products": [
    {
      "id": "prod_1",
      "name": "Nombre completo del producto",
      "category": "Categoría",
      "velocity": "+350% esta semana",
      "price": "$34.99",
      "profit_margin": "65% ($22 ganancia)",
      "saturation": "Baja",
      "viral_hook": "Gancho viral para abrir el video en los primeros 3 segundos",
      "audience": "Público objetivo ideal",
      "source_url": "https://amazon.com",
      "selling_points": ["Beneficio 1", "Beneficio 2", "Beneficio 3"]
    }
  ]
}
Valores de saturation permitidos: 'Baja' | 'Media' | 'Alta'.`;

      const aiRes = await zai.chat.completions.create({
        messages: [{ role: 'user', content: prompt }],
      });

      const raw = aiRes.choices[0]?.message?.content || '';
      const parsed = extractJson(raw);
      if (parsed && Array.isArray(parsed.products) && parsed.products.length > 0) {
        return NextResponse.json({ ok: true, source: 'ai_estimate', products: parsed.products });
      }
    } catch (aiErr) {
      logError('winning-products:ai-error', aiErr);
    }

    // Sin datos falsos: si la IA no está disponible se informa claramente (503).
    return NextResponse.json(
      { ok: false, error: 'IA no disponible para winning-products. Reintentá en unos segundos.', source: 'unavailable' },
      { status: 503 }
    );
  } catch (err: any) {
    logError('winning-products:unhandled', err);
    return NextResponse.json({ error: err.message || 'Error escaneando productos' }, { status: 500 });
  }
}
