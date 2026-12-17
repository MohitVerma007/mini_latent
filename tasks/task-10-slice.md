# Task 10 — Multi-sensor slice retrieval

## Plan
- Write pure async k-way merge tests first for deterministic ties, empty sources, unequal rates, and lazy consumption.
- Add slice integration tests for half-open boundaries, empty results, tenant isolation, session stream validation, and a synthetic one-hour workload.
- Implement a tenant-scoped route that selects overlapping chunks, seeks to sparse offsets, reads one record at a time, and streams NDJSON through a backpressure-aware Node stream.
- Preserve unsigned timestamp precision in the JSON response and record query duration in structured logs pending the metrics task.
- Document OPEN-session availability and half-open range semantics, then run the required checks and commit Task 10 changes.

## Goal
`GET /v1/sessions/:id/slice?t0&t1&streams=` — fast, aligned, streamed (Case 5).

## Requirements
- Validate `t0 < t1` (int ns), streams ⊆ session streams.
- Per stream: `findChunks` → `seekOffset` → incremental `readRange` → keep `t0 <= ts < t1` (**half-open**, document).
- **K-way merge** (min-heap) by `(ts, stream name, per-stream seq)`; pure module on async iterators, unit-tested. Task 11 isi ko reuse karega.
- Response: streamed NDJSON `{"ts","stream","payload_b64"}`, `drain` honour karo; poori window RAM mein nahi.
- Headers: `X-Chunks-Touched`, `X-Session-State`. OPEN session pe slice allowed (debug) — document.
- Query duration record (metrics Task 13).

## Tests first
- Merge unit tests (ties, ek stream empty, unequal rates).
- Boundary: ts==t0 included, ts==t1 excluded.
- Empty window → 200 empty body. Output globally non-decreasing.
- Synthetic 1h session (cam 30Hz, imu 200Hz, log 1Hz): 2s window → `X-Chunks-Touched` ≪ total.
- Cross-tenant → 404. Bada window memory bounded.

## Acceptance
- [x] Sab tests green.

## Status: DONE

- Added deterministic streaming k-way merge and the tenant-scoped half-open slice endpoint.
- Covered boundary and empty windows, stream validation, cross-tenant isolation, lazy merge consumption, and a one-hour synthetic workload.
- Full typecheck, lint, and test command passed; see task report.
