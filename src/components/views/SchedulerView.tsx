'use client';

import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AIModeBanner } from '@/components/shared/AIModeBanner';
import { useAIStatus } from '@/hooks/use-ai-status';
import { useToast } from '@/hooks/use-toast';
import {
  CalendarClock,
  Play,
  RotateCw,
  Clock,
  CheckCircle2,
  Bell,
  Layers,
  Sparkles,
  ArrowRight,
  ShieldCheck,
  Send,
  Loader2,
  XCircle,
} from 'lucide-react';
import { motion } from 'framer-motion';

export function SchedulerView() {
  const [config, setConfig] = useState<any>(null);
  const [cronStatus, setCronStatus] = useState<string>('stopped');
  const [loading, setLoading] = useState<boolean>(true);
  const [runningCycle, setRunningCycle] = useState<boolean>(false);
  const [lastCycleResult, setLastCycleResult] = useState<any>(null);

  // Controlled notifyWebhook state — synced with config.notify_webhook
  // but NOT defaulted to any mock URL. Empty string until the user types
  // something. Saved with the rest of the config via POST /api/scheduler.
  const [notifyWebhook, setNotifyWebhook] = useState<string>('');
  const [savingWebhook, setSavingWebhook] = useState<boolean>(false);
  const [testingWebhook, setTestingWebhook] = useState<boolean>(false);
  const [webhookTestResult, setWebhookTestResult] = useState<any>(null);

  const { status: aiStatus } = useAIStatus();
  const { toast } = useToast();

  const fetchConfig = async () => {
    try {
      const res = await fetch('/api/scheduler');
      const data = await res.json();
      if (data.ok && data.config) {
        setConfig(data.config);
        // Sync the controlled webhook input with the persisted value.
        // `notify_webhook` is null when unset — we coerce to '' so the
        // input shows the empty placeholder rather than the literal
        // string 'null'.
        setNotifyWebhook(data.config.notify_webhook || '');
      }
    } catch (err: any) {
      toast({
        title: 'Error al consultar piloto automático',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchConfig();
  }, []);

  const toggleScheduler = async () => {
    try {
      const res = await fetch('/api/scheduler', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle' }),
      });
      const data = await res.json();
      if (data.ok) {
        setConfig(data.config);
          setCronStatus(data.cron_status || 'stopped');
        toast({
          title: data.config.enabled ? '¡Piloto Automático ACTIVADO!' : 'Piloto Automático en PAUSA',
          description: data.config.enabled
            ? 'El radar escaneará y producirá videos según la frecuencia establecida.'
            : 'Las tareas programadas han sido detenidas.',
        });
      }
    } catch (err: any) {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    }
  };

  const runManualCycle = async () => {
    setRunningCycle(true);
    try {
      const res = await fetch('/api/scheduler/run-cycle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ niche: config?.preferred_niche || 'High RPM' }),
      });
      const data = await res.json();
      if (data.ok) {
        setLastCycleResult(data);
        // Refresh the config so the UI shows updated stats + lastRunAt.
        await fetchConfig();
        toast({
          title: '🎉 ¡Ciclo Autónomo Completado!',
          description: `Oportunidad: ${data.opportunity.title}`,
        });
      } else {
        toast({
          title: 'Error en ciclo autónomo',
          description: data.error || 'Respuesta inválida del servidor.',
          variant: 'destructive',
        });
      }
    } catch (err: any) {
      toast({
        title: 'Error en ciclo autónomo',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setRunningCycle(false);
    }
  };

  const runAffiliateCycle = async () => {
    setRunningCycle(true);
    try {
      const res = await fetch('/api/scheduler/run-cycle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'affiliate' }),
      });
      const data = await res.json();
      if (data.ok) {
        setLastCycleResult(data);
        await fetchConfig();
        toast({
          title: '🎉 ¡Lote de Afiliados Encolado!',
          description: `Oferta: ${data.opportunity.title}`,
        });
      } else {
        toast({
          title: 'Error al lanzar lote de afiliados',
          description: data.error || 'Respuesta inválida.',
          variant: 'destructive',
        });
      }
    } catch (err: any) {
      toast({
        title: 'Error al lanzar lote de afiliados',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setRunningCycle(false);
    }
  };

  // Save the notifyWebhook field via the scheduler update endpoint.
  // The route validates the URL with assertSafeOutboundUrl before
  // persisting — a 400 means the SSRF guard rejected it.
  const saveNotifyWebhook = async () => {
    setSavingWebhook(true);
    setWebhookTestResult(null);
    try {
      const res = await fetch('/api/scheduler', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update',
          updates: { notify_webhook: notifyWebhook || null },
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setConfig(data.config);
        toast({
          title: 'Webhook guardado',
          description: notifyWebhook
            ? 'La URL se validó con el guard SSRF y se persistió.'
            : 'Webhook limpiado — no se enviarán notificaciones.',
        });
      } else {
        toast({
          title: 'URL rechazada',
          description: data.error || 'La URL no pasó la validación SSRF.',
          variant: 'destructive',
        });
      }
    } catch (err: any) {
      toast({
        title: 'Error al guardar webhook',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setSavingWebhook(false);
    }
  };

  // Send a real test payload to the webhook and report the result.
  const testNotifyWebhook = async () => {
    setTestingWebhook(true);
    setWebhookTestResult(null);
    try {
      const res = await fetch('/api/scheduler/test-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhook_url: notifyWebhook || undefined }),
      });
      const data = await res.json();
      setWebhookTestResult(data.result || { status: 'failed', message: data.error });
      toast({
        title: data.ok ? 'Prueba enviada' : 'Prueba falló',
        description: data.result?.message || data.error,
        variant: data.ok && data.result?.status === 'success' ? 'default' : 'destructive',
      });
    } catch (err: any) {
      setWebhookTestResult({ status: 'failed', message: err.message });
      toast({
        title: 'Error al probar webhook',
        description: err.message,
        variant: 'destructive',
      });
    } finally {
      setTestingWebhook(false);
    }
  };

  // Render the next-run indicator based on the REAL next_run_timestamp
  // returned by the API (null when scheduler is paused or hasn't been
  // initialized yet).
  const nextRunLabel = (() => {
    if (!config?.enabled) return 'Pausado';
    if (!config?.next_run_timestamp) return 'Calculando…';
    const next = new Date(config.next_run_timestamp);
    const diffMs = next.getTime() - Date.now();
    if (diffMs <= 0) return 'Inminente';
    const diffH = Math.floor(diffMs / 3_600_000);
    const diffM = Math.floor((diffMs % 3_600_000) / 60_000);
    if (diffH >= 1) return `En ~${diffH}h ${diffM}m`;
    return `En ~${diffM}m`;
  })();

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      <AIModeBanner available={aiStatus.available} loading={aiStatus.loading} />

      {/* Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-card/60 backdrop-blur-md p-6 rounded-2xl border border-border/80 shadow-sm">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="p-2 rounded-xl bg-emerald-500/10 text-emerald-500 font-bold">
              <CalendarClock className="w-5 h-5" />
            </span>
            <h2 className="text-xl font-bold tracking-tight">Fábrica en Piloto Automático</h2>
            <Badge variant="outline" className="text-xs bg-emerald-500/10 text-emerald-400 border-emerald-500/20">
              INT-069
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Automatización total: búsqueda de nicho, selección de gancho y envío a fábrica sin intervención humana.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-background/60 border border-border/60">
            <span className="text-xs font-semibold text-muted-foreground">
              {cronStatus === 'active' ? '🟢 ACTIVO (worker)' : config?.enabled ? '🟠 Programador detenido — worker no activo' : '⚪ EN PAUSA'}
            </span>
            <Switch checked={config?.enabled || false} onCheckedChange={toggleScheduler} />
          </div>

          <Button
            size="sm"
            onClick={runManualCycle}
            disabled={runningCycle}
            className="h-9 gap-1.5 text-xs font-semibold bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-700 hover:to-emerald-600 text-white"
          >
            {runningCycle ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-white" />}
            Ejecutar Ciclo
          </Button>

          <Button
            size="sm"
            variant="outline"
            onClick={runAffiliateCycle}
            disabled={runningCycle}
            className="h-9 gap-1.5 font-bold text-xs bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/30"
          >
            {runningCycle ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-amber-400" />}
            Lote JVZoo
          </Button>
        </div>
      </div>

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Configuration */}
        <div className="lg:col-span-7 space-y-4">
          <Card className="border-border/80 bg-card/70 p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold flex items-center gap-2 text-foreground">
                <Clock className="w-4 h-4 text-emerald-400" /> Parámetros del Cron Autónomo
              </h3>
              <Badge variant="secondary" className="text-[10px] font-mono">
                Próximo escaneo: {nextRunLabel}
              </Badge>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-1.5">
                <label className="text-muted-foreground font-semibold">Frecuencia de Ejecución:</label>
                <Select
                  value={config?.frequency || 'daily_08am'}
                  onValueChange={(v) => {
                    // Persist immediately so the worker picks up the new schedule.
                    fetch('/api/scheduler', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ action: 'update', updates: { frequency: v } }),
                    }).then(() => fetchConfig());
                  }}
                >
                  <SelectTrigger className="h-9 text-xs bg-background/80">
                    <SelectValue placeholder="Frecuencia" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily_08am">🌅 Diario a las 08:00 AM</SelectItem>
                    <SelectItem value="every_12h">⏱️ Cada 12 Horas</SelectItem>
                    <SelectItem value="every_6h">⚡ Cada 6 Horas</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label className="text-muted-foreground font-semibold">Formato Objetivo:</label>
                <Select
                  value={config?.target_format || 'short'}
                  onValueChange={(v) => {
                    fetch('/api/scheduler', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ action: 'update', updates: { target_format: v } }),
                    }).then(() => fetchConfig());
                  }}
                >
                  <SelectTrigger className="h-9 text-xs bg-background/80">
                    <SelectValue placeholder="Formato" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="short">📱 9:16 Shorts / Reels / TikTok</SelectItem>
                    <SelectItem value="long">🖥️ 16:9 Video Horizontal</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label className="text-muted-foreground font-semibold">Preferencia de Nicho:</label>
                <Select
                  value={config?.preferred_niche || 'all'}
                  onValueChange={(v) => {
                    fetch('/api/scheduler', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ action: 'update', updates: { preferred_niche: v } }),
                    }).then(() => fetchConfig());
                  }}
                >
                  <SelectTrigger className="h-9 text-xs bg-background/80">
                    <SelectValue placeholder="Nicho" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">🌟 Mayor RPM & Winning Score</SelectItem>
                    <SelectItem value="dropshipping">🛍️ Dropshipping & TikTok Shop</SelectItem>
                    <SelectItem value="faceless">🕵️ Historias & Misterios Faceless</SelectItem>
                    <SelectItem value="finance">💰 Finanzas & Inversión</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label className="text-muted-foreground font-semibold">Videos por Ciclo:</label>
                <Input
                  type="number"
                  min={1}
                  max={5}
                  value={config?.max_videos_per_cycle ?? 2}
                  onChange={(e) => {
                    const n = Math.max(1, Math.min(5, Number(e.target.value) || 1));
                    fetch('/api/scheduler', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ action: 'update', updates: { max_videos_per_cycle: n } }),
                    }).then(() => fetchConfig());
                  }}
                  className="h-9 text-xs bg-background/80"
                />
              </div>
            </div>

            {/* Notification Webhook — controlled input + Probar button */}
            <div className="pt-3 border-t border-border/40 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-foreground flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5 text-amber-400" /> Notificación a Telegram / Discord:
                </span>
                <span className="text-[10px] text-emerald-400 font-semibold flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3" /> SSRF guard activo
                </span>
              </div>
              <div className="flex gap-2">
                <Input
                  value={notifyWebhook}
                  onChange={(e) => setNotifyWebhook(e.target.value)}
                  placeholder="https://discord.com/api/webhooks/... o https://api.telegram.org/bot<token>/sendMessage"
                  className="h-8 text-xs font-mono bg-background/60 flex-1"
                  type="url"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={saveNotifyWebhook}
                  disabled={savingWebhook || notifyWebhook === (config?.notify_webhook || '')}
                  className="h-8 text-xs"
                >
                  {savingWebhook ? <Loader2 className="w-3 h-3 animate-spin" /> : <ArrowRight className="w-3 h-3" />}
                  Guardar
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={testNotifyWebhook}
                  disabled={testingWebhook || !notifyWebhook}
                  className="h-8 text-xs"
                >
                  {testingWebhook ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                  Probar notificación
                </Button>
              </div>
              <span className="text-[11px] text-muted-foreground block">
                La URL se valida con el guard SSRF antes de guardarse — no se aceptan IPs privadas, loopback ni metadata.
              </span>

              {/* Webhook test result */}
              {webhookTestResult && (
                <div
                  className={`mt-2 p-2 rounded-md text-[11px] flex items-start gap-2 ${
                    webhookTestResult.status === 'success'
                      ? 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-300'
                      : 'bg-red-500/10 border border-red-500/20 text-red-300'
                  }`}
                >
                  {webhookTestResult.status === 'success' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  )}
                  <div className="flex-1">
                    <div className="font-mono">
                      {webhookTestResult.status_code ? `HTTP ${webhookTestResult.status_code} · ` : ''}
                      {webhookTestResult.response_time_ms != null
                        ? `${webhookTestResult.response_time_ms}ms`
                        : ''}
                    </div>
                    <div>{webhookTestResult.message}</div>
                  </div>
                </div>
              )}
            </div>
          </Card>

          {/* Live Pipeline Diagram Card */}
          <Card className="border-border/80 bg-card/50 p-5 space-y-3">
            <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-emerald-400" />
              Flujo Autónomo del Ciclo (Pipeline):
            </span>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-center text-[11px]">
              <div className="p-3 rounded-xl bg-background/60 border border-border/40 space-y-1">
                <span className="text-base block">🔍</span>
                <strong className="block text-foreground">1. Radar Scan</strong>
                <span className="text-muted-foreground text-[10px]">Escanea productos y canales outliers</span>
              </div>
              <div className="p-3 rounded-xl bg-background/60 border border-border/40 space-y-1">
                <span className="text-base block">🧠</span>
                <strong className="block text-foreground">2. Gancho AI</strong>
                <span className="text-muted-foreground text-[10px]">Selecciona el ángulo con más retención</span>
              </div>
              <div className="p-3 rounded-xl bg-background/60 border border-border/40 space-y-1">
                <span className="text-base block">🏎️</span>
                <strong className="block text-foreground">3. Inyección</strong>
                <span className="text-muted-foreground text-[10px]">Disparo HTTP a fábrica (SSRF-safe)</span>
              </div>
              <div className="p-3 rounded-xl bg-background/60 border border-border/40 space-y-1">
                <span className="text-base block">📱</span>
                <strong className="block text-foreground">4. Alerta Móvil</strong>
                <span className="text-muted-foreground text-[10px]">Aviso a tu Telegram / Discord</span>
              </div>
            </div>
          </Card>
        </div>

        {/* Right: Execution Feedback & Stats */}
        <div className="lg:col-span-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Card className="p-4 border-border/60 bg-card/70">
              <span className="text-[11px] text-muted-foreground block">Ciclos Completados</span>
              <strong className="text-xl font-bold text-foreground mt-0.5 block">
                {config?.stats?.total_cycles_run ?? 0}
              </strong>
              <span className="text-[10px] text-emerald-400 font-semibold">
                {config?.stats?.total_cycles_run
                  ? `${Math.round((config.stats.successful_runs / config.stats.total_cycles_run) * 100)}% éxito`
                  : 'Sin ejecuciones aún'}
              </span>
            </Card>

            <Card className="p-4 border-border/60 bg-card/70">
              <span className="text-[11px] text-muted-foreground block">Videos Producidos</span>
              <strong className="text-xl font-bold text-foreground mt-0.5 block">
                {config?.stats?.total_videos_produced ?? 0}
              </strong>
              <span className="text-[10px] text-indigo-400 font-semibold">
                {config?.stats?.failed_runs ? `${config.stats.failed_runs} fallos` : 'Costo: $0.00'}
              </span>
            </Card>
          </div>

          {/* Last Run Report Card — shows REAL last execution data */}
          <Card className="border-border/80 bg-card/80 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                Última Ejecución Autónoma:
              </h4>
              <Badge
                variant="outline"
                className={`text-[10px] ${
                  config?.last_status === 'success'
                    ? 'text-emerald-400 border-emerald-500/30'
                    : config?.last_status === 'failed' || config?.last_status === 'unreachable'
                    ? 'text-red-400 border-red-500/30'
                    : 'text-muted-foreground'
                }`}
              >
                {(config?.last_status || 'sin_ejecutar').toUpperCase()}
              </Badge>
            </div>

            <div className="p-3 rounded-xl bg-background/50 border border-border/40 space-y-2 text-xs">
              <div>
                <span className="text-[10px] text-muted-foreground block">Oportunidad Seleccionada:</span>
                <strong className="text-foreground text-xs">
                  {lastCycleResult?.opportunity?.title ||
                    (config?.last_cycle_id ? `(ciclo ${config.last_cycle_id})` : '— sin ejecuciones previas —')}
                </strong>
              </div>

              <div>
                <span className="text-[10px] text-muted-foreground block">Gancho & Ángulo:</span>
                <p className="text-muted-foreground text-[11px] italic">
                  "{lastCycleResult?.opportunity?.angle || 'Ejecuta un ciclo para ver el gancho seleccionado.'}"
                </p>
              </div>

              <div className="pt-2 border-t border-border/30 flex items-center justify-between text-[11px]">
                <span className="text-emerald-400 font-semibold flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  {config?.last_run_timestamp
                    ? `Último: ${new Date(config.last_run_timestamp).toLocaleString()}`
                    : 'Nunca ejecutado'}
                </span>
                <span className="text-muted-foreground font-mono">
                  {lastCycleResult?.execution_time_ms ? `${lastCycleResult.execution_time_ms}ms` : '—'}
                </span>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
