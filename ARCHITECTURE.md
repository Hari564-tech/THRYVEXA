# NEXUS IDE Architecture (Built on TYC AI)

NEXUS IDE evolves the **TYC AI (`Traya Yukti Core`)** workspace inside this repository using an incremental, non-destructive architecture built on TanStack Start, React 19, Vite 8, Nitro, Tailwind CSS v4, Monaco Editor, Better Auth, and dual PostgreSQL (embedded PGLite locally + Neon/Supabase Postgres in cloud deployment).

## 1. Execution Model: Local-First + Cloud-Hosted

- **Control Plane & UI**: TanStack Start web application (`src/routes/`, `src/components/`) preserving existing TYC rooms (`ChatWindow`, `CrewRoom`, `GroupRoom`, `BotsFloor`, `SitesView`, `KnowledgeHub`, `ProjectsView`) alongside the full dark IDE shell (`TopNav`, `ExplorerPane`, `MonacoPane`, `BottomPanel`, `RightIntelligencePanel`, `CustomAgentBuilder`, `GitSyncPanel`, `DeployReadinessPanel`).
- **Long-Running Execution Split**: Autonomous coding loops, restricted terminal verification, self-correction builds, and Playwright QA runs persist task state (`ide_agent_runs`, `ide_tasks`, `ide_execution_events`, `ide_change_sets`, `ide_audit_logs`) cleanly across SSE streams and local companion APIs rather than coupling to fragile synchronous HTTP timeouts.

## 2. Module Boundaries (`src/modules/`)

```mermaid
flowchart LR
  UI["React IDE & Monaco UI (src/components)"] --> API["Auth-Guarded API Routes (src/routes/api)"]
  API --> GW["Model Gateway (src/modules/model-gateway)"]
  API --> ORCH["DAG Orchestrator & Repair Loop (src/modules/orchestrator)"]
  API --> CTX["Project Context & Memory (src/modules/project-context)"]
  API --> FS["Atomic Workspace Writer & Reader (src/modules/file-system)"]
  API --> RUN["Restricted Runner, QA & Git (terminal, browser-tools, git, deploy)"]
  ORCH --> AGENTS["15 Built-In + Custom Agents (src/modules/agents)"]
  AGENTS --> SEC["Security Guardrails (src/modules/security)"]
  SEC --> DB["Dual DB Layer (src/lib/db.ts + migrations)"]
  GW --> OR["OpenRouter BYOK (api/v1)"]
  GW --> FB["Groq / Gemini / Local Cortex Fallback"]
```

| Module | Status | Responsibility |
| --- | --- | --- |
| `src/modules/shared/contracts.ts` | Implemented & tested | Zod schemas & canonical contracts for projects, file diffs, change sets, command results, approvals, and verification states |
| `src/modules/security/` | Implemented & tested | Secret redaction (`redactSecrets`), canonical workspace path jail (`resolveSafeWorkspacePath`), `classifyCommand`, Better Auth `requireApiUser` guards |
| `src/modules/projects/` | Implemented & tested | Strictly user-scoped DB CRUD (`ide_projects`, `ide_project_members`) with cross-tenant `403` isolation |
| `src/modules/model-gateway/` | Implemented & tested | Live OpenRouter `/api/v1/models` normalizer, `/api/v1/key` validator, session-only BYOK forwarding, retry/fallback chain, USD cost estimator |
| `src/modules/agents/` | Implemented & tested | 15 built-in specialized agents + legacy TYC bridge + DB-versioned Custom Agents (`ide_agents`, `ide_agent_versions`, `ide_agent_tool_permissions`) |
| `src/modules/orchestrator/` | Implemented & tested | DAG planner, file-lock scheduler, budget caps, SSE runtime engine, and bounded (`MAX_REPAIR_ITERATIONS=3`) Debugger + independent Security/Code Review loop |
| `src/modules/project-context/` | Implemented & tested | TypeScript/JS/SQL/Markdown symbol indexer, secret-redacted `ide_project_memory`, scope-filtered context retrieval |
| `src/modules/file-system/` | Implemented & tested | Path-guarded workspace reader + atomic writer with SHA-256 optimistic conflict checks (`409`), unified diffs, and `ide_change_sets` rollback |
| `src/modules/terminal/` | Implemented & tested | Policy-enforced local command runner, env secret scrubbing, output redaction, diagnostic parsing, audit logs |
| `src/modules/browser-tools/` | Implemented & tested | SSRF-guarded Playwright QA across desktop (`1280×800`) and mobile (`390×844`) viewports |
| `src/modules/integrations/` & `src/modules/git/` | Implemented & tested | SSRF-guarded JSON-RPC MCP `tools/list` & approval-gated `tools/call`; safe Git commit + approval-gated push/PR operations |
| `src/modules/deploy/` | Implemented & tested | Cloudflare Free `wrangler.toml`, Supabase RLS & `.env.example` readiness scanner, live `src/` secret scan, `/api/health` probe |

## 3. Verification Distinction

NEXUS IDE enforces explicit stage separation (`src/modules/shared/contracts.ts`, `src/modules/orchestrator/dag.ts`):
`planned` -> `generated` -> `executed` -> `tested` -> `verified` (plus `failed` / `blocked`). Verification commands execute directly via restricted runner or repair verification checks before marking tasks verified.
