# Decisions

## Task 01 — Scaffold

- Configuration validation uses Zod and fails fast with an actionable field-level message.
- HTTP error responses use `{ error, message }` for typed errors; unknown failures use `{ error: "internal_error" }`.
- The development `demo` script is a placeholder until Task 14 implements the end-to-end demo.

## Task 02 — Storage

- All initial domain tables include `tenant_id`; `audit_log` uses an autoincrement row id and `datasets` begins with a JSON manifest and blob path for later migration growth.
- Blob publication attempts parent-directory fsync after atomic rename. Windows may reject opening/syncing directories; those known unsupported errors are tolerated because Node has no portable directory-fsync API there. File fsync still precedes rename.
- `BlobStore.put()` removes a temporary file on ordinary errors. A real SIGKILL can leave a temp file, which Task 07 startup reconciliation removes.

## Task 03 — Tenant and audit

- Idempotent mutation retries use `outcome='noop'`; handlers can mark `request.auditOutcome = 'noop'`. Other outcomes are `ok`, `rejected`, or `error` based on response status.
- Audit insertion failure is logged at error level and fails the response (500); this favors audit completeness and availability over accepting an unaudited success. Because the general hook cannot roll back arbitrary route side effects, a future mutation handler that changes database state must include its audit insert in the same SQLite transaction.
- Fastify's `onResponse` runs after response transmission, too late to fail a request when the audit write fails. Audit insertion therefore runs in `onSend`, before bytes are sent. GETs are intentionally not audited; only POST, PUT, PATCH, and DELETE are.

## Task 05 — Chunk upload

- Each new upload attempt writes to a unique blob path. The SQLite transaction rechecks the offset and key; if another request committed first, the losing attempt is removed. This prevents concurrent uploads from replacing the winner's blob.
- The upload rejects indices at or beyond the session's declared stream count with 409 `unexpected_chunk`.

## Task 07 — Crash recovery

- Startup reconciliation runs after migrations and before the production listener opens. Chunk paths are resolved using the same process working directory as upload, while orphan scanning is restricted to `DATA_DIR/blobs`.
- The `corrupt` session flag is sticky: once a committed chunk is missing or has a size mismatch, later repair does not silently clear the integrity warning.

## Task 08 — Atomic finalization

- The server hashes a canonical compact JSON array of all committed `{stream, idx, sha256, bytes}` rows, ordered by stream then chunk index. Explicit finalize succeeds with HTTP 200; a same-manifest retry also returns 200 and is recorded as an audit `noop`.
- The finalize mutation and its success audit row share one SQLite transaction. A fault point immediately before transaction commit is used to prove restart rollback behavior.

## Task 09 — Chunk parsing and index

- The per-record payload cap is `MAX_CHUNK_BYTES`, so it is configurable through the existing config/env setting and cannot exceed the total chunk cap. Its default is 8 MiB; the development `.env` may set a lower total cap.
- Chunk parsing uses a second streaming pass over the synced blob. Only chunk bounds and one sparse entry per `INDEX_EVERY` records are retained until the DB transaction, keeping memory bounded by the configured chunk cap and sparse interval.
- SQLite stores timestamps as `u64 - 2^63`, an order-preserving signed 64-bit encoding. `findChunks` and `seekOffset` accept and return the original unsigned values; this keeps the full v1 u64 range exact and indexable in SQLite.

## Task 10 — Slice retrieval

- Slice time ranges are half-open (`t0 <= ts < t1`), and OPEN sessions remain readable for debugging. `streams` is required and must name unique streams declared by that session.
- NDJSON serializes `ts` as a decimal string so unsigned nanosecond timestamps remain exact beyond JavaScript's safe integer range. Query duration is recorded as a structured log field until the metrics task adds Prometheus instrumentation.

## Task 11 — Dataset export

- Multi-session exports concatenate sessions in sorted `session_id` order; each session uses the existing slice merge ordering by timestamp, stream, and per-stream sequence. Session IDs and stream names are deduplicated and sorted before manifest construction.
- Dataset data and manifest are written and synced in a temporary directory, made read-only, then published together by atomic directory rename. This prevents readers from observing a partial pair; a retry that finds a matching published dataset does not replace its files.
- Dataset payload generation is streamed record by record. The content hash covers the exact NDJSON bytes, including newline terminators.

## Task 12 — Dataset verification

- Verification returns four stable checks (`dataset_manifest`, `source_chunks`, `session_manifests`, `dataset_data`) and runs them independently so one corrupt input does not hide the remaining findings.
- Source and data blobs are hashed through read streams. The CLI opens the configured `DATA_DIR/mini-latent.sqlite`, the same database path used by the server entrypoint.

## Task 13 — Metrics

- Metrics are process-local and omit tenant labels to avoid high-cardinality tenant data. `/metrics` exposes Prometheus text; `/metrics.json` returns the same counters/gauges plus interpolated p50/p99 histogram estimates for tests and simple clients.
- Repeated chunk and finalize operations increment the shared retry counter; dataset exports use an `outcome` label so successful creation and idempotent reuse remain distinguishable.

## Task 14 — Demo and chaos

- Session creation accepts an optional UUID `session_id`; ordinary callers still receive a random UUID. The demo supplies a seeded stable id because Task 11 provenance includes session ids, so equivalent uploads in fresh databases otherwise cannot produce identical dataset ids.
- The deterministic generator uses 30-second chunks (20 per stream) to keep upload bodies bounded while preserving exact 30 Hz, 200 Hz, and 1 Hz rates over ten minutes. The demo's no-chaos comparison uses a separate data directory and port.
