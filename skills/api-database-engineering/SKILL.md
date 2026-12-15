---
name: API & Database Engineering
description: Build resilient REST/SSE endpoints and dual PostgreSQL/PGLite schemas with strict Zod input validation, parameterized SQL, idempotent migrations, and structured error boundaries.
category: backend-db
triggers:
  - api
  - database
  - sql
  - migration
  - postgres
  - pglite
  - zod
  - endpoint
  - sse
tags:
  - postgresql
  - pglite
  - zod
  - rest-api
  - sse-streaming
tools:
  - workspace_read
  - workspace_write
  - db_schema_read
  - db_migration_write
  - terminal_build_test
version: 1.0.0
---

# API & Database Engineering

Engineer fail-closed backend APIs and durable relational schemas compatible with both embedded PGLite and production PostgreSQL.

## 1. Strict Input & Output Validation

- Parse every JSON request body and query parameter through `zod` (`safeParse`) at the API boundary.
- Return `400 Bad Request` with concise, field-specific error details—never stack traces or raw SQL errors.
- Map domain errors cleanly to HTTP status codes using typed error classes (`ValidationError` -> `400`, `UnauthorizedError` -> `401`, `ForbiddenError` -> `403`, `NotFoundError` -> `404`).

## 2. Parameterized SQL & Dual PGLite/PostgreSQL Compatibility

- Use `$1, $2, ...` positional query parameters exclusively. Never interpolate user strings into SQL statements.
- Write SQL compatible with both PGLite and PostgreSQL:
  - Prefer `text`, `integer`, `real`, `boolean`, `timestamptz`, `jsonb`.
  - Use `create table if not exists`, `create index if not exists`, and `alter table ... add column if not exists` so migrations are safely idempotent.
  - Handle JSON columns defensively when reading back rows (parse if returned as string, validate structure when returned as object).
- Wrap multi-table mutations (such as creating an agent and its initial version snapshot, or incrementing versions) so state never diverges partially on failure.

## 3. Streaming (SSE) & Timeout Hygiene

- Set `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, and `Connection: keep-alive` on SSE endpoints.
- Always wire `request.signal` (`AbortSignal`) into upstream `fetch` calls and streaming loops so client disconnects cancel work promptly and release resources.
- Flush structured JSON frames (`event: ...`, `data: {...}\n\n`) and always terminate streams with an explicit completion or sanitized error frame.

## 4. Redaction & Observability

- Pass error messages and diagnostic logs through `redactSecrets()` before returning HTTP error payloads or persisting event rows.
- Never return encrypted ciphertexts, API keys, or OAuth tokens in API responses—return boolean flags (`hasHeaders`, `hasEnv`, `configured`) or masked previews only.
