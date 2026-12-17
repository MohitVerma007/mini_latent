import { describe, expect, it } from 'vitest';
import {
  nonMonotonicChunk,
  oversizeChunk,
  sha256Hex,
  truncatedHeaderChunk,
  validChunk,
} from '../src/lib/chunk';
import { buildDemoPlan, chunksTouched } from '../src/lib/demo';
import { readNdjson, type NdjsonRecord } from '../src/lib/ndjson';
import { parsePrometheus } from '../src/lib/prom';
import { sessionManifestSha256 } from '../src/lib/sessionManifest';

const BASE = process.env.MINILATENT_URL || 'http://127.0.0.1:4398';
const TENANT = `live-test-${Date.now()}`;

async function req(
  path: string,
  init: RequestInit & { tenant?: string | null } = {},
): Promise<{ status: number; headers: Headers; text: string; json: unknown }> {
  const headers = new Headers(init.headers);
  if (init.tenant !== null) {
    headers.set('X-Tenant', init.tenant ?? TENANT);
  }
  const res = await fetch(`${BASE}${path}`, { ...init, headers });
  const text = init.method === 'HEAD' ? '' : await res.text();
  let json: unknown = null;
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      json = text;
    }
  }
  return { status: res.status, headers: res.headers, text, json };
}

describe('live server integration', () => {
  it('runs demo ingest, finalize, slice, dataset export, verify, metrics, and all failure cases', async () => {
    // 1. Health
    const health = await req('/healthz', { tenant: null });
    expect(health.status).toBe(200);
    expect(health.json).toEqual({ status: 'ok' });

    // 2. Demo session create -> upload -> HEAD -> finalize (200)
    const plan = await buildDemoPlan();
    const created = await req('/v1/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streams: plan.expected }),
    });
    expect(created.status).toBe(201);
    const sessionId = (created.json as { session_id: string }).session_id;

    const sessStatus = await req(`/v1/sessions/${sessionId}`);
    expect(sessStatus.status).toBe(200);
    expect((sessStatus.json as { state: string }).state).toBe('OPEN');

    for (const chunk of plan.chunks) {
      const up = await req(`/v1/sessions/${sessionId}/chunks/${chunk.stream}/${chunk.idx}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Chunk-SHA256': chunk.sha256,
        },
        body: chunk.bytes as unknown as BodyInit,
      });
      expect(up.status).toBe(201);
      expect(up.text).toBe('');
    }

    // Duplicate retry -> 200
    const firstChunk = plan.chunks[0]!;
    const dupRes = await req(`/v1/sessions/${sessionId}/chunks/${firstChunk.stream}/${firstChunk.idx}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Chunk-SHA256': firstChunk.sha256,
      },
      body: firstChunk.bytes as unknown as BodyInit,
    });
    expect(dupRes.status).toBe(200);

    const head = await req(`/v1/sessions/${sessionId}/chunks?stream=cam`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('x-committed-offset')).toBe('4');

    const manifestHash = await sessionManifestSha256(
      plan.chunks.map((c) => ({
        stream: c.stream,
        idx: c.idx,
        sha256: c.sha256,
        bytes: c.meta.bytes,
      })),
    );
    const fin = await req(`/v1/sessions/${sessionId}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ manifest_sha256: manifestHash }),
    });
    expect(fin.status).toBe(200);
    expect(fin.text).toBe('');

    const finRetry = await req(`/v1/sessions/${sessionId}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ manifest_sha256: manifestHash }),
    });
    expect(finRetry.status).toBe(200);

    const finDiff = await req(`/v1/sessions/${sessionId}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ manifest_sha256: '0'.repeat(64) }),
    });
    expect(finDiff.status).toBe(409);
    expect((finDiff.json as { error: string }).error).toBe('already_finalized');

    // Upload after finalize -> 409 finalized
    const afterFin = await req(`/v1/sessions/${sessionId}/chunks/${firstChunk.stream}/${firstChunk.idx}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Chunk-SHA256': firstChunk.sha256,
      },
      body: firstChunk.bytes as unknown as BodyInit,
    });
    expect(afterFin.status).toBe(409);
    expect((afterFin.json as { error: string }).error).toBe('finalized');

    // 3. Slice around incident & check X-Chunks-Touched
    const inc = BigInt(plan.incidentTs);
    const t0 = (inc - 150_000_000n).toString();
    const t1 = (inc + 150_000_000n).toString();
    const sliceRes = await fetch(
      `${BASE}/v1/sessions/${sessionId}/slice?t0=${t0}&t1=${t1}&streams=cam,imu,log`,
      { headers: { 'X-Tenant': TENANT } },
    );
    expect(sliceRes.status).toBe(200);
    expect(sliceRes.headers.get('x-session-state')).toBe('FINALIZED');
    const expectedTouched = chunksTouched(plan.chunks, BigInt(t0), BigInt(t1));
    expect(Number(sliceRes.headers.get('x-chunks-touched'))).toBe(expectedTouched);

    const sliced: NdjsonRecord[] = [];
    const ndResult = await readNdjson(sliceRes.body!, (e) => {
      if (e.type === 'record') sliced.push(e.record);
    });
    expect(ndResult.errored).toBe(false);
    expect(sliced.length).toBeGreaterThan(0);

    // 4. Dataset export, determinism, manifest, verify
    const ds1 = await req('/v1/datasets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_ids: [sessionId],
        t0,
        t1,
        streams: ['cam', 'imu'],
      }),
    });
    expect(ds1.status).toBe(200);
    const datasetId = (ds1.json as { dataset_id: string }).dataset_id;

    const ds2 = await req('/v1/datasets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_ids: [sessionId],
        t0,
        t1,
        streams: ['imu', 'cam'],
      }),
    });
    expect((ds2.json as { dataset_id: string }).dataset_id).toBe(datasetId);

    const dsManifest = await req(`/v1/datasets/${datasetId}`);
    expect(dsManifest.status).toBe(200);
    expect((dsManifest.json as { schema_version: number }).schema_version).toBe(1);

    const verify = await req(`/v1/datasets/${datasetId}/verify`);
    expect(verify.status).toBe(200);
    expect((verify.json as { ok: boolean }).ok).toBe(true);

    // 5. Metrics
    const metricsTxt = await req('/metrics', { tenant: null });
    expect(metricsTxt.status).toBe(200);
    expect(parsePrometheus(metricsTxt.text).samples.length).toBeGreaterThan(0);
    const metricsJson = await req('/metrics.json', { tenant: null });
    expect(metricsJson.status).toBe(200);

    // 6. Failure cases
    const badJson = await req('/v1/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json',
    });
    expect(badJson.status).toBe(500);

    const badTenant = await req(`/v1/sessions/${sessionId}`, { tenant: 'Invalid Tenant!' });
    expect(badTenant.status).toBe(400);

    const otherTenantSess = await req(`/v1/sessions/${sessionId}`, { tenant: 'other-tenant' });
    expect(otherTenantSess.status).toBe(404);
    const otherTenantDs = await req(`/v1/datasets/${datasetId}`, { tenant: 'other-tenant' });
    expect(otherTenantDs.status).toBe(404);
    const otherTenantSlice = await req(`/v1/sessions/${sessionId}/slice?t0=${t0}&t1=${t1}&streams=cam`, {
      tenant: 'other-tenant',
    });
    expect(otherTenantSlice.status).toBe(404);

    // Duplicate session_id -> 409 session_exists
    const dupSess = await req('/v1/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streams: { cam: 1 }, session_id: sessionId }),
    });
    expect(dupSess.status).toBe(409);
    expect((dupSess.json as { error: string }).error).toBe('session_exists');

    // Bad slice range/streams -> 400
    const badRange = await req(`/v1/sessions/${sessionId}/slice?t0=200&t1=100&streams=cam`);
    expect(badRange.status).toBe(400);
    const badStreams = await req(`/v1/sessions/${sessionId}/slice?t0=${t0}&t1=${t1}&streams=cam,cam`);
    expect(badStreams.status).toBe(400);

    // Unknown session dataset -> 404
    const unknownDs = await req('/v1/datasets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_ids: [crypto.randomUUID()], t0: '1', t1: '2', streams: ['cam'] }),
    });
    expect(unknownDs.status).toBe(404);

    // Scratch session for chunk & open-session errors
    const scratch = await req('/v1/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streams: { cam: 2 } }),
    });
    const sid = (scratch.json as { session_id: string }).session_id;

    // Dataset on OPEN session -> 409
    const openDs = await req('/v1/datasets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_ids: [sid], t0: '1', t1: '2', streams: ['cam'] }),
    });
    expect(openDs.status).toBe(409);
    expect((openDs.json as { error: string }).error).toBe('session_not_finalized');

    // Finalize incomplete -> 409 incomplete + missing
    const incFin = await req(`/v1/sessions/${sid}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ manifest_sha256: 'a'.repeat(64) }),
    });
    expect(incFin.status).toBe(409);
    expect((incFin.json as { error: string; missing: unknown }).error).toBe('incomplete');

    // Gap -> 409 gap + expected_offset
    const valid0 = validChunk({ count: 1, start: 1000n, step: 1n, payload: new Uint8Array([1]) });
    const sha0 = await sha256Hex(valid0);
    const gapRes = await req(`/v1/sessions/${sid}/chunks/cam/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': sha0 },
      body: valid0 as unknown as BodyInit,
    });
    expect(gapRes.status).toBe(409);
    expect((gapRes.json as { error: string; expected_offset: number }).expected_offset).toBe(0);

    // Wrong hash -> 400 hash_mismatch
    const badHash = await req(`/v1/sessions/${sid}/chunks/cam/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': '0'.repeat(64) },
      body: valid0 as unknown as BodyInit,
    });
    expect(badHash.status).toBe(400);
    expect((badHash.json as { message: string }).message).toBe('hash_mismatch');

    // Bad sha format -> 400
    const badShaFmt = await req(`/v1/sessions/${sid}/chunks/cam/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': 'bad' },
      body: valid0 as unknown as BodyInit,
    });
    expect(badShaFmt.status).toBe(400);

    // Leading-zero idx -> 400
    const lz = await req(`/v1/sessions/${sid}/chunks/cam/00`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': sha0 },
      body: valid0 as unknown as BodyInit,
    });
    expect(lz.status).toBe(400);

    // Truncated -> 422
    const trunc = truncatedHeaderChunk();
    const truncRes = await req(`/v1/sessions/${sid}/chunks/cam/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': await sha256Hex(trunc) },
      body: trunc as unknown as BodyInit,
    });
    expect(truncRes.status).toBe(422);

    // Decreasing ts -> 422
    const nonMono = nonMonotonicChunk();
    const nonMonoRes = await req(`/v1/sessions/${sid}/chunks/cam/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': await sha256Hex(nonMono) },
      body: nonMono as unknown as BodyInit,
    });
    expect(nonMonoRes.status).toBe(422);

    // Commit valid chunk 0 -> 201
    const ok0 = await req(`/v1/sessions/${sid}/chunks/cam/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': sha0 },
      body: valid0 as unknown as BodyInit,
    });
    expect(ok0.status).toBe(201);

    // Same idx different valid bytes -> 409 hash_conflict
    const diff0 = validChunk({ count: 1, start: 1000n, step: 1n, payload: new Uint8Array([2]) });
    const conflictRes = await req(`/v1/sessions/${sid}/chunks/cam/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': await sha256Hex(diff0) },
      body: diff0 as unknown as BodyInit,
    });
    expect(conflictRes.status).toBe(409);
    expect((conflictRes.json as { error: string }).error).toBe('hash_conflict');

    // Cross-chunk non-monotonic -> 422 non_monotonic
    const earlier1 = validChunk({ count: 1, start: 500n, step: 1n, payload: new Uint8Array([3]) });
    const crossNonMono = await req(`/v1/sessions/${sid}/chunks/cam/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': await sha256Hex(earlier1) },
      body: earlier1 as unknown as BodyInit,
    });
    expect(crossNonMono.status).toBe(422);
    expect((crossNonMono.json as { error: string }).error).toBe('non_monotonic');

    // Commit valid chunk 1 -> 201
    const ok1Bytes = validChunk({ count: 1, start: 2000n, step: 1n, payload: new Uint8Array([4]) });
    const ok1 = await req(`/v1/sessions/${sid}/chunks/cam/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': await sha256Hex(ok1Bytes) },
      body: ok1Bytes as unknown as BodyInit,
    });
    expect(ok1.status).toBe(201);

    // Idx beyond expected -> 409 unexpected_chunk
    const beyond = await req(`/v1/sessions/${sid}/chunks/cam/2`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': await sha256Hex(ok1Bytes) },
      body: ok1Bytes as unknown as BodyInit,
    });
    expect(beyond.status).toBe(409);
    expect((beyond.json as { error: string }).error).toBe('unexpected_chunk');

    // Wrong manifest -> 409 manifest_mismatch
    const wrongMan = await req(`/v1/sessions/${sid}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ manifest_sha256: 'f'.repeat(64) }),
    });
    expect(wrongMan.status).toBe(409);
    expect((wrongMan.json as { error: string }).error).toBe('manifest_mismatch');

    // Oversize -> 413 on a fresh scratch session (last so early server socket close doesn't poison keep-alive pool in Node undici)
    const bigSess = await req('/v1/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streams: { cam: 1 } }),
    });
    const bigSid = (bigSess.json as { session_id: string }).session_id;
    const big = oversizeChunk(8 * 1024 * 1024);
    const bigRes = await req(`/v1/sessions/${bigSid}/chunks/cam/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': await sha256Hex(big), Connection: 'close' },
      body: big as unknown as BodyInit,
    });
    expect(bigRes.status).toBe(413);
  });
});
