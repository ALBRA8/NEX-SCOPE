/**
 * NexScope Agent — Universal LLM Provider Engine
 * Paridad con ALBRA AGENT SEED V1.0 (AGENTE-GENERAL)
 *
 * Soporta múltiples proveedores con detección automática y fallback:
 * 1. Groq (Ultra-rápido, Llama 3.3 / GPT-OSS)
 * 2. NVIDIA NIM (z-ai/glm-5.3-flash, Llama 3.1 70B)
 * 3. OpenAI (GPT-4o, GPT-4o-mini)
 * 4. Z.ai Web Dev SDK (Fallback en nube)
 */

import { db } from '@/lib/db';
import { readFile, writeFile } from 'fs/promises';
import path from 'path';

export interface ProviderConfig {
  provider: 'groq' | 'nvidia' | 'openai' | 'zai' | 'mock';
  base_url: string;
  model: string;
  api_key: string;
  temperature: number;
  top_p: number;
  max_tokens: number;
  timeout: number;
}

const SETTINGS_FILE = path.join(process.cwd(), '.provider-settings.json');

const ALLOWED_PROVIDERS = new Set(['groq', 'nvidia', 'openai', 'zai']);

/**
 * Guarda la configuración del proveedor. La API key SOLO se persiste en
 * la tabla Setting; el archivo .provider-settings.json recibe el resto
 * de los parámetros (no secretos). Si el archivo no puede escribirse
 * (filesystem read-only), seguimos — la DB tiene todo lo esencial.
 */
export async function saveProviderSettings(config: ProviderConfig): Promise<void> {
  const nonSecret = {
    provider: config.provider,
    base_url: config.base_url,
    model: config.model,
    temperature: config.temperature,
    top_p: config.top_p,
    max_tokens: config.max_tokens,
    timeout: config.timeout,
  };
  try {
    await writeFile(SETTINGS_FILE, JSON.stringify(nonSecret, null, 2), 'utf-8');
  } catch {
    // archivo opcional
  }

  if (config.api_key) {
    const dbKey =
      config.provider === 'groq'
        ? 'GROQ_API_KEY'
        : config.provider === 'nvidia'
          ? 'NVIDIA_API_KEY'
          : config.provider === 'openai'
            ? 'OPENAI_API_KEY'
            : null;
    if (dbKey) {
      await db.setting.upsert({
        where: { key: dbKey },
        update: { value: config.api_key },
        create: { key: dbKey, value: config.api_key },
      });
    }
  }
}

const DEFAULT_CONFIG: ProviderConfig = {
  provider: 'groq',
  base_url: 'https://api.groq.com/openai/v1',
  model: 'llama-3.3-70b-versatile',
  api_key: '',
  temperature: 0.5,
  top_p: 1.0,
  max_tokens: 2048,
  timeout: 60,
};

export async function getActiveProviderConfig(): Promise<ProviderConfig> {
  // 1. Configuración NO secreta desde .provider-settings.json
  //    (provider/base_url/model/params). La API key NUNCA se guarda acá —
  //    vive solo en la tabla Setting. Esto evita filtrar la clave si el
  //    archivo es commiteado por accidente o leído por un path traversal.
  let fileConfig: Partial<ProviderConfig> = {};
  let fileProvider: ProviderConfig['provider'] | null = null;
  try {
    const data = await readFile(SETTINGS_FILE, 'utf-8');
    const parsed = JSON.parse(data);
    if (parsed && typeof parsed === 'object') {
      fileConfig = {
        base_url: parsed.base_url,
        model: parsed.model,
        temperature: parsed.temperature,
        top_p: parsed.top_p,
        max_tokens: parsed.max_tokens,
        timeout: parsed.timeout,
      };
      fileProvider = ALLOWED_PROVIDERS.has(parsed.provider) ? parsed.provider : null;
    }
  } catch {
    // Si no existe, revisar base de datos y entorno
  }

  // 2. API key desde tabla Setting (fuente única de secretos)
  try {
    const keyByProvider: Record<string, string> = {
      groq: (await db.setting.findUnique({ where: { key: 'GROQ_API_KEY' } }))?.value || '',
      nvidia: (await db.setting.findUnique({ where: { key: 'NVIDIA_API_KEY' } }))?.value || '',
      openai: (await db.setting.findUnique({ where: { key: 'OPENAI_API_KEY' } }))?.value || '',
    };

    // Prioridad: provider guardado en archivo (si tiene key) → groq → nvidia → openai
    if (fileProvider && keyByProvider[fileProvider]) {
      return { ...DEFAULT_CONFIG, ...fileConfig, provider: fileProvider, api_key: keyByProvider[fileProvider] };
    }
    if (keyByProvider.groq) {
      return { ...DEFAULT_CONFIG, ...fileConfig, provider: 'groq', base_url: fileConfig.base_url || 'https://api.groq.com/openai/v1', model: fileConfig.model || 'llama-3.3-70b-versatile', api_key: keyByProvider.groq };
    }
    if (keyByProvider.nvidia) {
      return { ...DEFAULT_CONFIG, ...fileConfig, provider: 'nvidia', base_url: fileConfig.base_url || 'https://integrate.api.nvidia.com/v1', model: fileConfig.model || 'z-ai/glm-5.3-flash', api_key: keyByProvider.nvidia };
    }
    if (keyByProvider.openai) {
      return { ...DEFAULT_CONFIG, ...fileConfig, provider: 'openai', base_url: fileConfig.base_url || 'https://api.openai.com/v1', model: fileConfig.model || 'gpt-4o-mini', api_key: keyByProvider.openai };
    }
  } catch {
    // ignorar fallo de DB
  }

  // 3. Revisar variables de entorno del servidor
  if (process.env.GROQ_API_KEY) {
    return {
      ...DEFAULT_CONFIG,
      provider: 'groq',
      base_url: 'https://api.groq.com/openai/v1',
      model: 'llama-3.3-70b-versatile',
      api_key: process.env.GROQ_API_KEY,
    };
  }

  if (process.env.NVIDIA_API_KEY) {
    return {
      ...DEFAULT_CONFIG,
      provider: 'nvidia',
      base_url: 'https://integrate.api.nvidia.com/v1',
      model: 'z-ai/glm-5.3-flash',
      api_key: process.env.NVIDIA_API_KEY,
    };
  }

  if (process.env.OPENAI_API_KEY) {
    return {
      ...DEFAULT_CONFIG,
      provider: 'openai',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      api_key: process.env.OPENAI_API_KEY,
    };
  }

  // Fallback a ZAI si no hay claves externas
  return {
    ...DEFAULT_CONFIG,
    provider: 'zai',
    base_url: '',
    model: 'default',
    api_key: '',
  };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Invoca el LLM activo según la configuración universal de AGENTE-GENERAL.
 */
export async function callLLM(messages: ChatMessage[], options?: Partial<ProviderConfig>): Promise<string> {
  const config = { ...(await getActiveProviderConfig()), ...options };

  // Caso 1: Proveedores compatibles con OpenAI (Groq, NVIDIA NIM, OpenAI)
  if (config.provider === 'groq' || config.provider === 'nvidia' || config.provider === 'openai') {
    if (!config.api_key) {
      throw new Error(`API Key no configurada para el proveedor ${config.provider}`);
    }

    const endpoint = `${config.base_url.replace(/\/+$/, '')}/chat/completions`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.api_key}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: config.temperature,
        top_p: config.top_p,
        max_tokens: config.max_tokens,
      }),
      signal: AbortSignal.timeout((config.timeout || 60) * 1000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Error ${res.status} de ${config.provider}: ${errText.slice(0, 200)}`);
    }

    const json = await res.json();
    return json.choices?.[0]?.message?.content || '';
  }

  // Caso 2: Fallback a ZAI
  try {
    const ZAI = (await import('z-ai-web-dev-sdk')).default;
    const zai = await ZAI.create();
    const response = await zai.chat.completions.create({
      messages,
      temperature: config.temperature,
      max_tokens: config.max_tokens,
    });
    return response.choices?.[0]?.message?.content || '';
  } catch (err: any) {
    throw new Error(`Fallo en llamada a LLM: ${err.message || 'Error desconocido'}`);
  }
}
