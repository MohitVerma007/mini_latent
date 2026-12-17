# Decisions

## Task 01 — Scaffold

- Configuration validation uses Zod and fails fast with an actionable field-level message.
- HTTP error responses use `{ error, message }` for typed errors; unknown failures use `{ error: "internal_error" }`.
- The development `demo` script is a placeholder until Task 14 implements the end-to-end demo.

## Task 02 — Storage

- All initial domain tables include `tenant_id`; `audit_log` uses an autoincrement row id and `datasets` begins with a JSON manifest and blob path for later migration growth.
- Blob publication attempts parent-directory fsync after atomic rename. Windows may reject opening/syncing directories; those known unsupported errors are tolerated because Node has no portable directory-fsync API there. File fsync still precedes rename.
- `BlobStore.put()` removes a temporary file on ordinary errors. A real SIGKILL can leave a temp file, which Task 07 startup reconciliation removes.
