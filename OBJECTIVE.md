# MiniLatent — Final Objective

## One-line objective
MiniLatent ek single-node **Node.js + TypeScript vertical slice** hai jo prove karta hai ki robotics sensor data:

1. **bina loss ke** flaky edge se cloud tak ingest ho sakta hai (crash, disconnect, duplicate, overload ke bawajood),
2. **incident window `[t0, t1]` ke around** multi-sensor, timestamp-aligned slice ke roop mein **poori recording scan kiye bina** nikala ja sakta hai,
3. **immutable, reproducible dataset** ke roop mein export ho sakta hai, jiska provenance verifiable ho aur 1 byte ki tampering pakdi jaye,

aur ye sab **tenant isolation, audit trail aur observability** ke saath ho.

## Ye prototype kya prove karega (LatentWorlds mapping)
| LatentWorlds area | MiniLatent proof |
|---|---|
| Ingestion reliability (resumable, durable ack, integrity) | Chunked upload, `committed_offset` resume, fsync+atomic rename+SQLite FULL, sha256 per chunk |
| Backpressure | Bounded in-flight queue, `429 + Retry-After` |
| Storage & index | Session/chunk manifest, sparse time index |
| Retrieval | Synchronized multi-sensor slice, predictable p50/p99 |
| Dataset & provenance | Deterministic `dataset_id`, provenance manifest, verify |
| Ops & governance | `X-Tenant`, append-only `audit_log` |
| Observability | `/metrics` (counters + latency percentiles) |

## Scope (IN)
- Single process, single node, local disk blobs + SQLite (better-sqlite3).
- Streams: `cam`, `imu`, `log` (alag rates).
- 7 case groups: crash/network recovery, idempotency/corruption/ordering, backpressure, atomic finalization, slice retrieval, reproducible export + tamper detection, tenant+audit+metrics.

## Non-goals (OUT)
- Distributed consensus, replication, S3/object store, real auth (sirf `X-Tenant` header), GPUs/batch jobs, UI, ROS bag parsing, compression, retention/deletion jobs.
- Inko "Future Work" mein likho, build mat karo.

## Success criteria (Definition of Prototype Done)
1. `kill -9` kisi bhi point pe → restart ke baad **koi acked chunk lost nahi**, koi half-written chunk visible nahi.
2. Same chunk dobara → 200 no-op; same idx + alag sha → 409; gap → 409 + `expected_offset`.
3. Queue full → 429 + `Retry-After`; process crash nahi.
4. Session tabhi `FINALIZED` jab saare expected chunks committed + manifest sha256 match.
5. Slice query: 1h recording mein 2s window — chunks touched ≪ total chunks (test mein assert).
6. Same query + same finalized sessions → bit-identical `dataset_id` (2 baar, restart ke baad bhi).
7. Export ka 1 byte badalne par `verify` fail.
8. Har mutating request `audit_log` mein; ek tenant doosre ka data nahi dekh sakta.
9. `/metrics` mein ingest ok/retry/reject, 429 count, slice p50/p99.
10. `npm run demo` ek command mein poora flow chaos ke saath chalata hai.
