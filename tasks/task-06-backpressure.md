# Task 06 — Backpressure (bounded in-flight, 429)

## Goal
Overload pe graceful shedding (Case 3).

## Requirements
- `InflightLimiter(max)`: non-blocking `tryAcquire()` / `release()`. Sirf **PUT chunk** pe; HEAD/GET pe nahi (document).
- Full → `429`, header `Retry-After: <RETRY_AFTER_SECONDS>`, JSON `{error:"overloaded"}`. Body read mat karo; socket properly close/drain (leak nahi).
- Release `finally` mein: success, thrown error, client abort, timeout — sab. Leaked slot = severe bug.
- Current in-flight count expose karo (Task 13).

## Tests first
- `MAX_INFLIGHT=2`, uploads slow (test-only delay hook), 10 parallel PUT → kuch 429 + `Retry-After`, baaki 201, server alive.
- Client abort mid-body ke baad limiter count → 0.
- `Retry-After` ke baad retry → success.
- HEAD/GET kabhi limited nahi.

## Acceptance
- [x] Sab tests green.

## Plan
- Add tests first for a full limiter, 429/Retry-After behavior, successful retry, client abort release, and unlimited HEAD/GET.
- Add a small non-blocking in-flight counter with idempotent per-request release.
- Acquire only for the chunk PUT route in `onRequest`, before body parsing; drain rejected request bodies without passing them to the upload handler.
- Release in the upload handler's `finally` and on request abort, timeout, or parser/route error.
- Expose the current count for later metrics and run all required checks.

## Status: DONE
- Added a non-blocking in-flight limiter with a visible current count.
- Only chunk PUTs acquire slots; full requests get 429 and `Retry-After` before body parsing.
- Slots release on handler completion, errors, parser errors, timeout, and client abort.
- Verification passed: typecheck, lint, tests (42 passed), and build.
