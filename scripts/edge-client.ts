import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { GeneratedSessionMetadata } from './gen-session.js';

const headers = (tenant: string): Record<string, string> => ({ 'x-tenant': tenant });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function requestWithRetry(url: string, init: RequestInit, maxAttempts = 9): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetch(url, init);
      if (response.status !== 429) return response;
      const retryAfter = Number(response.headers.get('retry-after') ?? '1');
      await response.arrayBuffer();
      const retryMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000;
      await sleep(Math.max(retryMs, Math.min(2000, 50 * 2 ** attempt)) + Math.floor(Math.random() * 40));
    } catch (error) {
      lastError = error;
      await sleep(Math.min(2000, 50 * 2 ** attempt) + Math.floor(Math.random() * 40));
    }
  }
  throw new Error(`Request retry limit exceeded: ${String(lastError ?? url)}`);
}

export async function createSession(baseUrl: string, tenant: string, sessionId: string, metadata: GeneratedSessionMetadata): Promise<void> {
  const response = await requestWithRetry(`${baseUrl}/v1/sessions`, {
    method: 'POST', headers: { ...headers(tenant), 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, streams: metadata.expected }),
  });
  if (response.status !== 201) throw new Error(`Create session failed: ${response.status} ${await response.text()}`);
  const body = await response.json() as {session_id:string};
  if (body.session_id !== sessionId) throw new Error('Server did not honor requested session id');
}

export async function headOffset(baseUrl: string, tenant: string, sessionId: string, stream: string): Promise<number> {
  const response = await requestWithRetry(`${baseUrl}/v1/sessions/${sessionId}/chunks?stream=${stream}`, { method: 'HEAD', headers: headers(tenant) });
  if (!response.ok) throw new Error(`HEAD resume failed: ${response.status}`);
  const offset = Number(response.headers.get('x-committed-offset'));
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Server returned invalid committed offset');
  return offset;
}

export async function putChunk(baseUrl: string, tenant: string, sessionId: string, stream: string, idx: number, data: Buffer, sha = createHash('sha256').update(data).digest('hex')): Promise<Response> {
  return fetch(`${baseUrl}/v1/sessions/${sessionId}/chunks/${stream}/${idx}`, {
    method: 'PUT', headers: { ...headers(tenant), 'content-type':'application/octet-stream', 'x-chunk-sha256':sha }, body:Uint8Array.from(data),
  });
}

export async function putChunkWithRetry(baseUrl: string, tenant: string, sessionId: string, stream: string, idx: number, data: Buffer, sha = createHash('sha256').update(data).digest('hex')): Promise<Response> {
  for (let attempt = 0; attempt < 9; attempt++) {
    let response: Response;
    try { response = await putChunk(baseUrl, tenant, sessionId, stream, idx, data, sha); }
    catch { await sleep(Math.min(2000, 50 * 2 ** attempt) + Math.floor(Math.random() * 40)); continue; }
    if (response.status !== 429) return response;
    const seconds = Number(response.headers.get('retry-after') ?? '1');
    await response.arrayBuffer();
    await sleep(Math.max(Math.max(1, seconds) * 1000, Math.min(2000, 50 * 2 ** attempt)) + Math.floor(Math.random() * 40));
  }
  throw new Error('Chunk upload retry limit exceeded');
}

export interface UploadStats { bytes: number; elapsedSeconds: number; chunks: number; }

export async function uploadChunks(
  baseUrl: string,
  tenant: string,
  sessionId: string,
  generated: {directory:string;metadata:GeneratedSessionMetadata},
  onAck?: (count: number) => Promise<void>,
): Promise<UploadStats> {
  const started = performance.now();
  let bytesSent = 0; let acked = 0;
  for (const stream of ['cam', 'imu', 'log'] as const) {
    const chunks = generated.metadata.chunks.filter((chunk) => chunk.stream === stream);
    let offset = await headOffset(baseUrl, tenant, sessionId, stream);
    let retries = 0;
    while (offset < chunks.length) {
      if (retries >= 12) throw new Error(`Retry limit exceeded at ${stream}/${offset}`);
      const chunk = chunks.find((entry) => entry.idx === offset);
      if (!chunk) throw new Error(`No generated ${stream} chunk at resume offset ${offset}`);
      const data = await readFile(join(generated.directory, chunk.file));
      if (createHash('sha256').update(data).digest('hex') !== chunk.sha256) throw new Error(`Local chunk hash changed: ${chunk.file}`);
      let response: Response;
      try { response = await putChunkWithRetry(baseUrl, tenant, sessionId, stream, offset, data, chunk.sha256); }
      catch {
        const resumed = await headOffset(baseUrl, tenant, sessionId, stream);
        if (resumed > offset) { offset = resumed; continue; }
        await sleep(Math.min(2000, 50 * 2 ** retries++) + Math.floor(Math.random() * 40));
        continue;
      }
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after') ?? '1');
        await sleep(Math.max(Math.max(1, seconds) * 1000, Math.min(2000, 50 * 2 ** retries++)) + Math.floor(Math.random() * 40));
        continue;
      }
      if (response.status === 409) {
        const body = await response.json().catch(() => ({})) as {error?:string};
        if (body.error === 'gap') { offset = await headOffset(baseUrl, tenant, sessionId, stream); continue; }
      }
      if (response.status !== 200 && response.status !== 201)
        throw new Error(`Chunk ${stream}/${offset} failed: ${response.status} ${await response.text()}`);
      bytesSent += data.length; acked++;
      retries = 0;
      offset = await headOffset(baseUrl, tenant, sessionId, stream);
      if (onAck) await onAck(acked);
    }
  }
  return { bytes: bytesSent, elapsedSeconds: (performance.now() - started) / 1000, chunks: acked };
}

export async function finalizeSession(baseUrl: string, tenant: string, sessionId: string, manifestHash: string): Promise<void> {
  const response = await requestWithRetry(`${baseUrl}/v1/sessions/${sessionId}/finalize`, {
    method: 'POST', headers: { ...headers(tenant), 'content-type':'application/json' },
    body: JSON.stringify({ manifest_sha256: manifestHash }),
  });
  if (response.status !== 200) throw new Error(`Finalize failed: ${response.status} ${await response.text()}`);
  const state = await requestWithRetry(`${baseUrl}/v1/sessions/${sessionId}`, { headers: headers(tenant) });
  if (!state.ok || (await state.json() as {state:string}).state !== 'FINALIZED') throw new Error('Session did not finalize');
}

export async function exportDataset(baseUrl: string, tenant: string, sessionId: string, t0: string, t1: string): Promise<string> {
  const response = await requestWithRetry(`${baseUrl}/v1/datasets`, {
    method:'POST', headers:{ ...headers(tenant), 'content-type':'application/json' },
    body:JSON.stringify({ session_ids:[sessionId], t0, t1, streams:['cam','imu','log'] }),
  });
  if (response.status !== 200) throw new Error(`Dataset export failed: ${response.status} ${await response.text()}`);
  return (await response.json() as {dataset_id:string}).dataset_id;
}

export async function verifyDataset(baseUrl: string, tenant: string, datasetId: string): Promise<{ok:boolean;checks:Array<{name:string;ok:boolean}>}> {
  const response = await requestWithRetry(`${baseUrl}/v1/datasets/${datasetId}/verify`, { headers:headers(tenant) });
  if (!response.ok) throw new Error(`Verify request failed: ${response.status}`);
  return response.json() as Promise<{ok:boolean;checks:Array<{name:string;ok:boolean}>}>;
}
