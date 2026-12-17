# Task 11 — Immutable dataset export with provenance

## Goal
Deterministic `dataset_id` + provenance manifest (Case 6).

## Requirements
- `POST /v1/datasets` `{session_ids[], t0, t1, streams[]}`; sab sessions FINALIZED + same tenant (warna 409/404).
- Normalise: `session_ids`, `streams` sorted + deduped.
- Manifest (canonical JSON):
  ```
  {schema_version:1,
   query:{t0,t1,streams},
   sources:[{session_id, session_manifest_sha256,
             chunks:[{stream,idx,sha256,bytes}]}],   // sirf touched chunks
   output:{records_count, content_sha256}}
  ```
- `content_sha256` = sha256 of merged slice bytes, **Task 10 ka merge reuse**. Multi-session ordering deterministic: define + document (e.g. sorted session_id, phir merge key).
- `dataset_id = sha256(canonicalJson(manifest))`. Koi timestamp/random/map-order nahi. `created_at` sirf DB row mein.
- `datasets/<id>/data.ndjson` + `manifest.json` atomic write, phir `chmod 0444`. Already exists → 200 same id, **kuch rewrite nahi**.
- `GET /v1/datasets/:id` → manifest.

## Tests first
- Same query 2x → same id; server restart ke baad bhi.
- Shuffled `session_ids` → same id; alag `t0` → alag id.
- Non-finalized → 409; cross-tenant → 404.
- Second export pe file mtime unchanged.
- 2 concurrent identical exports → 1 dataset.
- Audit row recorded.

## Acceptance
- [x] Sab tests green.

## Plan
1. Add deterministic export, immutability, tenant, audit, and restart invariants.
2. Add integration tests covering normalization, status checks, retry, concurrency, and persisted files.
3. Reuse the slice record merge and NDJSON serialization for every selected session.
4. Stream records into a temporary dataset directory while hashing exact output bytes and counting records.
5. Canonicalize the manifest and derive the dataset id from its SHA-256.
6. Publish both files with one atomic directory rename and make them read-only.
7. Store dataset metadata and its audit row in one transaction; return existing exports as no-ops.
8. Run typecheck, lint, and the complete test suite; review and commit Task 11 changes.

## Status: DONE

- Added deterministic tenant-scoped dataset exports and manifest retrieval.
- Published synced, read-only data and manifest files atomically; retries reuse the export.
- Verified with integration coverage and the full required command.
