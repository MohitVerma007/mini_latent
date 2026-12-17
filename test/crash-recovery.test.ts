import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { openDatabase } from '../src/db/index.js';
import { reconcileStorage } from '../src/db/reconcile.js';
import { buildApp } from '../src/server.js';

const roots: string[] = [];

function encodeChunk(): Buffer {
  const payload = Buffer.from('durable chunk');
  const header = Buffer.alloc(12);
  header.writeBigUInt64BE(1n, 0);
  header.writeUInt32BE(payload.length, 8);
  return Buffer.concat([header, payload]);
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'mini-latent-recovery-'));
  roots.push(root);
  return root;
}

async function runCrashChild(
  root: string,
  faultPoint: string,
  tenant: string,
  sessionId: string,
): Promise<void> {
  const helper = fileURLToPath(
    new URL('./fixtures/crash-upload.ts', import.meta.url),
  );
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', helper, root, faultPoint, tenant, sessionId],
    { stdio: 'ignore' },
  );
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code));
  });
  expect(exitCode).not.toBe(0);
}

async function createSession(root: string): Promise<{
  app: Awaited<ReturnType<typeof buildApp>>;
  sessionId: string;
}> {
  const config = parseConfig({ DATA_DIR: root });
  const app = buildApp(config, openDatabase(join(root, 'mini-latent.sqlite')));
  const response = await app.inject({
    method: 'POST',
    url: '/v1/sessions',
    headers: { 'x-tenant': 'tenant-a' },
    payload: { streams: { cam: 1 } },
  });
  return { app, sessionId: response.json<{ session_id: string }>().session_id };
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe('startup crash recovery', () => {
  it.each(['afterTmpWrite', 'afterRename', 'beforeDbCommit'])(
    'removes uncommitted upload and permits retry after %s',
    async (faultPoint) => {
      const root = await makeRoot();
      const { app, sessionId } = await createSession(root);
      await app.close();
      await runCrashChild(root, faultPoint, 'tenant-a', sessionId);

      const db = openDatabase(join(root, 'mini-latent.sqlite'));
      await reconcileStorage(db, root);
      const restarted = buildApp(parseConfig({ DATA_DIR: root }), db);
      expect(db.prepare('SELECT COUNT(*) AS count FROM chunks').get()).toEqual({
        count: 0,
      });
      expect(
        (
          await restarted.inject({
            method: 'HEAD',
            url: `/v1/sessions/${sessionId}/chunks?stream=cam`,
            headers: { 'x-tenant': 'tenant-a' },
          })
        ).headers['x-committed-offset'],
      ).toBe('0');
      expect(await readdir(join(root, 'tmp'))).toEqual([]);
      expect(
        (await readdir(join(root, 'blobs'), { recursive: true })).filter(
          (path) => path.endsWith('.chunk'),
        ),
      ).toEqual([]);

      const body = encodeChunk();
      const retry = await restarted.inject({
        method: 'PUT',
        url: `/v1/sessions/${sessionId}/chunks/cam/0`,
        headers: {
          'x-tenant': 'tenant-a',
          'x-chunk-sha256': createHash('sha256').update(body).digest('hex'),
          'content-type': 'application/octet-stream',
        },
        payload: body,
      });
      expect(retry.statusCode).toBe(201);
      await restarted.close();
    },
    15000,
  );

  it('keeps a committed upload after crash following commit and retry is a no-op', async () => {
    const root = await makeRoot();
    const { app, sessionId } = await createSession(root);
    await app.close();
    await runCrashChild(root, 'afterDbCommit', 'tenant-a', sessionId);

    const db = openDatabase(join(root, 'mini-latent.sqlite'));
    await reconcileStorage(db, root);
    const restarted = buildApp(parseConfig({ DATA_DIR: root }), db);
    const row = db
      .prepare('SELECT sha256, bytes, path FROM chunks WHERE tenant_id = ?')
      .get('tenant-a') as { sha256: string; bytes: number; path: string };
    expect(await stat(row.path).then((file) => file.size)).toBe(row.bytes);
    expect(row.sha256).toBe(
      createHash('sha256')
        .update(await readFile(row.path))
        .digest('hex'),
    );
    const body = encodeChunk();
    const retry = await restarted.inject({
      method: 'PUT',
      url: `/v1/sessions/${sessionId}/chunks/cam/0`,
      headers: {
        'x-tenant': 'tenant-a',
        'x-chunk-sha256': createHash('sha256').update(body).digest('hex'),
        'content-type': 'application/octet-stream',
      },
      payload: body,
    });
    expect(retry.statusCode).toBe(200);
    await restarted.close();
  }, 15000);

  it('marks a session corrupt when a committed blob is missing', async () => {
    const root = await makeRoot();
    const { app, sessionId } = await createSession(root);
    const body = encodeChunk();
    await app.inject({
      method: 'PUT',
      url: `/v1/sessions/${sessionId}/chunks/cam/0`,
      headers: {
        'x-tenant': 'tenant-a',
        'x-chunk-sha256': createHash('sha256').update(body).digest('hex'),
        'content-type': 'application/octet-stream',
      },
      payload: body,
    });
    const db = openDatabase(join(root, 'mini-latent.sqlite'));
    const row = db.prepare('SELECT path FROM chunks').get() as { path: string };
    await rm(row.path);
    await reconcileStorage(db, root);
    const restarted = buildApp(parseConfig({ DATA_DIR: root }), db);
    const response = await restarted.inject({
      method: 'GET',
      url: `/v1/sessions/${sessionId}`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(response.json<{ corrupt: boolean }>().corrupt).toBe(true);
    await restarted.close();
    await app.close();
  });
});
