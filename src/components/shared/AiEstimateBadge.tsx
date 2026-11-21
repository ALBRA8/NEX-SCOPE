'use client';

import { AlertTriangle } from 'lucide-react';

/**
 * Badge visible "Estimación IA — no es dato medido".
 * Se muestra SIEMPRE que la respuesta del backend venga con
 * `source: 'ai_estimate'`. Es un requisito de honestidad de datos:
 * ninguna vista puede presentar salidas del LLM como métricas reales.
 */
export function AiEstimateBadge({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div
      className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-600 dark:text-amber-400"
      data-testid="ai-estimate-badge"
    >
      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      <span>Estimación IA — no es dato medido</span>
    </div>
  );
}
