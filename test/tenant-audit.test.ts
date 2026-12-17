import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { buildApp } from '../src/server.js';
import {
  openDatabase,
  runMigrations,
  type SqliteDatabase,
} from '../src/db/index.js';
import { markAuditNoop } from '../src/tenant/index.js';

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const databases: SqliteDatabase[] = [];

function makeApp() {
  const db = openDatabase(':memory:');
  databases.push(db);
  runMigrations(db);
  const app = buildApp(parseConfig({}), db);
  apps.push(app);
  app.post('/test/mutate', async (_request, reply) =>
    reply.code(201).send({ saved: true }),
  );
  app.post('/test/noop', async (request, reply) => {
    markAuditNoop(request);
    return reply.code(200).send({ saved: false });
  });
  app.get('/test/read', async () => ({ read: true }));
  return { app, db };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  for (const db of databases.splice(0)) {
    if (db.open) db.close();
  }
});

describe('tenant middleware and audit', () => {
  it.each([
    [undefined, 400],
    ['INVALID.TENANT', 400],
    ['a'.repeat(65), 400],
  ])('rejects tenant header %s', async (tenant, statusCode) => {
    const { app } = makeApp();
    const response = await app.inject({
      method: 'POST',
      url: '/test/mutate',
      ...(tenant === undefined ? {} : { headers: { 'x-tenant': tenant } }),
    });
    expect(response.statusCode).toBe(statusCode);
  });

  it('writes exactly one mutation audit row for the validated tenant and status', async () => {
    const { app, db } = makeApp();
    const response = await app.inject({
      method: 'POST',
      url: '/test/mutate',
      headers: { 'x-tenant': 'team_7-west' },
    });
    expect(response.statusCode).toBe(201);
    expect(
      db
        .prepare(
          'SELECT tenant_id, method, path, status, outcome, detail_json FROM audit_log',
        )
        .all(),
    ).toEqual([
      {
        tenant_id: 'team_7-west',
        method: 'POST',
        path: '/test/mutate',
        status: 201,
        outcome: 'ok',
        detail_json: '{}',
      },
    ]);
  });

  it('does not audit GET requests', async () => {
    const { app, db } = makeApp();
    const response = await app.inject({
      method: 'GET',
      url: '/test/read',
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(response.statusCode).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS count FROM audit_log').get()).toEqual(
      { count: 0 },
    );
  });

  it('records idempotent mutation retries with outcome noop', async () => {
    const { app, db } = makeApp();
    const response = await app.inject({
      method: 'POST',
      url: '/test/noop',
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(response.statusCode).toBe(200);
    expect(db.prepare('SELECT outcome FROM audit_log').get()).toEqual({
      outcome: 'noop',
    });
  });

  it('fails the mutation response loudly when audit insertion fails', async () => {
    const { app, db } = makeApp();
    db.exec(`CREATE TRIGGER force_audit_failure BEFORE INSERT ON audit_log
      BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
    const response = await app.inject({
      method: 'POST',
      url: '/test/mutate',
      headers: { 'x-tenant': 'tenant-a' },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'internal_error' });
  });

  it('keeps audit rows append-only', async () => {
    const { db } = makeApp();
    db.prepare(
      `INSERT INTO audit_log (tenant_id, ts, method, path, request_id, status, outcome, detail_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('tenant-a', 'now', 'POST', '/test', 'request-1', 201, 'ok', '{}');
    expect(() =>
      db.prepare("UPDATE audit_log SET outcome = 'changed'").run(),
    ).toThrow(/append-only/);
    expect(() => db.prepare('DELETE FROM audit_log').run()).toThrow(
      /append-only/,
    );
  });

  it('allows health and metrics paths without a tenant header', async () => {
    const { app } = makeApp();
    expect(
      (await app.inject({ method: 'GET', url: '/healthz' })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/metrics' })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/metrics.json' })).statusCode,
    ).toBe(200);
  });
});
