import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { openDatabase, type SqliteDatabase } from '../src/db/index.js';
import { encodeTimestamp } from '../src/index/timestampStorage.js';
import { canonicalJson } from '../src/util/canonicalJson.js';
import { buildApp } from '../src/server.js';

const roots: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const databases: SqliteDatabase[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'mini-latent-verify-'));
  roots.push(root);
  const db = openDatabase(join(root, 'mini-latent.sqlite')); databases.push(db);
  const app = buildApp(parseConfig({ DATA_DIR: root }), db); apps.push(app);
  const sessionId = 'verify-session';
  const data = Buffer.from('{"ts":"10","stream":"cam","payload_b64":"eA=="}\n');
  const chunk = Buffer.from('source chunk bytes');
  const dir = join(root, 'datasets', 'fixture-id');
  const chunkPath = join(root, 'blobs', 'tenant-a', sessionId, 'cam', '0.chunk');
  await mkdir(dir, { recursive: true }); await mkdir(join(chunkPath, '..'), { recursive: true });
  await writeFile(join(dir, 'data.ndjson'), data); await writeFile(chunkPath, chunk);
  const chunkRow = { stream: 'cam', idx: 0, sha256: createHash('sha256').update(chunk).digest('hex'), bytes: chunk.length };
  const sessionManifest = createHash('sha256').update(canonicalJson([chunkRow])).digest('hex');
  db.prepare(`INSERT INTO sessions (tenant_id,id,state,expected_json,manifest_sha256,created_at)
    VALUES ('tenant-a',?,'FINALIZED','{"cam":1}',?,'now')`).run(sessionId, sessionManifest);
  db.prepare(`INSERT INTO chunks (tenant_id,session_id,stream,idx,sha256,bytes,byte_start,t_min,t_max,records,path)
    VALUES ('tenant-a',?,'cam',0,?,?,0,?,?,1,?)`).run(sessionId, chunkRow.sha256, chunkRow.bytes, encodeTimestamp(10n), encodeTimestamp(10n), chunkPath);
  const manifest = {
    schema_version: 1,
    query: { t0: '0', t1: '20', streams: ['cam'] },
    sources: [{ session_id: sessionId, session_manifest_sha256: sessionManifest, chunks: [chunkRow] }],
    output: { records_count: 1, content_sha256: createHash('sha256').update(data).digest('hex') },
  };
  const manifestJson = canonicalJson(manifest);
  const id = createHash('sha256').update(manifestJson).digest('hex');
  const datasetDir = join(root, 'datasets', id);
  await rm(dir, { recursive: true, force: true }); await mkdir(datasetDir, { recursive: true });
  await writeFile(join(datasetDir, 'data.ndjson'), data); await writeFile(join(datasetDir, 'manifest.json'), manifestJson);
  db.prepare('INSERT INTO datasets (tenant_id,id,manifest_json,path,created_at) VALUES (?,?,?,?,?)').run('tenant-a', id, manifestJson, datasetDir, 'now');
  return { root, db, app, id, datasetDir, chunkPath, sessionId };
}

async function flipByte(path: string, index: number): Promise<void> {
  const bytes = await readFile(path);
  bytes[index] = bytes[index] === 0x30 ? 0x31 : 0x30;
  await writeFile(path, bytes);
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const db of databases.splice(0)) if (db.open) db.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('dataset integrity verification', () => {
  it('passes a clean dataset', async () => {
    const { app, id } = await fixture();
    const response = await app.inject({ method: 'GET', url: `/v1/datasets/${id}/verify`, headers: { 'x-tenant': 'tenant-a' } });
    expect(response.statusCode).toBe(200);
    expect(response.json<{ok:boolean;checks:Array<{name:string;ok:boolean}>}>()).toEqual({ ok: true, checks: [
      { name: 'dataset_manifest', ok: true, detail: 'dataset id matches canonical manifest' },
      { name: 'source_chunks', ok: true, detail: 'all source chunk hashes match' },
      { name: 'session_manifests', ok: true, detail: 'all session manifests match chunk rows' },
      { name: 'dataset_data', ok: true, detail: 'dataset content hash matches' },
    ] });
  });

  it.each([
    ['data.ndjson', 'dataset_data'],
    ['source chunk blob', 'source_chunks'],
    ['manifest.json', 'dataset_manifest'],
    ['stored session manifest', 'session_manifests'],
  ])('detects a one-byte change to %s', async (target, expectedCheck) => {
    const context = await fixture();
    if (target === 'data.ndjson') await flipByte(join(context.datasetDir, 'data.ndjson'), 2);
    if (target === 'source chunk blob') await flipByte(context.chunkPath, 2);
    if (target === 'manifest.json') {
      const path = join(context.datasetDir, 'manifest.json');
      const bytes = await readFile(path);
      const at = bytes.indexOf(Buffer.from('session_manifest_sha256')) + Buffer.byteLength('session_manifest_sha256') + 3;
      await flipByte(path, at);
    }
    if (target === 'stored session manifest') {
      const row = context.db.prepare('SELECT manifest_sha256 FROM sessions WHERE tenant_id=? AND id=?').get('tenant-a', context.sessionId) as {manifest_sha256:string};
      context.db.prepare('UPDATE sessions SET manifest_sha256=? WHERE tenant_id=? AND id=?').run(`${row.manifest_sha256[0] === '0' ? '1' : '0'}${row.manifest_sha256.slice(1)}`, 'tenant-a', context.sessionId);
    }
    const response = await context.app.inject({ method: 'GET', url: `/v1/datasets/${context.id}/verify`, headers: { 'x-tenant': 'tenant-a' } });
    const body = response.json<{ok:boolean;checks:Array<{name:string;ok:boolean}>}>();
    expect(response.statusCode).toBe(200); expect(body.ok).toBe(false);
    expect(body.checks).toHaveLength(4);
    expect(body.checks.find(({ name }) => name === expectedCheck)?.ok).toBe(false);
    const metrics = (await context.app.inject({ method: 'GET', url: '/metrics.json' })).json<{counters:Record<string,number>}>();
    expect(metrics.counters.verify_failures_total).toBe(1);
  });

  it('returns 404 for an unknown or cross-tenant dataset', async () => {
    const { app, id } = await fixture();
    expect((await app.inject({ method: 'GET', url: `/v1/datasets/missing/verify`, headers: { 'x-tenant': 'tenant-a' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/datasets/${id}/verify`, headers: { 'x-tenant': 'tenant-b' } })).statusCode).toBe(404);
  });

  it('uses the shared verifier in the CLI and returns non-zero for tampering', async () => {
    const { root, datasetDir, id } = await fixture();
    const cli = fileURLToPath(new URL('../src/dataset/verify-cli.ts', import.meta.url));
    const run = () => new Promise<number>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', cli, 'tenant-a', id], {
        cwd: process.cwd(), env: { ...process.env, DATA_DIR: root }, stdio: 'ignore',
      });
      child.once('error', reject);
      child.once('exit', (code) => resolve(code ?? 1));
    });
    expect(await run()).toBe(0);
    await flipByte(join(datasetDir, 'data.ndjson'), 2);
    expect(await run()).not.toBe(0);
  });
});
