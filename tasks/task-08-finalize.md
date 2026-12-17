# Task 08 — Atomic finalization

## Plan
- Implement a pure canonical JSON serializer and cover sorting plus invalid values first.
- Add finalize route tests for completeness, manifest validation, tenant isolation, retries, and conflicting retries.
- Verify completeness, manifest hash, state transition, and success audit in one SQLite transaction.
- Add a child-process fault point inside the transaction and verify restart sees the pre-commit state.
- Update invariants and decisions, run the required checks, self-review, and commit only Task 08 changes.

## Goal
Session sirf complete + verified hone par `FINALIZED` (Case 4).

## Requirements
- `POST /v1/sessions/:id/finalize`, body `{manifest_sha256}`.
- `src/util/canonicalJson.ts`: recursively sorted keys, no whitespace, reject `undefined/NaN/Infinity`. (Task 11 reuse karega.)
- Server manifest = `sha256(canonicalJson([{stream,idx,sha256,bytes}]))` sorted `(stream, idx)`.
- **Ek SQLite txn**: state==OPEN → har stream committed == expected → manifest match → `FINALIZED` + `manifest_sha256` store.
- Missing → 409 `{error:"incomplete", missing:{stream:[idx..]}}`. Wrong manifest → 409 `{error:"manifest_mismatch"}`, state OPEN rahe.
- Already FINALIZED + same manifest → 200 no-op; diff manifest → 409.
- Finalized pe PUT chunk → 409 (Task 05 still pass).

## Tests first
- Sab cases upar ke; `canonicalJson` key-order independence + edge values.
- Crash test: finalize txn ke andar fault point → restart ke baad state OPEN ya FINALIZED, kabhi half nahi.
- Double finalize idempotent.

## Acceptance
- [x] Sab tests green.

## Status: DONE

- Added canonical JSON and transactional session finalization with a deterministic chunk manifest.
- Covered completion, missing chunks, mismatch, tenant isolation, retries, and a process crash before commit.
- Full typecheck, lint, and test command passed; see task report.
