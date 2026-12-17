# Task 02 — Storage layer: SQLite + BlobStore + FaultPoints

## Goal
Crash-safe durable foundation.

## Requirements
- `src/db`: better-sqlite3 with `journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`.
- Migration runner: `schema_migrations` table, numbered `.sql` in `src/db/migrations`, safe to run twice.
- Migration 001 tables, **sab mein `tenant_id`**:
  - `sessions(tenant_id, id, state, expected_json, manifest_sha256, created_at, PK(tenant_id,id))`
  - `chunks(tenant_id, session_id, stream, idx, sha256, bytes, byte_start, t_min, t_max, records, path, PK(tenant_id,session_id,stream,idx))`
  - `audit_log(...)`, `datasets(...)` (columns later migrations se badh sakte hain)
- `BlobStore.put(stream, finalPath)`: write `DATA_DIR/tmp/<uuid>` → sha256 **while streaming** (no full buffering) → enforce `MAX_CHUNK_BYTES` → `fsync(file)` → atomic `rename` → `fsync(parent dir)`. Returns `{path, sha256, bytes}`.
- `BlobStore.readRange(path, start, len)`.
- `FaultPoints`: no-op default; env `FAULT_POINT=<name>` → us point pe `process.kill(process.pid,'SIGKILL')`. Hooks: `afterTmpWrite`, `afterRename`, `beforeDbCommit`, `afterDbCommit`. Test mein throw-mode bhi.

## Tests first
- PRAGMA values asserted.
- Migration twice → no error, no change.
- `put()`: exact content, tmp dir empty after, sha256 + bytes correct.
- Fault at `afterTmpWrite` → final path pe file **nahi**.
- Oversize body → rejected, tmp leftovers nahi.

## Invariant to record
"Blob visible at final path ⇒ fully written + fsynced."

## Acceptance
- [x] Sab tests green.
- [x] `INVARIANTS.md` updated.

## Plan
- Add storage tests first for SQLite durability pragmas, idempotent migrations, streaming blob writes, injected failures, and size rejection cleanup.
- Add migration 001 with tenant-scoped session, chunk, audit, and dataset tables.
- Implement a configured SQLite opener and numbered migration runner.
- Implement streaming BlobStore write/hash/size enforcement, range reads, and durable file publication.
- Add reusable no-op, environment SIGKILL, and test throw-mode fault points.
- Record durability ordering and platform-specific filesystem assumptions, then run required checks.

## Status: DONE
- Added durable SQLite setup, transactional numbered migration runner, and initial tenant-scoped schema.
- Added streaming blob hashing/size enforcement, fsync + atomic rename, range reads, and fault point implementations.
- Verification passed: typecheck, lint, tests (14 passed), and build.
