import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { openDatabase, type SqliteDatabase } from '../src/db/index.js';

const roots: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const databases: SqliteDatabase[] = [];

async function makeContext(maxInflight = 2, maxChunkBytes = 1024) {
  const root = await mkdtemp(join(tmpdir(), 'mini-latent-backpressure-'));
  roots.push(root);
  const db = openDatabase(':memory:');
  databases.push(db);
  const config = parseConfig({
    DATA_DIR: root,
    MAX_INFLIGHT: String(maxInflight),
    MAX_CHUNK_BYTES: String(maxChunkBytes),
    RETRY_AFTER_SECONDS: '1',
  });
  const app = buildApp(config, db);
  apps.push(app);
  return { app, db };
}

async function createSession(app: Awaited<ReturnType<typeof buildApp>>) {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/sessions',
    headers: { 'x-tenant': 'tenant-a' },
    payload: { streams: { cam: 2 } },
  });
  expect(response.statusCode).toBe(201);
  return response.json<{ session_id: string }>().session_id;
}

function hash(body: Buffer): string {
  return createHash('sha256').update(body).digest('hex');
}

function encodeRecord(payload: Buffer): Buffer {
  const header = Buffer.alloc(12);
  header.writeBigUInt64BE(1n, 0);
  header.writeUInt32BE(payload.length, 8);
  return Buffer.concat([header, payload]);
}

function putChunk(
  app: Awaited<ReturnType<typeof buildApp>>,
  sessionId: string,
  body: Buffer | Readable,
) {
  const hashBody =
    body instanceof Buffer
      ? encodeRecord(body)
      : encodeRecord(Buffer.from('slow-chunk'));
  return app.inject({
    method: 'PUT',
    url: `/v1/sessions/${sessionId}/chunks/cam/0`,
    headers: {
      'content-type': 'application/octet-stream',
      'x-tenant': 'tenant-a',
      'x-chunk-sha256': hash(hashBody),
    },
    payload: body instanceof Buffer ? hashBody : body,
  });
}

async function waitForSlots(
  app: Awaited<ReturnType<typeof buildApp>>,
  count: number,
): Promise<void> {
  const deadline = Date.now() + 1000;
  while (app.inflightLimiter.current !== count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(app.inflightLimiter.current).toBe(count);
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const db of databases.splice(0)) {
    if (db.open) db.close();
  }
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe('chunk upload backpressure', () => {
  it('sheds excess PUTs with Retry-After while keeping HEAD and GET available', async () => {
    const { app } = await makeContext(2);
    const sessionId = await createSession(app);
    const slowBody = () =>
      Readable.from(
        (async function* () {
          await new Promise((resolve) => setTimeout(resolve, 100));
          yield encodeRecord(Buffer.from('slow-chunk'));
        })(),
      );
    const uploads = Array.from({ length: 10 }, () =>
      putChunk(app, sessionId, slowBody()),
    );
    const uploadResults = Promise.all(uploads);

    await waitForSlots(app, 2);
    const head = await app.inject({
      method: 'HEAD',
      url: `/v1/sessions/${sessionId}/chunks?stream=cam`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    const get = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${sessionId}`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(head.statusCode).toBe(200);
    expect(get.statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/healthz' })).statusCode,
    ).toBe(200);

    const responses = await uploadResults;
    const overloaded = responses.filter(
      (response) => response.statusCode === 429,
    );
    expect(overloaded.length).toBeGreaterThan(0);
    expect(
      overloaded.every((response) => response.headers['retry-after'] === '1'),
    ).toBe(true);
    expect(responses.some((response) => response.statusCode === 201)).toBe(
      true,
    );
    expect(app.inflightLimiter.current).toBe(0);

    await new Promise((resolve) => setTimeout(resolve, 1000));
    const retry = await putChunk(app, sessionId, Buffer.from('slow-chunk'));
    expect(retry.statusCode).toBe(200);
    expect(app.inflightLimiter.current).toBe(0);
  });

  it('releases an in-flight slot when a client aborts its body', async () => {
    const { app } = await makeContext(1);
    const sessionId = await createSession(app);
    const body = Readable.from(
      (async function* () {
        yield Buffer.from('partial');
        await new Promise((resolve) => setTimeout(resolve, 100));
        throw new Error('simulated client abort');
      })(),
    );
    const request = putChunk(app, sessionId, body).catch(() => undefined);
    await waitForSlots(app, 1);
    await request;
    await waitForSlots(app, 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(app.inflightLimiter.current).toBe(0);
    const head = await app.inject({
      method: 'HEAD',
      url: `/v1/sessions/${sessionId}/chunks?stream=cam`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(head.headers['x-committed-offset']).toBe('0');
  });

  it('releases a slot when the body parser rejects an oversized request', async () => {
    const { app } = await makeContext(1, 4);
    const sessionId = await createSession(app);
    const upload = putChunk(app, sessionId, Buffer.from('oversized'));
    const response = await upload;
    expect(response.statusCode).toBe(413);
    expect(app.inflightLimiter.current).toBe(0);
  });
});
