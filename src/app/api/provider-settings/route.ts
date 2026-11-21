import { NextRequest, NextResponse } from 'next/server';
import { getActiveProviderConfig, saveProviderSettings } from '@/lib/agent/providers';
import { getAuthenticatedUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * Lista blanca de base_url permitidos. Evita que un usuario autenticado
 * redirija las llamadas del agente LLM a un servidor propio para robar
 * la API key (exfiltración por exfiltración de credenciales).
 */
const ALLOWED_BASE_URLS = new Set([
  'https://api.groq.com/openai/v1',
  'https://integrate.api.nvidia.com/v1',
  'https://api.openai.com/v1',
  'https://api.z.ai/api/paas/v4',
]);

const ALLOWED_PROVIDERS = new Set(['groq', 'nvidia', 'openai', 'zai']);

function maskKey(key: string): string {
  if (!key) return '';
  return key.length > 8
    ? `${key.slice(0, 4)}...${key.slice(-4)}`
    : '****';
}

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }
  const config = await getActiveProviderConfig();
  return NextResponse.json({
    provider: config.provider,
    base_url: config.base_url,
    model: config.model,
    temperature: config.temperature,
    top_p: config.top_p,
    max_tokens: config.max_tokens,
    timeout: config.timeout,
    has_key: Boolean(config.api_key),
    api_key_masked: maskKey(config.api_key),
  });
}

export async function PUT(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const provider = ALLOWED_PROVIDERS.has(body.provider) ? body.provider : 'groq';
    const baseUrl = String(body.base_url || '').trim();

    // Validación de lista blanca — CRÍTICO. Sin esto, un PUT con
    // base_url propio convertiría NEX-SCOPE en un proxy de exfiltración.
    if (baseUrl && !ALLOWED_BASE_URLS.has(baseUrl)) {
      return NextResponse.json(
        {
          ok: false,
          error: `base_url no permitido. Valores aceptados: ${[...ALLOWED_BASE_URLS].join(', ')}`,
        },
        { status: 400 }
      );
    }

    const effectiveBaseUrl =
      baseUrl ||
      (provider === 'groq'
        ? 'https://api.groq.com/openai/v1'
        : provider === 'nvidia'
          ? 'https://integrate.api.nvidia.com/v1'
          : provider === 'openai'
            ? 'https://api.openai.com/v1'
            : 'https://api.z.ai/api/paas/v4');

    const apiKey = String(body.api_key || '');
    const temperature = Math.min(Math.max(Number(body.temperature) || 0.5, 0), 2);
    const topP = Math.min(Math.max(Number(body.top_p) || 1.0, 0), 1);
    const maxTokens = Math.min(Math.max(Number(body.max_tokens) || 2048, 1), 32_000);
    const timeout = Math.min(Math.max(Number(body.timeout) || 60, 5), 300);

    await saveProviderSettings({
      provider,
      base_url: effectiveBaseUrl,
      model: String(body.model || '').slice(0, 120),
      api_key: apiKey,
      temperature,
      top_p: topP,
      max_tokens: maxTokens,
      timeout,
    });

    return NextResponse.json({ ok: true, message: 'Configuración de proveedor guardada' });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }
}
