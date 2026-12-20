# minilatent

A single-node HTTP service for reliable robotics sensor ingestion, time-aligned slicing, and verifiable dataset exports.

## What it does

`minilatent` stores binary sensor streams (`cam`, `imu`, and `log`) uploaded in ordered chunks over HTTP. It protects against crashes, duplicate retries, and overload by flushing chunks to disk with `fsync` (forcing OS buffers to physical storage) before committing metadata to SQLite. It builds a sparse time index so queries for a short time window read only matching chunks instead of scanning an entire recording. Finalized sessions can be exported as deterministic, tamper-evident datasets with a provenance manifest and an integrity verifier.

## Tech stack

- Node.js (>= 20) and TypeScript (`strict: true`, ESM)
- Fastify (HTTP server) and Zod (request/config validation)
- SQLite via `better-sqlite3` (WAL mode, `synchronous = FULL`, raw SQL migrations)
- Pino (structured logging)
- Vitest (unit, integration, and crash-recovery tests)
- ESLint and Prettier (linting and formatting)

## Project structure

```text
.
├── src/                # Backend application code
│   ├── blob/           # Atomic temp-write, fsync, and rename file storage
│   ├── dataset/        # Dataset export, provenance manifest, and integrity verify
│   ├── db/             # SQLite connection, SQL migrations, startup reconciliation, fault hooks
│   ├── index/          # Binary chunk parser, uint64 timestamp encoding, sparse time index
│   ├── ingest/         # Session lifecycle, chunk upload, backpressure limiter, finalization
│   ├── metrics/        # In-process Prometheus counters, gauges, and histograms
│   ├── slice/          # Time-window [t0, t1) query and k-way min-heap stream merge
│   ├── tenant/         # X-Tenant validation and append-only audit_log hooks
│   └── util/           # Canonical JSON serializer (sorted keys, no whitespace)
├── scripts/            # Demo runner, chaos injector, edge client, generator, benchmark
├── test/               # Vitest unit, integration, and crash/chaos test suites
├── docs/               # Architecture decisions and system invariants
└── dashboard/          # Frontend web console; see ./dashboard/README.md
```

## Architecture

```mermaid
flowchart LR
  Dashboard["Dashboard (React UI)"] --> Api["Fastify API Server (src/server.ts)"]
  Cli["Scripts / Edge Client"] --> Api
  Api --> Tenant["Tenant & Audit Middleware"]
  Tenant --> Ingest["Ingest & Finalize (src/ingest)"]
  Tenant --> Slice["Slice & Dataset (src/slice, src/dataset)"]
  Ingest --> Sqlite["SQLite DB (metadata, index, audit)"]
  Ingest --> Disk["Local Disk (blobs, datasets)"]
  Slice --> Sqlite
  Slice --> Disk
```

Requests from the dashboard or CLI scripts enter through the Fastify HTTP server, where tenant and audit middleware validates `X-Tenant` and logs mutations. Ingest routes write chunk blobs atomically to disk and record chunk bounds and sparse index offsets in SQLite. Slice and dataset routes read those indexed metadata rows from SQLite and stream matching binary records from disk.

## How it works

1. **Create a session**: A client calls `POST /v1/sessions` with the expected chunk counts per stream (`cam`, `imu`, `log`). The server creates an `OPEN` session scoped to `X-Tenant`.
2. **Upload chunks**: The client sends sequential binary chunks (`PUT /v1/sessions/:id/chunks/:stream/:idx`) with an `X-Chunk-SHA256` header. Each record is `[8-byte big-endian uint64 timestamp][4-byte big-endian length][payload]`. The server streams the body to a temp file, verifies the hash and monotonic timestamps, fsyncs and renames the file, and commits the chunk row, sparse index entries, and audit row in one SQLite transaction.
3. **Resume or throttle**: If interrupted, `HEAD /v1/sessions/:id/chunks?stream=...` returns `X-Committed-Offset` so the client resumes cleanly. If concurrent `PUT` uploads exceed `MAX_INFLIGHT`, the server rejects extra uploads immediately with HTTP `429` and a `Retry-After` header.
4. **Finalize**: `POST /v1/sessions/:id/finalize` checks that all expected chunks exist and verifies a canonical JSON SHA-256 manifest hash before locking the session as `FINALIZED`.
5. **Slice and export**: `GET /v1/sessions/:id/slice` uses the sparse time index to merge records in `[t0, t1)` across streams as NDJSON (newline-delimited JSON). `POST /v1/datasets` writes an immutable, read-only export whose `dataset_id` is the SHA-256 hash of its provenance manifest, and `GET /v1/datasets/:id/verify` re-hashes every manifest, source chunk, and output file to detect 1-byte tampering.

## Dashboard (Frontend)

The repository includes a browser UI called **MiniLatent Console** inside `dashboard/`. It lets you create sessions, upload and resume chunks, finalize manifests, inspect multi-sensor slices on a timeline, export and verify datasets, trigger negative/backpressure tests in a Failure Lab, and watch live server metrics.

To learn how the dashboard works, see [dashboard/README.md](./dashboard/README.md).

## Getting started

### Prerequisites

- Node.js 20 or newer (`engines.node: ">=20"`)
- npm

### Install

```bash
npm install
```

### Environment setup

Configuration is loaded from `.env` (if present in the root directory) or process environment variables. Defaults are defined in `src/config.ts`. An example `.env`:

```env
PORT=4317
DATA_DIR=./data/mini-latent-dev
MAX_CHUNK_BYTES=4194304
MAX_INFLIGHT=8
RETRY_AFTER_SECONDS=2
INDEX_EVERY=32
```

### Run

Start the development server with auto-reload:

```bash
npm run dev
```

Or build and run the compiled server:

```bash
npm run build
node dist/src/server.js
```

Run the end-to-end demo (starts temporary servers, runs chaos/crash checks, and benchmarks):

```bash
npm run demo
```

## Available scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Run `src/server.ts` in watch mode with `tsx` |
| `npm run build` | Compile TypeScript to `dist/` and copy SQL migrations |
| `npm run typecheck` | Run TypeScript type checking without emitting files |
| `npm run lint` | Run ESLint across the repository |
| `npm test` | Run Vitest suites under `test/` |
| `npm run demo` | Run the full 10-step demo and chaos suite (`scripts/demo.ts`) |
| `npm run bench -- <base-url> <tenant> <session-id> <bytes> <seconds> [iterations]` | Benchmark slice p50/p99 latency against a running server |
| `npm run verify -- <tenant> <dataset-id>` | Verify a dataset directly from SQLite and disk via CLI |

## Configuration

| Variable | Purpose | Example |
|---|---|---|
| `PORT` | HTTP port the Fastify server listens on (default `3000`) | `4317` |
| `DATA_DIR` | Directory for SQLite database, temp files, chunk blobs, and datasets (default `./data`) | `./data/mini-latent-dev` |
| `MAX_CHUNK_BYTES` | Maximum allowed chunk and record payload size in bytes (default `8388608`, 8 MiB) | `4194304` |
| `MAX_INFLIGHT` | Maximum concurrent chunk `PUT` uploads before returning `429` (default `16`) | `8` |
| `RETRY_AFTER_SECONDS` | Value sent in the `Retry-After` header on `429` overload responses (default `1`) | `2` |
| `INDEX_EVERY` | Record interval for writing sparse entries to `chunk_index` (default `64`) | `32` |
| `FAULT_POINT` | Optional crash-injection hook for tests (`afterTmpWrite`, `afterRename`, `beforeDbCommit`, `afterDbCommit`, `beforeFinalizeCommit`) | `beforeDbCommit` |

## How the root project and dashboard connect

- The backend exposes HTTP routes for health (`/healthz`), metrics (`/metrics`, `/metrics.json`), and tenant-scoped `/v1/*` endpoints.
- There is no user login or token auth; tenant isolation uses the `X-Tenant` header (`^[a-z0-9_-]{1,64}$`).
- In development, the Vite server in [dashboard/](./dashboard/README.md) proxies requests from `/api/*` (stripping `/api`) to the backend URL configured by `VITE_SERVER_URL` or the dashboard header's Server URL input.
- Because the backend has no endpoints to list sessions, list datasets, or read `audit_log`, the dashboard keeps a per-tenant registry of sessions and datasets in browser `localStorage`.

## Known limitations / next steps

- **Single-node local storage**: Blobs and SQLite live on local disk with no replication, object storage, compression, or retention/deletion jobs.
- **Header-only tenancy**: `X-Tenant` provides logical data isolation in SQLite queries and paths, not real authentication or authorization.
- **No list or audit HTTP APIs**: Callers must retain their own `session_id` and `dataset_id` values; `audit_log` can only be inspected directly in SQLite.
- **Invalid JSON returns HTTP 500**: Sending malformed JSON with `Content-Type: application/json` causes Fastify's JSON parser error to bypass `HttpError` handling in `src/server.ts` and return `500 internal_error` instead of `400`.
- **No CORS headers on the backend**: `src/server.ts` does not register CORS middleware, so cross-origin browser access requires a same-origin proxy such as Vite's `/api/*` middleware (an untracked standalone `index.html` also exists in the root directory, and calling the API directly from another port would be blocked by browser CORS).
- **Port mismatch with local `.env`**: `src/config.ts` defaults to `PORT=3000`, while the local `.env` sets `PORT=4317`. Make sure the dashboard points to whichever port the server uses.

## Learn more

- Dashboard setup and structure: [./dashboard/README.md](./dashboard/README.md)
- Backend behavior notes from live testing: [./dashboard/NOTES.md](./dashboard/NOTES.md)
- Design decisions: [./docs/DECISIONS.md](./docs/DECISIONS.md)
- System invariants: [./docs/INVARIANTS.md](./docs/INVARIANTS.md)
