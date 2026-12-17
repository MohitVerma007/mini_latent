# Task 04 — Session lifecycle API

## Goal
`POST /v1/sessions`, `GET /v1/sessions/:id`, state machine.

## Requirements
- Body (zod, strict): `{streams:{cam?,imu?,log?}}`, har value int ≥ 1 = expected chunk count; at least 1 stream; unknown keys reject.
- Session id: ULID/uuid (random ok).
- State machine `OPEN → FINALIZED` only; pure guard function.
- `GET` returns state, expected counts, per-stream committed chunk counts (later: `corrupt` flag, Task 07).
- Har query `WHERE tenant_id=?`; cross-tenant → **404**.

## Tests first
- Valid create → 201 + id, state `OPEN`.
- Invalid: empty streams, 0, negative, unknown stream, extra keys → 400.
- Tenant B → tenant A session → 404.
- Audit row created.
- Guard: `FINALIZED → OPEN` rejected.

## Acceptance
- [x] Sab tests green.

## Plan
- Add tests first for valid creation/read, strict body validation, tenant-scoped 404s, audit creation, and state transitions.
- Add a pure session transition guard and strict Zod schema for the supported stream names and positive chunk counts.
- Implement POST/GET session routes with tenant-filtered SQL and committed chunk counts.
- Insert the session row and its audit row in one SQLite transaction, then mark the generic audit hook as already handled.
- Run typecheck, lint, tests, and build; record acceptance and any remaining risks.

## Status: DONE
- Added strict POST session validation, UUID session IDs, and tenant-scoped session reads.
- Added expected/committed stream counts and the pure OPEN-to-FINALIZED transition guard.
- Session creation and its audit entry commit together in one SQLite transaction.
- Verification passed: typecheck, lint, tests (32 passed), and build.
