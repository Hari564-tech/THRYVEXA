# NEXUS IDE Architecture Audit & Gap Analysis ("One Prompt → Complete Application")

**Audit Date:** 2026-12-07  
**Workspace:** `d:\TYC OPUS OPENSOURCE`  
**Branch / Baseline:** `feat/nexus-v2` (following M0–M13 + V2 Production Blocker Hardening)  
**Target:** Autonomous "One Prompt → Complete Application" Builder (Milestones M1–M8)

---

## 1. Repository & Stack Inventory

| Layer | Detected Implementation | Location |
|---|---|---|
| Language & Compiler | TypeScript `^5.7.0` (`strict: true`), Node `v23.11.1` (`--experimental-strip-types` tests) | [tsconfig.json](file:///d:/TYC%20OPUS%20OPENSOURCE/tsconfig.json), [package.json](file:///d:/TYC%20OPUS%20OPENSOURCE/package.json) |
| Frontend UI | React `^19.2.0`, Tailwind CSS v4 (`@tailwindcss/vite`), Monaco Editor (`@monaco-editor/react`), Lucide React, Sonner, CMDK, Resizable Panels | [src/components/](file:///d:/TYC%20OPUS%20OPENSOURCE/src/components), [src/styles.css](file:///d:/TYC%20OPUS%20OPENSOURCE/src/styles.css) |
| Full-Stack Server & Routing | TanStack Start (`@tanstack/react-start`), TanStack Router (`src/routeTree.gen.ts`), Vite `v8.3.4`, Nitro (Vercel preset) | [src/router.tsx](file:///d:/TYC%20OPUS%20OPENSOURCE/src/router.tsx), [src/routes/](file:///d:/TYC%20OPUS%20OPENSOURCE/src/routes) |
| Database & Migrations | Dual PostgreSQL adapter: Neon/Supabase `pg.Pool` when `DATABASE_URL` is set, persistent disk PGLite (`.nexus-data/pglite`) locally | [src/lib/db.ts](file:///d:/TYC%20OPUS%20OPENSOURCE/src/lib/db.ts), [migrations/](file:///d:/TYC%20OPUS%20OPENSOURCE/migrations) |
| Authentication & Rate Limiting | Better Auth (`cookieCache: false`, DB-checked sessions), distributed DB rate limits (`ide_rate_limits`) | [src/lib/auth/server.ts](file:///d:/TYC%20OPUS%20OPENSOURCE/src/lib/auth/server.ts), [src/modules/security/rate-limit.server.ts](file:///d:/TYC%20OPUS%20OPENSOURCE/src/modules/security/rate-limit.server.ts) |
| Model Gateway (Current) | Direct `fetch` to Groq, Google Gemini, OpenRouter (BYOK `x-openrouter-key`), plus deterministic offline `cortex.ts` | [src/modules/model-gateway/executor.server.ts](file:///d:/TYC%20OPUS%20OPENSOURCE/src/modules/model-gateway/executor.server.ts), [src/lib/llm.server.ts](file:///d:/TYC%20OPUS%20OPENSOURCE/src/lib/llm.server.ts) |
| Agent Runtime | 15 typed agent definitions (`catalog.ts`), DB-backed DAG orchestration (`engine.server.ts`), legacy chat/crew modes | [src/modules/agents/catalog.ts](file:///d:/TYC%20OPUS%20OPENSOURCE/src/modules/agents/catalog.ts), [src/modules/orchestrator/engine.server.ts](file:///d:/TYC%20OPUS%20OPENSOURCE/src/modules/orchestrator/engine.server.ts) |
| Local Ollama Detected | Ollama REST API active on `http://127.0.0.1:11434` (`nemotron-3-super:cloud`, `YuriiFominYoung/grok-4.5:latest`, `YuriiFominYoung/fable-5:latest`) | Probe verified HTTP 200 |

---

## 2. Current Architecture Diagram

```mermaid
flowchart TD
  UI["React 19 IDE Shell (Monaco, Explorer, ChatComposer, Settings)"]
  API["TanStack Start API Routes (/api/chat, /api/orchestrator/runs, /api/runner, /api/ide-files, /api/settings)"]
  AUTH["Better Auth + Distributed Rate Limiter (PGLite / Postgres)"]
  ORCH["Orchestrator (engine.server.ts + dag.ts + runs.server.ts)"]
  CTX["Project Context (context.server.ts — SQL keyword LIKE + symbol regex)"]
  GW["Model Gateway (executor.server.ts — Groq / Gemini / OpenRouter BYOK only)"]
  FS["Workspace Writer (workspace-writer.server.ts — whole-file writes & ChangeSets)"]
  RUN["Restricted Runner (runner.server.ts — shell:false allowlist)"]
  QA["Playwright Browser QA (qa.server.ts)"]
  DB[("PGLite (.nexus-data/pglite) / Neon Postgres")]

  UI --> API
  API --> AUTH
  API --> ORCH
  API --> RUN
  ORCH --> CTX
  ORCH --> GW
  ORCH --> FS
  ORCH --> RUN
  API --> QA
  AUTH --> DB
  ORCH --> DB
  CTX --> DB
  FS --> DB
```

---

## 3. Existing 15 Agents Inventory & Reality Check

Defined in [src/modules/agents/catalog.ts](file:///d:/TYC%20OPUS%20OPENSOURCE/src/modules/agents/catalog.ts):

| # | Current ID & Name | Current Responsibility | How It Really Works Today | Target M1–M8 Role Mapping |
|---|---|---|---|---|
| 1 | `supervisor` (TYC Supervisor) | Orchestration lead | Calls LLM once to emit JSON tasks or falls back to a fixed 3-task DAG (`architect` → `backend` → `code-review`) | **1. Conductor (Orchestrator)** |
| 2 | `planner` (Kite Planner) | Requirements & dependency planning | Prompt-only LLM role; does not generate numbered `PRD.md` or enforce requirement traceability `coverage = 1.0` | **2. Requirements Analyst** & **4. Planner** |
| 3 | `architect` (Nexus Architect) | System & API design | Writes text or prose; lacks contract-first `contracts/openapi.yaml` & dependency ordering gates | **3. Architect** |
| 4 | `researcher` (Veda Research) | Docs & compatibility research | Static scoped retrieval / LLM completion; no dedicated semantic vector search tool | Merged/mapped alongside **Requirements / Docs** |
| 5 | `ui-ux` (Muse UI/UX) | Interface design specs | Prompt-only output or whole-file write; no structured `docs/UI_SPEC.md` gate | **5. UI/UX Designer** |
| 6 | `frontend` (Forge Frontend) | React/TS UI engineering | Returns `{ files: [{ path, content }] }` whole-file JSON blobs; no incremental `edit_file` tool loop | **9. Frontend Engineer** |
| 7 | `backend` (Anvil Backend) | API & business logic | Whole-file JSON writes via completion text; drifts from frontend calls without OpenAPI verification | **8. Backend Engineer** |
| 8 | `database` (Schema Guardian) | Postgres/SQL schemas | Whole-file JSON writes; not connected cleanly before backend via explicit `contracts/schema.*` phase | **6. Data Modeler** |
| 9 | `debugger` (Trace Debugger) | Root-cause analysis & patches | Used inside `repair-loop.server.ts` (`MAX_REPAIR_ITERATIONS = 3`) without convergence metric `|E_t| < |E_{t-1}|` or strategy escalation | **13. Debugger / Fixer** |
| 10 | `testing` (Verifier QA) | Unit/integration tests | Runs one command (`npm run typecheck` or `npm test`) without requirement-mapped test generation | **11. Test Engineer** |
| 11 | `browser` (DOM Inspector) | Playwright visual checks | Exists as prompt persona; Playwright QA (`qa.server.ts`) runs via separate API, not as a live agent tool | **12. Build/Runtime** + **Preview QA** |
| 12 | `security` (Sentinel Security) | AppSec audit | Static prompt + path/secret scanner; lacks full OWASP tool-driven audit workflow | **10. Security Engineer** |
| 13 | `code-review` (Independent Reviewer) | Diff & architecture audit | Text review or JSON `{ approved, criticalIssues }`; lacks automated contract consistency diff checker | **14. Code Reviewer** |
| 14 | `devops` (Relay DevOps) | Build & Cloudflare deploy | Marked human-approval gated; no interactive `start_process` / `read_process_logs` / `http_request` smoke tools | **7. API Designer** (or Build/Runtime bridge) |
| 15 | `documentation` (Scribe Docs) | README & docs | Prompt-only markdown generation; does not auto-maintain `PROJECT_MEMORY.md` & rolling summaries | **15. Docs & Memory Keeper** |

*Communication mechanism today:* Workers do **not** run tool-calling loops against a sandbox tool registry (`list_dir`, `edit_file`, `grep`, `run_command`, etc.). Instead, `engine.server.ts` builds one user message from upstream `resultSummary` strings (`slice`) and expects one completion containing JSON `{ summary, files }`.

---

## 4. Root Causes Why Large Multi-File Applications Fail Today

1. **Single-Pass / Coarse Prompt Execution**: Even with DAG orchestration, there is no Phase 0 Clarification → Phase 1 `PRD.md` (with requirement IDs) → Phase 2 Contract (`contracts/openapi.yaml`, `contracts/schema.*`) → Phase 3 Traceable Task Graph (`coverage = 1.0`). When JSON parsing fails or truncates, the supervisor drops to a generic 3-task fallback.
2. **Incomplete DAG Scheduling Math**: `dag.ts` validates cycles (DFS) and write-path locks (`maxConcurrency = 3`), **but lacks Kahn's topological readiness algorithm, critical-path priority ordering (`prio(v) = effort(v) + max prio(children)`), and task-size enforcement** (`est_tokens <= 0.4 * A`, `<= 5` files, `<= ~300` lines per call).
3. **No Vector Embeddings or Auto-Maintained Project Memory**: `context.server.ts` stores coarse notes and regex symbols in PGLite/Postgres and retrieves with SQL `LIKE` pattern matching. There are no chunked embeddings (`~400` tokens, `50` overlap via Ollama `/api/embed`), cosine similarity ranking, `PROJECT_MEMORY.md`, or `PROJECT_RULES.md`.
4. **Unbudgeted Context Truncation**: Context injection uses hardcoded character slices (`slice(0, 2000)`, `slice(0, 3000)`) instead of computed `A = C - S - O` knapsack packing (`score = 0.4*cos_sim + 0.3*dep_proximity + 0.2*recently_edited + 0.1*explicit`) or rolling summarization above `70%` of `A`.
5. **Missing Weighted Verification Pipeline**: `engine.server.ts` only runs `npm run typecheck` or `npm test` after `testing` tasks and does not orchestrate the full ordered gate pipeline (`install(1) → typecheck(2) → lint(1) → build(3) → unit_tests(3) → smoke(3) → runtime_health(3)`) with threshold `Q >= 0.9 * Q_max`.
6. **Whole-File Rewrites Instead of `edit_file` Patching**: Agents emit full `{ path, content }` JSON files, risking truncation bugs, lost code, and JSON escaping syntax errors inside model completions rather than calling targeted `edit_file(path, search, replace)` tools.
7. **Missing Convergence Repair, Exponential Backoff, & Loop Protection**: Retries in `executor.server.ts` only wait 150ms–300ms (max 1 retry per endpoint); there is no `min(30s, 1s*2^k) + jitter` backoff, no repeated-tool-call loop detector (`>2` identical calls in 10 steps), and no error-count convergence check (`|E_t| < |E_{t-1}|` with 4-step escalation).
8. **Frontend / Backend Contract Drift**: No `contracts/openapi.yaml` source of truth or automated static verification ensuring every frontend API call matches a defined & implemented backend route (`calls_in_frontend - endpoints_defined = ∅`, `endpoints_defined - endpoints_implemented = ∅`).
9. **No Ollama Local Model Integration**: No `LLMProvider` abstraction, no `OllamaProvider` (`/api/tags`, `/api/show`, `/api/chat`, `/api/embed`, `/api/pull`), no JSON-schema tool-calling fallback for non-tool local models, and no `Models & Ollama` Settings view.

---

## 5. Gap Matrix vs. Target Architecture (Milestones M1–M8)

| Milestone | Scope | Status Before Upgrade | Required Additions |
|---|---|---|---|
| **M1** | Audit + `LLMProvider` + `OllamaProvider` + Settings UI | `executor.server.ts` hardcoded to OpenRouter/Groq/Gemini | `LLMProvider` interface, `OllamaProvider`, tool-call JSON fallback, backend `/api/ollama/*` routes, `Models & Ollama` Settings tab persisted in DB |
| **M2** | Tool Layer + `edit_file` + Process Manager + DB Events | File writer/runner routes exist separately | Strict JSON-schema tool registry (`list_dir`, `read_file`, `glob`, `grep`, `write_file`, `edit_file`, `delete_file`, `move_file`, `run_command`, `start_process`, `read_process_logs`, `stop_process`, `http_request`, `search_code`, `ask_user`, `update_plan`) |
| **M3** | Permission Engine + Approval UI + Checkpoints + Audit Log | Basic approval boolean on runner & `devops` tasks | Modes (`Ask`, `Plan`, `Auto-accept edits`, `Full auto`), `Tool(pattern)` rule engine (`deny > ask > allow`), risk badges, diff/hunk approval card + shortcuts, Git shadow/checkpoint rewind & undo |
| **M4** | Conductor + Intake/PRD/Architect/Planner + Plan Review | Single supervisor JSON pass | Phases 0–4 state machine, numbered PRD & `R` traceability (`coverage = 1.0`), critical-path DAG validator, interactive Plan Review UI |
| **M5** | Scheduler + Token Knapsack Packer + Ollama Embeddings | Fixed 3-worker DAG + char slices | `score(i)` knapsack packer (`A = C - S - O`), 70% rolling summarization, Ollama `nomic-embed-text` vector index by SHA-256 hash |
| **M6** | Contract-First Spec Builders + Contract Checker | Independent unverified frontend/backend generation | Role-specialized tool-using builders wired to `contracts/openapi.yaml` & `contracts/schema.*` + AST/fetch contract checker |
| **M7** | Weighted Gates + Convergence Repair + Verification UI | Basic `repair-loop.server.ts` (3 tries) | 7-gate score `Q`, `|E_t| < |E_{t-1}|` + stagnation escalation (`T_max = 6`), loop detector, live Preview console overlay + Verification Dashboard |
| **M8** | Docs/Memory Keeper + Polish + E2E Acceptance App | Static `README.md` only | Auto-maintained `PROJECT_MEMORY.md`, editable `PROJECT_RULES.md`, `/rewind` & `/mode` slash commands, full 60+ file / 25+ task acceptance run + `docs/USAGE.md` |
