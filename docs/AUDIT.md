# Repository Audit & Gap Analysis — TYC AI -> NEXUS IDE

Audit Date: 2026-11-25  
Audited Workspace: `d:\TYC OPUS OPENSOURCE`  
Git Checkpoint: `main` / `backup/pre-nexus-audit` (sanitized baseline)

---

## 1. Existing Project Capabilities

The existing repository (**TYC AI · Traya Yukti Core**) is a working single-app multi-bot AI workspace and one-page website generator:

- **Streaming Multi-Bot Chat (`src/routes/api/chat.ts`, `src/lib/send-prompt.ts`)**: SSE streaming chat across 10 persona-tuned bots (`core`, `veda`, `forge`, `anvil`, `kite`, `scribe`, `lens`, `sentinel`, `muse`, `relay`) and 8 modes (`chat`, `think`, `code`, `creative`, `study`, `startup`, `agent`, `build`).
- **Crew Board & Group Chat (`src/components/CrewRoom.tsx`, `src/components/GroupRoom.tsx`, `src/lib/crew.ts`, `src/lib/group.ts`, `src/lib/crew-run.ts`)**: Sequential multi-bot turn orchestration across 8 lanes (`strategy`, `research`, `frontend`, `backend`, `marketing`, `brand`, `ops`, `review`) with markdown artifact extraction (`TITLE:` / `STATUS:` / `---`), task checklist cycling (`open -> doing -> done`), and single-file HTML compilation via `shipCrewPage`.
- **Live Website Preview & Export (`src/components/WebsitePreview.tsx`, `src/lib/parse-site.ts`, `src/components/AppViews.tsx`)**: Extracts `html` code fences into sandboxed `<iframe srcDoc>`, toggles Desktop/Mobile viewports, views source code, copies/downloads HTML, and saves sites into `SitesView`.
- **Knowledge & Project Library (`src/components/AppViews.tsx`, `src/lib/library-store.ts`, `src/lib/workspace-schema.ts`)**: Stores markdown knowledge notes and ranks up to 4 relevant notes by keyword overlap (`knowledgeDigest`) injected into system prompts.
- **On-Box Deterministic Fallback (`src/lib/cortex.ts`)**: Deterministic offline fallback (`answerLocally`) handling social greetings, static template websites (`renderSite`), and offline specialist structured notes when cloud LLMs are unavailable or rate-limited.
- **Persistent Workspace Snapshot (`src/routes/api/workspace.ts`, `src/lib/workspace.server.ts`, `migrations/0002_workspace.sql`)**: Single unowned JSONB row (`id = 'default'`) synced from Zustand stores every 900ms, backed by embedded PGLite or Neon (`pg`), plus `usage_log` token accounting.
- **Integration Probes (`src/routes/api/integrations.ts`, `src/components/SettingsDialog.tsx`)**: SSRF-hardened HTTPS MCP `initialize` handshake probe and Datadog API/application-key validation + project event posting (credentials stored only in browser `localStorage`).

## 2. Existing Technology Stack

| Layer | Observed Packages & Config | Evidence |
| --- | --- | --- |
| Runtime & Language | Node `v23.11.1`, TypeScript `^5.7.0` (`strict: true`, `allowJs: true`, `checkJs: true`) | `tsconfig.json`, runtime check |
| Frontend UI | React `^19.2.0`, Tailwind CSS `^4.3.0` (`@tailwindcss/vite`), Lucide React `^0.510.0`, CMDK `^1.1.1`, Sonner `^2.0.7`, React Resizable Panels `^4.6.5` (installed, unused), Recharts `^2.13.0` (installed, unused) | `package.json`, `src/styles.css` |
| Routing & Full-Stack Server | `@tanstack/react-router` `^1.170.0`, `@tanstack/react-start` `^1.168.60`, Vite `^8.2.0`, Nitro `3.0.260610-beta` (`vercel` preset, `serverDir: "./server"`) | `vite.config.ts`, `src/router.tsx` |
| State & Validation | Zustand `^5.0.0`, Zod `^4.4.0` (installed, unused in workspace schema), TanStack React Query & React Table (installed, unused) | `package.json`, `src/lib/store.ts` |
| Database & Auth (Dormant) | `@electric-sql/pglite` `^0.5.4`, `pg` `^8.16.3`, `kysely` `^0.28.5`, `better-auth` `~1.6.30`, `jose` `6.2.9` | `src/lib/db.ts`, `src/lib/auth/*` |
| QA & Tooling | Playwright `^1.62.0`, ESLint `^9.20.0`, Prettier `^3.4.0`, Git `2.55.0`, GitHub CLI `gh 2.92.0` (Docker NOT installed) | `package.json`, `scripts/browser-smoke.mjs` |

## 3. Existing Agent and Bot Functionality

- **Real LLM Calls vs Heuristic Fallback**: When `GROQ_API_KEY` or `GEMINI_API_KEY` is configured, `/api/chat` streams OpenAI-compatible SSE completions (`openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, or `gemini-3.5-flash`). However, all orchestration logic lives in **client-side browser code** (`src/lib/crew-run.ts`) invoking `/api/chat` sequentially inside `for (...)` loops!
- **Prompt-Only Multi-Agent Roles**: The 10 bots in `src/lib/bots.ts` (`TYC`, `Veda`, `Forge`, `Anvil`, `Kite`, `Scribe`, `Lens`, `Sentinel`, `Muse`, `Relay`) differ **only** by `system` prompt string, `mode`, and `phases` labels. None of them have real tool execution (no filesystem read/write, no shell execution, no git commands, no browser inspection, no database querying, no structured JSON schema validation).
- **Group Orchestration Limitations**: `assignAndBuildGroupProject` (added recently in `src/lib/crew-run.ts`) creates 4 fixed tasks (`strategy`, `frontend`, `backend`, `review`), prompts bots sequentially, and produces a **single-file static HTML marketing page** (`shipCrewPage`), NOT an actual multi-file codebase or running application.
- **No Budget / Loop Control / Server Persistence**: Runs terminate immediately if the browser tab refreshes; no server-side DAG task graph, dependency enforcement, parallel conflict resolution, or iteration/token budget enforcement exists.

## 4. Existing UI/UX Architecture

- **Layout**: Two-column dark shell (`Sidebar` + active view pane + optional right `WebsitePreview` slide-over drawer) defined in `src/components/Workspace.tsx`.
- **Palette & Typography**: Near-black monochrome palette (`#050505` `--color-void`, `#0b0b0b` `--color-panel`, `#141414` `--color-raised`), `Plus Jakarta Sans` UI + `IBM Plex Mono` mono (`src/styles.css`, `src/routes/__root.tsx`). Note: `react-resizable-panels` is already installed in `package.json` but not wired up.
- **IDE Gaps in UI**: Zero multi-tab code editor (no Monaco Editor), no file explorer tree, no search/replace or diff viewer, no terminal/problems/output/test bottom panel, no custom agent builder form, no BYOK model gateway UI, no approval prompt drawer, no GitHub/Deployment UI views.

## 5. Existing Database and APIs

- **Schema (`migrations/0002_workspace.sql`)**: Only two tables exist globally: `workspace_state (id, revision, payload, updated_at)` and `usage_log (id, kind, tokens, provider, created_at)`. All workspace data is stuffed into a single JSON blob under row `id = 'default'`.
- **Auth Schema (`migrations/auth/0001_auth.sql`)**: Pre-wired Better Auth tables (`user`, `session`, `account`, `verification`), intentionally kept un-applied because `.grok/app-env.json` sets `"VITE_AUTH_ENABLED": "false"` and `deploy.database: false`.
- **API Routes (`src/routes/api/*`)**: Only 4 routes exist:
  - `GET /api/health`: returns LLM provider readiness, DB source (`neon` or `pglite`), and token sum.
  - `POST /api/chat`: SSE proxy/streamer to Groq/Gemini with local `cortex.ts` fallback.
  - `GET / PUT /api/workspace`: loads/saves the single unowned `default` JSON snapshot.
  - `POST /api/integrations`: SSRF-checked MCP `initialize` probe and Datadog attachment.
- **Missing APIs**: Auth routes (`/api/auth/*`), OpenRouter BYOK gateway routes, Workspace filesystem APIs, Local Runner/Terminal streaming APIs, Orchestrator task DAG endpoints, Custom Agent CRUD endpoints, GitHub sync routes, Test/Build/Preview verification routes, Deployment routes.

## 6. Existing Integrations

- **LLM Providers**: Groq (`https://api.groq.com/openai/v1/chat/completions`) and Google Gemini (`https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`). **OpenRouter is not integrated yet.**
- **MCP**: Initial HTTP `initialize` handshake probe in `src/routes/api/integrations.ts` + browser store in `src/lib/integrations-store.ts`. Currently **cannot list tools (`tools/list`) or invoke MCP tools (`tools/call`)**, and agents cannot call them.
- **App Catalog**: 12 UI toggle badges (`github`, `slack`, `notion`, etc.) in `src/lib/integrations.ts` that are pure text context tags (`describeWorkspace`), with no real OAuth or API actions. (Platform pre-wired helpers exist in `src/lib/app-data/*` for Google Calendar/Drive via Grok gate.)
- **Git / GitHub**: `gh` CLI (`2.92.0`) is authenticated locally, `.github_repo` points to `ksari192017-design/wood-dove-sunny-otter`, and there was **no `.git` repository initialized** until this audit created the baseline checkpoint.
- **Datadog**: Live validation & event posting endpoint works when user supplies keys in Settings.
- **Multiplayer WebRTC**: `src/lib/multiplayer/p2p.ts` provides a WebRTC DataChannel mesh expecting `/api/rtc` (no `/api/rtc` route exists; module is unused).

## 7. Reusable Modules

- **Preservable & Directly Reusable**:
  - `src/lib/db.ts` + `migrations/*.sql` dual PGLite/Neon Postgres adapter (`Sql` interface)
  - `src/lib/auth/*` Better Auth + `authMiddleware` + session/bearer verification
  - `src/lib/env.server.ts`, `src/lib/workspace-schema.ts`, `src/lib/parse-site.ts`
  - `src/routes/api/integrations.ts` SSRF IP/DNS guard (`publicHttps`, `blockedIp`) for remote MCP safety
  - `src/components/markdown.tsx`, `src/components/ThinkingTrace.tsx`, `src/components/CommandPalette.tsx`, `src/components/WebsitePreview.tsx` (upgradeable), `src/components/BotStage.tsx`
  - `src/lib/bots.ts` & `src/lib/crew.ts` personas and lane concepts (bridgeable into 15-agent IDE system)
  - Platform contracts: `scripts/with-app-env.mjs`, `scripts/browser-smoke.mjs`, `server/middleware/grok-pwa.ts`, `src/components/preview-host-bridge.tsx`, `src/lib/preview-path-prefix.ts`.

## 8. Technical Problems Found During Audit

1. **Exposed Secrets in Source Code**: `src/lib/llm.server.ts` previously contained hardcoded `DEFAULT_KEYS` (`GROQ_API_KEY`, `GEMINI_API_KEY`) directly in TypeScript source. *(Remediated immediately before Git checkpoint; moved to `.env` hydration via `env.server.ts`.)*
2. **Stale External Process on Port 8080**: `http://127.0.0.1:8080/api/health` returned `404` because PID `28704` serving port `8080` belonged to a separate workspace under `C:\Users\deept\Downloads\2gLOJojQhcX2fLpF-grok-workspace`, not `D:\TYC OPUS OPENSOURCE`.
3. **Broken Cross-Platform Test Execution**: `package.json` `"test"` runs `node --test 'scripts/**/*.test.mjs'` (single quotes prevent glob expansion in Windows PowerShell, reporting `0` tests). Running `node --test scripts/*.test.mjs` directly yields **186 pass / 11 fail**:
   - `scripts/grok-pwa-plugin.test.mjs` fails (8 tests) because `src/lib/og/site.json` (`"TYC AI"`) overrides test fixtures.
   - `scripts/migration-plan.test.mjs` fails (1 test) assuming empty `migrations/`, whereas `migrations/0002_workspace.sql` already exists.
   - `scripts/with-app-env.test.mjs` and `scripts/check-auth-invariant.test.mjs` fail (2 tests) due to Windows `EPERM` on `fs.symlinkSync`.
   - `src/lib/cortex.test.ts` fails under `node --experimental-strip-types` because `cortex.ts` uses extensionless ESM import `./bots`.
4. **ESLint Failures (`npm run lint`)**: Reported **2 errors, 3 warnings** (`workspace-schema.ts` control regex, `app-data/client.server.ts` empty catch block, `send-prompt.ts` unused var, `CrewRoom.tsx` hook deps, `ModeSelector.tsx` fast refresh export).
5. **No `.git` History**: Workspace had no `.git` folder and `attachments/*.zip` (33.7 MB) + build caches lacked `.gitignore` coverage.
6. **Env Loading Gap for Server Code**: Without `DEFAULT_KEYS`, Vite/Node dev SSR does not populate non-`VITE_` vars from `.env` unless explicitly loaded (`process.loadEnvFile` added in `env.server.ts`).

## 9. Missing Capabilities (Gap Analysis vs. NEXUS IDE Target)

- **OpenRouter BYOK Gateway**: No OpenRouter API client, live model discovery (`/api/v1/models`), capability matrix, smart/expert/budget/quality/fallback router, tool calling, structured output validation, or cost estimation.
- **Real 15-Agent Autonomous Engine**: Missing Supervisor, Planner, Architect, Database, Debugger, Testing, Browser, Code Review, and Security operational agents with server-side loop orchestration, DAG task dependencies, file conflict locks, retries, and iteration budgets.
- **IDE Interface**: Missing Monaco code editor, multi-tab buffer management, file explorer, workspace text search/replace, diff/patch review + rollback, bottom Terminal/Problems/Output/Tests panels, and resizable split panes.
- **Local Companion Execution Engine**: No sandboxed workspace file APIs, safe command runner, process manager, dev server lifecycle, or build/test log streaming. (Note: Docker is not installed on this host, so execution must implement a strictly bounded path-jailed + allowlisted local runner adapter plus optional Docker adapter interface.)
- **Project Memory & Indexing**: Only flat note keyword matching; missing file symbol index, architectural decision records (ADRs), scoped retrieval, and project/user isolation.
- **Auth & Multi-Tenant DB**: Missing per-user ownership, Supabase PostgreSQL RLS schema, user accounts UI, and API authorization middleware enabled on IDE endpoints.
- **Live Browser QA Loop**: Missing Playwright/browser inspection trigger callable by the Browser & Testing agents to capture screenshots, console errors, and DOM checks on agent-built apps.
- **Custom Agent Builder & Full MCP**: Missing visual agent configuration/import/export and real MCP `tools/list` + `tools/call` binding scoped per agent.
- **GitHub & Zero-Budget Cloudflare Deployment Center**: Missing in-IDE git diff/branch/commit/PR workflow and Cloudflare Pages/Workers config validation + deployment readiness checks.

## 10. Security Risks

1. **Unauthenticated Global Workspace API**: `/api/workspace` and `/api/chat` currently have no session verification; all data sits in one unowned `default` DB row.
2. **Client-Side LocalStorage Secret Storage**: `src/lib/integrations-store.ts` persists MCP bearer tokens and Datadog API/App keys inside browser `localStorage` under `tyc-integrations-v1`. BYOK model keys must remain memory/session-scoped or encrypted at rest with explicit user consent — never logged or stored in plaintext.
3. **Host Command / Filesystem Risk**: Adding a local runner without strict path canonicalization, `.env`/`.git` protection, command allowlisting, approval gates, and secret redaction would create host compromise and credential exfiltration vulnerabilities.
4. **Prompt Injection from Repositories & Web Content**: Agents reading untrusted repo files, logs, or fetched docs must treat them strictly as untrusted data with scoped tool permissions and human approval before destructive writes, external network/push actions, or deployments.
5. **Dual-Secret Hygiene**: Must keep secret redaction active on all server logs, SSE error events, usage telemetry, and audit logs.

## 11. Required Tool Access & External Integrations Status

| Capability | Current Local Availability | External Setup Needed Later |
| --- | --- | --- |
| Workspace Read/Write & Node/TypeScript (`v23.11.1`) | Available locally | None |
| Git (`2.55.0`) & GitHub CLI (`2.92.0`, logged in as `Hari564-tech`) | Available locally | Explicit user permission per remote push/PR |
| Playwright Chromium (`^1.62.0`) | Installed locally | None |
| OpenRouter BYOK Gateway | Not yet connected | User's own OpenRouter API key supplied in UI/env at runtime |
| Groq & Gemini Cloud LLMs | Present in `.env` (server-side) | Optional fallback/secondary providers |
| Docker Sandbox | **Not installed** on this Windows host | Optional Docker Desktop later; local runner uses restricted workspace execution fallback with explicit boundary labeling |
| Supabase (PostgreSQL + Auth + RLS) | Not connected locally (`PGLite` active) | User's `SUPABASE_URL`, `SUPABASE_ANON_KEY`, DB URL when enabling hosted cloud auth/DB (Milestone 3/13) |
| Cloudflare Pages / Workers (`wrangler`) | Not configured yet | Free-tier Cloudflare account/token when deploying live (Milestone 12/13) |

## 12. Recommended Target Architecture (Adapted to Existing Codebase)

Rather than discarding the working TanStack Start + React 19 + Vite + Nitro + PGLite/Neon stack, NEXUS IDE evolves incrementally inside the existing repository:

```text
src/
  modules/
    shared/            # Zod contracts, IDs, workspace & safety primitives
    security/          # Secret redaction, workspace path jail, command safety classifier, approval rules
    model-gateway/     # OpenRouter primary adapter + Groq/Gemini/local adapters, capabilities & routing modes
    agents/            # 15 specialized IDE agents + custom agent registry + legacy TYC bot bridge
    orchestrator/      # Persistent DAG task graph, dependency resolver, conflict locks, bounded budgets
    project-context/   # Repo indexer, architecture/decision memory, scoped retrieval
    file-system/       # Path-safe file ops, unified diffs, patch application, snapshot rollback
    runner/            # Restricted local command runner (+ Docker adapter interface), process & log manager
    browser-tools/     # Playwright verification runner, console/network/screenshot capture
    testing/           # Test runner & regression harness
    connectors/        # Full MCP client (initialize, tools/list, tools/call) & GitHub integration
  routes/
    api/               # Existing (/chat, /health, /workspace, /integrations) + modular NEXUS REST/SSE APIs
  components/
    ide/               # Monaco editor, explorer, terminal, bottom panel, right supervisor panel, resizable layout
    ...                # Preserved TYC views (ChatWindow, CrewRoom, GroupRoom, BotsFloor, SitesView, etc.)
migrations/            # Shared PGLite + Neon ordered SQL migrations (0002_workspace.sql, 0003_nexus_ide.sql...)
supabase/migrations/   # Supabase PostgreSQL + Auth RLS policies ready for zero-budget cloud deploy
.agents/               # Antigravity + Windsurf shared coordination rules, skills, and checklists
docs/                  # Detailed audit, test reports, architecture & release documentation
```

## 13. Development Milestone Plan (`M0` – `M13`)

| Milestone | Scope | Primary Deliverables | Exit Gate |
| --- | --- | --- | --- |
| **M0** | Repository Audit & Checkpoint | Secret cleanup, `.gitignore`, `.env.example`, Git `main` + `backup/pre-nexus-audit`, `docs/AUDIT.md`, `PROGRESS.md` | Verified audit & clean Git baseline |
| **M1** | Architecture & Security Foundations | `src/modules/{shared,security,model-gateway,agents,orchestrator}`, `migrations/0003_nexus_ide.sql`, `supabase/migrations/0001_nexus_core.sql`, docs (`ARCHITECTURE.md`, `SECURITY.md`, `DATABASE.md`), unit tests, lint cleanup | Typecheck, lint, PGLite migration test, and unit tests pass |
| **M2** | Premium IDE Workspace UI | Top bar, left rail, Monaco editor + tabs + explorer + diff viewer, right Supervisor panel, bottom Terminal/Problems/Tests panel, resizable layout + persisted preferences | Browser UI renders cleanly on desktop & mobile |
| **M3** | Authentication & Isolation | User registration/sign-in, project ownership, permission guards, Supabase RLS wiring + PGLite local user isolation | Auth tests + unauthorized access rejection verified |
| **M4** | OpenRouter & BYOK Model Gateway | OpenRouter live model fetch, capability registry, memory/session BYOK validation, smart/expert/budget/quality/fallback router, cost & token ledger | Live connection test + mocked/unit tests + secret redaction checks |
| **M5** | 15-Agent Runtime & Orchestrator | Server-side Supervisor + 14 specialist agents, structured message passing, DAG parallel scheduler, budgets, pause/resume/cancel | Multi-step plan execution & structured output validation pass |
| **M6** | Project Memory & Context Engine | Repo symbol/file indexer, scoped retrieval, architecture/decision memory, context compression | Scoped retrieval isolated per project/user |
| **M7** | Safe File System & Diff/Rollback | Atomic workspace reads/writes, global search/replace with preview, unified diff viewer, per-change rollback, user conflict detection | Path traversal & silent overwrite tests pass |
| **M8** | Local Companion Runner | Allowlisted execution API, streaming stdout/stderr, dependency install, process stop, timeout cleanup, Docker adapter interface | Build/test command streaming & command-policy blocks verified |
| **M9** | Live Preview & Browser QA | Integratedlocalhost/app preview, responsive viewports, Playwright automated verification, console/network & screenshot capture | End-to-end Playwright inspection verified |
| **M10** | Quality, Testing & Self-Repair Engine | Debugger root-cause loop, automated regression re-runs, independent Code Review & Security scan, internal benchmarks | Deliberate bug injected -> fixed -> verified |
| **M11** | Custom Agent Builder & MCP/GitHub | Visual agent CRUD/test/export, MCP tool assignment per agent, GitHub branch/diff/commit/PR with explicit push approval | Custom agent & scoped MCP execution tested |
| **M12** | Deployment Center (Cloudflare Free) | `DEPLOYMENT.md`, `wrangler`/Cloudflare Pages+Workers config checks, env validator, health probe, rollback guide | Config validation & health checks pass |
| **M13** | Public Beta Readiness | Run full Acceptance Matrix (TEST 1–20), independent Windsurf review prep, dependency/security audit, complete doc suite | All 20 acceptance tests verified or exact blockers documented |
