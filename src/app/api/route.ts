import { NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';

export const dynamic = 'force-dynamic';

/**
 * NexScope — /api (raíz, pública)
 *
 * Versión leída de package.json en runtime (bloque 5, item 17):
 * fuente única de verdad — /api/version y /api siempre coinciden.
 */
async function readVersion(): Promise<string> {
  try {
    const raw = await fs.readFile(path.join(process.cwd(), 'package.json'), 'utf-8');
    const pkg = JSON.parse(raw);
    return pkg.version || 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function GET() {
  return NextResponse.json({
    name: 'NEX-SCOPE',
    version: await readVersion(),
    status: 'ok',
    docs: '/api/health',
  });
}
