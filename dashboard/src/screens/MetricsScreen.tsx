import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useApp } from '../context/AppContext';
import type { MetricsJsonResponse } from '../lib/api';
import { parsePrometheus } from '../lib/prom';
import { Badge, Card, EndpointFooter, btnPrimary, btnSecondary } from '../components/ui';

interface SeriesPoint {
  time: string;
  ok: number;
  noop: number;
  rejected: number;
  backpressure429: number;
  inflight: number;
  sessionsOpen: number;
  sliceP50Ms: number;
  sliceP99Ms: number;
}

interface ParsedCounter {
  key: string;
  name: string;
  labelsText: string;
  value: number;
}

function splitCounterKey(key: string): { name: string; labelsText: string } {
  const brace = key.indexOf('{');
  if (brace < 0) return { name: key, labelsText: '' };
  return { name: key.slice(0, brace), labelsText: key.slice(brace + 1, -1) };
}

function isAlertCounter(name: string, labelsText: string, deltaSincePrev: number): boolean {
  if (deltaSincePrev <= 0) return false;
  if (name === 'ingest_backpressure_429_total' || name === 'verify_failures_total') return true;
  if (
    name === 'ingest_chunks_total' &&
    (labelsText.includes('"conflict"') ||
      labelsText.includes('"gap"') ||
      labelsText.includes('"invalid"'))
  ) {
    return true;
  }
  return false;
}

export function MetricsScreen() {
  const { api } = useApp();

  const [tab, setTab] = useState<'structured' | 'raw'>('structured');
  const [intervalMs, setIntervalMs] = useState(2000);
  const [paused, setPaused] = useState(false);

  const [snapshot, setSnapshot] = useState<MetricsJsonResponse | null>(null);
  const [prevSnapshot, setPrevSnapshot] = useState<MetricsJsonResponse | null>(null);
  const [baseline, setBaseline] = useState<MetricsJsonResponse | null>(null);
  const [showDelta, setShowDelta] = useState(false);

  const [rawText, setRawText] = useState('');
  const [history, setHistory] = useState<SeriesPoint[]>([]);
  const [error, setError] = useState<string | null>(null);

  const snapshotRef = useRef<MetricsJsonResponse | null>(null);

  const fetchMetrics = useCallback(
    async (isPoll: boolean) => {
      try {
        const res = await api.getMetricsJson(isPoll);
        if (res.status === 200 && res.body) {
          setPrevSnapshot(snapshotRef.current);
          snapshotRef.current = res.body;
          setSnapshot(res.body);
          setError(null);

          const c = res.body.counters;
          const dur = res.body.histograms.slice_query_duration_seconds;
          const rejected =
            (c['ingest_chunks_total{outcome="conflict"}'] ?? 0) +
            (c['ingest_chunks_total{outcome="gap"}'] ?? 0) +
            (c['ingest_chunks_total{outcome="invalid"}'] ?? 0);

          setHistory((prev) =>
            [
              ...prev,
              {
                time: new Date().toLocaleTimeString(),
                ok: c['ingest_chunks_total{outcome="ok"}'] ?? 0,
                noop: c['ingest_chunks_total{outcome="noop"}'] ?? 0,
                rejected,
                backpressure429: c.ingest_backpressure_429_total ?? 0,
                inflight: res.body.gauges.ingest_inflight ?? 0,
                sessionsOpen: res.body.gauges.sessions_open ?? 0,
                sliceP50Ms: Number(((dur?.p50 ?? 0) * 1000).toFixed(2)),
                sliceP99Ms: Number(((dur?.p99 ?? 0) * 1000).toFixed(2)),
              },
            ].slice(-60),
          );
        } else {
          setError(`HTTP ${res.status}`);
        }

        if (tab === 'raw') {
          const txt = await api.getMetricsText(isPoll);
          if (txt.status === 200 && typeof txt.body === 'string') {
            setRawText(txt.body);
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Metrics unreachable');
      }
    },
    [api, tab],
  );

  useEffect(() => {
    void fetchMetrics(false);
  }, [tab]);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => void fetchMetrics(true), intervalMs);
    return () => window.clearInterval(timer);
  }, [paused, intervalMs, fetchMetrics]);

  const groupedCounters = useMemo(() => {
    if (!snapshot) return new Map<string, ParsedCounter[]>();
    const map = new Map<string, ParsedCounter[]>();
    for (const [key, value] of Object.entries(snapshot.counters)) {
      const { name, labelsText } = splitCounterKey(key);
      const list = map.get(name) ?? [];
      list.push({ key, name, labelsText, value });
      map.set(name, list);
    }
    return map;
  }, [snapshot]);

  const parsedProm = useMemo(() => (rawText ? parsePrometheus(rawText) : null), [rawText]);

  return (
    <div className="space-y-4">
      <Card
        title="Server Metrics"
        subtitle="Live observability from /metrics.json and /metrics"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Poll interval"
              value={intervalMs}
              onChange={(e) => setIntervalMs(Number(e.target.value))}
              className="rounded-lg border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            >
              <option value={1000}>1s</option>
              <option value={2000}>2s</option>
              <option value={5000}>5s</option>
              <option value={10000}>10s</option>
            </select>
            <button type="button" onClick={() => setPaused((p) => !p)} className={btnSecondary}>
              {paused ? 'Resume' : 'Pause'}
            </button>
            <button type="button" onClick={() => void fetchMetrics(false)} className={btnSecondary}>
              Refresh
            </button>
            <button
              type="button"
              onClick={() => {
                if (snapshot) {
                  setBaseline(snapshot);
                  setShowDelta(true);
                }
              }}
              className={btnSecondary}
            >
              Set Baseline
            </button>
            {baseline && (
              <label className="flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={showDelta}
                  onChange={(e) => setShowDelta(e.target.checked)}
                />
                Show Δ from baseline
              </label>
            )}
            <div className="flex rounded-lg border border-zinc-300 p-0.5 text-xs dark:border-zinc-700">
              <button
                type="button"
                onClick={() => setTab('structured')}
                className={`rounded px-2 py-0.5 ${tab === 'structured' ? 'bg-indigo-600 text-white' : ''}`}
              >
                JSON
              </button>
              <button
                type="button"
                onClick={() => setTab('raw')}
                className={`rounded px-2 py-0.5 ${tab === 'raw' ? 'bg-indigo-600 text-white' : ''}`}
              >
                Raw /metrics
              </button>
            </div>
          </div>
        }
      >
        {error && <p className="text-xs text-red-500">{error}</p>}

        {tab === 'structured' && snapshot && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {Object.entries(snapshot.gauges).map(([name, val]) => (
                <div
                  key={name}
                  className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950"
                >
                  <div className="font-mono text-xs text-zinc-500">{name}</div>
                  <div className="mt-1 font-mono text-2xl font-bold">{val}</div>
                </div>
              ))}

              {Object.entries(snapshot.histograms).map(([name, h]) => {
                const baseH = baseline?.histograms[name];
                const count = showDelta && baseH ? h.count - baseH.count : h.count;
                const sum = showDelta && baseH ? h.sum - baseH.sum : h.sum;
                const mean = count > 0 ? sum / count : 0;
                return (
                  <div
                    key={name}
                    className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950"
                  >
                    <div className="font-mono text-xs text-zinc-500">{name}</div>
                    <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-xs">
                      <span>count: {count}</span>
                      <span>sum: {sum.toFixed(3)}</span>
                      <span>mean: {mean.toFixed(4)}</span>
                      <span>p50: {h.p50.toFixed(4)}</span>
                      <span>p99: {h.p99.toFixed(4)}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {Array.from(groupedCounters.entries()).map(([name, items]) => (
                <div key={name} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  <div className="mb-2 font-mono text-xs font-semibold">{name}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {items.map((item) => {
                      const prevVal = prevSnapshot?.counters[item.key] ?? item.value;
                      const deltaPrev = item.value - prevVal;
                      const baseVal = baseline?.counters[item.key] ?? 0;
                      const displayed = showDelta && baseline ? item.value - baseVal : item.value;
                      const alert = isAlertCounter(item.name, item.labelsText, deltaPrev);
                      return (
                        <span
                          key={item.key}
                          className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-xs ${
                            alert
                              ? 'border-purple-500 bg-purple-500/20 text-purple-800 ring-2 ring-purple-500/40 dark:text-purple-200'
                              : 'border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950'
                          }`}
                        >
                          {item.labelsText && (
                            <span className="text-zinc-500">{item.labelsText}:</span>
                          )}
                          <strong>{showDelta && baseline && displayed >= 0 ? `+${displayed}` : displayed}</strong>
                          {alert && <Badge tone="purple">RISING</Badge>}
                        </span>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {history.length > 1 && (
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  <div className="mb-2 text-xs font-semibold">Ingest Counters (in-memory series)</div>
                  <div className="h-52 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={history}>
                        <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                        <XAxis dataKey="time" tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 11 }} width={36} />
                        <Tooltip />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Line type="monotone" dataKey="ok" stroke="#10b981" dot={false} />
                        <Line type="monotone" dataKey="noop" stroke="#6366f1" dot={false} />
                        <Line type="monotone" dataKey="rejected" stroke="#f59e0b" dot={false} />
                        <Line type="monotone" dataKey="backpressure429" stroke="#a855f7" dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  <div className="mb-2 text-xs font-semibold">Slice Latency ms (p50 / p99) & Gauges</div>
                  <div className="h-52 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={history}>
                        <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                        <XAxis dataKey="time" tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 11 }} width={36} />
                        <Tooltip />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                        <Line type="monotone" dataKey="sliceP50Ms" name="p50 (ms)" stroke="#06b6d4" dot={false} />
                        <Line type="monotone" dataKey="sliceP99Ms" name="p99 (ms)" stroke="#ef4444" dot={false} />
                        <Line type="monotone" dataKey="inflight" name="inflight" stroke="#8b5cf6" dot={false} />
                        <Line type="monotone" dataKey="sessionsOpen" name="open sessions" stroke="#f97316" dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'raw' && (
          <div className="space-y-3">
            {parsedProm && (
              <div className="text-xs text-zinc-500">
                Parsed {parsedProm.samples.length} Prometheus samples,{' '}
                {Object.keys(parsedProm.histograms).length} histograms.
              </div>
            )}
            <pre className="max-h-[520px] overflow-auto rounded-lg border border-zinc-200 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 dark:border-zinc-800">
              {rawText || 'Loading /metrics…'}
            </pre>
            <button type="button" onClick={() => void fetchMetrics(false)} className={btnPrimary}>
              Reload /metrics
            </button>
          </div>
        )}
      </Card>

      <EndpointFooter endpoints={['GET /metrics.json', 'GET /metrics']} />
    </div>
  );
}
