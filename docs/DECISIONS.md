# Decisions

## Task 01 — Scaffold
- Configuration validation uses Zod and fails fast with an actionable field-level message.
- HTTP error responses use `{ error, message }` for typed errors; unknown failures use `{ error: "internal_error" }`.
- The development `demo` script is a placeholder until Task 14 implements the end-to-end demo.
