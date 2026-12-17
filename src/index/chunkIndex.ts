import type { SqliteDatabase } from '../db/index.js';
import {
  decodeTimestamp,
  encodeTimestamp,
  timestampBound,
} from './timestampStorage.js';

export interface ChunkIdentity {
  tenant_id: string;
  session_id: string;
  stream: string;
  idx: number;
}

export interface IndexedChunk extends ChunkIdentity {
  sha256: string;
  bytes: number;
  byte_start: number;
  t_min: bigint | null;
  t_max: bigint | null;
  records: number;
  path: string;
}

export function findChunks(
  db: SqliteDatabase,
  tenant: string,
  sessionId: string,
  stream: string,
  t0: number | bigint,
  t1: number | bigint,
): IndexedChunk[] {
  const rows = db
    .prepare(
      `SELECT tenant_id, session_id, stream, idx, sha256, bytes, byte_start,
              t_min, t_max, records, path
       FROM chunks INDEXED BY idx_chunks_time
       WHERE tenant_id = ? AND session_id = ? AND stream = ?
         AND t_min <= ? AND t_max >= ?
       ORDER BY idx`,
    )
    .safeIntegers()
    .all(
      tenant,
      sessionId,
      stream,
      encodeTimestamp(timestampBound(t1)),
      encodeTimestamp(timestampBound(t0)),
    ) as Array<{
    tenant_id: string;
    session_id: string;
    stream: string;
    idx: bigint;
    sha256: string;
    bytes: bigint;
    byte_start: bigint;
    t_min: bigint | null;
    t_max: bigint | null;
    records: bigint;
    path: string;
  }>;
  return rows.map((row) => ({
    ...row,
    idx: Number(row.idx),
    bytes: Number(row.bytes),
    byte_start: Number(row.byte_start),
    t_min: row.t_min === null ? null : decodeTimestamp(row.t_min),
    t_max: row.t_max === null ? null : decodeTimestamp(row.t_max),
    records: Number(row.records),
  }));
}

export function seekOffset(
  db: SqliteDatabase,
  chunk: ChunkIdentity,
  t0: number | bigint,
): number {
  const entry = db
    .prepare(
      `SELECT offset_in_chunk FROM chunk_index INDEXED BY idx_chunk_index_seek
       WHERE tenant_id = ? AND session_id = ? AND stream = ? AND idx = ? AND ts <= ?
       ORDER BY ts DESC, record_idx DESC LIMIT 1`,
    )
    .get(
      chunk.tenant_id,
      chunk.session_id,
      chunk.stream,
      chunk.idx,
      encodeTimestamp(timestampBound(t0)),
    ) as { offset_in_chunk: number } | undefined;
  return entry?.offset_in_chunk ?? 0;
}
