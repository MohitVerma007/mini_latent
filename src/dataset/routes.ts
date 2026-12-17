import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, chmod, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { SqliteDatabase } from '../db/index.js';
import { ConflictError, HttpError, NotFoundError, ValidationError } from '../errors.js';
import { BlobStore } from '../blob/index.js';
import { timestampBound } from '../index/timestampStorage.js';
import { encodeTimestamp } from '../index/timestampStorage.js';
import { canonicalJson } from '../util/canonicalJson.js';
import { markAuditNoop } from '../tenant/index.js';
import { sliceRecords } from '../slice/route.js';
import { verifyDataset } from './verify.js';

const bodySchema = z.object({
  session_ids: z.array(z.string().min(1)).min(1),
  t0: z.string().regex(/^(0|[1-9]\d*)$/),
  t1: z.string().regex(/^(0|[1-9]\d*)$/),
  streams: z.array(z.enum(['cam', 'imu', 'log'])).min(1),
}).strict();
let exportQueue: Promise<void> = Promise.resolve();

export function registerDatasetRoutes(app: FastifyInstance, db: SqliteDatabase, config: AppConfig): void {
  const blobs = new BlobStore(config.DATA_DIR, config.MAX_CHUNK_BYTES);
  const metrics = app.metrics;
  app.addHook('onError', async (request, _reply, error) => {
    if (request.method !== 'POST' || request.routeOptions.url !== '/v1/datasets') return;
    metrics.increment('dataset_exports_total', { outcome: 'error' });
    metrics.increment('ingest_rejected_total', { reason: error instanceof HttpError ? error.message : 'dataset_error' });
  });
  app.get<{ Params: { id: string } }>('/v1/datasets/:id/verify', async (request) => {
    if (request.tenant === null) throw new ValidationError('invalid_tenant');
    const row = db.prepare('SELECT path FROM datasets WHERE tenant_id = ? AND id = ?').get(request.tenant, request.params.id) as {path:string} | undefined;
    if (!row) throw new NotFoundError('not_found');
    const report = await verifyDataset(db, request.tenant, request.params.id, row.path);
    if (!report.ok) metrics.increment('verify_failures_total');
    return report;
  });

  app.post('/v1/datasets', async (request, reply) => {
    const parsed = bodySchema.safeParse(request.body);
    if (!parsed.success) throw new ValidationError('invalid_dataset_body');
    if (request.tenant === null) throw new ValidationError('invalid_tenant');
    const tenant = request.tenant;
    let t0: bigint; let t1: bigint;
    try { t0 = timestampBound(BigInt(parsed.data.t0)); t1 = timestampBound(BigInt(parsed.data.t1)); }
    catch { throw new ValidationError('invalid_dataset_range'); }
    if (t0 >= t1) throw new ValidationError('invalid_dataset_range');
    const ids = [...new Set(parsed.data.session_ids)].sort();
    const streams = [...new Set(parsed.data.streams)].sort() as Array<'cam' | 'imu' | 'log'>;
    const previous = exportQueue;
    let release!: () => void;
    exportQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      const sessions = ids.map((id) => {
        const row = db.prepare('SELECT state, expected_json, manifest_sha256 FROM sessions WHERE tenant_id = ? AND id = ?').get(tenant, id) as { state: string; expected_json: string; manifest_sha256: string | null } | undefined;
        if (!row) throw new NotFoundError('not_found');
        if (row.state !== 'FINALIZED') throw new ConflictError('session_not_finalized', {});
        if (row.manifest_sha256 === null) throw new ConflictError('session_not_finalized', {});
        return { id, expected: JSON.parse(row.expected_json) as Partial<Record<'cam'|'imu'|'log', number>>, manifest: row.manifest_sha256 };
      });
      if (sessions.some(({ expected }) => streams.some((stream) => expected[stream] === undefined))) throw new ValidationError('invalid_streams');

      const datasetsDir = join(config.DATA_DIR, 'datasets');
      await mkdir(datasetsDir, { recursive: true });
      const tempDir = join(datasetsDir, `.tmp-${randomUUID()}`);
      await mkdir(tempDir);
      const dataPath = join(tempDir, 'data.ndjson');
      const file = await open(dataPath, 'wx');
      const hash = createHash('sha256');
      let records = 0;
      try {
        for (const session of sessions) {
          for await (const record of sliceRecords(db, blobs, tenant, session.id, session.expected, streams, t0, t1, config.MAX_CHUNK_BYTES)) {
            const bytes = Buffer.from(`${JSON.stringify({ ts: record.ts.toString(), stream: record.stream, payload_b64: record.payload_b64 })}\n`);
            await file.write(bytes); hash.update(bytes); records++;
          }
        }
        await file.sync();
      } finally { await file.close(); }

      const sources = sessions.map(({ id, manifest }) => ({
        session_id: id,
        session_manifest_sha256: manifest,
        chunks: db.prepare(`SELECT stream, idx, sha256, bytes FROM chunks WHERE tenant_id = ? AND session_id = ? AND stream IN (${streams.map(() => '?').join(',')}) AND t_min < ? AND t_max >= ? ORDER BY stream, idx`)
          .all(tenant, id, ...streams, encodeTimestamp(t1), encodeTimestamp(t0)) as Array<{stream:string;idx:number;sha256:string;bytes:number}>,
      }));
      const manifest = { schema_version: 1, query: { t0: parsed.data.t0, t1: parsed.data.t1, streams }, sources, output: { records_count: records, content_sha256: hash.digest('hex') } };
      const manifestJson = canonicalJson(manifest);
      const id = createHash('sha256').update(manifestJson).digest('hex');
      const finalDir = join(datasetsDir, id);
      const existing = db.prepare('SELECT manifest_json FROM datasets WHERE tenant_id = ? AND id = ?').get(tenant, id) as {manifest_json:string} | undefined;
      if (existing) {
        await rm(tempDir, { recursive: true, force: true });
        if (existing.manifest_json !== manifestJson) throw new Error('Dataset id collision');
        markAuditNoop(request);
        metrics.increment('dataset_exports_total', { outcome: 'noop' });
        return reply.code(200).send({ dataset_id: id });
      }
      const mf = await open(join(tempDir, 'manifest.json'), 'wx');
      try { await mf.writeFile(manifestJson); await mf.sync(); } finally { await mf.close(); }
      await chmod(dataPath, 0o444); await chmod(join(tempDir, 'manifest.json'), 0o444);
      let publishedByThisRequest = true;
      try { await rename(tempDir, finalDir); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error;
        await rm(tempDir, { recursive: true, force: true });
        publishedByThisRequest = false;
        const diskManifest = await readFile(join(finalDir, 'manifest.json'), 'utf8');
        if (diskManifest !== manifestJson) throw new Error('Published dataset manifest mismatch');
      }
      try {
        db.transaction(() => {
          db.prepare('INSERT INTO datasets (tenant_id,id,manifest_json,path,created_at) VALUES (?,?,?,?,?)').run(tenant, id, manifestJson, finalDir, new Date().toISOString());
          db.prepare(`INSERT INTO audit_log (ts,tenant_id,method,path,request_id,status,outcome,detail_json) VALUES (?,?,?,?,?,200,'ok','{}')`).run(new Date().toISOString(), tenant, request.method, request.url, request.id);
        })();
      } catch (error) {
        const row = db.prepare('SELECT manifest_json FROM datasets WHERE tenant_id = ? AND id = ?').get(tenant, id) as {manifest_json:string} | undefined;
        if (!row && publishedByThisRequest) await rm(finalDir, { recursive: true, force: true });
        if (row?.manifest_json === manifestJson) { markAuditNoop(request); metrics.increment('dataset_exports_total', { outcome: 'noop' }); return reply.code(200).send({ dataset_id: id }); }
        throw error;
      }
      request.auditAttempted = true;
      metrics.increment('dataset_exports_total', { outcome: 'ok' });
      return reply.code(200).send({ dataset_id: id });
    } finally { release(); }
  });

  app.get<{ Params: { id: string } }>('/v1/datasets/:id', async (request) => {
    if (request.tenant === null) throw new ValidationError('invalid_tenant');
    const row = db.prepare('SELECT manifest_json FROM datasets WHERE tenant_id = ? AND id = ?').get(request.tenant, request.params.id) as {manifest_json:string} | undefined;
    if (!row) throw new NotFoundError('not_found');
    return JSON.parse(row.manifest_json) as unknown;
  });
}

