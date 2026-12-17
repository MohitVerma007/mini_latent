# Task 12 — Verification & tamper detection

## Goal
1 byte change bhi pakda jaye (Case 6).

## Requirements
- `GET /v1/datasets/:id/verify` + CLI `npm run verify -- <tenant> <id>`; dono ek shared core function use karein. CLI failure pe non-zero exit.
- Checks (sab chalte hain, sab report hote hain):
  1. `sha256(canonicalJson(manifest.json)) == dataset_id`
  2. Har source chunk blob disk se re-hash == manifest sha
  3. Session manifest DB chunk rows se recompute == `session_manifest_sha256`
  4. `sha256(data.ndjson) == output.content_sha256`
- Response `{ok, checks:[{name, ok, detail}]}`. Files streaming read.

## Tests first (parametrized, har case mein **exactly 1 byte flip**)
- `data.ndjson`, ek source chunk blob, `manifest.json`, DB ka stored session manifest → `ok:false` aur sahi check ka naam.
- Clean → `ok:true`. Unknown dataset → 404.

## Acceptance
- [x] Sab tests green.

## Plan
1. Add a shared verifier core that parses the on-disk manifest and independently reports all four integrity checks.
2. Hash data and source blobs with streams; recompute each session manifest from tenant-scoped chunk rows.
3. Add the tenant-scoped verify route and CLI command using the same core function.
4. Add parameterized integration tests that flip exactly one byte in each required source.
5. Cover a clean dataset and an unknown dataset id, including consistent check names in reports.
6. Run typecheck, lint, and the full suite; complete review notes and commit the task.

## Status: DONE

- Added shared streaming verification for dataset manifests, source chunks, session manifests, and exported data.
- Added tenant-scoped HTTP verification and the `npm run verify` CLI.
- Verified exact one-byte tampering cases, clean datasets, missing datasets, and CLI exit status.
