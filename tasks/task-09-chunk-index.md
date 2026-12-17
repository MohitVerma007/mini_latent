# Task 09 — Chunk parsing & sparse time index

## Plan
- Add parser and query tests first for malformed streaming records, overlap lookup, query-plan index use, sparse seeking, and bad uploads.
- Add a numbered migration for sparse per-chunk indexes and a time-range index on chunks.
- Parse each durable uploaded blob as a stream before its database transaction, retaining only chunk bounds and sparse points.
- Store chunk metadata and sparse points with the audit row in the same transaction; reject decreasing timestamps across records and chunks.
- Keep each record payload cap equal to, and therefore bounded by, configured `MAX_CHUNK_BYTES`; document its 8 MiB default.
- Run the required checks, review crash/rollback paths, update task status, and commit only Task 09 changes.

## Goal
Time-aligned retrieval ka foundation (Case 5).

## Requirements
- Format v1: records `[u64be ts_ns][u32be len][payload]`.
- `src/index/parseChunk.ts`: pure **streaming** parser → yields `{ts, offset, len}`. Reject: truncated header, truncated payload, `len` > sane cap, decreasing ts (equal ts allowed) → `MalformedPayloadError` → 422.
- Upload path (Task 05) mein parse **DB commit se pehle**; 422 pe blob remove. Memory bounded.
- chunks row: `t_min, t_max, records, byte_start` (stream ke andar cumulative). Cross-chunk monotonic: chunk n `t_min` ≥ chunk n-1 `t_max`, warna 422 `{error:"non_monotonic"}`.
- Sparse index: har `INDEX_EVERY` records pe `(chunk, ts, offset_in_chunk)` → `chunk_index` table.
- API: `findChunks(tenant,session,stream,t0,t1)`, `seekOffset(chunk,t0)`; SQL index `(tenant_id,session_id,stream,t_min)`.

## Tests first
- Parser: empty, 1 record, truncated header, truncated payload, huge len, equal ts ok, decreasing reject.
- 1000-chunk fixture: `findChunks` sirf overlapping; `EXPLAIN QUERY PLAN` index use karta hai.
- `seekOffset` ke baad ≤ `INDEX_EVERY` records skip.
- Malformed upload → 422, na blob na row.

## Acceptance
- [x] Sab tests green.

## Status: DONE

- Added streaming v1 record parsing and bounded payload validation before chunk DB commits.
- Persisted chunk time bounds and sparse entries atomically, with monotonic checks and indexed range/seek helpers.
- Updated upload fixtures and verified typecheck, lint, and the full test suite; see task report.
