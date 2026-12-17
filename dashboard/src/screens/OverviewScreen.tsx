import { useEffect, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useApp } from '../context/AppContext';
import type { MetricsJsonResponse } from '../lib/api';
import { runOneClickDemoSession, type DemoProgressStep } from '../lib/demoRunner';
import {
  Badge,
  Card,
  EndpointFooter,
  MonoValue,
  btnPrimary,
  btnSecondary,
} from '../components/ui';

export function OverviewScreen() {
  const {
    api,
    tenant,
    tenantValid,
    health,
    checkHealth,
    currentTenantData,
    upsertSessionEntry,
    putChunkEntry,
    markSessionEntry,
    navigateTo,
    requestLogs,
  } = useApp();

  const [metrics, setMetrics] = useState<MetricsJsonResponse | null>(null);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [demoRunning, setDemoRunning] = useState(false);
  const [demoSteps, setDemoSteps] = useState<DemoProgressStep[]>([]);
  const [demoResult, setDemoResult] = useState<{ sessionId: string; incidentTs: string } | null>(null);
  const [demoError, setDemoError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await api.getMetricsJson(true);
        if (!active) return;
        if (res.status === 200 && res.body) {
          setMetrics(res.body);
          setMetricsError(null);
        } else {
          setMetricsError(`HTTP ${res.status}`);
        }
      } catch (err) {
        if (!active) return;
        setMetricsError(err instanceof Error ? err.message : 'Metrics unreachable');
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api]);

  const totalChunks = currentTenantData.sessions.reduce((sum, s) => sum + s.chunks.length, 0);
  const finalizedCount = currentTenantData.sessions.filter((s) => s.serverState === 'FINALIZED').length;

  const chunkChartData = metrics
    ? ['ok', 'noop', 'conflict', 'gap', 'invalid'].map((outcome) => ({
        outcome,
        count: metrics.counters[`ingest_chunks_total{outcome="${outcome}"}`] ?? 0,
      }))
    : [];

  const exportChartData = metrics
    ? ['ok', 'noop', 'error'].map((outcome) => ({
        outcome,
        count: metrics.counters[`dataset_exports_total{outcome="${outcome}"}`] ?? 0,
      }))
    : [];

  const handleRunDemo = async () => {
    setDemoRunning(true);
    setDemoError(null);
    setDemoResult(null);
    try {
      const res = await runOneClickDemoSession({
        api,
        upsertSessionEntry,
        putChunkEntry,
        markSessionEntry,
        onProgress: setDemoSteps,
      });
      setDemoResult({ sessionId: res.sessionId, incidentTs: res.incidentTs });
    } catch (err) {
      setDemoError(err instanceof Error ? err.message : 'Demo failed');
    } finally {
      setDemoRunning(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-4">
        <Card title="Server Health">
          <div className="flex items-center justify-between">
            <Badge tone={health.status === 'ok' ? 'green' : health.status === 'checking' ? 'amber' : 'red'}>
              {health.status === 'ok' ? 'Healthy' : health.status === 'checking' ? 'Checking' : 'Unreachable'}
            </Badge>
            <button type="button" onClick={() => void checkHealth()} className={btnSecondary}>
              Ping
            </button>
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            {health.detail ?? 'Waiting'} {health.latencyMs !== undefined ? `· ${health.latencyMs}ms` : ''}
          </p>
        </Card>

        <Card title="Active Tenant">
          <div className="flex items-center justify-between">
            <span className="font-mono text-base font-semibold">{tenant || '(empty)'}</span>
            <Badge tone={tenantValid ? 'green' : 'red'}>{tenantValid ? 'Valid' : 'Invalid'}</Badge>
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            Sent as <code className="font-mono">X-Tenant</code> on all <code className="font-mono">/v1/*</code> calls.
          </p>
        </Card>

        <Card title="Local Registry (Tenant)">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-950">
              <div className="font-mono text-lg font-bold">{currentTenantData.sessions.length}</div>
              <div className="text-[11px] text-zinc-500">Sessions ({finalizedCount} fin.)</div>
            </div>
            <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-950">
              <div className="font-mono text-lg font-bold">{totalChunks}</div>
              <div className="text-[11px] text-zinc-500">Chunks</div>
            </div>
            <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-950">
              <div className="font-mono text-lg font-bold">{currentTenantData.datasets.length}</div>
              <div className="text-[11px] text-zinc-500">Datasets</div>
            </div>
          </div>
        </Card>

        <Card title="Live Gauges">
          {metrics ? (
            <div className="grid grid-cols-2 gap-2 text-center">
              <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-950">
                <div className="font-mono text-lg font-bold">{metrics.gauges.ingest_inflight ?? 0}</div>
                <div className="text-[11px] text-zinc-500">ingest_inflight</div>
              </div>
              <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-950">
                <div className="font-mono text-lg font-bold">{metrics.gauges.sessions_open ?? 0}</div>
                <div className="text-[11px] text-zinc-500">sessions_open</div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-zinc-500">{metricsError ?? 'Loading /metrics.json…'}</p>
          )}
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Quick Actions"
          subtitle="Run an end-to-end multi-sensor demo or launch negative/resilience tests"
          actions={
            <>
              <button
                type="button"
                disabled={demoRunning || !tenantValid}
                onClick={() => void handleRunDemo()}
                className={btnPrimary}
              >
                {demoRunning ? 'Running Demo…' : 'One-Click Demo Session'}
              </button>
              <button type="button" onClick={() => navigateTo('failure-lab')} className={btnSecondary}>
                Open Failure Lab
              </button>
            </>
          }
        >
          <p className="text-xs text-zinc-600 dark:text-zinc-400">
            Demo creates a session with <code className="font-mono">cam=4, imu=4, log=2</code> chunks
            (~30Hz / ~200Hz / ~1Hz), uploads monotonic records, computes the canonical manifest SHA-256,
            and finalizes it.
          </p>

          {demoSteps.length > 0 && (
            <ul className="mt-3 space-y-1.5">
              {demoSteps.map((step, i) => (
                <li
                  key={i}
                  className="flex items-center justify-between rounded border border-zinc-200 px-2.5 py-1.5 text-xs dark:border-zinc-800"
                >
                  <span>{step.label}</span>
                  <div className="flex items-center gap-2">
                    {step.detail && (
                      <span className="max-w-[220px] truncate font-mono text-[11px] text-zinc-500" title={step.detail}>
                        {step.detail}
                      </span>
                    )}
                    <Badge
                      tone={step.status === 'done' ? 'green' : step.status === 'error' ? 'red' : 'amber'}
                    >
                      {step.status}
                    </Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {demoError && (
            <p className="mt-2 rounded bg-red-500/10 p-2 text-xs text-red-600 dark:text-red-300">
              {demoError}
            </p>
          )}

          {demoResult && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-emerald-700 dark:text-emerald-300">Demo ready:</span>
                <MonoValue value={demoResult.sessionId} />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => navigateTo('slice', { sessionId: demoResult.sessionId })}
                  className={btnPrimary}
                >
                  Slice Around Incident
                </button>
                <button
                  type="button"
                  onClick={() => navigateTo('datasets', { sessionId: demoResult.sessionId })}
                  className={btnSecondary}
                >
                  Export Dataset
                </button>
              </div>
            </div>
          )}
        </Card>

        <Card
          title="Live Metrics Mini-Charts"
          subtitle={`Polled every 3s from /metrics.json · ${requestLogs.length} logged API calls`}
          actions={
            <button type="button" onClick={() => navigateTo('metrics')} className={btnSecondary}>
              Full Metrics
            </button>
          }
        >
          {metrics ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-xs font-medium text-zinc-500">ingest_chunks_total</div>
                <div className="h-36 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chunkChartData}>
                      <XAxis dataKey="outcome" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} width={32} />
                      <Tooltip />
                      <Bar dataKey="count" fill="#6366f1" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div>
                <div className="mb-1 text-xs font-medium text-zinc-500">dataset_exports_total</div>
                <div className="h-36 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={exportChartData}>
                      <XAxis dataKey="outcome" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} width={32} />
                      <Tooltip />
                      <Bar dataKey="count" fill="#10b981" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          ) : (
            <p className="py-10 text-center text-xs text-zinc-500">
              {metricsError ? `Cannot load /metrics.json (${metricsError})` : 'Loading metrics…'}
            </p>
          )}
        </Card>
      </div>

      <EndpointFooter
        endpoints={[
          'GET /healthz',
          'GET /metrics.json',
          'POST /v1/sessions',
          'PUT /v1/sessions/:id/chunks/:stream/:idx',
          'POST /v1/sessions/:id/finalize',
        ]}
      />
    </div>
  );
}
