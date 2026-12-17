import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { decodeBase64, hexPreview } from '../lib/chunk';
import { describeApiError } from '../lib/errors';
import type { NdjsonRecord } from '../lib/ndjson';
import type { StreamName } from '../lib/registry';
import {
  Badge,
  Card,
  EndpointFooter,
  JsonExpander,
  StatusBadge,
  btnPrimary,
  btnSecondary,
  inputCls,
} from '../components/ui';

type PayloadFormat = 'utf8' | 'hex' | 'base64';

const STREAM_LIST: StreamName[] = ['cam', 'imu', 'log'];
const ROW_HEIGHT = 32;
const VIEWPORT_HEIGHT = 384;

function formatPayload(b64: string, fmt: PayloadFormat): string {
  if (fmt === 'base64') return b64;
  try {
    const bytes = decodeBase64(b64);
    if (fmt === 'hex') return hexPreview(bytes, 48);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return b64;
  }
}

function pctBig(ts: bigint, t0: bigint, t1: bigint): number {
  const span = t1 - t0;
  if (span <= 0n) return 0;
  const clamped = ts < t0 ? t0 : ts > t1 ? t1 : ts;
  const scaled = Number(((clamped - t0) * 10000n) / span);
  return Math.max(0, Math.min(100, scaled / 100));
}

export function SliceScreen() {
  const { api, tenantValid, currentTenantData, selectedSessionId, setSelectedSessionId } = useApp();

  const sessionId = selectedSessionId || currentTenantData.sessions[0]?.id || '';
  const session = currentTenantData.sessions.find((s) => s.id === sessionId);

  const [t0, setT0] = useState('1700000000000000000');
  const [t1, setT1] = useState('1700000002000000000');
  const [selectedStreams, setSelectedStreams] = useState<Record<StreamName, boolean>>({
    cam: true,
    imu: true,
    log: true,
  });
  const [payloadFormat, setPayloadFormat] = useState<PayloadFormat>('utf8');

  const [streaming, setStreaming] = useState(false);
  const [records, setRecords] = useState<NdjsonRecord[]>([]);
  const [outOfOrderCount, setOutOfOrderCount] = useState(0);
  const [streamInterrupted, setStreamInterrupted] = useState<string | null>(null);
  const [httpError, setHttpError] = useState<{ status: number; body: unknown } | null>(null);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{
    status: number;
    chunksTouched: number | null;
    sessionState: string | null;
    durationMs: number;
  } | null>(null);

  const [scrollTop, setScrollTop] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const bufferRef = useRef<NdjsonRecord[]>([]);
  const lastTsRef = useRef<bigint | null>(null);
  const oooRef = useRef(0);
  const flushTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!session) return;
    const declared = Object.keys(session.expected) as StreamName[];
    if (declared.length > 0) {
      setSelectedStreams({
        cam: declared.includes('cam'),
        imu: declared.includes('imu'),
        log: declared.includes('log'),
      });
    }
    if (session.chunks.length > 0) {
      const mins = session.chunks.map((c) => BigInt(c.tMin));
      const maxs = session.chunks.map((c) => BigInt(c.tMax));
      const min = mins.reduce((a, b) => (a < b ? a : b));
      const max = maxs.reduce((a, b) => (a > b ? a : b));
      if (session.incidentTs) {
        const inc = BigInt(session.incidentTs);
        const half = 150_000_000n;
        const start = inc - half > min ? inc - half : min;
        const end = inc + half < max + 1n ? inc + half : max + 1n;
        setT0(start.toString());
        setT1((end > start ? end : start + 1n).toString());
      } else {
        setT0(min.toString());
        setT1((max + 1n).toString());
      }
    }
  }, [sessionId]);

  const applyIncidentPreset = () => {
    if (!session) return;
    const mins = session.chunks.map((c) => BigInt(c.tMin));
    const maxs = session.chunks.map((c) => BigInt(c.tMax));
    if (mins.length === 0 || maxs.length === 0) return;
    const min = mins.reduce((a, b) => (a < b ? a : b));
    const max = maxs.reduce((a, b) => (a > b ? a : b));
    const center = session.incidentTs ? BigInt(session.incidentTs) : min + (max - min) / 2n;
    const half = 150_000_000n;
    const start = center - half > min ? center - half : min;
    const end = center + half < max + 1n ? center + half : max + 1n;
    setT0(start.toString());
    setT1((end > start ? end : start + 1n).toString());
  };

  const applyFullRangePreset = () => {
    if (!session || session.chunks.length === 0) return;
    const min = session.chunks.map((c) => BigInt(c.tMin)).reduce((a, b) => (a < b ? a : b));
    const max = session.chunks.map((c) => BigInt(c.tMax)).reduce((a, b) => (a > b ? a : b));
    setT0(min.toString());
    setT1((max + 1n).toString());
  };

  const flushBuffer = () => {
    if (bufferRef.current.length === 0) return;
    const batch = bufferRef.current;
    bufferRef.current = [];
    setRecords((prev) => prev.concat(batch));
    setOutOfOrderCount(oooRef.current);
  };

  const runSlice = async (overrideT0 = t0, overrideT1 = t1) => {
    if (!sessionId) return;
    const activeStreams = STREAM_LIST.filter((s) => selectedStreams[s]);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setStreaming(true);
    setRecords([]);
    setOutOfOrderCount(0);
    setStreamInterrupted(null);
    setHttpError(null);
    setNetworkError(null);
    setMeta(null);
    setScrollTop(0);
    bufferRef.current = [];
    lastTsRef.current = null;
    oooRef.current = 0;

    flushTimerRef.current = window.setInterval(flushBuffer, 50);

    try {
      const res = await api.sliceStream(
        sessionId,
        {
          t0: overrideT0.trim(),
          t1: overrideT1.trim(),
          streams: activeStreams.join(','),
        },
        (event) => {
          if (event.type === 'record') {
            if (lastTsRef.current !== null && event.record.tsBig < lastTsRef.current) {
              oooRef.current += 1;
            }
            lastTsRef.current = event.record.tsBig;
            bufferRef.current.push(event.record);
          } else if (event.type === 'truncated' || event.type === 'error') {
            setStreamInterrupted(`${event.type}: ${event.message}`);
          }
        },
        { signal: controller.signal },
      );
      flushBuffer();

      const touchedHeader = res.headers['x-chunks-touched'];
      setMeta({
        status: res.status,
        chunksTouched: touchedHeader !== undefined ? Number(touchedHeader) : null,
        sessionState: res.headers['x-session-state'] ?? null,
        durationMs: res.durationMs,
      });

      if (res.status !== 200) {
        setHttpError({ status: res.status, body: res.body });
      } else if (res.streamInterrupted) {
        setStreamInterrupted((prev) => prev ?? 'Stream interrupted after 200 OK headers');
      }
    } catch (err) {
      flushBuffer();
      if ((err as Error).name !== 'AbortError') {
        setNetworkError(err instanceof Error ? err.message : 'Network error');
      }
    } finally {
      if (flushTimerRef.current !== null) {
        window.clearInterval(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      setStreaming(false);
    }
  };

  const activeStreams = STREAM_LIST.filter((s) => selectedStreams[s]);
  const totalChunksForStreams = session
    ? session.chunks.filter((c) => activeStreams.includes(c.stream)).length
    : null;

  const lastRecordTs = records.length > 0 ? records[records.length - 1]!.ts : null;

  const rangeBig = useMemo(() => {
    try {
      const start = BigInt(t0.trim());
      const end = BigInt(t1.trim());
      if (end > start) return { start, end };
      return null;
    } catch {
      return null;
    }
  }, [t0, t1]);

  // Sample up to 600 points per lane for smooth SVG/CSS swim-lane rendering
  const lanePoints = useMemo(() => {
    const map: Record<StreamName, Array<{ ts: string; leftPct: number }>> = {
      cam: [],
      imu: [],
      log: [],
    };
    if (!rangeBig) return map;
    const grouped: Record<StreamName, NdjsonRecord[]> = { cam: [], imu: [], log: [] };
    for (const r of records) {
      if (r.stream === 'cam' || r.stream === 'imu' || r.stream === 'log') {
        grouped[r.stream].push(r);
      }
    }
    for (const s of STREAM_LIST) {
      const arr = grouped[s];
      const step = Math.max(1, Math.ceil(arr.length / 400));
      for (let i = 0; i < arr.length; i += step) {
        const rec = arr[i]!;
        map[s].push({
          ts: rec.ts,
          leftPct: pctBig(rec.tsBig, rangeBig.start, rangeBig.end),
        });
      }
    }
    return map;
  }, [records, rangeBig]);

  // Virtualized rows window
  const totalHeight = records.length * ROW_HEIGHT;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 4);
  const visibleCount = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + 8;
  const endIdx = Math.min(records.length, startIdx + visibleCount);
  const visibleRows = records.slice(startIdx, endIdx);

  return (
    <div className="space-y-4">
      <Card
        title="Slice Explorer"
        subtitle="GET /v1/sessions/:id/slice — streaming half-open [t0, t1) multi-sensor merge"
        actions={
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={applyIncidentPreset} disabled={!session} className={btnSecondary}>
              Around Incident
            </button>
            <button type="button" onClick={applyFullRangePreset} disabled={!session} className={btnSecondary}>
              Full Range
            </button>
          </div>
        }
      >
        <div className="grid gap-3 md:grid-cols-12">
          <label className="block text-xs md:col-span-4">
            <span className="mb-1 block font-medium">Session</span>
            <select
              value={sessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              className={`${inputCls} font-mono`}
            >
              <option value="">-- Select session --</option>
              {currentTenantData.sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id} ({s.serverState})
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs md:col-span-3">
            <span className="mb-1 block font-medium">t0 (inclusive uint64)</span>
            <input
              type="text"
              value={t0}
              onChange={(e) => setT0(e.target.value)}
              className={`${inputCls} font-mono`}
            />
          </label>

          <label className="block text-xs md:col-span-3">
            <span className="mb-1 block font-medium">t1 (exclusive uint64)</span>
            <input
              type="text"
              value={t1}
              onChange={(e) => setT1(e.target.value)}
              className={`${inputCls} font-mono`}
            />
          </label>

          <div className="flex items-end md:col-span-2">
            <button
              type="button"
              disabled={!sessionId || streaming || !tenantValid}
              onClick={() => void runSlice()}
              className={`${btnPrimary} w-full`}
            >
              {streaming ? 'Streaming…' : 'Query Slice'}
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="font-medium text-zinc-500">Streams:</span>
            {STREAM_LIST.map((s) => (
              <label key={s} className="flex items-center gap-1.5 font-mono">
                <input
                  type="checkbox"
                  checked={selectedStreams[s]}
                  onChange={(e) => setSelectedStreams((p) => ({ ...p, [s]: e.target.checked }))}
                />
                {s}
              </label>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {lastRecordTs && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setT1(lastRecordTs);
                    void runSlice(t0, lastRecordTs);
                  }}
                  className={btnSecondary}
                  title="Half-open [t0, t1): setting t1 = lastTs excludes the last record"
                >
                  Boundary: t1 = lastTs
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = (BigInt(lastRecordTs) + 1n).toString();
                    setT1(next);
                    void runSlice(t0, next);
                  }}
                  className={btnSecondary}
                  title="Half-open [t0, t1): setting t1 = lastTs + 1 includes the last record"
                >
                  Boundary: t1 = lastTs + 1
                </button>
              </>
            )}
            {streaming && (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className={btnSecondary}
              >
                Abort Stream
              </button>
            )}
          </div>
        </div>

        {meta && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-950">
            <StatusBadge status={meta.status} />
            {meta.sessionState && (
              <Badge tone={meta.sessionState === 'FINALIZED' ? 'green' : 'amber'}>
                State: {meta.sessionState}
              </Badge>
            )}
            <span className="font-mono">
              Records: <strong>{records.length}</strong>
            </span>
            <span className="font-mono">
              Latency: <strong>{meta.durationMs}ms</strong>
            </span>
            {meta.chunksTouched !== null && (
              <span className="font-mono">
                X-Chunks-Touched: <strong>{meta.chunksTouched}</strong>
                {totalChunksForStreams !== null && totalChunksForStreams > 0 && (
                  <> / {totalChunksForStreams} total</>
                )}
              </span>
            )}
            {meta.chunksTouched !== null &&
              totalChunksForStreams !== null &&
              meta.chunksTouched < totalChunksForStreams && (
                <Badge tone="green">
                  Index pruned ({totalChunksForStreams - meta.chunksTouched} skipped)
                </Badge>
              )}
            {outOfOrderCount > 0 ? (
              <Badge tone="red">OUT-OF-ORDER TS: {outOfOrderCount}</Badge>
            ) : (
              records.length > 0 && <Badge tone="green">Monotonic merge verified</Badge>
            )}
          </div>
        )}

        {streamInterrupted && (
          <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/15 p-3 text-xs font-medium text-red-700 dark:text-red-300">
            STREAM INTERRUPTED after 200 OK headers — {streamInterrupted}
          </div>
        )}

        {httpError && (
          <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/15 p-3 text-xs text-amber-800 dark:text-amber-200">
            <div className="font-semibold">{describeApiError(httpError.status, httpError.body)}</div>
            <JsonExpander title="error payload" data={httpError.body} />
          </div>
        )}

        {networkError && (
          <div className="mt-3 rounded-lg border border-zinc-400/40 bg-zinc-500/15 p-3 text-xs">
            Network error: {networkError}
          </div>
        )}
      </Card>

      <Card title="Swim-Lane Timeline" subtitle="Time-aligned events across cam, imu, log in [t0, t1)">
        <div className="space-y-2.5">
          {STREAM_LIST.map((s) => (
            <div key={s} className="flex items-center gap-3">
              <span className="w-10 font-mono text-xs font-semibold">{s}</span>
              <div className="relative h-7 flex-1 overflow-hidden rounded border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950">
                {session?.incidentTs && rangeBig && BigInt(session.incidentTs) >= rangeBig.start && BigInt(session.incidentTs) < rangeBig.end && (
                  <div
                    className="absolute inset-y-0 w-0.5 bg-red-500/80"
                    style={{
                      left: `${pctBig(BigInt(session.incidentTs), rangeBig.start, rangeBig.end)}%`,
                    }}
                    title={`Incident @ ${session.incidentTs}`}
                  />
                )}
                {lanePoints[s].map((pt, idx) => (
                  <span
                    key={idx}
                    title={`${s} @ ${pt.ts}`}
                    className={`absolute top-1.5 h-4 w-1 rounded-full ${
                      s === 'cam'
                        ? 'bg-indigo-500'
                        : s === 'imu'
                          ? 'bg-emerald-500'
                          : 'bg-amber-500'
                    }`}
                    style={{ left: `${pt.leftPct}%` }}
                  />
                ))}
              </div>
              <span className="w-16 text-right font-mono text-[11px] text-zinc-500">
                {records.filter((r) => r.stream === s).length}
              </span>
            </div>
          ))}
        </div>
      </Card>

      <Card
        title={`Records Table (${records.length.toLocaleString()} rows)`}
        subtitle="Virtualized viewport — stays responsive on large slices"
        actions={
          <div className="flex items-center gap-1 rounded-lg border border-zinc-300 p-0.5 text-xs dark:border-zinc-700">
            {(['utf8', 'hex', 'base64'] as PayloadFormat[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setPayloadFormat(fmt)}
                className={`rounded px-2 py-0.5 font-mono text-[11px] ${
                  payloadFormat === fmt
                    ? 'bg-indigo-600 text-white'
                    : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'
                }`}
              >
                {fmt}
              </button>
            ))}
          </div>
        }
      >
        {records.length === 0 ? (
          <p className="py-8 text-center text-xs text-zinc-500">
            {streaming ? 'Waiting for records…' : 'No records loaded yet. Run a Slice query above.'}
          </p>
        ) : (
          <div className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800">
            <div className="grid grid-cols-12 border-b border-zinc-200 bg-zinc-100 px-3 py-1.5 text-[11px] font-semibold text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
              <div className="col-span-1">#</div>
              <div className="col-span-4">ts (uint64)</div>
              <div className="col-span-2">stream</div>
              <div className="col-span-5">payload ({payloadFormat})</div>
            </div>
            <div
              onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
              style={{ height: VIEWPORT_HEIGHT }}
              className="overflow-y-auto font-mono text-xs"
            >
              <div style={{ height: totalHeight, position: 'relative' }}>
                {visibleRows.map((row, offset) => {
                  const index = startIdx + offset;
                  return (
                    <div
                      key={index}
                      style={{
                        height: ROW_HEIGHT,
                        position: 'absolute',
                        top: index * ROW_HEIGHT,
                        left: 0,
                        right: 0,
                      }}
                      className="grid grid-cols-12 items-center border-b border-zinc-100 px-3 hover:bg-zinc-50 dark:border-zinc-800/60 dark:hover:bg-zinc-800/40"
                    >
                      <div className="col-span-1 text-zinc-400">{index}</div>
                      <div className="col-span-4 truncate" title={row.ts}>
                        {row.ts}
                      </div>
                      <div className="col-span-2">{row.stream}</div>
                      <div
                        className="col-span-5 truncate text-zinc-700 dark:text-zinc-300"
                        title={formatPayload(row.payload_b64, payloadFormat)}
                      >
                        {formatPayload(row.payload_b64, payloadFormat)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </Card>

      <EndpointFooter endpoints={['GET /v1/sessions/:id/slice?t0=&t1=&streams=']} />
    </div>
  );
}
