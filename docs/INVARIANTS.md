# Invariants

## Task 01 — Scaffold

- Configuration is validated before the server starts listening.
- `buildApp()` constructs a testable Fastify instance and never binds a port.
- Known HTTP errors map through one handler; unknown errors return no stack/details to clients and are logged server-side.

## Task 02 — Storage

- A blob visible at its final path has been fully written and file-synced before atomic rename; the containing directory is synced where the platform supports directory handles.
- Blob data is hashed and size-limited incrementally, without buffering the entire chunk.
- Migration application is transactional and recorded once in `schema_migrations`; re-running the runner does not change the schema.
