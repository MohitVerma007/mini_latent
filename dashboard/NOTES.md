# Server Behavior Notes

Observations from verifying the MiniLatent Console and `scripts/live.test.ts` against the running MiniLatent server (`src/server.ts`) without modifying any server code:

1. **Invalid JSON body returns `500 internal_error` (known server quirk)**
   - Sending malformed JSON (e.g. `{not-json`) with `Content-Type: application/json` to `POST /v1/sessions` returns `500 {"error":"internal_error"}` instead of `400`. Fastify's JSON parser throws `FST_ERR_CTP_INVALID_JSON_BODY` (`statusCode: 400`), which is not an instance of `HttpError` and not `statusCode === 413`, so `setErrorHandler` in `src/server.ts` falls through to `500 internal_error`.

2. **Two distinct `422` shapes for non-monotonic timestamps**
   - Decreasing timestamps *within* a single chunk return `422 {"error":"malformed_payload","message":"non_monotonic"}` (from `parseChunk`).
   - A chunk whose first timestamp is less than the previous chunk's `t_max` returns `422 {"error":"non_monotonic"}` (from `NonMonotonicError`).

3. **Default `.env` port and chunk size limit**
   - The proxy fallback defaults to `http://localhost:3000` (matching `src/config.ts` defaults), while the repository's `.env` configures `PORT=4317` and `MAX_CHUNK_BYTES=4194304` (4 MiB vs the 8 MiB code default). The console makes both the Server URL (in the header) and `MAX_CHUNK_BYTES` (in Failure Lab) configurable.

4. **Chunk index conflict checked before payload size (`409` vs `413`)**
   - `PUT /v1/sessions/:id/chunks/:stream/:idx` checks `idx < progress.offset` before reading/sizing the body into `BlobStore`. Sending an oversize body to an already-committed chunk index returns `409 hash_conflict` (or `200` if the SHA header matches) rather than `413 payload_too_large`; oversize tests must target a fresh session or uncommitted `idx`.

5. **Early socket close on `413 payload_too_large`**
   - When the server rejects an oversized `PUT` with `413`, it replies before draining the entire oversized stream. In Node `undici` keep-alive connection pools, reusing that socket afterward can surface `ECONNRESET` unless `Connection: close` is sent or a fresh connection is opened.
