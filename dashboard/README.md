Part of [minilatent](../README.md). See the main README for the backend and overall architecture.

# MiniLatent Console

A browser dashboard for ingesting, inspecting, slicing, exporting, and fault-testing telemetry against a running `minilatent` server.

## What it does

The console provides an interactive UI for operators and developers working with a `minilatent` HTTP server. You can create sessions, compose and upload binary sensor chunks, test crash/interrupt resume via `HEAD`, and finalize canonical manifests. It also visualizes time-aligned sensor slices, exports and verifies tamper-evident datasets, polls live metrics, and runs automated failure tests.

## Tech stack

- React 18 and TypeScript (`strict: true`)
- Vite 6 (dev server, bundler, and `/api/*` HTTP proxy)
- Tailwind CSS 3 (styling, OS light/dark mode)
- Recharts 2 (metrics bar and line charts)
- Browser Web Crypto API (client-side SHA-256 hashing) and React Context (state management)
- Vitest 3 (unit tests for client helpers and live integration tests)

## Project structure

```text
dashboard/
├── index.html                  # HTML entry page mounting #root
├── vite.config.ts              # Vite config and /api/* proxy middleware
├── scripts/                    # Live HTTP integration test suite (live.test.ts)
└── src/
    ├── App.tsx                 # Top-level shell and 9-screen navigation
    ├── main.tsx                # React DOM root mount
    ├── context/                # AppContext: server URL, tenant, health poll, registry, logs
    ├── components/             # Header, Request Log drawer, shared UI primitives
    ├── screens/                # Overview, Sessions, Ingest, Finalize, Slice, Datasets, Failure Lab, Metrics, Runbook
    └── lib/                    # Typed API client, binary chunk codec, canonical JSON, NDJSON reader, Prometheus parser, localStorage registry
```

## Architecture

```mermaid
flowchart LR
  App["App Shell (src/App.tsx)"] --> Header["Header & Request Log Drawer"]
  App --> Screens["9 Feature Screens (src/screens)"]
  Header --> Context["AppContext (src/context)"]
  Screens --> Context
  Screens --> Helpers["Codec, Manifest & Parsers (src/lib)"]
  Context --> Storage["Browser localStorage Registry"]
  Context --> ApiClient["Typed API Client (src/lib/api.ts)"]
  ApiClient --> Proxy["Vite Dev Proxy (/api/*)"]
  Proxy --> Backend["minilatent Backend Server"]
```

The user interacts with the Header, Request Log drawer, and active screen inside the React shell. Screens use pure helper modules (`src/lib`) for binary chunk encoding, SHA-256 manifest hashing, and stream parsing, while `AppContext` holds the `localStorage` registry and logged HTTP history. Every API request goes through `src/lib/api.ts` to the Vite `/api/*` proxy, which strips `/api` and forwards the request to the `minilatent` server.

## How it works

1. **Configure target and tenant**: In the header, set the backend **Server** URL and **Tenant** (`^[a-z0-9_-]{1,64}$`, default `demo`). The app polls `/healthz` every 5 seconds.
2. **Manage sessions and chunks**: Because the backend has no list endpoints, creating or opening a session or dataset saves its metadata and uploaded chunk bounds (`tMin`, `tMax`, `sha256`, `bytes`) in browser `localStorage` per tenant.
3. **Upload and finalize**: In **Ingest**, you can compose chunks, test `AbortController` interruption and `HEAD` resume, or run a one-click `4/4/2` Demo Session (`cam`, `imu`, `log`). **Finalize** computes the canonical JSON SHA-256 manifest from recorded chunks and sends `POST /v1/sessions/:id/finalize`.
4. **Slice, export, and verify**: **Slice Explorer** reads NDJSON via `fetch` `ReadableStream` into a swim-lane timeline and virtualized table (handling large slices and mid-stream disconnects). **Datasets** exports slices, runs determinism checks, inspects provenance manifests, and runs `/verify`.
5. **Test failures and watch metrics**: **Failure Lab** runs 22 negative/isolation scenarios on fresh scratch sessions plus a parallel `429` backpressure burst test, while **Metrics** charts `/metrics.json` and **Request Log** lets you inspect, replay, or copy any call as `cURL`.

## Getting started

### Prerequisites

- Node.js 20 or newer
- npm
- A running `minilatent` backend server (see [../README.md](../README.md))

### Install

```bash
cd dashboard
npm install
```

### Environment setup

No `.env` file is required. Optionally set `VITE_SERVER_URL` if your backend runs on a port other than `3000` (for example `4317`, which the root `.env` uses), or edit the **Server** URL directly in the console header.

### Run in development

```bash
cd dashboard
npm run dev
```

Open `http://localhost:5173` in your browser.

### Build for production

```bash
cd dashboard
npm run build
```

You can preview the production build locally (with the `/api/*` proxy active) using:

```bash
cd dashboard
npm run preview
```

## Available scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Start Vite dev server on port `5173` with `/api/*` proxy |
| `npm run build` | Run TypeScript type check and build production assets to `dist/` |
| `npm run typecheck` | Run `tsc -p tsconfig.json --noEmit` |
| `npm test` | Run Vitest unit tests (`src/lib/*.test.ts`) |
| `npm run test:live` | Run live integration tests (`scripts/live.test.ts`) against `MINILATENT_URL` |
| `npm run preview` | Serve the built `dist/` bundle with the `/api/*` proxy attached |

## Configuration

| Variable | Purpose | Example |
|---|---|---|
| `VITE_SERVER_URL` | Default backend URL used by Vite's `/api/*` proxy and the header input (default `http://localhost:3000`) | `http://localhost:4317` |
| `MINILATENT_URL` | Target server base URL used only by `npm run test:live` (`scripts/live.test.ts`, default `http://127.0.0.1:4398`) | `http://127.0.0.1:4317` |

## How the root project and dashboard connect

- The dashboard is strictly a client UI wired to the HTTP routes implemented by the root [minilatent](../README.md) server; it contains no backend code of its own.
- Browser calls go to `/api/*`, and `dashboard/vite.config.ts` strips `/api` and forwards them to the `x-minilatent-target` header value (editable in the UI) or `VITE_SERVER_URL`.
- Every `/v1/*` request sends `X-Tenant: <tenant>`; `/healthz`, `/metrics`, and `/metrics.json` omit `X-Tenant`.
- The backend has no authentication tokens and no endpoints to list sessions or datasets, so the dashboard relies on its `localStorage` registry (`minilatent.registry.v1`) and "Add by ID" inputs to track existing IDs.

## Known limitations / next steps

- **Requires Vite proxy in dev/preview**: Static file hosting without the `/api/*` proxy in `vite.config.ts` will fail unless a reverse proxy forwards `/api/*` to `minilatent` or CORS is added to the backend.
- **Browser-local state only**: Because session/dataset lists live in `localStorage`, clearing browser storage or switching browsers hides previously created IDs unless you export/import the registry JSON or re-add them by ID.
- **Best-effort `429` backpressure burst**: Browsers pool HTTP connections and cannot throttle request bodies reliably, so triggering `429` overload in **Failure Lab** depends on server `MAX_INFLIGHT` and burst size `N`.
- **Large bundle warning**: `npm run build` produces a ~678 kB main JS chunk (mostly from `recharts`) because route-level code splitting is not configured.
- **No URL routing**: Switching screens updates React state (`activeScreen`) rather than the browser URL path, so page reloads return to Overview.
