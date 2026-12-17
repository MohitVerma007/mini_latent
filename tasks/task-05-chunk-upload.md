# Task 05 — Chunk upload: durable ack, idempotency, ordering, resume

## Goal
Core ingestion path (Cases 1 & 2). Sabse important task — paranoid raho.

## Endpoints
- `HEAD /v1/sessions/:id/chunks?stream=` → `X-Committed-Offset` (= next expected idx), `X-Committed-Bytes`.
- `PUT /v1/sessions/:id/chunks/:stream/:idx` — header `X-Chunk-SHA256`, raw streamed body.

## Decision table (exact)
| Condition | Result |
|---|---|
| session missing / other tenant | 404 |
| session FINALIZED | 409 `{error:"finalized"}` |
| idx < committed, same sha | **200 no-op** (no blob write, no row) |
| idx < committed, diff sha | **409** `{error:"hash_conflict"}` (never overwrite) |
| idx > committed | **409** `{error:"gap", expected_offset}` |
| idx == committed | stream → BlobStore → compare computed vs header sha (mismatch → 400 + delete blob) → SQLite txn insert → commit → **201** |
| body > `MAX_CHUNK_BYTES` | 413 |

## Requirements
- Ack-after-durable: 2xx sirf blob fsync+rename **aur** DB commit ke baad. Fault points sahi jagah call karo.
- Concurrency: same `(session,stream,idx)` parallel PUTs → exactly 1 row; loser → 200 (same sha) ya 409 (diff sha). PK + txn, aur **txn ke andar re-check**.
- `t_min/t_max/records` abhi null (Task 09).

## Tests first
- Resume: 3/5 upload, chunk 4 mid-body disconnect, HEAD offset sahi, baaki upload → complete.
- Duplicate → 200, row count same, blob mtime same.
- Tampered same-idx → 409, original intact.
- Gap → 409 + `expected_offset`.
- Header ≠ body hash → 400, na row na blob.
- 10 parallel identical PUTs → 1 row.
- Oversize → 413; finalized → 409; cross-tenant → 404.

## Acceptance
- [x] Sab tests green; invariants (ack-after-durable, no silent overwrite, idempotent) `INVARIANTS.md` mein.

## Plan
- Add tests first for offset resume, interrupted bodies, idempotent retries, conflicts/gaps, hash mismatch cleanup, concurrency, oversized chunks, finalization, and tenant isolation.
- Add typed 413 handling and a raw octet-stream parser that keeps request bodies streaming.
- Implement tenant-scoped HEAD and PUT routes with preflight checks and transactional re-checks.
- Write each attempt to a unique final blob path; commit chunk metadata and its audit row together, removing losing attempts.
- Place `beforeDbCommit` and `afterDbCommit` fault points around the SQLite commit boundary.
- Run typecheck, lint, tests, and build; document the durability and concurrency behavior.

## Status: DONE
- Added streamed `application/octet-stream` chunk ingestion and HEAD resume offsets/bytes.
- Added hash validation, idempotent retries, gap/conflict handling, and finalization/tenant checks.
- Chunk metadata and successful audit entries commit together; unique per-attempt blob paths prevent concurrent uploads from overwriting one another.
- Verification passed: typecheck, lint, tests (39 passed), and build.
