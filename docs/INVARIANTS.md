# Invariants

## Task 01 — Scaffold
- Configuration is validated before the server starts listening.
- `buildApp()` constructs a testable Fastify instance and never binds a port.
- Known HTTP errors map through one handler; unknown errors return no stack/details to clients and are logged server-side.
