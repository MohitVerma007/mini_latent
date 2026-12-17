import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { openDatabase, type SqliteDatabase } from '../src/db/index.js';
import { encodeTimestamp } from '../src/index/timestampStorage.js';
import { buildApp } from '../src/server.js';

const roots: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const dbs: SqliteDatabase[] = [];

async function context(root?: string) {
  const dataDir = root ?? (await mkdtemp(join(tmpdir(), 'mini-latent-dataset-')));
  if (!root) roots.push(dataDir);
  const db = openDatabase(join(dataDir, 'db.sqlite'));
  dbs.push(db);
  const app = buildApp(parseConfig({ DATA_DIR: dataDir }), db);
  apps.push(app);
  return { root: dataDir, db, app };
}

function record(ts: bigint, payload: string): Buffer {
  const bytes = Buffer.from(payload);
  const header = Buffer.alloc(12);
  header.writeBigUInt64BE(ts);
  header.writeUInt32BE(bytes.length, 8);
  return Buffer.concat([header, bytes]);
}

async function finalizedSession(db: SqliteDatabase, sessionId: string, ts: bigint) {
  const body = record(ts, sessionId);
  const path = join(roots.at(-1) ?? '', 'blobs', 'tenant-a', sessionId, 'cam', '0.chunk');
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, body);
  db.prepare(`INSERT INTO sessions
    (tenant_id,id,state,expected_json,manifest_sha256,created_at) VALUES (?,?,'FINALIZED',?,?,?)`)
    .run('tenant-a', sessionId, JSON.stringify({ cam: 1 }), 'f'.repeat(64), 'now');
  db.prepare(`INSERT INTO chunks
    (tenant_id,session_id,stream,idx,sha256,bytes,byte_start,t_min,t_max,records,path)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run('tenant-a', sessionId, 'cam', 0, createHash('sha256').update(body).digest('hex'), body.length, 0,
      encodeTimestamp(ts), encodeTimestamp(ts), 1, path);
  db.prepare(`INSERT INTO chunk_index
    (tenant_id,session_id,stream,idx,record_idx,ts,offset_in_chunk) VALUES (?,?,?,?,?,?,?)`)
    .run('tenant-a', sessionId, 'cam', 0, 0, encodeTimestamp(ts), 0);
}

const headers = { 'x-tenant': 'tenant-a' };
const payload = (session_ids: string[], t0 = '0') => ({ session_ids, t0, t1: '100', streams: ['cam'] });

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const db of dbs.splice(0)) if (db.open) db.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('dataset export', () => {
  it('normalizes queries, persists deterministic exports across restart, and does not rewrite retries', async () => {
    const { root, db, app } = await context();
    await finalizedSession(db, 'session-a', 10n);
    await finalizedSession(db, 'session-b', 20n);
    const first = await app.inject({ method: 'POST', url: '/v1/datasets', headers, payload: payload(['session-b', 'session-a']) });
    expect(first.statusCode).toBe(200);
    const id = first.json<{ dataset_id: string }>().dataset_id;
    const dataPath = join(root, 'datasets', id, 'data.ndjson');
    const manifestPath = join(root, 'datasets', id, 'manifest.json');
    const before = (await stat(dataPath)).mtimeMs;
    const shuffled = await app.inject({ method: 'POST', url: '/v1/datasets', headers, payload: payload(['session-a', 'session-b']) });
    expect(shuffled.json<{ dataset_id: string }>().dataset_id).toBe(id);
    expect((await stat(dataPath)).mtimeMs).toBe(before);
    expect((await app.inject({ method: 'POST', url: '/v1/datasets', headers, payload: payload(['session-a', 'session-b'], '1') })).json<{ dataset_id: string }>().dataset_id).not.toBe(id);
    expect((await app.inject({ method: 'GET', url: `/v1/datasets/${id}`, headers })).json()).toEqual(JSON.parse(await readFile(manifestPath, 'utf8')));
    expect((await stat(dataPath)).mode & 0o222).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE path = '/v1/datasets'").get()).toEqual({ count: 3 });
    expect(db.prepare("SELECT outcome FROM audit_log WHERE path = '/v1/datasets' ORDER BY id").all()).toEqual([
      { outcome: 'ok' }, { outcome: 'noop' }, { outcome: 'ok' },
    ]);
    const exported = (await app.inject({ method: 'GET', url: '/metrics.json' })).json<{counters:Record<string,number>}>();
    expect(exported.counters['dataset_exports_total{outcome="ok"}']).toBe(2);
    expect(exported.counters['dataset_exports_total{outcome="noop"}']).toBe(1);

    await app.close(); apps.splice(apps.indexOf(app), 1);
    if (db.open) db.close(); dbs.splice(dbs.indexOf(db), 1);
    const restarted = await context(root);
    const again = await restarted.app.inject({ method: 'POST', url: '/v1/datasets', headers, payload: payload(['session-b', 'session-a']) });
    expect(again.json<{ dataset_id: string }>().dataset_id).toBe(id);
    expect(restarted.db.prepare("SELECT outcome FROM audit_log WHERE path = '/v1/datasets' ORDER BY id DESC LIMIT 1").get()).toEqual({ outcome: 'noop' });
  });

  it('rejects open sessions and hides cross-tenant sessions', async () => {
    const { db, app } = await context();
    db.prepare(`INSERT INTO sessions (tenant_id,id,state,expected_json,created_at) VALUES ('tenant-a','open','OPEN','{"cam":1}','now')`).run();
    db.prepare(`INSERT INTO sessions (tenant_id,id,state,expected_json,created_at) VALUES ('tenant-b','private','FINALIZED','{"cam":1}','now')`).run();
    expect((await app.inject({ method: 'POST', url: '/v1/datasets', headers, payload: payload(['open']) })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/v1/datasets', headers, payload: payload(['private']) })).statusCode).toBe(404);
  });

  it('coalesces concurrent identical exports and records their audit outcomes', async () => {
    const { db, app } = await context();
    await finalizedSession(db, 'session-a', 10n);
    const [a, b] = await Promise.all([0, 1].map(() => app.inject({ method: 'POST', url: '/v1/datasets', headers, payload: payload(['session-a']) })));
    expect(a!.statusCode).toBe(200); expect(b!.statusCode).toBe(200);
    expect(a!.json<{ dataset_id: string }>().dataset_id).toBe(b!.json<{ dataset_id: string }>().dataset_id);
    expect(db.prepare('SELECT COUNT(*) AS count FROM datasets').get()).toEqual({ count: 1 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM audit_log WHERE path = '/v1/datasets'").get()).toEqual({ count: 2 });
  });
});
