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
