import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/util/canonicalJson.js';
import { parseConfig } from '../src/config.js';
import { openDatabase } from '../src/db/index.js';
import { buildApp } from '../src/server.js';

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const roots: string[] = [];

function makeApp(dataDir = './data') {
  const db = openDatabase(':memory:');
  const app = buildApp(parseConfig({ DATA_DIR: dataDir }), db);
  apps.push(app);
  return { app, db };
}

async function makePersistentRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'mini-latent-finalize-'));
  roots.push(root);
  return root;
}

async function createSession(
  app: Awaited<ReturnType<typeof buildApp>>,
  streams: Record<string, number> = { cam: 1 },
): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/sessions',
    headers: { 'x-tenant': 'tenant-a' },
    payload: { streams },
  });
  return response.json<{ session_id: string }>().session_id;
}

function saveChunk(
  db: ReturnType<typeof openDatabase>,
  sessionId: string,
  stream: string,
  idx: number,
  sha256: string,
  bytes = 10,
): void {
  db.prepare(
    `INSERT INTO chunks
     (tenant_id, session_id, stream, idx, sha256, bytes, byte_start, t_min, t_max, records, path)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
  ).run(
    'tenant-a',
    sessionId,
    stream,
    idx,
    sha256,
    bytes,
    idx * bytes,
    'chunk',
  );
}

function manifestHash(
  chunks: Array<{ stream: string; idx: number; sha256: string; bytes: number }>,
): string {
  const manifest = [...chunks].sort(
    (left, right) =>
      (left.stream < right.stream ? -1 : left.stream > right.stream ? 1 : 0) ||
      left.idx - right.idx,
  );
  return createHash('sha256').update(canonicalJson(manifest)).digest('hex');
}

async function runFinalizeCrash(
  root: string,
  sessionId: string,
  hash: string,
): Promise<void> {
  const helper = fileURLToPath(
    new URL('./fixtures/crash-finalize.ts', import.meta.url),
  );
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', helper, root, sessionId, hash],
    { stdio: 'ignore' },
  );
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (exitCode) => resolve(exitCode));
  });
  expect(code).not.toBe(0);
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe('session finalization', () => {
  it('finalizes a complete session when its canonical manifest matches', async () => {
    const { app, db } = makeApp();
    const sessionId = await createSession(app, { imu: 1, cam: 2 });
    const chunks = [
      { stream: 'imu', idx: 0, sha256: 'b'.repeat(64), bytes: 10 },
      { stream: 'cam', idx: 1, sha256: 'c'.repeat(64), bytes: 11 },
      { stream: 'cam', idx: 0, sha256: 'a'.repeat(64), bytes: 10 },
    ];
    for (const chunk of chunks)
      saveChunk(
        db,
        sessionId,
        chunk.stream,
        chunk.idx,
        chunk.sha256,
        chunk.bytes,
      );

    const response = await app.inject({
      method: 'POST',
      url: `/v1/sessions/${sessionId}/finalize`,
      headers: { 'x-tenant': 'tenant-a' },
      payload: { manifest_sha256: manifestHash(chunks) },
    });
    expect(response.statusCode).toBe(200);
    expect(
      db
        .prepare(
          'SELECT state, manifest_sha256 FROM sessions WHERE tenant_id = ? AND id = ?',
        )
        .get('tenant-a', sessionId),
    ).toEqual({ state: 'FINALIZED', manifest_sha256: manifestHash(chunks) });
  });

  it('reports missing chunk indexes and leaves the session open', async () => {
    const { app, db } = makeApp();
    const sessionId = await createSession(app, { cam: 2, imu: 1 });
    saveChunk(db, sessionId, 'cam', 1, 'b'.repeat(64));
    const response = await app.inject({
      method: 'POST',
      url: `/v1/sessions/${sessionId}/finalize`,
      headers: { 'x-tenant': 'tenant-a' },
      payload: { manifest_sha256: 'a'.repeat(64) },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: 'incomplete',
      missing: { cam: [0], imu: [0] },
    });
    expect(
      db.prepare('SELECT state FROM sessions WHERE id = ?').get(sessionId),
    ).toEqual({ state: 'OPEN' });
  });

  it('rejects a wrong manifest without changing session state', async () => {
    const { app, db } = makeApp();
    const sessionId = await createSession(app);
    saveChunk(db, sessionId, 'cam', 0, 'a'.repeat(64));
    const response = await app.inject({
      method: 'POST',
      url: `/v1/sessions/${sessionId}/finalize`,
      headers: { 'x-tenant': 'tenant-a' },
      payload: { manifest_sha256: 'f'.repeat(64) },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'manifest_mismatch' });
    expect(
      db.prepare('SELECT state FROM sessions WHERE id = ?').get(sessionId),
    ).toEqual({ state: 'OPEN' });
  });

  it('hides sessions from other tenants during finalization', async () => {
    const { app } = makeApp();
    const sessionId = await createSession(app);
    const response = await app.inject({
      method: 'POST',
      url: `/v1/sessions/${sessionId}/finalize`,
      headers: { 'x-tenant': 'tenant-b' },
      payload: { manifest_sha256: 'a'.repeat(64) },
    });
    expect(response.statusCode).toBe(404);
  });

  it('makes same-manifest retries no-ops and rejects a different manifest', async () => {
    const { app, db } = makeApp();
    const sessionId = await createSession(app);
    const chunks = [
      { stream: 'cam', idx: 0, sha256: 'a'.repeat(64), bytes: 10 },
    ];
    saveChunk(db, sessionId, 'cam', 0, chunks[0]!.sha256);
    const hash = manifestHash(chunks);
    const url = `/v1/sessions/${sessionId}/finalize`;
    const headers = { 'x-tenant': 'tenant-a' };
    const initial = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { manifest_sha256: hash },
    });
    const retry = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { manifest_sha256: hash },
    });
    const mismatch = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: { manifest_sha256: 'd'.repeat(64) },
    });
    expect(initial.statusCode).toBe(200);
    expect(retry.statusCode).toBe(200);
    expect(mismatch.statusCode).toBe(409);
    expect(
      db
        .prepare('SELECT outcome FROM audit_log WHERE path = ? ORDER BY id')
        .all(url),
    ).toEqual([
      { outcome: 'ok' },
      { outcome: 'noop' },
      { outcome: 'rejected' },
    ]);
  });

  it('rolls back an interrupted finalize transaction and permits retry after restart', async () => {
    const root = await makePersistentRoot();
    const config = parseConfig({ DATA_DIR: root });
    const db = openDatabase(join(root, 'mini-latent.sqlite'));
    const app = buildApp(config, db);
    const sessionId = await createSession(app);
    const chunks = [
      { stream: 'cam', idx: 0, sha256: 'a'.repeat(64), bytes: 10 },
    ];
    saveChunk(db, sessionId, 'cam', 0, chunks[0]!.sha256);
    const hash = manifestHash(chunks);
    await app.close();
    apps.splice(apps.indexOf(app), 1);

    await runFinalizeCrash(root, sessionId, hash);

    const restartedDb = openDatabase(join(root, 'mini-latent.sqlite'));
    const restarted = buildApp(config, restartedDb);
    apps.push(restarted);
    expect(
      restartedDb
        .prepare('SELECT state, manifest_sha256 FROM sessions WHERE id = ?')
        .get(sessionId),
    ).toEqual({ state: 'OPEN', manifest_sha256: null });
    expect(
      restartedDb
        .prepare(
          "SELECT COUNT(*) AS count FROM audit_log WHERE path LIKE '%/finalize'",
        )
        .get(),
    ).toEqual({ count: 0 });
    const retry = await restarted.inject({
      method: 'POST',
      url: `/v1/sessions/${sessionId}/finalize`,
      headers: { 'x-tenant': 'tenant-a' },
      payload: { manifest_sha256: hash },
    });
    expect(retry.statusCode).toBe(200);
  }, 15000);
});
