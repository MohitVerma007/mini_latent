import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { SqliteDatabase } from '../db/index.js';
import { NotFoundError, ValidationError } from '../errors.js';

const streamsSchema = z
  .object({
    cam: z.number().int().min(1).optional(),
    imu: z.number().int().min(1).optional(),
    log: z.number().int().min(1).optional(),
  })
  .strict()
  .refine((streams) => Object.keys(streams).length > 0);

const createSessionSchema = z.object({ streams: streamsSchema }).strict();
type StreamName = 'cam' | 'imu' | 'log';
type ExpectedStreams = Partial<Record<StreamName, number>>;

export function registerSessionRoutes(
  app: FastifyInstance,
  db: SqliteDatabase,
): void {
  app.post('/v1/sessions', async (request, reply) => {
    const parsed = createSessionSchema.safeParse(request.body);
    if (!parsed.success) throw new ValidationError('invalid_session_body');
    if (request.tenant === null) throw new ValidationError('invalid_tenant');

    const sessionId = randomUUID();
    const expectedJson = JSON.stringify(parsed.data.streams);
    const createWithAudit = db.transaction(() => {
      db.prepare(
        `INSERT INTO sessions (tenant_id, id, state, expected_json, manifest_sha256, created_at)
         VALUES (?, ?, 'OPEN', ?, NULL, ?)`,
      ).run(request.tenant, sessionId, expectedJson, new Date().toISOString());
      db.prepare(
        `INSERT INTO audit_log
         (ts, tenant_id, method, path, request_id, status, outcome, detail_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        new Date().toISOString(),
        request.tenant,
        request.method,
        request.url,
        request.id,
        201,
        'ok',
        '{}',
      );
    });
    createWithAudit();
    request.auditAttempted = true;
    return reply.code(201).send({ session_id: sessionId });
  });

  app.get<{ Params: { id: string } }>('/v1/sessions/:id', async (request) => {
    if (request.tenant === null) throw new ValidationError('invalid_tenant');
    const session = db
      .prepare(
        'SELECT id, state, expected_json, corrupt FROM sessions WHERE tenant_id = ? AND id = ?',
      )
      .get(request.tenant, request.params.id) as
      | {
          id: string;
          state: 'OPEN' | 'FINALIZED';
          expected_json: string;
          corrupt: number;
        }
      | undefined;
    if (!session) throw new NotFoundError('not_found');

    const expected = JSON.parse(session.expected_json) as ExpectedStreams;
    const committed: ExpectedStreams = {};
    for (const stream of Object.keys(expected) as StreamName[]) {
      committed[stream] = 0;
    }
    const counts = db
      .prepare(
        `SELECT stream, COUNT(*) AS count FROM chunks
           WHERE tenant_id = ? AND session_id = ? GROUP BY stream`,
      )
      .all(request.tenant, session.id) as Array<{
      stream: StreamName;
      count: number;
    }>;
    for (const row of counts) {
      if (Object.hasOwn(committed, row.stream))
        committed[row.stream] = row.count;
    }

    return {
      session_id: session.id,
      state: session.state,
      expected,
      committed,
      corrupt: session.corrupt === 1,
    };
  });
}
