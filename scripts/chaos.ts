import { request as httpRequest } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { headOffset, putChunk, uploadChunks, type UploadStats } from './edge-client.js';
import type { GeneratedSessionMetadata } from './gen-session.js';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface ChaosEvidence {
  gap_status: number;
  corrupt_status: number;
  disconnects: number;
  duplicate_status: number;
  conflict_status: number;
  restarted: boolean;
  upload: UploadStats;
}

async function disconnectMidRequest(baseUrl: string, tenant: string, sessionId: string, stream: string, idx: number, bytes: Buffer): Promise<void> {
  const url = new URL(`${baseUrl}/v1/sessions/${sessionId}/chunks/${stream}/${idx}`);
  await new Promise<void>((resolve) => {
    const req = httpRequest(url, {
      method: 'PUT',
      headers: { 'x-tenant':tenant, 'content-type':'application/octet-stream', 'x-chunk-sha256':'0'.repeat(64), 'content-length':String(bytes.length) },
    });
    req.on('error', () => resolve());
    req.write(bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 3))));
    setTimeout(() => { req.destroy(); resolve(); }, 30);
  });
  await wait(80);
}

export async function runChaos(
  baseUrl: string,
  tenant: string,
  sessionId: string,
  generated: {directory:string;metadata:GeneratedSessionMetadata},
  restartServer: () => Promise<void>,
): Promise<ChaosEvidence> {
  const outOfOrder = generated.metadata.chunks.find((chunk) => chunk.stream === 'cam' && chunk.idx === 1)!;
  const gapBytes = await readFile(join(generated.directory, outOfOrder.file));
  const gap = await putChunk(baseUrl, tenant, sessionId, outOfOrder.stream, outOfOrder.idx, gapBytes, outOfOrder.sha256);
  const gapStatus = gap.status;
  const gapBody = await gap.json().catch(() => ({})) as {error?:string;expected_offset?:number};
  if (gapStatus !== 409 || gapBody.error !== 'gap' || gapBody.expected_offset !== 0) throw new Error('Out-of-order chunk did not report the expected gap');
  if (await headOffset(baseUrl, tenant, sessionId, 'cam') !== 0) throw new Error('HEAD did not resume at the missing chunk');

  const corruptChunk = generated.metadata.chunks.find((chunk) => chunk.stream === 'imu' && chunk.idx === 0)!;
  const corruptBytes = await readFile(join(generated.directory, corruptChunk.file));
  const corrupted = Buffer.from(corruptBytes);
  corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1;
  const corrupt = await putChunk(baseUrl, tenant, sessionId, corruptChunk.stream, corruptChunk.idx, corrupted, corruptChunk.sha256);
  const corruptStatus = corrupt.status;
  if (corruptStatus !== 400) throw new Error(`One-byte corruption was not rejected: ${corruptStatus}`);

  let state = 0x14a12;
  const picks = new Set<number>();
  while (picks.size < 2) {
    state = (state * 1664525 + 1013904223) >>> 0;
    picks.add(state % generated.metadata.chunks.length);
  }
  for (const pick of picks) {
    const selected = generated.metadata.chunks[pick]!;
    const data = await readFile(join(generated.directory, selected.file));
    await disconnectMidRequest(baseUrl, tenant, sessionId, selected.stream, selected.idx, data);
    await headOffset(baseUrl, tenant, sessionId, selected.stream);
  }

  let restarted = false;
  const upload = await uploadChunks(baseUrl, tenant, sessionId, generated, async (count) => {
    if (!restarted && count === 30) { await restartServer(); restarted = true; }
  });
  if (!restarted) throw new Error('Server restart did not occur mid-upload');
  const duplicateChunk = generated.metadata.chunks.find((chunk) => chunk.stream === 'cam' && chunk.idx === 0)!;
  const duplicateBytes = await readFile(join(generated.directory, duplicateChunk.file));
  const conflict = await putChunk(baseUrl, tenant, sessionId, duplicateChunk.stream, duplicateChunk.idx, duplicateBytes, 'f'.repeat(64));
  if (conflict.status !== 409) throw new Error(`Conflicting duplicate was not rejected: ${conflict.status}`);
  const duplicate = await putChunk(baseUrl, tenant, sessionId, duplicateChunk.stream, duplicateChunk.idx, duplicateBytes, duplicateChunk.sha256);
  if (duplicate.status !== 200) throw new Error(`Duplicate upload was not idempotent: ${duplicate.status}`);

  return { gap_status:gapStatus, corrupt_status:corruptStatus, disconnects:picks.size, duplicate_status:duplicate.status, conflict_status:conflict.status, restarted, upload };
}
