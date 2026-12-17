import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import { BlobSizeLimitError, BlobStore } from '../blob/index.js';
import {
  createEnvironmentFaultPoints,
  type SqliteDatabase,
  type FaultPoints,
} from '../db/index.js';
import {
  ConflictError,
  HttpError,
  NotFoundError,
  PayloadTooLargeError,
  NonMonotonicError,
  ValidationError,
} from '../errors.js';
import { markAuditNoop } from '../tenant/index.js';
import { parseChunk } from '../index/parseChunk.js';
import { encodeTimestamp } from '../index/timestampStorage.js';
import { InflightLimiter } from './inflightLimiter.js';

type StreamName = 'cam' | 'imu' | 'log';
type ExpectedStreams = Partial<Record<StreamName, number>>;

interface SessionRow {
  id: string;
  state: 'OPEN' | 'FINALIZED';
  expected_json: string;
}

interface ProgressRow {
  offset: number;
  bytes: number;
}

function isStreamName(value: string): value is StreamName {
  return value === 'cam' || value === 'imu' || value === 'log';
}

function requireTenant(request: { tenant: string | null }): string {
  if (request.tenant === null) throw new ValidationError('invalid_tenant');
  return request.tenant;
}

function readSession(
  db: SqliteDatabase,
  tenant: string,
  sessionId: string,
): SessionRow {
  const session = db
    .prepare(
      'SELECT id, state, expected_json FROM sessions WHERE tenant_id = ? AND id = ?',
    )
    .get(tenant, sessionId) as SessionRow | undefined;
  if (!session) throw new NotFoundError('not_found');
  return session;
}

function expectedStreams(session: SessionRow): ExpectedStreams {
  return JSON.parse(session.expected_json) as ExpectedStreams;
}

function readProgress(
  db: SqliteDatabase,
  tenant: string,
  sessionId: string,
  stream: StreamName,
): ProgressRow {
  return db
    .prepare(
      `SELECT COUNT(*) AS offset, COALESCE(SUM(bytes), 0) AS bytes FROM chunks
       WHERE tenant_id = ? AND session_id = ? AND stream = ?`,
    )
    .get(tenant, sessionId, stream) as ProgressRow;
}

function discardBody(body: unknown): void {
  if (body instanceof Readable) body.resume();
}

function releaseRequestSlot(request: {
  inflightRelease: (() => void) | null;
}, metrics: FastifyInstance['metrics'], limiter: InflightLimiter): void {
  const release = request.inflightRelease;
  if (!release) return;
  request.inflightRelease = null;
  release();
  metrics.setGauge('ingest_inflight', limiter.current);
}

function validateChunkKey(
  streamParam: string,
  idxParam: string,
): {
  stream: StreamName;
  idx: number;
} {
  if (!isStreamName(streamParam)) throw new ValidationError('invalid_stream');
  if (!/^(0|[1-9]\d*)$/.test(idxParam)) {
    throw new ValidationError('invalid_chunk_index');
  }
  const idx = Number(idxParam);
  if (!Number.isSafeInteger(idx) || idx < 0) {
    throw new ValidationError('invalid_chunk_index');
  }
  return { stream: streamParam, idx };
}

function readHashHeader(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/i.test(value)) {
    throw new ValidationError('invalid_chunk_sha256');
  }
  return value.toLowerCase();
}

export function registerChunkRoutes(
  app: FastifyInstance,
  db: SqliteDatabase,
  config: AppConfig,
  faultPoints: FaultPoints = createEnvironmentFaultPoints(),
): void {
  const inflightLimiter = new InflightLimiter(config.MAX_INFLIGHT);
  const metrics = app.metrics;
  app.decorate('inflightLimiter', inflightLimiter);
  app.decorateRequest('inflightRelease', null);
  app.decorateRequest('chunkMetricRecorded', false);

  const recordChunkOutcome = (request: { chunkMetricRecorded: boolean }, outcome: string, reason?: string): void => {
    if (request.chunkMetricRecorded) return;
    request.chunkMetricRecorded = true;
    metrics.increment('ingest_chunks_total', { outcome });
    if (outcome === 'noop') metrics.increment('ingest_retries_total');
    if (reason) metrics.increment('ingest_rejected_total', { reason });
  };

  const blobStore = new BlobStore(
    config.DATA_DIR,
    config.MAX_CHUNK_BYTES,
    faultPoints,
  );
  app.addContentTypeParser(
    'application/octet-stream',
    { bodyLimit: config.MAX_CHUNK_BYTES },
    (_request, payload, done) => done(null, payload),
  );

  app.addHook('onRequest', async (request, reply) => {
    if (
      request.method !== 'PUT' ||
      request.routeOptions.url !== '/v1/sessions/:id/chunks/:stream/:idx'
    )
      return;

    if (!inflightLimiter.tryAcquire()) {
      metrics.increment('ingest_backpressure_429_total');
      metrics.increment('ingest_rejected_total', { reason: 'backpressure_429' });
      request.raw.resume();
      return reply
        .header('Retry-After', String(config.RETRY_AFTER_SECONDS))
        .code(429)
        .send({ error: 'overloaded' });
    }
    metrics.setGauge('ingest_inflight', inflightLimiter.current);

    let released = false;
    request.inflightRelease = () => {
      if (released) return;
      released = true;
      inflightLimiter.release();
    };
    request.raw.once('aborted', () => releaseRequestSlot(request, metrics, inflightLimiter));
  });
  app.addHook('onError', async (request, _reply, error) => {
    releaseRequestSlot(request, metrics, inflightLimiter);
    if (request.routeOptions.url === '/v1/sessions/:id/chunks/:stream/:idx' && !request.chunkMetricRecorded) {
      const outcome = error instanceof ConflictError ? (error.code === 'gap' ? 'gap' : 'conflict') : 'invalid';
      const reason = error instanceof HttpError ? error.message : 'internal_error';
      recordChunkOutcome(request, outcome, reason);
    }
  });
  app.addHook('onTimeout', async (request) => releaseRequestSlot(request, metrics, inflightLimiter));
  app.addHook('onResponse', async (request) => releaseRequestSlot(request, metrics, inflightLimiter));

  app.head<{ Params: { id: string }; Querystring: { stream?: string } }>(
    '/v1/sessions/:id/chunks',
    async (request, reply) => {
      const tenant = requireTenant(request);
      const session = readSession(db, tenant, request.params.id);
      const streamParam = request.query.stream;
      if (!streamParam || !isStreamName(streamParam)) {
        throw new ValidationError('invalid_stream');
      }
      if (expectedStreams(session)[streamParam] === undefined) {
        throw new ValidationError('invalid_stream');
      }

      const progress = readProgress(db, tenant, session.id, streamParam);
      return reply
        .header('X-Committed-Offset', String(progress.offset))
        .header('X-Committed-Bytes', String(progress.bytes))
        .code(200)
        .send();
    },
  );

  app.put<{
    Params: { id: string; stream: string; idx: string };
  }>('/v1/sessions/:id/chunks/:stream/:idx', async (request, reply) => {
    try {
      const tenant = requireTenant(request);
      const session = readSession(db, tenant, request.params.id);
      if (session.state === 'FINALIZED') {
        discardBody(request.body);
        throw new ConflictError('finalized', {});
      }
      const { stream, idx } = validateChunkKey(
        request.params.stream,
        request.params.idx,
      );
      const declaredHash = readHashHeader(request.headers['x-chunk-sha256']);

      const expected = expectedStreams(session);
      const expectedCount = expected[stream];
      if (expectedCount === undefined) {
        discardBody(request.body);
        throw new ValidationError('invalid_stream');
      }
      const progress = readProgress(db, tenant, session.id, stream);
      if (idx < progress.offset) {
        const existing = db
          .prepare(
            `SELECT sha256 FROM chunks
           WHERE tenant_id = ? AND session_id = ? AND stream = ? AND idx = ?`,
          )
          .get(tenant, session.id, stream, idx) as
          { sha256: string } | undefined;
        discardBody(request.body);
        if (existing?.sha256 === declaredHash) {
          markAuditNoop(request);
          recordChunkOutcome(request, 'noop');
          return reply.code(200).send();
        }
        throw new ConflictError('hash_conflict', {});
      }
      if (idx > progress.offset) {
        discardBody(request.body);
        throw new ConflictError('gap', { expected_offset: progress.offset });
      }
      if (idx >= expectedCount) {
        discardBody(request.body);
        throw new ConflictError('unexpected_chunk', {});
      }

      const body = request.body;
      if (!(body instanceof Readable)) {
        throw new ValidationError('raw_chunk_body_required');
      }
      const blobPath = join(
        config.DATA_DIR,
        'blobs',
        tenant,
        session.id,
        stream,
        `${idx}-${randomUUID()}.chunk`,
      );

      let committed = false;
      try {
        await mkdir(join(config.DATA_DIR, 'blobs'), { recursive: true });
        const stored = await blobStore.put(body, blobPath);
        if (stored.sha256 !== declaredHash) {
          await rm(blobPath, { force: true });
          throw new ValidationError('hash_mismatch');
        }

        let recordCount = 0;
        let tMin: bigint | null = null;
        let tMax: bigint | null = null;
        const sparseEntries: Array<{
          record_idx: number;
          ts: bigint;
          offset_in_chunk: number;
        }> = [];
        for await (const record of parseChunk(
          createReadStream(stored.path),
          config.MAX_CHUNK_BYTES,
        )) {
          if (recordCount % config.INDEX_EVERY === 0) {
            sparseEntries.push({
              record_idx: recordCount,
              ts: record.ts,
              offset_in_chunk: record.offset,
            });
          }
          if (tMin === null) tMin = record.ts;
          tMax = record.ts;
          recordCount++;
        }

        const result = db.transaction(() => {
          const currentSession = readSession(db, tenant, session.id);
          if (currentSession.state === 'FINALIZED') {
            throw new ConflictError('finalized', {});
          }
          const currentExpected = expectedStreams(currentSession);
          const currentCount = currentExpected[stream];
          if (currentCount === undefined)
            throw new ValidationError('invalid_stream');
          const currentProgress = readProgress(db, tenant, session.id, stream);
          if (idx < currentProgress.offset) {
            const existing = db
              .prepare(
                `SELECT sha256 FROM chunks
               WHERE tenant_id = ? AND session_id = ? AND stream = ? AND idx = ?`,
              )
              .get(tenant, session.id, stream, idx) as
              { sha256: string } | undefined;
            if (existing?.sha256 === declaredHash) return 'noop' as const;
            throw new ConflictError('hash_conflict', {});
          }
          if (idx > currentProgress.offset) {
            throw new ConflictError('gap', {
              expected_offset: currentProgress.offset,
            });
          }
          if (idx >= currentCount)
            throw new ConflictError('unexpected_chunk', {});

          const storedTMin = tMin === null ? null : encodeTimestamp(tMin);
          const storedTMax = tMax === null ? null : encodeTimestamp(tMax);
          if (storedTMin !== null) {
            const previous = db
              .prepare(
                `SELECT t_max FROM chunks
                 WHERE tenant_id = ? AND session_id = ? AND stream = ?
                   AND t_max IS NOT NULL
                 ORDER BY idx DESC LIMIT 1`,
              )
              .safeIntegers()
              .get(tenant, session.id, stream) as { t_max: bigint } | undefined;
            if (previous && storedTMin < previous.t_max)
              throw new NonMonotonicError();
          }

          db.prepare(
            `INSERT INTO chunks
           (tenant_id, session_id, stream, idx, sha256, bytes, byte_start, t_min, t_max, records, path)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            tenant,
            session.id,
            stream,
            idx,
            stored.sha256,
            stored.bytes,
            currentProgress.bytes,
            storedTMin,
            storedTMax,
            recordCount,
            stored.path,
          );
          const insertIndex = db.prepare(
            `INSERT INTO chunk_index
             (tenant_id, session_id, stream, idx, record_idx, ts, offset_in_chunk)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const entry of sparseEntries) {
            insertIndex.run(
              tenant,
              session.id,
              stream,
              idx,
              entry.record_idx,
              encodeTimestamp(entry.ts),
              entry.offset_in_chunk,
            );
          }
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
            201,
            'ok',
            '{}',
          );
          faultPoints.hit('beforeDbCommit');
          return 'created' as const;
        })();

        if (result === 'noop') {
          await rm(blobPath, { force: true });
          markAuditNoop(request);
          recordChunkOutcome(request, 'noop');
          return reply.code(200).send();
        }
        committed = true;
        request.auditAttempted = true;
        faultPoints.hit('afterDbCommit');
        recordChunkOutcome(request, 'ok');
        return reply.code(201).send();
      } catch (error) {
        if (!committed)
          await rm(blobPath, { force: true }).catch(() => undefined);
        if (error instanceof BlobSizeLimitError)
          throw new PayloadTooLargeError();
        throw error;
      }
    } catch (error) {
      const code = error instanceof ConflictError ? error.code :
        error instanceof ValidationError ? error.message :
          error instanceof PayloadTooLargeError ? 'payload_too_large' :
            error instanceof NonMonotonicError ? 'non_monotonic' : 'invalid';
      const outcome = error instanceof ConflictError ? (error.code === 'gap' ? 'gap' : 'conflict') : 'invalid';
      recordChunkOutcome(request, outcome, code);
      throw error;
    } finally {
      releaseRequestSlot(request, metrics, inflightLimiter);
    }
  });
}
