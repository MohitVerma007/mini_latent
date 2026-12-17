# Task 13 — Observability: /metrics

## Goal
Honest, testable metrics (Case 7b).

## Requirements
- Dependency-free registry (counter, gauge, histogram) + `GET /metrics` Prometheus text (tenant header nahi chahiye).
- Metrics:
  - `ingest_chunks_total{outcome="ok|noop|conflict|gap|invalid"}`
  - `ingest_retries_total` (har no-op/duplicate)
  - `ingest_rejected_total{reason}`
  - `ingest_backpressure_429_total`
  - `ingest_inflight`, `sessions_open` (gauges)
  - `slice_query_duration_seconds` histogram (ms-scale buckets), `slice_chunks_touched`
  - `dataset_exports_total`, `verify_failures_total`
- p50/p99 helper (histogram interpolation) via `/metrics.json` ya test util.
- Tenant label **nahi** (cardinality) — `DECISIONS.md` mein likho.
- Tasks 05, 06, 08, 10, 11, 12 ke har path ko wire karo: har outcome **exactly ek** counter bump kare.

## Tests first
- Har outcome drive karke counter assert.
- 429 counter == observed 429 responses.
- 1000 slice queries ke baad p99 ≥ p50, plausible.
- Output valid Prometheus exposition (parse test).

## Acceptance
- [x] Sab tests green.

## Plan
1. Add a per-app dependency-free counter, gauge, and histogram registry with deterministic Prometheus formatting and quantile interpolation.
2. Write integration tests first for chunk outcomes, retries, rejections, 429s, scrape validity, and slice percentiles.
3. Instrument chunk, limiter, finalize, slice, dataset export, and verify outcomes exactly once.
4. Expose `/metrics` without tenant middleware and `/metrics.json` with histogram summaries.
5. Verify open-session and in-flight gauges from live state at scrape time.
6. Run typecheck, lint, and all tests; finish the task notes and commit only Task 13 files.

## Status: DONE

- Added per-app dependency-free metrics and tenantless Prometheus/JSON endpoints.
- Instrumented chunk outcomes, retries, rejection reasons, backpressure, slices, datasets, and verification.
- Verified exposition and exact counters, including 429s and percentiles after 1,000 slice requests.
