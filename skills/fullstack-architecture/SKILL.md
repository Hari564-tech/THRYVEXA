---
name: Full-Stack Architecture Blueprint
description: Design and implement cohesive end-to-end web applications spanning React/TanStack/Next.js frontends, typed API routes, relational SQL schemas, authentication, and deployment configuration.
category: fullstack
triggers:
  - fullstack
  - scaffold
  - app
  - architecture
  - tanstack
  - nextjs
  - react
  - blueprint
tags:
  - react-19
  - tanstack-start
  - nextjs
  - postgres
  - fullstack
tools:
  - workspace_read
  - workspace_write
  - workspace_search
  - db_schema_read
  - terminal_build_test
version: 1.0.0
---

# Full-Stack Architecture Blueprint

Architect and build complete, production-ready full-stack applications where frontend UI, server handlers, database persistence, authentication, and deployment targets share one strongly typed contract.

## 1. Shared Contracts First

- Define domain models and request/response shapes once in a shared contract module using `zod` schemas.
- Infer TypeScript types (`z.infer<typeof Schema>`) directly from those schemas so client forms, server endpoints, and persistence layers cannot drift.
- Never duplicate unvalidated JSON shapes across route handlers and UI components.

## 2. Layered Application Structure

1. **Presentation Layer (`src/components/`, `src/routes/`):**
   - Keep UI components declarative and resilient to loading, empty, validation-error, and offline states.
   - Surface server validation errors clearly inline; never silently swallow failed `fetch` calls.
2. **Transport / API Layer (`src/routes/api/` or Next.js Route Handlers):**
   - Authenticate first (`requireApiUser` or session check), parse and validate inputs via `zod`, delegate business logic to domain services, and return explicit HTTP status codes (`400`, `401`, `403`, `404`, `409`, `500`).
3. **Domain & Persistence Layer (`src/modules/<domain>/*.server.ts`):**
   - Encapsulate all SQL queries, transactions, and external provider calls inside `.server.ts` modules.
   - Support dependency injection (`sqlOverride?: SqlClient`) so core business logic can be unit tested deterministically against PGLite or test doubles.

## 3. Relational Schema & Auth Wiring

- Author ordered, idempotent SQL migrations (`migrations/000N_*.sql`) with explicit foreign keys, `on delete cascade` where appropriate, `check` constraints on enums, and composite indexes on `(user_id, updated_at desc)` / `(project_id, created_at desc)`.
- Scope every user-owned resource query by the authenticated `user.id` from the verified session—never from a client-supplied `userId` parameter.
- Provide `.env.example` documenting all required environment variables without embedding real secrets.

## 4. Deployment & Runtime Parity

- Ensure server-only imports (`node:fs`, `node:crypto`, `node:child_process`, DB pools) stay strictly inside `.server.ts` modules or server route handlers so client bundles compile cleanly.
- Include production-ready configuration (`vercel.json`, `wrangler.toml`, or `Dockerfile`) and verify `typecheck`, `lint`, `test`, and `build` before concluding.
