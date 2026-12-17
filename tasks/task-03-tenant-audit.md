# Task 03 — Tenant middleware + append-only audit log

## Goal
Har request tenant-scoped, har mutation audited, audit tamper-proof.

## Requirements
- `onRequest` hook: `X-Tenant` required, regex `^[a-z0-9_-]{1,64}$`, else 400. Exempt: `/healthz`, `/metrics`. Typed `request.tenant`.
- Migration: `BEFORE UPDATE` / `BEFORE DELETE` triggers on `audit_log` → `RAISE(ABORT,'audit_log is append-only')`.
- `onResponse` hook: POST/PUT/PATCH/DELETE → row `{ts, tenant_id, method, path, request_id, status, outcome, detail_json}`. GETs audited nahi (document).
- Decide + document in `DECISIONS.md`:
  1. Idempotent no-op retry kaise record ho (recommended `outcome='noop'`).
  2. Audit insert fail ho to? (recommended: loud log + mutation fail; tradeoff likho.)

## Tests first
- Missing/invalid header → 400.
- Mutation → exactly 1 audit row, sahi tenant/status.
- GET → 0 rows.
- Raw `UPDATE`/`DELETE` on `audit_log` → throws.
- Exempt routes bina header ke chalte hain.

## Acceptance
- [x] Sab tests green; decisions documented.

## Plan
- Add tests first for tenant validation, exempt paths, mutation audit rows, GET omission, and immutable audit rows.
- Add the append-only triggers in migration 002 and document tenant/audit guarantees.
- Add typed request tenant and audit outcome properties with validated `X-Tenant` handling.
- Persist mutation audit rows before sending the response so audit failure can turn the response into an error.
- Wire persistent SQLite to `main()` and use an in-memory migrated database for isolated `buildApp()` tests.
- Run typecheck, lint, tests, and build; document the lifecycle choice and its tradeoffs.

## Status: DONE
- Added validated tenant middleware and typed `request.tenant`, with health/metrics exemptions.
- Added transactional migration 002 triggers that prevent audit row updates and deletes.
- Added audit writes for POST/PUT/PATCH/DELETE, `noop` support, and loud failure handling before response transmission.
- Verification passed: typecheck, lint, tests (23 passed), and build.
