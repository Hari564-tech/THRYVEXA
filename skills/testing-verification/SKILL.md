---
name: Deterministic Testing & Verification
description: Author and execute deterministic unit, integration, and end-to-end verification suites using node:test, temporary PGLite databases, local HTTP/protocol servers, and Playwright browser checks.
category: testing
triggers:
  - test
  - verify
  - qa
  - playwright
  - integration
  - unit
  - regression
  - typecheck
tags:
  - node-test
  - pglite
  - playwright
  - verification
  - local-servers
tools:
  - workspace_read
  - workspace_write
  - terminal_build_test
  - browser_inspect
  - browser_interact
version: 1.0.0
---

# Deterministic Testing & Verification

Verify every code change against real execution paths, local protocol servers, and real browser DOM rendering—never fabricated results or mocked pass claims.

## 1. Deterministic Unit & Integration Testing (`node:test`)

- Author tests using `node:test` and `node:assert/strict`.
- Isolate filesystem tests inside temporary directories (`mkdtempSync(join(tmpdir(), "thryvexa-test-"))`) and always clean them up in `try / finally` or `t.after(...)`.
- For database-backed services, spin up an in-memory or temporary `PGlite` instance, apply the relevant `migrations/*.sql`, and pass `sqlOverride` cleanly so tests run deterministically without mutating developer state.

## 2. Local Protocol Test Servers (Zero Live Credentials Required)

- When testing HTTP streaming providers, Ollama endpoints, MCP `sse`/`streamable_http` servers, webhook HMAC verification, or deployment providers:
  - Bind an ephemeral local `node:http` server on `127.0.0.1:0` (`server.address().port`).
  - Assert real request methods, headers, authorization tokens, HMAC signatures, and JSON/SSE frames end-to-end.
  - Close servers and child processes cleanly in `t.after(...)` so tests never hang.
- For MCP `stdio` tests, spawn a real local Node child script communicating over newline-delimited JSON-RPC 2.0 on `stdin`/`stdout`.

## 3. Full Verification Gate

Run all relevant checks and report exact observed outcomes:
1. `npm run typecheck` — zero TypeScript diagnostics.
2. `npm run lint` — zero ESLint errors.
3. `npm test` — all unit & integration tests pass sequentially.
4. `npm run build` — production Vite/Nitro build succeeds with zero unresolved imports.
5. Browser QA (`Playwright`): confirm non-blank root rendering, zero uncaught console errors, zero failed network assets, and responsive desktop/mobile layouts.
