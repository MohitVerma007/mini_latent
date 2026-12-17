# Task 07 — Crash recovery & startup reconciliation

## Plan
- Add migration 003 for a persistent session corruption flag and expose it in session reads.
- Add restart reconciliation for temp files, unreferenced blobs, and missing or wrong-sized committed blobs.
- Run reconciliation after migrations and before the production server listens.
- Exercise each configured crash point in a child process, then restart against the same SQLite database and blob directory.
- Record the exact acknowledgment ordering proof and run the full required checks.

## Goal
`kill -9` / power loss ke baad consistent state (Case 1).

## Requirements
Startup reconcile (listen se pehle):
1. `DATA_DIR/tmp/*` delete.
2. Final blob, DB row nahi (crash rename↔commit) → delete + log (client ko ack nahi mila, retry karega).
3. DB row hai par blob missing/size mismatch → **kabhi nahi hona chahiye**: error log + session `corrupt` flag (migration) + `GET session` mein dikhe.

Crash harness: server child process, env `FAULT_POINT=<name>` se self-SIGKILL, phir same `DATA_DIR` pe restart + assert.

## Tests first (har fault point pe ek)
- `afterTmpWrite`, `afterRename`, `beforeDbCommit` → restart ke baad chunk absent, HEAD offset purana, orphan files nahi, retry → 201.
- `afterDbCommit` (response se pehle) → chunk present, retry same → **200 no-op**.
- Har acked chunk ka sha256 disk se recompute == DB.
- DB row ke saath blob manually delete → corrupt flag set.

## Invariant to record
`INVARIANTS.md` mein ack-after-durable ka short proof sketch (exact operation order ke saath).

## Acceptance
- [x] Sab tests green.

## Status: DONE

- Added pre-listen reconciliation for temporary files, orphan blobs, and invalid committed blob references.
- Added the session corruption migration and GET field, with child-process SIGKILL coverage for all four upload fault points.
- Verified the full typecheck, lint, and test command; see task report.
