import { Readable } from 'node:stream';
import { performance } from 'node:perf_hooks';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import type { SqliteDatabase } from '../db/index.js';
import { BlobStore } from '../blob/index.js';
import {
  MalformedPayloadError,
  HttpError,
  NotFoundError,
  ValidationError,
} from '../errors.js';
import {
  findChunks,
  seekOffset,
  type IndexedChunk,
} from '../index/chunkIndex.js';
import { timestampBound } from '../index/timestampStorage.js';
import { mergeSorted, type TimedStreamItem } from './merge.js';

type StreamName = 'cam' | 'imu' | 'log';
type ExpectedStreams = Partial<Record<StreamName, number>>;

interface SliceRecord extends TimedStreamItem {
  payload_b64: string;
}

function parseTimestamp(value: string | undefined): bigint {
  if (value === undefined || !/^(0|[1-9]\d*)$/.test(value))
    throw new ValidationError('invalid_slice_range');
  try {
    return timestampBound(BigInt(value));
  } catch {
    throw new ValidationError('invalid_slice_range');
  }
}

function parseStreams(
  value: string | undefined,
  expected: ExpectedStreams,
): StreamName[] {
  if (value === undefined || value.length === 0)
    throw new ValidationError('invalid_streams');
  const streams = value.split(',').map((stream) => stream.trim());
  if (
    streams.some((stream) => stream.length === 0) ||
    new Set(streams).size !== streams.length ||
    streams.some(
      (stream) => stream !== 'cam' && stream !== 'imu' && stream !== 'log',
    )
  )
    throw new ValidationError('invalid_streams');
  const selected = streams as StreamName[];
  if (selected.some((stream) => expected[stream] === undefined))
    throw new ValidationError('invalid_streams');
  return selected;
}

async function* readChunkRecords(
  blobStore: BlobStore,
  chunk: IndexedChunk,
  stream: StreamName,
  startOffset: number,
  t0: bigint,
  t1: bigint,
  maxChunkBytes: number,
  nextSequence: () => number,
): AsyncGenerator<SliceRecord> {
  let offset = startOffset;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > chunk.bytes)
    throw new MalformedPayloadError('invalid_sparse_offset');

  while (offset < chunk.bytes) {
    const header = await blobStore.readRange(chunk.path, offset, 12);
    if (header.length !== 12)
      throw new MalformedPayloadError('truncated_chunk_header');
    const ts = header.readBigUInt64BE(0);
    const len = header.readUInt32BE(8);
    const payloadOffset = offset + 12;
    if (len > maxChunkBytes || payloadOffset + len > chunk.bytes)
      throw new MalformedPayloadError('invalid_chunk_record_length');
    offset = payloadOffset + len;
    if (ts >= t1) return;
    if (ts < t0) continue;

    const payload = await blobStore.readRange(chunk.path, payloadOffset, len);
    if (payload.length !== len)
      throw new MalformedPayloadError('truncated_chunk_payload');
    yield {
      ts,
      stream,
      seq: nextSequence(),
      payload_b64: payload.toString('base64'),
    };
  }
}

export async function* readStreamRecords(
  db: SqliteDatabase,
  blobStore: BlobStore,
  stream: StreamName,
  chunks: IndexedChunk[],
  t0: bigint,
  t1: bigint,
  maxChunkBytes: number,
): AsyncGenerator<SliceRecord> {
  let sequence = 0;
  for (const chunk of chunks) {
    const startOffset = seekOffset(db, chunk, t0);
    for await (const record of readChunkRecords(
      blobStore,
      chunk,
      stream,
      startOffset,
      t0,
      t1,
      maxChunkBytes,
      () => sequence++,
    ))
      yield record;
  }
}

export function sliceRecords(
  db: SqliteDatabase,
  blobStore: BlobStore,
  tenant: string,
  sessionId: string,
  expected: ExpectedStreams,
  streams: StreamName[],
  t0: bigint,
  t1: bigint,
  maxChunkBytes: number,
): AsyncGenerator<SliceRecord> {
  const sources = streams.map((stream) => {
    const chunks = findChunks(db, tenant, sessionId, stream, t0, t1).filter(
      (chunk) => chunk.t_min !== null && chunk.t_max !== null && chunk.t_min < t1 && chunk.t_max >= t0,
    );
    return readStreamRecords(db, blobStore, stream, chunks, t0, t1, maxChunkBytes);
  });
  if (streams.some((stream) => expected[stream] === undefined))
    throw new ValidationError('invalid_streams');
  return mergeSorted(sources);
}

export function registerSliceRoutes(
  app: FastifyInstance,
  db: SqliteDatabase,
  config: AppConfig,
): void {
  const metrics = app.metrics;
  app.addHook('onError', async (request, _reply, error) => {
    if (request.routeOptions.url !== '/v1/sessions/:id/slice') return;
    const reason = error instanceof HttpError ? error.message : 'internal_error';
    metrics.increment('ingest_rejected_total', { reason });
  });
  const blobStore = new BlobStore(config.DATA_DIR, config.MAX_CHUNK_BYTES);

  app.get<{
    Params: { id: string };
    Querystring: { t0?: string; t1?: string; streams?: string };
  }>('/v1/sessions/:id/slice', async (request, reply) => {
    if (request.tenant === null) throw new ValidationError('invalid_tenant');
    const tenant = request.tenant;
    const session = db
      .prepare(
        'SELECT state, expected_json FROM sessions WHERE tenant_id = ? AND id = ?',
      )
      .get(tenant, request.params.id) as
      { state: 'OPEN' | 'FINALIZED'; expected_json: string } | undefined;
    if (!session) throw new NotFoundError('not_found');

    const t0 = parseTimestamp(request.query.t0);
    const t1 = parseTimestamp(request.query.t1);
    if (t0 >= t1) throw new ValidationError('invalid_slice_range');
    const expected = JSON.parse(session.expected_json) as ExpectedStreams;
    const streams = parseStreams(request.query.streams, expected);
    const chunksByStream = new Map<StreamName, IndexedChunk[]>();
    let chunksTouched = 0;
    for (const stream of streams) {
      const chunks = findChunks(
        db,
        tenant,
        request.params.id,
        stream,
        t0,
        t1,
      ).filter(
        (chunk) =>
          chunk.t_min !== null &&
          chunk.t_max !== null &&
          chunk.t_min < t1 &&
          chunk.t_max >= t0,
      );
      chunksByStream.set(stream, chunks);
      chunksTouched += chunks.length;
    }

    reply
      .header('X-Chunks-Touched', String(chunksTouched))
      .header('X-Session-State', session.state)
      .type('application/x-ndjson; charset=utf-8');
    const started = performance.now();
    const merged = mergeSorted(
      streams.map((stream) =>
        readStreamRecords(
          db,
          blobStore,
          stream,
          chunksByStream.get(stream) ?? [],
          t0,
          t1,
          config.MAX_CHUNK_BYTES,
        ),
      ),
    );
    const body = Readable.from(
      (async function* () {
        try {
          for await (const record of merged) {
            yield `${JSON.stringify({
              ts: record.ts.toString(),
              stream: record.stream,
              payload_b64: record.payload_b64,
            })}\n`;
          }
        } finally {
          const durationSeconds = (performance.now() - started) / 1000;
          metrics.observe('slice_query_duration_seconds', durationSeconds);
          metrics.observe('slice_chunks_touched', chunksTouched);
          request.log.info(
            {
              slice_duration_ms: Number(
                (performance.now() - started).toFixed(3),
              ),
              chunks_touched: chunksTouched,
            },
            'Slice query completed',
          );
        }
      })(),
      { objectMode: false, highWaterMark: 64 * 1024 },
    );
    // Readable.from follows the HTTP consumer's demand and honors response backpressure.
    return reply.send(body);
  });
}
