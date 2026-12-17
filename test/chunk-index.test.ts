import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { openDatabase, type SqliteDatabase } from '../src/db/index.js';
import { findChunks, seekOffset } from '../src/index/chunkIndex.js';
import { encodeTimestamp } from '../src/index/timestampStorage.js';

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const databases: SqliteDatabase[] = [];

function makeContext() {
  const db = openDatabase(':memory:');
  databases.push(db);
  const app = buildApp(parseConfig({}), db);
  apps.push(app);
  return { app, db };
}

async function session(
  app: Awaited<ReturnType<typeof buildApp>>,
  expected: number,
) {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/sessions',
    headers: { 'x-tenant': 'tenant-a' },
    payload: { streams: { cam: expected } },
  });
  return response.json<{ session_id: string }>().session_id;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const db of databases.splice(0)) if (db.open) db.close();
});

describe('sparse chunk time index', () => {
  it('finds only overlapping chunks in a 1000-chunk session and uses the time index', async () => {
    const { app, db } = makeContext();
    const sessionId = await session(app, 1000);
    const insert = db.prepare(
      `INSERT INTO chunks
       (tenant_id, session_id, stream, idx, sha256, bytes, byte_start, t_min, t_max, records, path)
       VALUES (?, ?, 'cam', ?, ?, 1, ?, ?, ?, 1, 'blob')`,
    );
    const transaction = db.transaction(() => {
      for (let idx = 0; idx < 1000; idx++)
        insert.run(
          'tenant-a',
          sessionId,
          idx,
          'a'.repeat(64),
          idx,
          encodeTimestamp(BigInt(idx * 10)),
          encodeTimestamp(BigInt(idx * 10)),
        );
    });
    transaction();

    expect(findChunks(db, 'tenant-a', sessionId, 'cam', 4990, 5010)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ idx: 499 }),
        expect.objectContaining({ idx: 500 }),
        expect.objectContaining({ idx: 501 }),
      ]),
    );
    expect(
      findChunks(db, 'tenant-a', sessionId, 'cam', 4990, 5010).map(
        (chunk) => chunk.idx,
      ),
    ).toEqual([499, 500, 501]);
    expect(findChunks(db, 'tenant-b', sessionId, 'cam', 4990, 5010)).toEqual(
      [],
    );
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT idx FROM chunks INDEXED BY idx_chunks_time
         WHERE tenant_id = ? AND session_id = ? AND stream = ?
           AND t_min <= ? AND t_max >= ? ORDER BY idx`,
      )
      .all(
        'tenant-a',
        sessionId,
        'cam',
        encodeTimestamp(5010n),
        encodeTimestamp(4990n),
      ) as Array<{
      detail: string;
    }>;
    expect(plan.some((row) => row.detail.includes('idx_chunks_time'))).toBe(
      true,
    );
  });

  it('seeks from the nearest sparse entry so at most one index interval is skipped', async () => {
    const { app, db } = makeContext();
    const sessionId = await session(app, 1);
    db.prepare(
      `INSERT INTO chunks
       (tenant_id, session_id, stream, idx, sha256, bytes, byte_start, t_min, t_max, records, path)
       VALUES (?, ?, 'cam', 0, ?, 1200, 0, ?, ?, 100, 'blob')`,
    ).run(
      'tenant-a',
      sessionId,
      'a'.repeat(64),
      encodeTimestamp(0n),
      encodeTimestamp(99n),
    );
    const insertIndex = db.prepare(
      `INSERT INTO chunk_index
       (tenant_id, session_id, stream, idx, record_idx, ts, offset_in_chunk)
       VALUES (?, ?, 'cam', 0, ?, ?, ?)`,
    );
    for (let recordIdx = 0; recordIdx < 100; recordIdx += 10)
      insertIndex.run(
        'tenant-a',
        sessionId,
        recordIdx,
        encodeTimestamp(BigInt(recordIdx)),
        recordIdx * 12,
      );

    const offset = seekOffset(
      db,
      { tenant_id: 'tenant-a', session_id: sessionId, stream: 'cam', idx: 0 },
      77,
    );
    expect(offset).toBe(70 * 12);
    expect(77 - offset / 12).toBeLessThanOrEqual(10);
  });
});
