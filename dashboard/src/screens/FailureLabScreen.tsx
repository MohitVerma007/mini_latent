import { useState } from 'react';
import { useApp } from '../context/AppContext';
import type { ApiClient, ApiResponse } from '../lib/api';
import {
  encodeChunk,
  nonMonotonicChunk,
  oversizeChunk,
  sha256Hex,
  truncatedHeaderChunk,
  validChunk,
} from '../lib/chunk';
import { sessionManifestSha256 } from '../lib/sessionManifest';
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

interface ScenarioOutcome {
  id: string;
  name: string;
  expected: string;
  passed: boolean;
  quirk?: boolean;
  actualStatus: number;
  actualBody: unknown;
  durationMs: number;
  note?: string;
}

interface ScenarioDef {
  id: string;
  name: string;
  expected: string;
  quirk?: boolean;
  run: (ctx: { api: ApiClient; tenant: string; maxChunkBytes: number }) => Promise<Omit<ScenarioOutcome, 'id' | 'name' | 'expected' | 'quirk'>>;
}

function errCode(body: unknown): string | undefined {
  if (typeof body === 'object' && body !== null && 'error' in body) {
    return String((body as { error: unknown }).error);
  }
  return undefined;
}

function errMsg(body: unknown): string | undefined {
  if (typeof body === 'object' && body !== null && 'message' in body) {
    return String((body as { message: unknown }).message);
  }
  return undefined;
}

async function createScratchSession(
  api: ApiClient,
  streams: Partial<Record<'cam' | 'imu' | 'log', number>> = { cam: 2 },
  sessionId?: string,
): Promise<string> {
  const res = await api.createSession(sessionId ? { streams, session_id: sessionId } : { streams });
  if (res.status !== 201 || !res.body?.session_id) {
    throw new Error(`Scratch session setup failed (${res.status}): ${res.rawText}`);
  }
  return res.body.session_id;
}

async function makeChunk(start: bigint, payloadStr = 'payload') {
  const bytes = validChunk({
    count: 2,
    start,
    step: 10n,
    payload: new TextEncoder().encode(payloadStr),
  });
  const sha = await sha256Hex(bytes);
  return { bytes, sha };
}

function flipHex(hex: string): string {
  return `${hex.slice(0, -1)}${hex.endsWith('0') ? '1' : '0'}`;
}

const SCENARIOS: ScenarioDef[] = [
  {
    id: 'duplicate-chunk',
    name: 'Duplicate chunk (identical retry)',
    expected: '200 empty body',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const { bytes, sha } = await makeChunk(100n);
      await api.putChunk(id, 'cam', 0, bytes, sha);
      const res = await api.putChunk(id, 'cam', 0, bytes, sha);
      return {
        passed: res.status === 200 && res.rawText === '',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'hash-conflict',
    name: 'Same idx, different valid bytes',
    expected: '409 hash_conflict',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const c1 = await makeChunk(100n, 'first');
      const c2 = await makeChunk(100n, 'second');
      await api.putChunk(id, 'cam', 0, c1.bytes, c1.sha);
      const res = await api.putChunk(id, 'cam', 0, c2.bytes, c2.sha);
      return {
        passed: res.status === 409 && errCode(res.body) === 'hash_conflict',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'gap',
    name: 'Skipped idx (gap)',
    expected: '409 gap + expected_offset=0',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 2 });
      const { bytes, sha } = await makeChunk(100n);
      const res = await api.putChunk(id, 'cam', 1, bytes, sha);
      const offset =
        typeof res.body === 'object' && res.body !== null && 'expected_offset' in res.body
          ? (res.body as { expected_offset: unknown }).expected_offset
          : undefined;
      return {
        passed: res.status === 409 && errCode(res.body) === 'gap' && offset === 0,
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'unexpected-chunk',
    name: 'Idx beyond expected',
    expected: '409 unexpected_chunk',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const c0 = await makeChunk(100n);
      const c1 = await makeChunk(200n);
      await api.putChunk(id, 'cam', 0, c0.bytes, c0.sha);
      const res = await api.putChunk(id, 'cam', 1, c1.bytes, c1.sha);
      return {
        passed: res.status === 409 && errCode(res.body) === 'unexpected_chunk',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'hash-mismatch',
    name: 'Wrong X-Chunk-SHA256',
    expected: '400 hash_mismatch',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const { bytes, sha } = await makeChunk(100n);
      const res = await api.putChunk(id, 'cam', 0, bytes, flipHex(sha));
      return {
        passed: res.status === 400 && errMsg(res.body) === 'hash_mismatch',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'bad-sha-format',
    name: 'Bad X-Chunk-SHA256 format',
    expected: '400 invalid_chunk_sha256',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const { bytes } = await makeChunk(100n);
      const res = await api.putChunk(id, 'cam', 0, bytes, 'not-hex');
      return {
        passed: res.status === 400 && errMsg(res.body) === 'invalid_chunk_sha256',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'leading-zero-idx',
    name: 'Leading-zero idx ("00")',
    expected: '400 invalid_chunk_index',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const { bytes, sha } = await makeChunk(100n);
      const res = await api.putChunk(id, 'cam', '00', bytes, sha);
      return {
        passed: res.status === 400 && errMsg(res.body) === 'invalid_chunk_index',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'truncated-chunk',
    name: 'Truncated chunk header',
    expected: '422 malformed_payload',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const bytes = truncatedHeaderChunk();
      const sha = await sha256Hex(bytes);
      const res = await api.putChunk(id, 'cam', 0, bytes, sha);
      return {
        passed: res.status === 422 && errCode(res.body) === 'malformed_payload',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'decreasing-ts',
    name: 'Decreasing timestamps inside chunk',
    expected: '422 non_monotonic',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const bytes = nonMonotonicChunk();
      const sha = await sha256Hex(bytes);
      const res = await api.putChunk(id, 'cam', 0, bytes, sha);
      return {
        passed: res.status === 422 && (errMsg(res.body) === 'non_monotonic' || errCode(res.body) === 'non_monotonic'),
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'cross-chunk-non-monotonic',
    name: 'Chunk starting before previous max ts',
    expected: '422 non_monotonic',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 2 });
      const c0 = await makeChunk(1000n);
      const c1 = await makeChunk(500n);
      await api.putChunk(id, 'cam', 0, c0.bytes, c0.sha);
      const res = await api.putChunk(id, 'cam', 1, c1.bytes, c1.sha);
      return {
        passed: res.status === 422 && errCode(res.body) === 'non_monotonic',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'oversize',
    name: 'Oversize chunk body',
    expected: '413 payload_too_large',
    run: async ({ api, maxChunkBytes }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const bytes = oversizeChunk(maxChunkBytes);
      const sha = await sha256Hex(bytes);
      const res = await api.putChunk(id, 'cam', 0, bytes, sha);
      return {
        passed: res.status === 413 && errCode(res.body) === 'payload_too_large',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'upload-after-finalize',
    name: 'Upload chunk after finalize',
    expected: '409 finalized',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const c0 = await makeChunk(100n);
      await api.putChunk(id, 'cam', 0, c0.bytes, c0.sha);
      const manifest = await sessionManifestSha256([
        { stream: 'cam', idx: 0, sha256: c0.sha, bytes: c0.bytes.byteLength },
      ]);
      await api.finalizeSession(id, manifest);
      const res = await api.putChunk(id, 'cam', 0, c0.bytes, c0.sha);
      return {
        passed: res.status === 409 && errCode(res.body) === 'finalized',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'finalize-incomplete',
    name: 'Finalize incomplete session',
    expected: '409 incomplete + missing',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 2 });
      const res = await api.finalizeSession(id, 'a'.repeat(64));
      const hasMissing =
        typeof res.body === 'object' && res.body !== null && 'missing' in res.body;
      return {
        passed: res.status === 409 && errCode(res.body) === 'incomplete' && hasMissing,
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'wrong-manifest',
    name: 'Finalize with wrong manifest_sha256',
    expected: '409 manifest_mismatch',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const c0 = await makeChunk(100n);
      await api.putChunk(id, 'cam', 0, c0.bytes, c0.sha);
      const res = await api.finalizeSession(id, '0'.repeat(64));
      return {
        passed: res.status === 409 && errCode(res.body) === 'manifest_mismatch',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'double-finalize',
    name: 'Double finalize (same hash 200, different hash 409)',
    expected: '200 then 409 already_finalized',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const c0 = await makeChunk(100n);
      await api.putChunk(id, 'cam', 0, c0.bytes, c0.sha);
      const manifest = await sessionManifestSha256([
        { stream: 'cam', idx: 0, sha256: c0.sha, bytes: c0.bytes.byteLength },
      ]);
      const r1 = await api.finalizeSession(id, manifest);
      const r2 = await api.finalizeSession(id, manifest);
      const r3 = await api.finalizeSession(id, flipHex(manifest));
      return {
        passed:
          r1.status === 200 &&
          r2.status === 200 &&
          r3.status === 409 &&
          errCode(r3.body) === 'already_finalized',
        actualStatus: r3.status,
        actualBody: { r1: r1.status, r2: r2.status, r3: r3.body },
        durationMs: r1.durationMs + r2.durationMs + r3.durationMs,
      };
    },
  },
  {
    id: 'cross-tenant-isolation',
    name: 'Other tenant GET session / dataset / slice',
    expected: '404 for all 3',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const c0 = await makeChunk(100n);
      await api.putChunk(id, 'cam', 0, c0.bytes, c0.sha);
      const manifest = await sessionManifestSha256([
        { stream: 'cam', idx: 0, sha256: c0.sha, bytes: c0.bytes.byteLength },
      ]);
      await api.finalizeSession(id, manifest);
      const ds = await api.createDataset({ session_ids: [id], t0: '100', t1: '200', streams: ['cam'] });
      const dsId = ds.body?.dataset_id ?? '';
      const otherTenant = 'other-tenant-isolation-check';
      const gSess = await api.getSession(id, { tenantOverride: otherTenant });
      const gDs = await api.getDataset(dsId, { tenantOverride: otherTenant });
      const gSlice = await api.sliceStream(
        id,
        { t0: '100', t1: '200', streams: 'cam' },
        () => {},
        { tenantOverride: otherTenant },
      );
      return {
        passed: gSess.status === 404 && gDs.status === 404 && gSlice.status === 404,
        actualStatus: gSess.status,
        actualBody: { session: gSess.status, dataset: gDs.status, slice: gSlice.status },
        durationMs: gSess.durationMs + gDs.durationMs + gSlice.durationMs,
      };
    },
  },
  {
    id: 'invalid-tenant',
    name: 'Invalid X-Tenant header',
    expected: '400 invalid_tenant',
    run: async ({ api }) => {
      const res = await api.getSession(crypto.randomUUID(), { tenantOverride: 'Invalid Tenant!' });
      return {
        passed: res.status === 400 && errMsg(res.body) === 'invalid_tenant',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'duplicate-session-id',
    name: 'Duplicate session_id',
    expected: '409 session_exists',
    run: async ({ api }) => {
      const uuid = crypto.randomUUID();
      await createScratchSession(api, { cam: 1 }, uuid);
      const res = await api.createSession({ streams: { cam: 1 }, session_id: uuid });
      return {
        passed: res.status === 409 && errCode(res.body) === 'session_exists',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'bad-slice',
    name: 'Bad slice range & bad streams',
    expected: '400 invalid_slice_range / invalid_streams',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const badRange = await api.sliceStream(id, { t0: '200', t1: '100', streams: 'cam' }, () => {});
      const badStreams = await api.sliceStream(id, { t0: '100', t1: '200', streams: 'imu' }, () => {});
      return {
        passed:
          badRange.status === 400 &&
          errMsg(badRange.body) === 'invalid_slice_range' &&
          badStreams.status === 400 &&
          errMsg(badStreams.body) === 'invalid_streams',
        actualStatus: badRange.status,
        actualBody: { badRange: badRange.body, badStreams: badStreams.body },
        durationMs: badRange.durationMs + badStreams.durationMs,
      };
    },
  },
  {
    id: 'dataset-open-session',
    name: 'Dataset export on OPEN session',
    expected: '409 session_not_finalized',
    run: async ({ api }) => {
      const id = await createScratchSession(api, { cam: 1 });
      const res = await api.createDataset({ session_ids: [id], t0: '1', t1: '2', streams: ['cam'] });
      return {
        passed: res.status === 409 && errCode(res.body) === 'session_not_finalized',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'dataset-unknown-session',
    name: 'Dataset export with unknown session',
    expected: '404 not_found',
    run: async ({ api }) => {
      const res = await api.createDataset({
        session_ids: [crypto.randomUUID()],
        t0: '1',
        t1: '2',
        streams: ['cam'],
      });
      return {
        passed: res.status === 404 && errCode(res.body) === 'not_found',
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
      };
    },
  },
  {
    id: 'invalid-json-quirk',
    name: 'Invalid JSON body on POST /v1/sessions',
    expected: '500 internal_error (known server quirk)',
    quirk: true,
    run: async ({ api }) => {
      const res = await api.raw('/v1/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      return {
        passed: res.status === 500,
        actualStatus: res.status,
        actualBody: res.body,
        durationMs: res.durationMs,
        note: 'Known server quirk: Fastify JSON parse 400 error is not an HttpError subclass so setErrorHandler maps it to 500.',
      };
    },
  },
];

interface BurstResult {
  total: number;
  count201: number;
  count429: number;
  otherCounts: Record<number, number>;
  retryAfterValues: string[];
  retriedCount: number;
  retrySucceeded: number;
  note: string;
}

export function FailureLabScreen() {
  const { api, tenant, tenantValid } = useApp();

  const [maxChunkBytes, setMaxChunkBytes] = useState(8 * 1024 * 1024);
  const [outcomes, setOutcomes] = useState<Record<string, ScenarioOutcome>>({});
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runningAll, setRunningAll] = useState(false);

  // Backpressure burst
  const [burstCount, setBurstCount] = useState(16);
  const [burstBytes, setBurstBytes] = useState(4 * 1024 * 1024);
  const [burstRunning, setBurstRunning] = useState(false);
  const [burstResult, setBurstResult] = useState<BurstResult | null>(null);

  const runScenario = async (scenario: ScenarioDef) => {
    setRunningId(scenario.id);
    try {
      const res = await scenario.run({ api, tenant, maxChunkBytes });
      setOutcomes((prev) => ({
        ...prev,
        [scenario.id]: {
          id: scenario.id,
          name: scenario.name,
          expected: scenario.expected,
          quirk: scenario.quirk,
          ...res,
        },
      }));
    } catch (err) {
      setOutcomes((prev) => ({
        ...prev,
        [scenario.id]: {
          id: scenario.id,
          name: scenario.name,
          expected: scenario.expected,
          quirk: scenario.quirk,
          passed: false,
          actualStatus: 0,
          actualBody: err instanceof Error ? err.message : 'Error',
          durationMs: 0,
        },
      }));
    } finally {
      setRunningId(null);
    }
  };

  const runAll = async () => {
    setRunningAll(true);
    try {
      for (const scenario of SCENARIOS) {
        await runScenario(scenario);
      }
    } finally {
      setRunningAll(false);
    }
  };

  const exportReport = () => {
    const list = SCENARIOS.map((s) => outcomes[s.id]).filter(Boolean);
    const blob = new Blob([JSON.stringify({ tenant, generatedAt: new Date().toISOString(), results: list }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `minilatent-failure-lab-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const runBackpressureBurst = async () => {
    setBurstRunning(true);
    setBurstResult(null);
    try {
      // Create N independent scratch sessions so parallel PUT idx=0 uploads hit the inflight limiter cleanly without sequential gap conflicts
      const sessions = await Promise.all(
        Array.from({ length: burstCount }, () => createScratchSession(api, { cam: 1 })),
      );
      const payloadSize = Math.max(16, burstBytes - 12);
      const payload = new Uint8Array(payloadSize);
      const bytes = encodeChunk([{ ts: 100n, payload }]);
      const sha = await sha256Hex(bytes);

      const responses = await Promise.all(
        sessions.map(async (sid, i) => ({
          sid,
          res: await api.putChunk(sid, 'cam', 0, bytes, sha).catch(
            () =>
              ({
                status: 0,
                headers: {},
                body: null,
                rawText: 'network error',
                durationMs: 0,
              }) as ApiResponse<null>,
          ),
          i,
        })),
      );

      let count201 = 0;
      let count429 = 0;
      const otherCounts: Record<number, number> = {};
      const retryAfterSet = new Set<string>();
      const rejected: Array<{ sid: string; retryAfter: number }> = [];

      for (const item of responses) {
        if (item.res.status === 201) count201 += 1;
        else if (item.res.status === 429) {
          count429 += 1;
          const ra = item.res.headers['retry-after'] ?? '1';
          retryAfterSet.add(ra);
          rejected.push({ sid: item.sid, retryAfter: Math.max(1, Number(ra) || 1) });
        } else {
          otherCounts[item.res.status] = (otherCounts[item.res.status] ?? 0) + 1;
        }
      }

      let retrySucceeded = 0;
      if (rejected.length > 0) {
        const waitSec = Math.max(...rejected.map((r) => r.retryAfter));
        await new Promise((r) => window.setTimeout(r, waitSec * 1000));
        const retries = await Promise.all(
          rejected.map((r) => api.putChunk(r.sid, 'cam', 0, bytes, sha)),
        );
        retrySucceeded = retries.filter((r) => r.status === 201 || r.status === 200).length;
      }

      setBurstResult({
        total: burstCount,
        count201,
        count429,
        otherCounts,
        retryAfterValues: [...retryAfterSet],
        retriedCount: rejected.length,
        retrySucceeded,
        note:
          count429 === 0
            ? 'All requests completed with 201 (no 429 triggered). Browsers cannot throttle request bodies reliably and connection pooling may serialize HTTP/1.1 requests; try increasing N or lowering server MAX_INFLIGHT.'
            : `Triggered ${count429} backpressure 429(s) and retried them after Retry-After.`,
      });
    } finally {
      setBurstRunning(false);
    }
  };

  const completedList = SCENARIOS.map((s) => outcomes[s.id]).filter(Boolean) as ScenarioOutcome[];
  const passCount = completedList.filter((o) => o.passed).length;

  return (
    <div className="space-y-4">
      <Card
        title="Failure Lab"
        subtitle="Each scenario runs on a fresh scratch session and asserts expected HTTP status + error code"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs">
              <span>Server MAX_CHUNK_BYTES:</span>
              <input
                type="number"
                min={1}
                value={maxChunkBytes}
                onChange={(e) => setMaxChunkBytes(Math.max(1, Number(e.target.value) || 1))}
                className={`${inputCls} w-28 font-mono`}
              />
            </label>
            <button
              type="button"
              disabled={runningAll || runningId !== null || !tenantValid}
              onClick={() => void runAll()}
              className={btnPrimary}
            >
              {runningAll ? 'Running All…' : 'Run All Scenarios'}
            </button>
            <button
              type="button"
              disabled={completedList.length === 0}
              onClick={exportReport}
              className={btnSecondary}
            >
              Export JSON
            </button>
          </div>
        }
      >
        {completedList.length > 0 && (
          <div className="mb-3 flex items-center gap-2 text-xs">
            <Badge tone={passCount === completedList.length ? 'green' : 'amber'}>
              {passCount} / {completedList.length} passed
            </Badge>
            <span className="text-zinc-500">({SCENARIOS.length} total scenarios)</span>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
                <th className="py-2 pr-3">Scenario</th>
                <th className="py-2 pr-3">Expected</th>
                <th className="py-2 pr-3">Result</th>
                <th className="py-2 pr-3">Actual</th>
                <th className="py-2 pr-3">ms</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {SCENARIOS.map((sc) => {
                const out = outcomes[sc.id];
                const isRunning = runningId === sc.id;
                return (
                  <tr key={sc.id}>
                    <td className="py-2 pr-3">
                      <div className="font-medium">{sc.name}</div>
                      {out?.note && <div className="text-[11px] text-zinc-500">{out.note}</div>}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-zinc-500">{sc.expected}</td>
                    <td className="py-2 pr-3">
                      {out ? (
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge tone={out.passed ? 'green' : 'red'}>
                            {out.passed ? 'PASS' : 'FAIL'}
                          </Badge>
                          {out.quirk && out.passed && (
                            <Badge tone="amber">known server quirk</Badge>
                          )}
                        </div>
                      ) : (
                        <span className="text-zinc-400">—</span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {out ? (
                        <div className="space-y-1">
                          <StatusBadge status={out.actualStatus} />
                          <JsonExpander title="body" data={out.actualBody} />
                        </div>
                      ) : (
                        <span className="text-zinc-400">—</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 font-mono">{out ? out.durationMs : '—'}</td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        disabled={runningAll || runningId !== null || !tenantValid}
                        onClick={() => void runScenario(sc)}
                        className={btnSecondary}
                      >
                        {isRunning ? 'Running…' : 'Run'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card
        title="Backpressure Burst (429 + Retry-After)"
        subtitle="Fires N parallel PUTs; browsers cannot throttle request bodies reliably and may pool connections, so 429s are best-effort and reported honestly."
      >
        <div className="flex flex-wrap items-end gap-3">
          <label className="block text-xs">
            <span className="mb-1 block font-medium">Parallel PUTs (N)</span>
            <input
              type="number"
              min={1}
              max={64}
              value={burstCount}
              onChange={(e) => setBurstCount(Math.max(1, Math.min(64, Number(e.target.value) || 1)))}
              className={`${inputCls} w-24 font-mono`}
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-medium">Chunk size (bytes)</span>
            <input
              type="number"
              min={64}
              value={burstBytes}
              onChange={(e) => setBurstBytes(Math.max(64, Number(e.target.value) || 64))}
              className={`${inputCls} w-32 font-mono`}
            />
          </label>
          <button
            type="button"
            disabled={burstRunning || !tenantValid}
            onClick={() => void runBackpressureBurst()}
            className={btnPrimary}
          >
            {burstRunning ? 'Bursting & Retrying…' : 'Run Backpressure Burst'}
          </button>
        </div>

        {burstResult && (
          <div className="mt-3 space-y-2 rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex flex-wrap gap-2 font-mono">
              <Badge tone="green">201: {burstResult.count201}</Badge>
              <Badge tone="purple">429: {burstResult.count429}</Badge>
              {Object.entries(burstResult.otherCounts).map(([st, cnt]) => (
                <Badge key={st} tone="amber">
                  {st}: {cnt}
                </Badge>
              ))}
              {burstResult.retryAfterValues.length > 0 && (
                <span>Retry-After: {burstResult.retryAfterValues.join(', ')}s</span>
              )}
              {burstResult.retriedCount > 0 && (
                <span>
                  Retried: {burstResult.retrySucceeded}/{burstResult.retriedCount} succeeded
                </span>
              )}
            </div>
            <p className="text-zinc-600 dark:text-zinc-400">{burstResult.note}</p>
          </div>
        )}
      </Card>

      <EndpointFooter
        endpoints={[
          'POST /v1/sessions',
          'GET /v1/sessions/:id',
          'PUT /v1/sessions/:id/chunks/:stream/:idx',
          'POST /v1/sessions/:id/finalize',
          'GET /v1/sessions/:id/slice',
          'POST /v1/datasets',
          'GET /v1/datasets/:id',
        ]}
      />
    </div>
  );
}
