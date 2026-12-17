import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import { openDatabase, type SqliteDatabase } from '../src/db/index.js';
import { canTransitionSession } from '../src/ingest/sessionState.js';

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const databases: SqliteDatabase[] = [];

function makeApp() {
  const db = openDatabase(':memory:');
  databases.push(db);
  const app = buildApp(parseConfig({}), db);
  apps.push(app);
  return { app, db };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const db of databases.splice(0)) {
    if (db.open) db.close();
  }
});

describe('session lifecycle', () => {
  it('creates an OPEN session with expected and committed counts', async () => {
    const { app, db } = makeApp();
    const created = await app.inject({
      method: 'POST',
      url: '/v1/sessions',
      headers: { 'x-tenant': 'tenant-a' },
      payload: { streams: { cam: 3, imu: 5 } },
    });
    expect(created.statusCode).toBe(201);
    const { session_id: sessionId } = created.json<{ session_id: string }>();
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/i);
    db.prepare(
      `INSERT INTO chunks
       (tenant_id, session_id, stream, idx, sha256, bytes, byte_start, t_min, t_max, records, path)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
    ).run('tenant-a', sessionId, 'cam', 0, 'a'.repeat(64), 12, 0, 'chunk.bin');

    const fetched = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${sessionId}`,
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json()).toEqual({
      session_id: sessionId,
      state: 'OPEN',
      expected: { cam: 3, imu: 5 },
      committed: { cam: 1, imu: 0 },
      corrupt: false,
    });
    expect(db.prepare('SELECT COUNT(*) AS count FROM audit_log').get()).toEqual(
      { count: 1 },
    );
  });

  it('accepts a caller supplied stable UUID while rejecting reuse', async () => {
    const { app } = makeApp();
    const sessionId = '123e4567-e89b-42d3-a456-426614174000';
    const create = () => app.inject({
      method: 'POST', url: '/v1/sessions',
      headers: { 'x-tenant': 'tenant-a' },
      payload: { session_id: sessionId, streams: { cam: 1 } },
    });
    const first = await create();
    expect(first.statusCode).toBe(201);
    expect(first.json<{session_id:string}>().session_id).toBe(sessionId);
    expect((await create()).statusCode).toBe(409);
  });

  it.each([
    [{ streams: {} }],
    [{ streams: { cam: 0 } }],
    [{ streams: { imu: -1 } }],
    [{ streams: { lidar: 4 } }],
    [{ streams: { cam: 1 }, extra: true }],
    [{ streams: { cam: 1, extra: 2 } }],
  ])('rejects invalid session body %#', async (payload) => {
    const { app, db } = makeApp();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/sessions',
      headers: { 'x-tenant': 'tenant-a' },
      payload,
    });
    expect(response.statusCode).toBe(400);
    expect(db.prepare('SELECT COUNT(*) AS count FROM sessions').get()).toEqual({
      count: 0,
    });
  });

  it('hides another tenant session as not found', async () => {
    const { app } = makeApp();
    const created = await app.inject({
      method: 'POST',
      url: '/v1/sessions',
      headers: { 'x-tenant': 'tenant-a' },
      payload: { streams: { cam: 1 } },
    });
    const { session_id: sessionId } = created.json<{ session_id: string }>();
    const response = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${sessionId}`,
      headers: { 'x-tenant': 'tenant-b' },
    });
    expect(response.statusCode).toBe(404);
  });

  it('allows only OPEN to FINALIZED state transitions', () => {
    expect(canTransitionSession('OPEN', 'FINALIZED')).toBe(true);
    expect(canTransitionSession('FINALIZED', 'OPEN')).toBe(false);
    expect(canTransitionSession('FINALIZED', 'FINALIZED')).toBe(false);
  });
});
