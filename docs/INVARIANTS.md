# Invariants

## Task 01 — Scaffold

- Configuration is validated before the server starts listening.
- Browser CORS requests are accepted only from configured origins; local development defaults include Live Server on port 5500 and Vite on port 5173.
- `buildApp()` constructs a testable Fastify instance and never binds a port.
- Known HTTP errors map through one handler; unknown errors return no stack/details to clients and are logged server-side.

## Task 02 — Storage

- A blob visible at its final path has been fully written and file-synced before atomic rename; the containing directory is synced where the platform supports directory handles.
- Blob data is hashed and size-limited incrementally, without buffering the entire chunk.
- Migration application is transactional and recorded once in `schema_migrations`; re-running the runner does not change the schema.

## Task 03 — Tenant and audit

- Every non-exempt request must have a valid tenant before route handling; missing or invalid tenant requests fail with 400.
- Mutation audit rows are written before response transmission and carry the validated tenant and final status; GET requests are not audited.
- Audit rows cannot be updated or deleted through SQLite.

## Task 04 — Sessions

- Session creation persists the OPEN session and its audit row in one SQLite transaction.
- Session reads and committed-chunk counts are scoped by both tenant and session id; another tenant receives 404.
- Session state transitions allow only OPEN to FINALIZED.

## Task 05 — Chunk upload

- A chunk returns 201 only after its blob is file-synced and atomically published, then its chunk row and audit row commit in one SQLite transaction.
- Chunk keys are immutable: same-hash retries are no-ops, different hashes conflict, and concurrent attempts use unique blob paths so losers cannot overwrite the winner.
- Each stream accepts only its next contiguous chunk index; gaps report the expected offset.
- Chunk bodies are consumed as streams and size-limited before acknowledgment.

## Task 06 — Backpressure

- Only chunk PUT requests hold in-flight slots; HEAD and GET requests remain available during overload.
- The limiter never exceeds its configured maximum and releases each acquired slot once on completion, failure, timeout, or abort.
- A full limiter returns 429 with `Retry-After` before the request body reaches the chunk handler.

## Task 07 — Crash recovery

- Chunk acknowledgment order is: stream body to a unique temp file while hashing and enforcing the cap; fsync and close the file; atomically rename to the final blob path; sync the containing directory where supported; insert chunk and audit rows in one SQLite transaction with `synchronous=FULL`; commit; then send the 201 response. A crash before commit leaves no acknowledged chunk and reconciliation removes temp/orphan files; a crash after commit leaves both the row and durable blob for retry.
- Before listening, reconciliation removes temp entries and final blobs with no chunk row. A committed row whose blob is missing or has a different size marks its tenant-scoped session corrupt.

## Task 08 — Atomic finalization

- Finalization verifies contiguous expected chunk coverage and the deterministic manifest, stores the manifest and changes OPEN to FINALIZED in one SQLite transaction; its success audit row commits in that transaction too. A transaction crash exposes either the prior OPEN row or the complete FINALIZED row, never a partial transition.
- The finalization manifest uses canonical JSON with recursively sorted object keys and rejects non-JSON numeric/undefined values before hashing.

## Task 09 — Chunk parsing and index

- Uploaded chunk bytes are parsed from the published blob as a stream before the SQLite commit; malformed data or cross-chunk time regression removes that attempt's blob and commits no chunk/index rows.
- Record timestamps are non-decreasing (equal timestamps are allowed), and sparse index entries are committed atomically with their chunk metadata and audit row. Per-record payload length never exceeds `MAX_CHUNK_BYTES`.

## Task 10 — Slice retrieval

- Slice reads use tenant-scoped overlapping chunk selection and sparse seeks, filter timestamps to the half-open range `[t0, t1)`, and merge one current record per stream in deterministic `(timestamp, stream, sequence)` order.
- Slice responses stream NDJSON with Node stream backpressure; payload memory is bounded by the current record per selected stream plus parser/read buffers. Only metadata for overlapping chunks is retained; decoded records for the full time window are never accumulated.

## Task 11 — Dataset export

- Dataset output bytes are the deterministic NDJSON slice bytes, ordered by sorted session id and then the slice merge key; the canonical manifest and its hash determine the dataset id.
- Dataset files are completely written and synced in a temporary directory before an atomic directory rename publishes them; published files are read-only, and retries never rewrite an existing export.
- Dataset metadata and its audit row commit together in SQLite, with all session and chunk reads scoped to the validated tenant.

## Task 12 — Dataset verification

- Verification runs every integrity check and reports independent results: canonical manifest identity, every referenced source blob, each recomputed session chunk manifest, and streamed dataset content hash.
- Verification reads tenant scoped database rows and hashes files incrementally; any failed or unreadable input produces `ok: false` without suppressing the other checks.

## Task 13 — Metrics

- Metrics are process-local, do not include tenant labels, and expose stable Prometheus counters, gauges, and histograms; retries and rejected outcomes are recorded exactly once at their route boundary.
- In-flight and open-session gauges reflect current state, while slice latency and touched-chunk histograms observe completed responses.

## Task 14 — Demo and chaos

- The demo generator is seeded and produces identical chunk bytes and manifests; a client-supplied session id lets equivalent uploads in fresh data directories produce the same provenance id.
- Chaos actions never acknowledge a lost upload as complete: after disconnect, conflict, or server restart the client resumes from the server's HEAD offset and verifies the final manifest before export.
- The demo's ten-item checklist reports only checks it executed; any failed check makes the command exit non-zero.
