import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { openDatabase, type SqliteDatabase } from '../src/db/index.js';
import { encodeTimestamp } from '../src/index/timestampStorage.js';
import { buildApp } from '../src/server.js';

const roots: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const databases: SqliteDatabase[] = [];

async function makeContext(indexEvery = 2) {
  const root = await mkdtemp(join(tmpdir(), 'mini-latent-slice-'));
  roots.push(root);
  const db = openDatabase(':memory:');
  databases.push(db);
  const config = parseConfig({
    DATA_DIR: root,
    MAX_CHUNK_BYTES: String(1024 * 1024),
    INDEX_EVERY: String(indexEvery),
  });
  const app = buildApp(config, db);
  apps.push(app);
  return { root, db, app, config };
}

function encodeRecord(ts: bigint, payload: Buffer): Buffer {
  const header = Buffer.alloc(12);
  header.writeBigUInt64BE(ts, 0);
  header.writeUInt32BE(payload.length, 8);
  return Buffer.concat([header, payload]);
}

async function createSession(
  app: Awaited<ReturnType<typeof buildApp>>,
  streams: Record<string, number>,
): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/sessions',
    headers: { 'x-tenant': 'tenant-a' },
    payload: { streams },
  });
  return response.json<{ session_id: string }>().session_id;
}

async function upload(
  app: Awaited<ReturnType<typeof buildApp>>,
  sessionId: string,
  stream: string,
  bytes: Buffer,
): Promise<void> {
  const response = await app.inject({
    method: 'PUT',
    url: `/v1/sessions/${sessionId}/chunks/${stream}/0`,
    headers: {
      'x-tenant': 'tenant-a',
      'content-type': 'application/octet-stream',
      'x-chunk-sha256': createHash('sha256').update(bytes).digest('hex'),
    },
    payload: bytes,
  });
  expect(response.statusCode).toBe(201);
}

async function seedHourFixture(
  root: string,
  db: SqliteDatabase,
  sessionId: string,
  indexEvery: number,
): Promise<number> {
  const specs = [
    { stream: 'cam', rate: 30 },
    { stream: 'imu', rate: 200 },
    { stream: 'log', rate: 1 },
  ];
  const minutes = 60;
  const recordsPerMinute = new Map(
    specs.map(({ stream, rate }) => [stream, rate * 60]),
  );
  const rows: Array<{
    stream: string;
    idx: number;
    bytes: number;
    byte_start: number;
    t_min: bigint;
    t_max: bigint;
    path: string;
    sparse: Array<{ record_idx: number; ts: bigint; offset: number }>;
  }> = [];
  let totalChunks = 0;

  for (const { stream, rate } of specs) {
    const perMinute = recordsPerMinute.get(stream)!;
    let byteStart = 0;
    for (let chunkIdx = 0; chunkIdx < minutes; chunkIdx++) {
      const body = Buffer.alloc(perMinute * 13);
      const sparse: Array<{
        record_idx: number;
        ts: bigint;
        offset: number;
      }> = [];
      const firstRecord = chunkIdx * perMinute;
      for (let recordIdx = 0; recordIdx < perMinute; recordIdx++) {
        const globalIndex = firstRecord + recordIdx;
        const ts = (BigInt(globalIndex) * 1_000_000_000n) / BigInt(rate);
        const offset = recordIdx * 13;
        body.writeBigUInt64BE(ts, offset);
        body.writeUInt32BE(1, offset + 8);
        body[offset + 12] = globalIndex % 256;
        if (recordIdx % indexEvery === 0)
          sparse.push({ record_idx: recordIdx, ts, offset });
      }
      const path = join(
        root,
        'blobs',
        'tenant-a',
        sessionId,
        stream,
        `${chunkIdx}-fixture.chunk`,
      );
      await mkdir(join(root, 'blobs', 'tenant-a', sessionId, stream), {
        recursive: true,
      });
      await writeFile(path, body);
      rows.push({
        stream,
        idx: chunkIdx,
        bytes: body.length,
        byte_start: byteStart,
        t_min: (BigInt(firstRecord) * 1_000_000_000n) / BigInt(rate),
        t_max:
          (BigInt(firstRecord + perMinute - 1) * 1_000_000_000n) / BigInt(rate),
        path,
        sparse,
      });
      byteStart += body.length;
      totalChunks++;
    }
  }

  const insertChunk = db.prepare(
    `INSERT INTO chunks
     (tenant_id, session_id, stream, idx, sha256, bytes, byte_start, t_min, t_max, records, path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertIndex = db.prepare(
    `INSERT INTO chunk_index
     (tenant_id, session_id, stream, idx, record_idx, ts, offset_in_chunk)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    for (const row of rows) {
      insertChunk.run(
        'tenant-a',
        sessionId,
        row.stream,
        row.idx,
        'a'.repeat(64),
        row.bytes,
        row.byte_start,
        encodeTimestamp(row.t_min),
        encodeTimestamp(row.t_max),
        row.sparse.length === 0 ? 0 : recordsPerMinute.get(row.stream),
        row.path,
      );
      for (const sparse of row.sparse)
        insertIndex.run(
          'tenant-a',
          sessionId,
          row.stream,
          row.idx,
          sparse.record_idx,
          encodeTimestamp(sparse.ts),
          sparse.offset,
        );
    }
  })();
  return totalChunks;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const db of databases.splice(0)) if (db.open) db.close();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe('session slices', () => {
  it('streams a globally ordered half-open slice and reports selected headers', async () => {
    const { app } = await makeContext();
    const sessionId = await createSession(app, { cam: 1, imu: 1 });
    await upload(
      app,
      sessionId,
      'cam',
      Buffer.concat([
        encodeRecord(9n, Buffer.from('before')),
        encodeRecord(10n, Buffer.from('cam-0')),
        encodeRecord(15n, Buffer.from('cam-1')),
        encodeRecord(20n, Buffer.from('end')),
      ]),
    );
    await upload(
      app,
      sessionId,
      'imu',
      Buffer.concat([
        encodeRecord(10n, Buffer.from('imu-0')),
        encodeRecord(12n, Buffer.from('imu-1')),
        encodeRecord(21n, Buffer.from('after')),
      ]),
    );

    const response = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${sessionId}/slice?t0=10&t1=20&streams=cam,imu`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-chunks-touched']).toBe('2');
    expect(response.headers['x-session-state']).toBe('OPEN');
    const lines = response.body
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, string>);
    expect(lines).toEqual([
      {
        ts: '10',
        stream: 'cam',
        payload_b64: Buffer.from('cam-0').toString('base64'),
      },
      {
        ts: '10',
        stream: 'imu',
        payload_b64: Buffer.from('imu-0').toString('base64'),
      },
      {
        ts: '12',
        stream: 'imu',
        payload_b64: Buffer.from('imu-1').toString('base64'),
      },
      {
        ts: '15',
        stream: 'cam',
        payload_b64: Buffer.from('cam-1').toString('base64'),
      },
    ]);
    expect(lines.map((line) => BigInt(line.ts!))).toEqual([10n, 10n, 12n, 15n]);
  });

  it('returns an empty 200 body when no records intersect the time range', async () => {
    const { app } = await makeContext();
    const sessionId = await createSession(app, { cam: 1 });
    await upload(app, sessionId, 'cam', encodeRecord(10n, Buffer.from('x')));
    const response = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${sessionId}/slice?t0=20&t1=30&streams=cam`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('');
    expect(response.headers['x-chunks-touched']).toBe('0');
  });

  it('validates the range and stream subset, and hides other tenants', async () => {
    const { app } = await makeContext();
    const sessionId = await createSession(app, { cam: 1 });
    const base = `/v1/sessions/${sessionId}/slice`;
    const headers = { 'x-tenant': 'tenant-a' };
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `${base}?t0=2&t1=2&streams=cam`,
          headers,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `${base}?t0=0&t1=2&streams=imu`,
          headers,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `${base}?t0=0&t1=2&streams=cam`,
          headers: { 'x-tenant': 'tenant-b' },
        })
      ).statusCode,
    ).toBe(404);
  });

  it('touches only the overlapping minute chunks in a synthetic one-hour session', async () => {
    const { app, db, root, config } = await makeContext();
    const sessionId = await createSession(app, { cam: 60, imu: 60, log: 60 });
    const totalChunks = await seedHourFixture(
      root,
      db,
      sessionId,
      config.INDEX_EVERY,
    );
    const t0 = 1_800_000_000_000n;
    const t1 = 1_802_000_000_000n;
    const response = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${sessionId}/slice?t0=${t0}&t1=${t1}&streams=cam,imu,log`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(Number(response.headers['x-chunks-touched'])).toBeLessThan(
      totalChunks / 10,
    );
    const lines = response.body.trim().split('\n');
    expect(lines).toHaveLength(462);
    const timestamps = lines.map((line) =>
      BigInt((JSON.parse(line) as { ts: string }).ts),
    );
    expect(
      timestamps.every(
        (ts, index) => index === 0 || ts >= timestamps[index - 1]!,
      ),
    ).toBe(true);
  }, 15000);
});
