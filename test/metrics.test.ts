import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { openDatabase, type SqliteDatabase } from '../src/db/index.js';
import { buildApp } from '../src/server.js';
import { canonicalJson } from '../src/util/canonicalJson.js';

const roots: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const databases: SqliteDatabase[] = [];

async function context() {
  const root = await mkdtemp(join(tmpdir(), 'mini-latent-metrics-'));
  roots.push(root);
  const db = openDatabase(':memory:'); databases.push(db);
  const app = buildApp(parseConfig({ DATA_DIR: root, MAX_INFLIGHT: '1' }), db); apps.push(app);
  app.log.level = 'silent';
  return { app, db };
}

function chunk(ts: bigint, payload = 'x'): Buffer {
  const bytes = Buffer.from(payload); const header = Buffer.alloc(12);
  header.writeBigUInt64BE(ts); header.writeUInt32BE(bytes.length, 8);
  return Buffer.concat([header, bytes]);
}

async function createSession(app: Awaited<ReturnType<typeof buildApp>>, count = 2): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/v1/sessions', headers: { 'x-tenant': 'tenant-a' }, payload: { streams: { cam: count } } });
  return response.json<{session_id:string}>().session_id;
}

async function putChunk(app: Awaited<ReturnType<typeof buildApp>>, id: string, idx: number, body: Buffer, sha = createHash('sha256').update(body).digest('hex')) {
  return app.inject({ method: 'PUT', url: `/v1/sessions/${id}/chunks/cam/${idx}`, headers: { 'x-tenant':'tenant-a', 'content-type':'application/octet-stream', 'x-chunk-sha256':sha }, payload: body });
}

function parsePrometheus(text: string): string[] {
  const lines = text.trim().split('\n');
  for (const line of lines) {
    if (line.startsWith('#')) continue;
    expect(line).toMatch(/^[a-zA-Z_:][a-zA-Z0-9_:]*(\{[^\n]*\})? -?(\d+(\.\d+)?|NaN|[+-]Inf)$/);
  }
  return lines;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const db of databases.splice(0)) if (db.open) db.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('metrics', () => {
  it('counts chunk success, retry, conflict, gap, and invalid outcomes once', async () => {
    const { app } = await context();
    const id = await createSession(app);
    const bytes = chunk(1n);
    expect((await putChunk(app, id, 0, bytes)).statusCode).toBe(201);
    expect((await putChunk(app, id, 0, bytes)).statusCode).toBe(200);
    expect((await putChunk(app, id, 0, bytes, 'f'.repeat(64))).statusCode).toBe(409);
    expect((await putChunk(app, id, 2, bytes)).statusCode).toBe(409);
    expect((await putChunk(app, id, 1, bytes, 'e'.repeat(64))).statusCode).toBe(400);
    const response = await app.inject({ method: 'GET', url: '/metrics', headers: {} });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/plain');
    const lines = parsePrometheus(response.body);
    for (const outcome of ['ok', 'noop', 'conflict', 'gap', 'invalid'])
      expect(lines).toContain(`ingest_chunks_total{outcome="${outcome}"} 1`);
    expect(lines).toContain('ingest_retries_total 1');
    expect(lines).toContain('sessions_open 1');
    expect(lines.some((line) => line.includes('tenant'))).toBe(false);
  });

  it('counts every observed 429 and emits valid exposition without a tenant header', async () => {
    const { app } = await context();
    const id = await createSession(app);
    app.inflightLimiter.tryAcquire();
    const response = await putChunk(app, id, 0, chunk(1n));
    app.inflightLimiter.release();
    expect(response.statusCode).toBe(429);
    const scraped = await app.inject({ method: 'GET', url: '/metrics' });
    const lines = parsePrometheus(scraped.body);
    const count = Number(lines.find((line) => line.startsWith('ingest_backpressure_429_total '))?.split(' ')[1]);
    expect(count).toBe(1);
    expect(lines).toContain('ingest_inflight 0');
  });

  it('counts finalize no-ops as retries and records rejected finalization reasons', async () => {
    const { app, db } = await context();
    const id = await createSession(app, 1);
    const bytes = chunk(1n);
    const sha = createHash('sha256').update(bytes).digest('hex');
    expect((await putChunk(app, id, 0, bytes)).statusCode).toBe(201);
    const invalid = await app.inject({ method: 'POST', url: `/v1/sessions/${id}/finalize`, headers: { 'x-tenant':'tenant-a' }, payload: { manifest_sha256:'bad' } });
    expect(invalid.statusCode).toBe(400);
    const manifestHash = createHash('sha256').update(canonicalJson([{ stream:'cam', idx:0, sha256:sha, bytes:bytes.length }])).digest('hex');
    const finalize = () => app.inject({ method: 'POST', url: `/v1/sessions/${id}/finalize`, headers: { 'x-tenant':'tenant-a' }, payload: { manifest_sha256:manifestHash } });
    expect((await finalize()).statusCode).toBe(200);
    expect((await finalize()).statusCode).toBe(200);
    const metrics = (await app.inject({ method:'GET', url:'/metrics' })).body;
    expect(metrics).toContain('ingest_retries_total 1');
    expect(metrics).toContain('ingest_rejected_total{reason="invalid_finalize_body"} 1');
    expect(db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE state='OPEN'").get()).toEqual({ count:0 });
  });

  it('reports plausible p50 and p99 after 1000 slice queries', async () => {
    const { app } = await context();
    const id = await createSession(app, 1);
    for (let i = 0; i < 1000; i++) {
      const response = await app.inject({ method: 'GET', url: `/v1/sessions/${id}/slice?t0=0&t1=10&streams=cam`, headers: { 'x-tenant':'tenant-a' } });
      expect(response.statusCode).toBe(200);
    }
    const response = await app.inject({ method: 'GET', url: '/metrics.json' });
    const body = response.json<{histograms:Record<string,{count:number;p50:number;p99:number}>}>();
    const slice = body.histograms.slice_query_duration_seconds!;
    expect(slice.count).toBe(1000);
    expect(slice.p50).toBeGreaterThan(0);
    expect(slice.p99).toBeGreaterThanOrEqual(slice.p50);
    expect(slice.p99).toBeLessThan(10);
  });
});
