# MiniLatent Console

React + TypeScript + Vite + Tailwind UI wired to the MiniLatent HTTP API.

## Prerequisites

- Node.js >= 20
- A running MiniLatent server (from the repository root):
  ```bash
  npm run dev
  ```
  Note: the root `.env` sets `PORT=4317` (and `MAX_CHUNK_BYTES=4194304`). If running with `.env`, either set `VITE_SERVER_URL=http://localhost:4317` before starting Vite or edit the **Server** URL field in the console header.

## Setup & Run

```bash
cd dashboard
npm install
npm run dev
```

Vite starts on `http://localhost:5173` and proxies `/api/*` (stripping `/api`) to `VITE_SERVER_URL` (default `http://localhost:3000`) or the header's **Server** URL via the `x-minilatent-target` request header.

## Scripts

- `npm run dev` — start Vite dev server (`http://localhost:5173`)
- `npm run typecheck` — TypeScript check (`tsc -p tsconfig.json --noEmit`)
- `npm test` — run Vitest unit tests for client helpers (`src/lib/*.test.ts`)
- `npm run build` — typecheck and production Vite build (`dist/`)
- `npm run test:live` — run integration tests (`scripts/live.test.ts`) against a live server (`MINILATENT_URL`, default `http://127.0.0.1:4398`)

## Screens

1. **Overview**: `/healthz` status, active tenant, local registry counts, live `/metrics.json` mini-charts, one-click Demo session, and Failure Lab link.
2. **Sessions**: Create sessions (`POST /v1/sessions`), manage the per-tenant `localStorage` registry (add by ID, export/import JSON, clear), and view live `GET /v1/sessions/:id` progress bars, corrupt banner, and auto-refresh.
3. **Ingest**: Chunk composer, `HEAD` resume-point check, single chunk upload, resumable batch uploader with `AbortController` interrupt + `HEAD` resume + `429 Retry-After` countdown/retry, and one-click Demo session (`4/4/2` chunks + manifest + finalize).
4. **Finalize**: Computes canonical chunk manifest SHA-256, renders chunk table, visualizes `409 incomplete` `missing` grids per stream, and tests wrong-hash / identical-retry / different-hash-retry flows.
5. **Slice Explorer**: Streams `GET /v1/sessions/:id/slice` NDJSON into a swim-lane timeline and virtualized table (UTF-8 / hex / base64), flags out-of-order timestamps, highlights sparse-index chunk skipping (`X-Chunks-Touched`), shows half-open `[t0, t1)` boundary toggles, and surfaces mid-stream interruptions.
6. **Datasets**: Exports datasets (`POST /v1/datasets`), runs determinism checks (repeat export, shuffled `session_ids`, `t0 + 1`, `/metrics.json` `ok` vs `noop` diff), inspects provenance manifests, and runs `GET /v1/datasets/:id/verify` (treating `ok: false` as tamper detected rather than an HTTP error).
7. **Failure Lab**: 22 one-click negative/isolation scenarios on fresh scratch sessions plus a configurable parallel `429` backpressure burst runner and JSON report export.
8. **Metrics**: Polls `/metrics.json` with pause/interval controls, baseline-and-delta mode, rising-error highlights, in-memory time-series charts, and a raw `/metrics` Prometheus text tab.
9. **Runbook**: Copyable shell procedures for `kill -9` crash recovery, `data.ndjson` 1-byte tamper verification, and local `audit_log` SQLite inspection.
10. **Request Log Drawer**: Global drawer capturing every HTTP call with status filter, endpoint filter, headers/body inspection, replay, and copy-as-cURL.
