import type { ApiClient } from './api';
import { buildDemoPlan } from './demo';
import type { ChunkMeta, SessionEntry, StreamName } from './registry';
import { sessionManifestSha256 } from './sessionManifest';

export interface DemoProgressStep {
  label: string;
  status: 'running' | 'done' | 'error';
  detail?: string;
}

export async function runOneClickDemoSession(params: {
  api: ApiClient;
  upsertSessionEntry: (session: SessionEntry) => void;
  putChunkEntry: (sessionId: string, chunk: ChunkMeta) => void;
  markSessionEntry: (
    sessionId: string,
    patch: Partial<Pick<SessionEntry, 'serverState' | 'corrupt' | 'expected' | 'incidentTs'>>,
  ) => void;
  onProgress?: (steps: DemoProgressStep[]) => void;
}): Promise<{ sessionId: string; manifestHash: string; incidentTs: string }> {
  const { api, upsertSessionEntry, putChunkEntry, markSessionEntry, onProgress } = params;
  const steps: DemoProgressStep[] = [];
  const push = (step: DemoProgressStep) => {
    steps.push(step);
    onProgress?.([...steps]);
  };
  const updateLast = (patch: Partial<DemoProgressStep>) => {
    const last = steps[steps.length - 1];
    if (last) Object.assign(last, patch);
    onProgress?.([...steps]);
  };

  push({ label: 'Build deterministic demo chunks (cam=4, imu=4, log=2)', status: 'running' });
  const plan = await buildDemoPlan();
  updateLast({ status: 'done', detail: `${plan.chunks.length} chunks, incidentTs=${plan.incidentTs}` });

  push({ label: 'POST /v1/sessions', status: 'running' });
  const created = await api.createSession({ streams: plan.expected });
  if (created.status !== 201 || !created.body?.session_id) {
    updateLast({ status: 'error', detail: `HTTP ${created.status}: ${created.rawText}` });
    throw new Error(`Create session failed (${created.status})`);
  }
  const sessionId = created.body.session_id;
  updateLast({ status: 'done', detail: sessionId });

  upsertSessionEntry({
    id: sessionId,
    expected: plan.expected,
    chunks: [],
    incidentTs: plan.incidentTs,
    serverState: 'OPEN',
    corrupt: false,
    createdAt: new Date().toISOString(),
  });

  push({ label: `Upload ${plan.chunks.length} chunks`, status: 'running' });
  for (let i = 0; i < plan.chunks.length; i += 1) {
    const chunk = plan.chunks[i]!;
    const res = await api.putChunk(sessionId, chunk.stream, chunk.idx, chunk.bytes, chunk.sha256);
    if (res.status !== 201 && res.status !== 200) {
      updateLast({
        status: 'error',
        detail: `${chunk.stream}/${chunk.idx} failed with HTTP ${res.status}: ${res.rawText}`,
      });
      throw new Error(`Chunk upload failed at ${chunk.stream}/${chunk.idx} (${res.status})`);
    }
    putChunkEntry(sessionId, chunk.meta);
    updateLast({ detail: `${i + 1}/${plan.chunks.length} (${chunk.stream}/${chunk.idx} -> ${res.status})` });
  }
  updateLast({ status: 'done', detail: `All ${plan.chunks.length} chunks uploaded` });

  push({ label: 'Compute canonical manifest SHA-256 & POST finalize', status: 'running' });
  const manifestHash = await sessionManifestSha256(
    plan.chunks.map((c) => ({
      stream: c.stream,
      idx: c.idx,
      sha256: c.sha256,
      bytes: c.meta.bytes,
    })),
  );
  const fin = await api.finalizeSession(sessionId, manifestHash);
  if (fin.status !== 200) {
    updateLast({ status: 'error', detail: `HTTP ${fin.status}: ${fin.rawText}` });
    throw new Error(`Finalize failed (${fin.status})`);
  }
  markSessionEntry(sessionId, { serverState: 'FINALIZED', incidentTs: plan.incidentTs });
  updateLast({ status: 'done', detail: `200 OK · ${manifestHash.slice(0, 12)}…` });

  return { sessionId, manifestHash, incidentTs: plan.incidentTs };
}

export function expectedChunkCount(expected: Partial<Record<StreamName, number>>): number {
  return Object.values(expected).reduce<number>((sum, n) => sum + (n ?? 0), 0);
}
