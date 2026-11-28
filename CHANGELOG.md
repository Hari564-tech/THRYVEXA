# Changelog

## Unreleased (NEXUS IDE Evolution)

### Milestone 13 — Public Beta Acceptance Verification & Docs Sync
- Synced `README.md`, `ARCHITECTURE.md`, `SECURITY.md`, `DATABASE.md`, `PROGRESS.md`, and UI copy across `IdeFeatureViews.tsx` and `RightIntelligencePanel.tsx` for Public Beta (`M0`–`M13`).
- Simplified `MonacoPane.tsx` to boot with the lightweight `editor.worker` bundle (~340 KB) for fast file opening and lower client/build memory usage; fixed block scroll container alignment in `Workspace.tsx` (`agents`, `github`, `deployment`) and inline code formatting in `DeployReadinessPanel.tsx`.
- Upgraded `engine.server.ts` so autonomous coding/docs agents apply real path-guarded workspace file mutations (`writeWorkspaceFileMutation` with `ide_change_sets` rollback snapshots) and `testing` agents execute real verification commands (`runRestrictedCommand` -> `verified` stage only on exit 0), verified in `orchestrator-runtime.test.ts`.
- Verified static `git grep` secret scan (`0` leaked patterns), `npm run build` (0), `npm run typecheck` (0), `npm run lint` (0), `npm test` (`90/90` pass across 18 suites), and full live built-preview Playwright E2E acceptance checks across desktop (`1280×800`) and mobile (`390×844`) with zero console, page, or 5xx errors.

### Milestone 12 — Zero-Budget Cloudflare Pages/Workers & Supabase Deployment Center
- Added `wrangler.toml` for Cloudflare Pages Free Tier (`nodejs_compat`, `.vercel/output/static`) and `docs/DEPLOYMENT.md` covering zero-budget local/cloud parity and instant rollback procedures.
- Built `src/modules/deploy/readiness.server.ts` & `/api/deploy/readiness` to inspect production Nitro/static outputs, `wrangler.toml`, Supabase RLS (`auth.uid()` + `can_access_project`), `.env.example` parity, live source secret leak scanning, live `/api/health` latency probes, and approval-gated release preflight (`409`/`412`).
- Built `src/components/ide/DeployReadinessPanel.tsx` and mounted it inside `Workspace.tsx` (`deployment` view).
- Added unit/security tests in `src/modules/deploy/readiness.test.ts` (`89/89` tests passing).

### Milestone 11 — Custom Agent Builder, Live MCP Tool Discovery & Git/GitHub Sync
- Built `src/modules/agents/custom-agents.server.ts` & `/api/agents/custom` with persistent versioned custom agents (`ide_agents`, `ide_agent_versions`, `ide_agent_tool_permissions`), built-in slug collision protection, and strict per-user `403` ownership isolation.
- Built `src/modules/integrations/mcp-client.server.ts` & `/api/mcp/tools` supporting SSRF-guarded HTTPS JSON-RPC `initialize`, `tools/list`, and human-approved (`409` gated) `tools/call`; updated `SettingsDialog.tsx` MCP section to list & display discovered server tools.
- Built `src/modules/git/git.server.ts` & `/api/git` reading real Git status/diff/PR state and supporting safe local commits (blocking `.env`/`.git`/`.grok`) plus approval-gated pushes/PR creation; added `CustomAgentBuilder.tsx` and `GitSyncPanel.tsx` into `Workspace.tsx`.
- Added integration/security tests in `src/modules/agents/custom-agents.test.ts` (`87/87` tests passing across 18 suites).

### Milestone 10 — Self-Correction Debugger & Independent Security/Review Loop
- Built `src/modules/orchestrator/repair-loop.server.ts` enforcing bounded (`MAX_REPAIR_ITERATIONS=3`) reproducible verification -> `debugger` diagnosis & minimal patch -> atomic `ide_change_sets` mutation -> re-verification -> independent `code-review` & security verdict (auto-rolling back patches flagged with critical issues and recording defect learnings into `ide_project_memory`).
- Mounted authenticated `POST /api/orchestrator/repair` and wired `Auto-Repair with Debugger` triggers + status summary cards in `BottomPanel` (`Problems` & `Tests` tabs).
- Added integration tests in `src/modules/orchestrator/repair-loop.test.ts` and bounded WASM PGLite test concurrency (`--test-concurrency=2`) in `package.json` (`84/84` tests passing across 18 suites).

### Milestone 9 — Live Browser Preview & Automated Playwright QA
- Built `src/modules/browser-tools/qa.server.ts` with strict SSRF target/subresource validation (loopback HTTP preview + public HTTPS + `srcDoc` only, blocking `file://`, `169.254.169.254`, private RFC1918 networks, and dangerous ports) and headless Playwright inspection across desktop (`1280×800`) and mobile (`390×844`) viewports.
- Added authenticated `POST /api/browser-qa` (`401`/`403`/`400`) and wired `Run QA` button + scorecard (pass/fail, console/page/network counts, desktop/mobile overflow, a11y metrics, screenshot thumbnails) into `RightIntelligencePanel`.
- Added Playwright QA unit + integration tests in `src/modules/browser-tools/qa.test.ts` (`82/82` tests passing across 18 suites).

### Milestone 8 — Restricted Local Companion Runner
- Built `src/modules/terminal/runner.server.ts` enforcing `classifyCommand` policy (`allow` / `require_approval` / `block`), scrubbing sensitive environment variables (`API_KEY`, `SECRET`, `TOKEN`, `PASSWORD`, `DATABASE_URL`, `AUTH_`) from child processes, redacting secrets from `stdout`/`stderr`, capping output size and execution timeouts, parsing TypeScript/generic diagnostics, and recording `ide_audit_logs`.
- Mounted authenticated `POST /api/runner` (`401` unauthenticated, `403` blocked commands, `409` approval-required commands) and wired `BottomPanel` (`Terminal` & `Problems`) plus `TestingView` to execute real verification commands (`typecheck`, `lint`, `test`, `build`).
- Added unit tests in `src/modules/terminal/runner.test.ts` (80/80 total tests passing across 18 suites).

### Milestone 7 — Safe File Operations, Unified Diffs & Atomic Rollback
- **Added**: Path-guarded atomic file writer (`src/modules/file-system/workspace-writer.server.ts`) supporting `create`, `write` (with SHA-256 optimistic concurrency guard), surgical `patch`, `rename`, `delete`, unified diff generation, and full `rollbackChangeSet` backed by `ide_change_sets`.
- **Changed**: Upgraded `/api/ide-files` (`GET ?action=changes` & `POST` mutations requiring authenticated ownership) plus Monaco `Save` (`Ctrl/Cmd+S`), `Rollback`, and Explorer `+ New File`.

### Milestone 6 — Codebase Symbol Indexer & Scoped Project Memory
- **Added**: Language-aware symbol extractor and PGLite/Postgres codebase indexer (`ide_project_files`), secret-scrubbed scoped memory repository (`ide_project_memory`), and token-budgeted agent context retrieval (`src/modules/project-context/context.server.ts`).
- **Added**: `/api/context/memory` endpoint (`index_workspace`, `save_memory`, `delete_memory`, `query_context`) and integrated live symbol/memory context injection directly into the Milestone 5 Supervisor & Specialist orchestration loop.
- **Changed**: Upgraded `KnowledgeHub` (`src/components/AppViews.tsx`) with workspace symbol indexing and scoped architecture memory management.

### Milestone 5 — 15-Agent Runtime, Server DAG Orchestrator & Live SSE Stream
- **Added**: Relational run/task/event/usage persistence (`src/modules/orchestrator/runs.server.ts`) enforcing strict `owner_id` run isolation and summary verification counts.
- **Added**: Autonomous Supervisor goal decomposition, dependency-ordered parallel DAG execution (`maxConcurrency = 3`, overlapping write-path locks, token/iteration/cost budget guards, and human approval pausing) in `src/modules/orchestrator/engine.server.ts`.
- **Added**: `/api/orchestrator/runs` (list & SSE stream) and `/api/orchestrator/runs/$id` (inspect, approve, reject, resume, cancel) endpoints.
- **Changed**: Upgraded `RightIntelligencePanel` (`Plan`, `Activity`, `Approvals`, `History` sub-tabs) and `ide-store.ts` with live multi-agent SSE state streaming and human approval controls.

### Milestone 4 — OpenRouter BYOK Model Gateway & Smart Routing
- **Added**: OpenRouter `/api/v1` model normalizer, `/api/v1/key` tester (`src/modules/model-gateway/openrouter.server.ts`), and bounded retry/fallback completion executor with token cost accounting (`src/modules/model-gateway/executor.server.ts`).
- **Added**: `/api/gateway/openrouter` endpoint supporting live OpenRouter catalog sync, key validation (with automatic `redactSecrets` / masking), and route preview.
- **Changed**: Upgraded `llm.server.ts`, `/api/chat`, `ai-client.ts`, `ide-store.ts`, `ModelPicker.tsx`, and `ModelsGatewayView` for session-memory BYOK forwarding (`x-openrouter-key`), routing mode switching (`smart`/`expert`/`budget`/`quality`/`fallback`), and live OpenRouter free/tool/reasoning model filtering.

### Milestone 3 — Authentication, Sessions & Multi-Tenant Project Isolation
- **Added**: DB-backed Better Auth with Email + Password & Federated OAuth routes (`/api/auth/$`, `/login`) and `migrations/0001_auth.sql` synced into automatic migrations.
- **Added**: Session verification & user profile auto-sync (`src/modules/security/auth-session.server.ts`) and tenant-isolated project repository (`src/modules/projects/projects.server.ts`, `/api/projects`, `/api/projects/$id`) enforcing `401` on unauthenticated calls and `403` on cross-user access (`TEST 19`).
- **Changed**: Scoped `/api/workspace` persistence per authenticated `user:${userId}` row and added sign-in / sign-out & isolated project management controls in `TopNav`, `UserProfile`, and `ProjectsView`.

### Milestone 2 — Premium IDE UI Shell, Monaco Editor & Workspace APIs
- **Added**: `@monaco-editor/react` and `monaco-editor` with local bundled Vite web workers and custom `nexus-navy` dark theme plus side-by-side inline diff view and revert controls.
- **Added**: Read-only path-guarded workspace APIs (`/api/ide-files` tree/read/search, `/api/ide-status` git branch/HEAD/dirty count/skills/provider readiness) backed by `src/modules/file-system/workspace-reader.server.ts`.
- **Added**: Resizable desktop IDE panels (`react-resizable-panels` v4) and zero-overflow responsive mobile tabbed workspace (`TopNav`, `ExplorerPane`, `MonacoPane`, `BottomPanel`, `RightIntelligencePanel`, `IdeFeatureViews`) with persisted layout preferences in `src/lib/ide-store.ts`.
- **Fixed**: Supplied `fsBundle`, `pgliteWasmModule`, and `initdbWasmModule` in `src/lib/db.ts` so embedded PGLite boots cleanly inside Nitro (`vite preview` / serverless) bundles.

### Milestone 1 — Target Architecture, Schemas & Security Foundations
- **Added**: Canonical Zod + TypeScript domain contracts in `src/modules/shared/contracts.ts`.
- **Added**: Secret redaction (`redactSecrets`, `redactUnknown`, `maskApiKey`), path traversal + symlink containment (`resolveSafeWorkspacePath`, `isProtectedWorkspacePath`), and tiered shell command classifier (`classifyCommand`) under `src/modules/security/`.
- **Added**: OpenRouter BYOK-ready model capability types, default catalog, capability matcher, and `smart/expert/budget/quality/fallback` router under `src/modules/model-gateway/`.
- **Added**: All 15 specialized IDE agent definitions with prompt-injection security preamble and backward-compatible mapping for existing 10 TYC bots under `src/modules/agents/`.
- **Added**: DAG task graph validator, overlapping write-path conflict checker, execution budget guard, and verification-stage summary under `src/modules/orchestrator/`.
- **Added**: Relational IDE schema migration `migrations/0003_nexus_ide.sql` (PGLite & Postgres) and Supabase RLS schema `supabase/migrations/0001_nexus_core.sql`.
- **Added**: Automated test suites for security guards, orchestrator/agent/gateway logic, and live PGLite SQL migration constraints.
- **Fixed**: Resolved existing ESLint errors and warnings across `src/lib/workspace-schema.ts`, `src/lib/send-prompt.ts`, `src/components/CrewRoom.tsx`, `src/components/ModeSelector.tsx`, and `src/lib/app-data/client.server.ts`.

### Milestone 0 — Repository Audit & Security Checkpoint
- **Security Fix**: Removed hardcoded API keys from `src/lib/llm.server.ts`; added local `.env` hydration in `src/lib/env.server.ts` and `.env.example`.
- **Added**: Initialized Git repository with clean `.gitignore`, `main` checkpoint, and immutable `backup/pre-nexus-audit` branch.
- **Added**: Comprehensive evidence-based audit in `docs/AUDIT.md` and `PROGRESS.md`.
