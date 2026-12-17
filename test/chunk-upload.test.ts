import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { openDatabase, type SqliteDatabase } from '../src/db/index.js';
import { findChunks } from '../src/index/chunkIndex.js';
import { decodeTimestamp } from '../src/index/timestampStorage.js';

const roots: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const databases: SqliteDatabase[] = [];

async function makeContext(maxChunkBytes = 1024, indexEvery = 64) {
  const root = await mkdtemp(join(tmpdir(), 'mini-latent-upload-'));
  roots.push(root);
  const db = openDatabase(':memory:');
  databases.push(db);
  const config = parseConfig({
    DATA_DIR: root,
    MAX_CHUNK_BYTES: String(maxChunkBytes),
    INDEX_EVERY: String(indexEvery),
  });
  const app = buildApp(config, db);
  apps.push(app);
  return { root, db, app };
}

async function createSession(
  app: Awaited<ReturnType<typeof buildApp>>,
  tenant = 'tenant-a',
  count = 5,
): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/sessions',
    headers: { 'x-tenant': tenant },
    payload: { streams: { cam: count } },
  });
  expect(response.statusCode).toBe(201);
  return response.json<{ session_id: string }>().session_id;
}

function sha256(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

function encodeRecord(
  ts: bigint,
  payload: Uint8Array = Buffer.from('x'),
): Buffer {
  const header = Buffer.alloc(12);
  header.writeBigUInt64BE(ts, 0);
  header.writeUInt32BE(payload.byteLength, 8);
  return Buffer.concat([header, Buffer.from(payload)]);
}

function putChunk(
  app: Awaited<ReturnType<typeof buildApp>>,
  sessionId: string,
  idx: number,
  body: Buffer | Readable,
  tenant = 'tenant-a',
  hash?: string,
  alreadyEncoded = false,
) {
  const encodedBody =
    body instanceof Buffer && !alreadyEncoded ? encodeRecord(1n, body) : body;
  return app.inject({
    method: 'PUT',
    url: `/v1/sessions/${sessionId}/chunks/cam/${idx}`,
    headers: {
      'content-type': 'application/octet-stream',
      'x-tenant': tenant,
      'x-chunk-sha256':
        hash ??
        (encodedBody instanceof Buffer
          ? sha256(encodedBody)
          : sha256(encodeRecord(1n, Buffer.from('interrupted')))),
    },
    payload: encodedBody,
  });
}

async function listFiles(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = join(path, entry.name);
      return entry.isDirectory() ? listFiles(fullPath) : [fullPath];
    }),
  );
  return nested.flat();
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

describe('chunk upload and resume', () => {
  it('reports the next offset after an interrupted body and resumes', async () => {
    const { app } = await makeContext();
    const sessionId = await createSession(app);
    for (let idx = 0; idx < 3; idx++) {
      const body = Buffer.from(`chunk-${idx}`);
      expect((await putChunk(app, sessionId, idx, body)).statusCode).toBe(201);
    }

    const interrupted = Readable.from(
      (async function* () {
        yield Buffer.from('interrupted');
        throw new Error('simulated disconnect');
      })(),
    );
    await putChunk(app, sessionId, 3, interrupted).catch(() => undefined);

    const head = await app.inject({
      method: 'HEAD',
      url: `/v1/sessions/${sessionId}/chunks?stream=cam`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(head.statusCode).toBe(200);
    expect(head.headers['x-committed-offset']).toBe('3');
    expect(head.headers['x-committed-bytes']).toBe('57');

    for (let idx = 3; idx < 5; idx++) {
      const body = Buffer.from(`chunk-${idx}`);
      expect((await putChunk(app, sessionId, idx, body)).statusCode).toBe(201);
    }
    const completed = await app.inject({
      method: 'HEAD',
      url: `/v1/sessions/${sessionId}/chunks?stream=cam`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(completed.headers['x-committed-offset']).toBe('5');
    expect(completed.headers['x-committed-bytes']).toBe('95');
  });

  it('returns 200 for the same hash without rewriting the blob', async () => {
    const { app, db } = await makeContext();
    const sessionId = await createSession(app);
    const body = Buffer.from('durable chunk');
    expect((await putChunk(app, sessionId, 0, body)).statusCode).toBe(201);
    const row = db
      .prepare(
        'SELECT path FROM chunks WHERE tenant_id = ? AND session_id = ? AND stream = ? AND idx = ?',
      )
      .get('tenant-a', sessionId, 'cam', 0) as { path: string };
    const before = await stat(row.path);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const retry = await putChunk(app, sessionId, 0, body);
    const after = await stat(row.path);
    expect(retry.statusCode).toBe(200);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(db.prepare('SELECT COUNT(*) AS count FROM chunks').get()).toEqual({
      count: 1,
    });
  });

  it('rejects a different hash at an already committed index and preserves original bytes', async () => {
    const { app, db } = await makeContext();
    const sessionId = await createSession(app);
    const original = Buffer.from('original');
    await putChunk(app, sessionId, 0, original);
    const retry = Buffer.from('tampered');
    const response = await putChunk(app, sessionId, 0, retry);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'hash_conflict' });
    const row = db.prepare('SELECT path FROM chunks WHERE idx = 0').get() as {
      path: string;
    };
    expect(await readFile(row.path)).toEqual(encodeRecord(1n, original));
  });

  it('rejects a gap and reports the expected offset', async () => {
    const { app } = await makeContext();
    const sessionId = await createSession(app);
    const response = await putChunk(app, sessionId, 2, Buffer.from('future'));
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'gap', expected_offset: 0 });
  });

  it('rejects a body whose hash does not match the header and removes its blob', async () => {
    const { app, db, root } = await makeContext();
    const sessionId = await createSession(app);
    const response = await putChunk(
      app,
      sessionId,
      0,
      Buffer.from('body'),
      'tenant-a',
      '0'.repeat(64),
    );
    expect(response.statusCode).toBe(400);
    expect(db.prepare('SELECT COUNT(*) AS count FROM chunks').get()).toEqual({
      count: 0,
    });
    expect(await listFiles(join(root, 'blobs'))).toEqual([]);
  });

  it('serializes parallel identical chunks without duplicate rows or blobs', async () => {
    const { app, db, root } = await makeContext();
    const sessionId = await createSession(app);
    const body = Buffer.from('parallel chunk');
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => putChunk(app, sessionId, 0, body)),
    );
    expect(
      responses.filter((response) => response.statusCode === 201),
    ).toHaveLength(1);
    expect(
      responses.filter((response) => response.statusCode === 200),
    ).toHaveLength(9);
    expect(db.prepare('SELECT COUNT(*) AS count FROM chunks').get()).toEqual({
      count: 1,
    });
    expect(await listFiles(join(root, 'blobs'))).toHaveLength(1);
  });

  it('rejects oversized, finalized, and cross-tenant uploads', async () => {
    const oversize = await makeContext(4);
    const oversizeSession = await createSession(oversize.app);
    expect(
      (await putChunk(oversize.app, oversizeSession, 0, Buffer.from('12345')))
        .statusCode,
    ).toBe(413);

    const finalized = await makeContext();
    const finalizedSession = await createSession(finalized.app);
    finalized.db
      .prepare(
        "UPDATE sessions SET state = 'FINALIZED' WHERE tenant_id = ? AND id = ?",
      )
      .run('tenant-a', finalizedSession);
    const finalizedResponse = await putChunk(
      finalized.app,
      finalizedSession,
      0,
      Buffer.from('closed'),
    );
    expect(finalizedResponse.statusCode).toBe(409);
    expect(finalizedResponse.json()).toEqual({ error: 'finalized' });

    const crossTenant = await makeContext();
    const otherTenantSession = await createSession(crossTenant.app, 'tenant-a');
    expect(
      (
        await putChunk(
          crossTenant.app,
          otherTenantSession,
          0,
          Buffer.from('hidden'),
          'tenant-b',
        )
      ).statusCode,
    ).toBe(404);
  });

  it('rejects malformed records without persisting a blob or chunk row', async () => {
    const { app, db, root } = await makeContext();
    const sessionId = await createSession(app);
    const malformed = Buffer.alloc(12);
    malformed.writeUInt32BE(4, 8);
    const response = await putChunk(
      app,
      sessionId,
      0,
      malformed,
      'tenant-a',
      sha256(malformed),
      true,
    );
    expect(response.statusCode).toBe(422);
    expect(db.prepare('SELECT COUNT(*) AS count FROM chunks').get()).toEqual({
      count: 0,
    });
    expect(await listFiles(join(root, 'blobs'))).toEqual([]);
  });

  it('stores chunk bounds and a sparse index, and rejects cross-chunk time regression', async () => {
    const { app, db, root } = await makeContext(1024, 2);
    const sessionId = await createSession(app);
    const first = Buffer.concat([
      encodeRecord(10n),
      encodeRecord(11n),
      encodeRecord(12n),
    ]);
    const firstResponse = await putChunk(
      app,
      sessionId,
      0,
      first,
      'tenant-a',
      sha256(first),
      true,
    );
    expect(firstResponse.statusCode).toBe(201);
    const storedBounds = db
      .prepare('SELECT t_min, t_max, records FROM chunks WHERE idx = 0')
      .safeIntegers()
      .get() as { t_min: bigint; t_max: bigint; records: bigint };
    expect({
      t_min: decodeTimestamp(storedBounds.t_min),
      t_max: decodeTimestamp(storedBounds.t_max),
      records: Number(storedBounds.records),
    }).toEqual({ t_min: 10n, t_max: 12n, records: 3 });
    const sparseRows = db
      .prepare(
        'SELECT record_idx, ts, offset_in_chunk FROM chunk_index WHERE idx = 0 ORDER BY record_idx',
      )
      .safeIntegers()
      .all() as Array<{
      record_idx: bigint;
      ts: bigint;
      offset_in_chunk: bigint;
    }>;
    expect(
      sparseRows.map((row) => ({
        record_idx: Number(row.record_idx),
        ts: decodeTimestamp(row.ts),
        offset_in_chunk: Number(row.offset_in_chunk),
      })),
    ).toEqual([
      { record_idx: 0, ts: 10n, offset_in_chunk: 0 },
      { record_idx: 2, ts: 12n, offset_in_chunk: 26 },
    ]);

    const regressing = encodeRecord(11n);
    const rejected = await putChunk(
      app,
      sessionId,
      1,
      regressing,
      'tenant-a',
      sha256(regressing),
      true,
    );
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json()).toEqual({ error: 'non_monotonic' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM chunks').get()).toEqual({
      count: 1,
    });
    expect(await listFiles(join(root, 'blobs'))).toHaveLength(1);
  });

  it('persists and queries the full unsigned 64-bit timestamp range', async () => {
    const { app, db } = await makeContext();
    const sessionId = await createSession(app);
    const body = encodeRecord(0xffff_ffff_ffff_ffffn);
    const response = await putChunk(
      app,
      sessionId,
      0,
      body,
      'tenant-a',
      sha256(body),
      true,
    );
    expect(response.statusCode).toBe(201);
    expect(
      findChunks(
        db,
        'tenant-a',
        sessionId,
        'cam',
        0xffff_ffff_ffff_ffffn,
        0xffff_ffff_ffff_ffffn,
      ).map((chunk) => [chunk.t_min, chunk.t_max]),
    ).toEqual([[0xffff_ffff_ffff_ffffn, 0xffff_ffff_ffff_ffffn]]);
  });
});
