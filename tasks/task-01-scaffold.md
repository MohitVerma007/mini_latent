# Task 01 — Project scaffold & tooling

## Goal
Runnable TypeScript Fastify server with test/lint pipeline, validated config, typed errors, structured logging.

## Requirements
- Node 20+, TS `strict` ESM; deps: fastify, zod, better-sqlite3, pino; dev: vitest, eslint, prettier, tsx.
- Repo layout from `AGENT.md` (empty module folders with `index.ts` ok).
- `src/config.ts`: env + zod validation, fail fast. `PORT`, `DATA_DIR`, `MAX_CHUNK_BYTES`=8MiB, `MAX_INFLIGHT`=16, `RETRY_AFTER_SECONDS`=1, `INDEX_EVERY`=64.
- `src/server.ts`: `buildApp(config)` (no port bind) + `main()`.
- `GET /healthz` → 200.
- Typed errors: `ValidationError`(400), `ConflictError`(409), `OverloadError`(429), `NotFoundError`(404), `MalformedPayloadError`(422). **One** central error handler. Unknown → 500 JSON without stack (stack in logs only).
- npm scripts: `dev, build, typecheck, lint, test, demo` (demo placeholder).
- Create `docs/INVARIANTS.md`, `docs/DECISIONS.md` with headings.

## Tests first
- `/healthz` via `inject`.
- Har typed error → correct status/body (test-only route).
- Unknown error → 500, no stack in body.
- Bad config (e.g. `PORT=abc`) → fails fast.

## Acceptance
- [x] typecheck + lint + test green.
- [x] `buildApp()` port bind kiye bina testable.

## Plan
- Add package scripts, strict ESM TypeScript configuration, and lint/format configuration.
- Add config parsing with validated defaults and typed errors with a central Fastify error handler.
- Add `buildApp()` and `/healthz`; keep `main()` as the only listener entry point.
- Add tests first for health, typed/unknown errors, and invalid environment config.
- Create the documented source layout and initial invariant/decision documents.
- Run typecheck, lint, tests, and build; record any environment limitation.

## Status: DONE
- Added strict ESM Fastify scaffold, validated configuration, and typed central error handling.
- Added eight tests covering health, all typed errors, unknown errors, and invalid config.
- Verification passed: typecheck, lint, tests, and build.
