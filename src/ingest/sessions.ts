import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import {
  createEnvironmentFaultPoints,
  type FaultPoints,
  type SqliteDatabase,
} from '../db/index.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { canonicalJson } from '../util/canonicalJson.js';
import { markAuditNoop } from '../tenant/index.js';
import { createHash } from 'node:crypto';
import { HttpError } from '../errors.js';

const streamsSchema = z
  .object({
    cam: z.number().int().min(1).optional(),
    imu: z.number().int().min(1).optional(),
    log: z.number().int().min(1).optional(),
  })
  .strict()
  .refine((streams) => Object.keys(streams).length > 0);

const createSessionSchema = z.object({
  streams: streamsSchema,
  session_id: z.string().uuid().optional(),
}).strict();
const finalizeSessionSchema = z
  .object({ manifest_sha256: z.string().regex(/^[0-9a-f]{64}$/i) })
  .strict();
type StreamName = 'cam' | 'imu' | 'log';
type ExpectedStreams = Partial<Record<StreamName, number>>;

export function registerSessionRoutes(
  app: FastifyInstance,
  db: SqliteDatabase,
  faultPoints: FaultPoints = createEnvironmentFaultPoints(),
): void {
  const metrics = app.metrics;
  app.post('/v1/sessions', async (request, reply) => {
    const parsed = createSessionSchema.safeParse(request.body);
    if (!parsed.success) throw new ValidationError('invalid_session_body');
    if (request.tenant === null) throw new ValidationError('invalid_tenant');

    const sessionId = parsed.data.session_id ?? randomUUID();
    const expectedJson = JSON.stringify(parsed.data.streams);
    const createWithAudit = db.transaction(() => {
      const existing = db.prepare('SELECT 1 AS present FROM sessions WHERE tenant_id = ? AND id = ?').get(request.tenant, sessionId);
      if (existing) throw new ConflictError('session_exists', {});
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

  app.post<{ Params: { id: string } }>(
    '/v1/sessions/:id/finalize',
    async (request, reply) => {
      try {
      const parsed = finalizeSessionSchema.safeParse(request.body);
      if (!parsed.success) throw new ValidationError('invalid_finalize_body');
      if (request.tenant === null) throw new ValidationError('invalid_tenant');
      const tenant = request.tenant;
      const sessionId = request.params.id;
      const suppliedHash = parsed.data.manifest_sha256.toLowerCase();

      const result = db.transaction(() => {
        const session = db
          .prepare(
            'SELECT state, expected_json, manifest_sha256 FROM sessions WHERE tenant_id = ? AND id = ?',
          )
          .get(tenant, sessionId) as
          | {
              state: 'OPEN' | 'FINALIZED';
              expected_json: string;
              manifest_sha256: string | null;
            }
          | undefined;
        if (!session) throw new NotFoundError('not_found');
        if (session.state === 'FINALIZED') {
          if (session.manifest_sha256 === suppliedHash) return 'noop' as const;
          throw new ConflictError('already_finalized', {});
        }

        const expected = JSON.parse(session.expected_json) as ExpectedStreams;
        const chunks = db
          .prepare(
            `SELECT stream, idx, sha256, bytes FROM chunks
             WHERE tenant_id = ? AND session_id = ?`,
          )
          .all(tenant, sessionId) as Array<{
          stream: string;
          idx: number;
          sha256: string;
          bytes: number;
        }>;
        const missing: Partial<Record<StreamName, number[]>> = {};
        for (const stream of Object.keys(expected) as StreamName[]) {
          const actualIndexes = new Set(
            chunks
              .filter((chunk) => chunk.stream === stream)
              .map((chunk) => chunk.idx),
          );
          const missingIndexes = Array.from(
            { length: expected[stream] ?? 0 },
            (_, index) => index,
          ).filter((index) => !actualIndexes.has(index));
          if (
            missingIndexes.length > 0 ||
            actualIndexes.size !== expected[stream]
          )
            missing[stream] = missingIndexes;
        }
        if (Object.keys(missing).length > 0)
          throw new ConflictError('incomplete', { missing });

        const manifest = chunks
          .map(({ stream, idx, sha256, bytes }) => ({
            stream,
            idx,
            sha256,
            bytes,
          }))
          .sort(
            (left, right) =>
              (left.stream < right.stream
                ? -1
                : left.stream > right.stream
                  ? 1
                  : 0) || left.idx - right.idx,
          );
        const calculatedHash = createHash('sha256')
          .update(canonicalJson(manifest))
          .digest('hex');
        if (calculatedHash !== suppliedHash)
          throw new ConflictError('manifest_mismatch', {});

        db.prepare(
          `UPDATE sessions SET state = 'FINALIZED', manifest_sha256 = ?
           WHERE tenant_id = ? AND id = ? AND state = 'OPEN'`,
        ).run(calculatedHash, tenant, sessionId);
        db.prepare(
          `INSERT INTO audit_log
           (ts, tenant_id, method, path, request_id, status, outcome, detail_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          new Date().toISOString(),
          tenant,
          request.method,
          request.url,
          request.id,
          200,
          'ok',
          '{}',
        );
        faultPoints.hit('beforeFinalizeCommit');
        return 'finalized' as const;
      })();

      if (result === 'noop') {
        markAuditNoop(request);
        metrics.increment('ingest_retries_total');
        return reply.code(200).send();
      }
      request.auditAttempted = true;
      return reply.code(200).send();
      } catch (error) {
        const reason = error instanceof HttpError ? error.message : 'finalize_error';
        metrics.increment('ingest_rejected_total', { reason });
        throw error;
      }
    },
  );
}
