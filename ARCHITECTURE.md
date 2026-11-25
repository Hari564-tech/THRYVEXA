# NEXUS IDE Architecture (Built on TYC AI)

NEXUS IDE evolves the existing **TYC AI (`Traya Yukti Core`)** workspace inside this repository using an incremental, non-destructive architecture built on TanStack Start, React 19, Vite 8, Nitro, Tailwind CSS v4, and PostgreSQL (local PGLite fallback + Neon/Supabase Postgres).

## 1. Execution Model: Local-First + Cloud-Hosted

- **Control Plane & UI**: TanStack Start web application (`src/routes/`, `src/components/`) supporting existing TYC rooms (`ChatWindow`, `CrewRoom`, `GroupRoom`, `BotsFloor`, `SitesView`, `KnowledgeHub`, `ProjectsView`) alongside modular NEXUS IDE subsystems under `src/modules/`.
- **Long-Running Execution Split**: Serverless web functions (Vercel/Cloudflare Workers) have strict request timeouts; autonomous coding, builds, tests, and Playwright inspections run against persistent database task state (`ide_agent_runs`, `ide_tasks`, `ide_execution_events`) coordinated with the local companion workspace runner rather than blocking short-lived serverless handlers.

## 2. Module Boundaries (`src/modules/`)

```mermaid
flowchart LR
  UI["React IDE & TYC UI (src/components)"] --> API["TanStack Start API Routes (src/routes/api)"]
  API --> GW["Model Gateway (src/modules/model-gateway)"]
  API --> ORCH["DAG Orchestrator (src/modules/orchestrator)"]
  ORCH --> AGENTS["15 Specialized Agents (src/modules/agents)"]
  AGENTS --> SEC["Security Guardrails (src/modules/security)"]
  SEC --> DB["Dual DB Layer (src/lib/db.ts + migrations)"]
  GW --> OR["OpenRouter BYOK (api/v1)"]
  GW --> FB["Groq / Gemini / Local Cortex Fallback"]
```

| Module | Current Milestone Status | Responsibility |
| --- | --- | --- |
| `src/modules/shared/contracts.ts` | Implemented & tested (M1) | Zod schemas & canonical contracts for projects, file diffs, change sets, command results, approvals, and verification states |
| `src/modules/security/` | Implemented & tested (M1) | Secret redaction (`redactSecrets`), workspace path jail (`resolveSafeWorkspacePath`, `isProtectedWorkspacePath`), command policy tiers (`classifyCommand`) |
| `src/modules/model-gateway/` | Contracts & router implemented (M1); live OpenRouter API pending M4 | Provider-independent interface, OpenRouter base URL, capability checks, `smart/expert/budget/quality/fallback` selector, USD cost estimator |
| `src/modules/agents/` | 15-agent catalog & legacy bot bridge implemented (M1); tool-calling runtime pending M5 | Complete registry for Supervisor, Planner, Architect, Research, UI/UX, Frontend, Backend, Database, Debugger, Testing, Browser, Security, Code Review, DevOps, Docs |
| `src/modules/orchestrator/` | Pure DAG validator, conflict scheduler & budget guard implemented (M1); server runner pending M5 | Cycle detection, topological order, file-lock conflict prevention, iteration/token/cost budget caps, verification stage rollup |

## 3. Verification Distinction

NEXUS IDE enforces explicit stage separation (`src/modules/shared/contracts.ts`, `src/modules/orchestrator/dag.ts`):
`planned` -> `generated` -> `executed` -> `tested` -> `verified` (plus `failed` / `blocked`). Code is never reported as verified merely because a model returned text or generated a file.
