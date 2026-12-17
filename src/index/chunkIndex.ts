import type { SqliteDatabase } from '../db/index.js';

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
  t_min: number | bigint | null;
  t_max: number | bigint | null;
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
  return db
    .prepare(
      `SELECT tenant_id, session_id, stream, idx, sha256, bytes, byte_start,
              t_min, t_max, records, path
       FROM chunks INDEXED BY idx_chunks_time
       WHERE tenant_id = ? AND session_id = ? AND stream = ?
         AND t_min <= ? AND t_max >= ?
       ORDER BY idx`,
    )
    .all(tenant, sessionId, stream, t1, t0) as IndexedChunk[];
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
    .get(chunk.tenant_id, chunk.session_id, chunk.stream, chunk.idx, t0) as
    { offset_in_chunk: number } | undefined;
  return entry?.offset_in_chunk ?? 0;
}
