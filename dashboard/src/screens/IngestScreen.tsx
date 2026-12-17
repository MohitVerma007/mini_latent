import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import type { ApiResponse } from '../lib/api';
import { chunkBounds, encodeChunk, hexPreview, sha256Hex, type ChunkRecord } from '../lib/chunk';
import { runOneClickDemoSession, type DemoProgressStep } from '../lib/demoRunner';
import { statusTone, toneClasses } from '../lib/errors';
import type { StreamName } from '../lib/registry';
import {
  Badge,
  Card,
  EndpointFooter,
  MonoValue,
  ResponseBanner,
  btnPrimary,
  btnSecondary,
  inputCls,
} from '../components/ui';

interface ChunkChip {
  idx: number;
  status: number;
  label: string;
  retryAfter?: number;
  detail?: string;
}

export function IngestScreen() {
  const {
    api,
    tenantValid,
    currentTenantData,
    selectedSessionId,
    setSelectedSessionId,
    upsertSessionEntry,
    putChunkEntry,
    markSessionEntry,
    navigateTo,
  } = useApp();

  const sessionId =
    selectedSessionId || currentTenantData.sessions[0]?.id || '';
  const session = currentTenantData.sessions.find((s) => s.id === sessionId);

  const [stream, setStream] = useState<StreamName>('cam');
  const [chunkIdx, setChunkIdx] = useState<number>(0);
  const [recordCount, setRecordCount] = useState<number>(8);
  const [startTs, setStartTs] = useState<string>('1700000000000000000');
  const [stepTs, setStepTs] = useState<string>('33333333');
  const [payloadText, setPayloadText] = useState<string>('frame-payload');
  const [payloadPadBytes, setPayloadPadBytes] = useState<number>(0);

  const [headRes, setHeadRes] = useState<ApiResponse<null> | null>(null);
  const [headNetErr, setHeadNetErr] = useState<string | null>(null);
  const [putRes, setPutRes] = useState<ApiResponse<null> | null>(null);
  const [putNetErr, setPutNetErr] = useState<string | null>(null);
  const [uploadingSingle, setUploadingSingle] = useState(false);

  // Resumable batch uploader
  const [batchTotal, setBatchTotal] = useState<number>(4);
  const [interruptAfter, setInterruptAfter] = useState<number>(2);
  const [batchRunning, setBatchRunning] = useState(false);
  const [chips, setChips] = useState<ChunkChip[]>([]);
  const [batchNote, setBatchNote] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Demo session runner
  const [demoRunning, setDemoRunning] = useState(false);
  const [demoSteps, setDemoSteps] = useState<DemoProgressStep[]>([]);
  const [demoDone, setDemoDone] = useState<{ sessionId: string; incidentTs: string } | null>(null);
  const [demoErr, setDemoErr] = useState<string | null>(null);

  const nextLocalMeta = useMemo(() => {
    if (!session) return { idx: 0, nextStart: '1700000000000000000' };
    const streamChunks = session.chunks
      .filter((c) => c.stream === stream)
      .sort((a, b) => a.idx - b.idx);
    const last = streamChunks[streamChunks.length - 1];
    if (!last) return { idx: 0, nextStart: '1700000000000000000' };
    const step = BigInt(/^\d+$/.test(stepTs) ? stepTs : '1');
    return {
      idx: last.idx + 1,
      nextStart: (BigInt(last.tMax) + step).toString(),
    };
  }, [session, stream, stepTs]);

  useEffect(() => {
    setChunkIdx(nextLocalMeta.idx);
    setStartTs(nextLocalMeta.nextStart);
  }, [sessionId, stream]);

  const buildRecords = (baseStart: bigint, count: number, step: bigint, tag: string): ChunkRecord[] => {
    const encoder = new TextEncoder();
    const baseBytes = encoder.encode(tag);
    const payload =
      payloadPadBytes > baseBytes.byteLength
        ? (() => {
            const buf = new Uint8Array(payloadPadBytes);
            buf.set(baseBytes);
            return buf;
          })()
        : baseBytes;
    const records: ChunkRecord[] = [];
    for (let i = 0; i < count; i += 1) {
      records.push({ ts: baseStart + step * BigInt(i), payload });
    }
    return records;
  };

  const handleHead = async () => {
    if (!sessionId) return;
    setHeadNetErr(null);
    try {
      const res = await api.headChunkProgress(sessionId, stream);
      setHeadRes(res);
      const nextIdx = Number(res.headers['x-committed-offset']);
      if (Number.isSafeInteger(nextIdx) && nextIdx >= 0) {
        setChunkIdx(nextIdx);
      }
    } catch (err) {
      setHeadNetErr(err instanceof Error ? err.message : 'Network error');
    }
  };

  const handleSingleUpload = async () => {
    if (!sessionId) return;
    setUploadingSingle(true);
    setPutNetErr(null);
    try {
      const start = BigInt(startTs.trim());
      const step = BigInt(stepTs.trim());
      const records = buildRecords(start, Math.max(1, recordCount), step, payloadText);
      const bytes = encodeChunk(records);
      const sha256 = await sha256Hex(bytes);
      const bounds = chunkBounds(records);
      const res = await api.putChunk(sessionId, stream, chunkIdx, bytes, sha256);
      setPutRes(res);
      if (res.status === 201 || res.status === 200) {
        putChunkEntry(sessionId, {
          stream,
          idx: chunkIdx,
          sha256,
          bytes: bytes.byteLength,
          tMin: bounds.tMin.toString(),
          tMax: bounds.tMax.toString(),
        });
        setChunkIdx((prev) => prev + 1);
        setStartTs((bounds.tMax + step).toString());
      }
    } catch (err) {
      setPutNetErr(err instanceof Error ? err.message : 'Failed to build or upload chunk');
    } finally {
      setUploadingSingle(false);
    }
  };

  const uploadSequence = async (startIdx: number, total: number, stopAfterCount: number | null) => {
    if (!sessionId) return;
    setBatchRunning(true);
    setBatchNote(null);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const step = BigInt(stepTs.trim() || '1');
      let cursorTs = BigInt(startTs.trim() || '1700000000000000000');
      const existingSameStream = session?.chunks.filter((c) => c.stream === stream) ?? [];
      const prevChunk = existingSameStream.find((c) => c.idx === startIdx - 1);
      if (prevChunk && BigInt(prevChunk.tMax) >= cursorTs) {
        cursorTs = BigInt(prevChunk.tMax) + step;
      }

      let uploadedThisRun = 0;
      for (let idx = startIdx; idx < total; idx += 1) {
        if (stopAfterCount !== null && uploadedThisRun >= stopAfterCount) {
          controller.abort('Interrupted after configured chunk k');
          setBatchNote(`Interrupted via AbortController after ${uploadedThisRun} chunk(s). Click Resume to HEAD and continue.`);
          break;
        }
        const records = buildRecords(
          cursorTs,
          Math.max(1, recordCount),
          step,
          `${payloadText}-c${idx}`,
        );
        const bytes = encodeChunk(records);
        const sha256 = await sha256Hex(bytes);
        const bounds = chunkBounds(records);
        cursorTs = bounds.tMax + step;

        let done = false;
        while (!done) {
          const res = await api.putChunk(sessionId, stream, idx, bytes, sha256, {
            signal: controller.signal,
          });
          if (res.status === 429) {
            const retryAfter = Math.max(1, Number(res.headers['retry-after'] ?? '1') || 1);
            setChips((prev) => [
              ...prev.filter((c) => c.idx !== idx),
              { idx, status: 429, label: `429 Retry-After ${retryAfter}s`, retryAfter },
            ]);
            for (let sec = retryAfter; sec > 0; sec -= 1) {
              setCountdown(sec);
              await new Promise((r) => window.setTimeout(r, 1000));
            }
            setCountdown(null);
            continue;
          }
          const detail =
            res.status === 201
              ? 'new'
              : res.status === 200
                ? 'duplicate'
                : typeof res.body === 'object' && res.body !== null && 'error' in res.body
                  ? String((res.body as { error: string }).error)
                  : `HTTP ${res.status}`;
          setChips((prev) => [
            ...prev.filter((c) => c.idx !== idx),
            { idx, status: res.status, label: `${res.status} ${detail}` },
          ]);
          if (res.status === 201 || res.status === 200) {
            putChunkEntry(sessionId, {
              stream,
              idx,
              sha256,
              bytes: bytes.byteLength,
              tMin: bounds.tMin.toString(),
              tMax: bounds.tMax.toString(),
            });
            uploadedThisRun += 1;
            done = true;
          } else {
            setBatchNote(`Stopped at chunk ${idx}: ${detail}`);
            return;
          }
        }
      }
      if (stopAfterCount === null) {
        setBatchNote(`Batch complete through idx ${total - 1}.`);
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        setBatchNote('Upload aborted via AbortController. Click Resume to HEAD and continue.');
      } else {
        setBatchNote(err instanceof Error ? err.message : 'Batch upload error');
      }
    } finally {
      setBatchRunning(false);
      abortRef.current = null;
    }
  };

  const handleResume = async () => {
    if (!sessionId) return;
    const head = await api.headChunkProgress(sessionId, stream);
    setHeadRes(head);
    if (head.status !== 200) {
      setBatchNote(`HEAD failed with ${head.status}`);
      return;
    }
    const offset = Number(head.headers['x-committed-offset'] ?? '0');
    setBatchNote(`HEAD X-Committed-Offset=${offset}. Resuming from ${offset}…`);
    await uploadSequence(offset, batchTotal, null);
  };

  const handleRunDemo = async () => {
    setDemoRunning(true);
    setDemoErr(null);
    setDemoDone(null);
    try {
      const res = await runOneClickDemoSession({
        api,
        upsertSessionEntry,
        putChunkEntry,
        markSessionEntry,
        onProgress: setDemoSteps,
      });
      setDemoDone({ sessionId: res.sessionId, incidentTs: res.incidentTs });
      setSelectedSessionId(res.sessionId);
    } catch (err) {
      setDemoErr(err instanceof Error ? err.message : 'Demo failed');
    } finally {
      setDemoRunning(false);
    }
  };

  const previewSummary = useMemo(() => {
    try {
      const bytes = encodeChunk(
        buildRecords(BigInt(startTs || '0'), Math.max(1, Math.min(recordCount, 4)), BigInt(stepTs || '1'), payloadText),
      );
      return hexPreview(bytes, 24);
    } catch {
      return 'Invalid timestamp/step';
    }
  }, [startTs, stepTs, recordCount, payloadText, payloadPadBytes]);

  return (
    <div className="space-y-4">
      <Card
        title="One-Click Demo Session"
        subtitle="Creates cam=4 (~30Hz), imu=4 (~200Hz), log=2 (~1Hz), uploads all chunks, computes canonical manifest, and finalizes"
        actions={
          <button
            type="button"
            disabled={demoRunning || !tenantValid}
            onClick={() => void handleRunDemo()}
            className={btnPrimary}
          >
            {demoRunning ? 'Running Demo…' : 'Create & Finalize Demo Session'}
          </button>
        }
      >
        {demoSteps.length > 0 && (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {demoSteps.map((s, i) => (
              <div key={i} className="rounded-lg border border-zinc-200 p-2 text-xs dark:border-zinc-800">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{s.label}</span>
                  <Badge tone={s.status === 'done' ? 'green' : s.status === 'error' ? 'red' : 'amber'}>
                    {s.status}
                  </Badge>
                </div>
                {s.detail && <div className="mt-1 truncate font-mono text-[11px] text-zinc-500">{s.detail}</div>}
              </div>
            ))}
          </div>
        )}
        {demoErr && <p className="mt-2 text-xs text-red-500">{demoErr}</p>}
        {demoDone && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs">
            <span>
              Finalized <MonoValue value={demoDone.sessionId} /> · incidentTs{' '}
              <code className="font-mono">{demoDone.incidentTs}</code>
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => navigateTo('finalize', { sessionId: demoDone.sessionId })}
                className={btnSecondary}
              >
                Inspect Manifest
              </button>
              <button
                type="button"
                onClick={() => navigateTo('slice', { sessionId: demoDone.sessionId })}
                className={btnPrimary}
              >
                Slice Explorer
              </button>
            </div>
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Chunk Composer & Single Upload"
          subtitle="PUT /v1/sessions/:id/chunks/:stream/:idx"
          actions={
            <button type="button" disabled={!sessionId} onClick={() => void handleHead()} className={btnSecondary}>
              HEAD Resume Point
            </button>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs sm:col-span-2">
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

            <label className="block text-xs">
              <span className="mb-1 block font-medium">Stream</span>
              <select
                value={stream}
                onChange={(e) => setStream(e.target.value as StreamName)}
                className={`${inputCls} font-mono`}
              >
                <option value="cam">cam</option>
                <option value="imu">imu</option>
                <option value="log">log</option>
              </select>
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium">Chunk Index (idx)</span>
              <input
                type="number"
                min={0}
                value={chunkIdx}
                onChange={(e) => setChunkIdx(Math.max(0, Number(e.target.value) || 0))}
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium">Start Timestamp (uint64 decimal)</span>
              <input
                type="text"
                value={startTs}
                onChange={(e) => setStartTs(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium">Step (ns)</span>
              <input
                type="text"
                value={stepTs}
                onChange={(e) => setStepTs(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium">Records per chunk</span>
              <input
                type="number"
                min={1}
                value={recordCount}
                onChange={(e) => setRecordCount(Math.max(1, Number(e.target.value) || 1))}
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className="block text-xs">
              <span className="mb-1 block font-medium">Pad payload to bytes (optional)</span>
              <input
                type="number"
                min={0}
                value={payloadPadBytes}
                onChange={(e) => setPayloadPadBytes(Math.max(0, Number(e.target.value) || 0))}
                className={`${inputCls} font-mono`}
              />
            </label>

            <label className="block text-xs sm:col-span-2">
              <span className="mb-1 block font-medium">Payload Text</span>
              <input
                type="text"
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </label>
          </div>

          <div className="mt-3 rounded bg-zinc-100 p-2 font-mono text-[11px] text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
            Header preview (BE u64 ts + u32 len + payload): {previewSummary}
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!sessionId || uploadingSingle || !tenantValid}
              onClick={() => void handleSingleUpload()}
              className={btnPrimary}
            >
              {uploadingSingle ? 'Uploading…' : `Upload Chunk ${stream}/${chunkIdx}`}
            </button>
          </div>

          {headRes && (
            <div className="mt-3 rounded-lg border border-zinc-200 p-2.5 text-xs dark:border-zinc-800">
              <span className="font-semibold">HEAD Result ({headRes.status}): </span>
              <span className="font-mono">
                X-Committed-Offset={headRes.headers['x-committed-offset'] ?? '?'} · X-Committed-Bytes=
                {headRes.headers['x-committed-bytes'] ?? '?'}
              </span>
            </div>
          )}
          {headNetErr && <p className="mt-2 text-xs text-red-500">{headNetErr}</p>}

          {(putRes || putNetErr) && (
            <div className="mt-3">
              <ResponseBanner
                response={putRes}
                networkError={putNetErr}
                successText={putRes?.status === 200 ? '200 Identical retry (no-op)' : '201 Chunk committed'}
              />
            </div>
          )}
        </Card>

        <Card
          title="Resumable Batch Uploader"
          subtitle="Upload N chunks, interrupt via AbortController after k, then Resume via HEAD"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs">
              <span className="mb-1 block font-medium">Total chunks (N)</span>
              <input
                type="number"
                min={1}
                value={batchTotal}
                onChange={(e) => setBatchTotal(Math.max(1, Number(e.target.value) || 1))}
                className={`${inputCls} font-mono`}
              />
            </label>
            <label className="block text-xs">
              <span className="mb-1 block font-medium">Interrupt after chunk k</span>
              <input
                type="number"
                min={1}
                value={interruptAfter}
                onChange={(e) => setInterruptAfter(Math.max(1, Number(e.target.value) || 1))}
                className={`${inputCls} font-mono`}
              />
            </label>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!sessionId || batchRunning || !tenantValid}
              onClick={() => {
                setChips([]);
                void uploadSequence(0, batchTotal, null);
              }}
              className={btnPrimary}
            >
              Upload {batchTotal} Chunks
            </button>
            <button
              type="button"
              disabled={!sessionId || batchRunning || !tenantValid}
              onClick={() => {
                setChips([]);
                void uploadSequence(0, batchTotal, interruptAfter);
              }}
              className={btnSecondary}
            >
              Upload & Interrupt After {interruptAfter}
            </button>
            <button
              type="button"
              disabled={!sessionId || batchRunning || !tenantValid}
              onClick={() => void handleResume()}
              className={btnSecondary}
            >
              Resume (HEAD → Continue)
            </button>
            {batchRunning && (
              <button
                type="button"
                onClick={() => abortRef.current?.abort('User aborted')}
                className={btnSecondary}
              >
                Abort Now
              </button>
            )}
          </div>

          {countdown !== null && (
            <div className="mt-3 rounded border border-purple-500/40 bg-purple-500/15 p-2 text-xs text-purple-700 dark:text-purple-300">
              429 Backpressure active — retrying in {countdown}s…
            </div>
          )}

          {batchNote && (
            <p className="mt-3 rounded bg-zinc-100 p-2 text-xs text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
              {batchNote}
            </p>
          )}

          {chips.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {chips
                .slice()
                .sort((a, b) => a.idx - b.idx)
                .map((chip) => (
                  <span
                    key={chip.idx}
                    className={`rounded border px-2 py-0.5 font-mono text-[11px] ${toneClasses(statusTone(chip.status))}`}
                  >
                    #{chip.idx}: {chip.label}
                  </span>
                ))}
            </div>
          )}
        </Card>
      </div>

      <EndpointFooter
        endpoints={[
          'HEAD /v1/sessions/:id/chunks?stream=...',
          'PUT /v1/sessions/:id/chunks/:stream/:idx',
          'POST /v1/sessions',
          'POST /v1/sessions/:id/finalize',
        ]}
      />
    </div>
  );
}
