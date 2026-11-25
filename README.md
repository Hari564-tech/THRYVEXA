# NEXUS IDE (built on TYC AI)

Open-source, local-first + cloud-ready autonomous multi-agent AI development environment evolving directly from the **TYC AI (`Traya Yukti Core`)** repository.

> Current Status: **Milestone 0 (Audit & Checkpoint) Complete · Milestone 1 (Architecture, Security Boundaries & Schema) Active**.  
> See [PROGRESS.md](PROGRESS.md) and [docs/AUDIT.md](docs/AUDIT.md) for verified capabilities and remaining beta milestones.

## Implemented Capabilities Today

- **Multi-Bot Chat & Streaming SSE**: 10 TYC bots (`TYC`, `Veda`, `Forge`, `Anvil`, `Kite`, `Scribe`, `Lens`, `Sentinel`, `Muse`, `Relay`) streaming via Groq (`openai/gpt-oss-120b`, `qwen/qwen3.8-27b`) and Gemini (`gemini-3.5-flash`) with offline deterministic fallback (`src/lib/cortex.ts`).
- **Crew Board & Group Room**: Multi-lane collaboration with shared artifacts, task checklist cycling, and single-file website generation + responsive `<iframe srcDoc>` preview (`src/components/GroupRoom.tsx`, `src/components/CrewRoom.tsx`, `src/components/WebsitePreview.tsx`).
- **NEXUS IDE Core Modules (`src/modules/`, Milestone 1)**:
  - `security/`: Credential redaction (`redactSecrets`), canonical workspace path jail (`resolveSafeWorkspacePath`), protected-file guards, and tiered command classification (`classifyCommand`).
  - `agents/`: Typed schemas and prompts for all 15 specialized agents (Supervisor, Planner, Architect, Researcher, UI/UX, Frontend, Backend, Database, Debugger, Testing, Browser, Security, Code Review, DevOps, Documentation) + compatibility bridge for existing TYC bots.
  - `orchestrator/`: Cycle-checked DAG planner, file write-lock conflict detector, iteration/token/cost budget caps, and multi-stage verification accounting (`planned -> generated -> executed -> tested -> verified`).
  - `model-gateway/`: OpenRouter-ready provider abstraction, model capability filtering, and `smart/expert/budget/quality/fallback` routing.
- **Database Migrations**: Local PGLite / PostgreSQL schemas in `migrations/0002_workspace.sql` and `migrations/0003_nexus_ide.sql`, plus Supabase RLS schema in `supabase/migrations/0001_nexus_core.sql`.

## Tech Stack

- **Frontend**: React 19, TypeScript, TanStack Start / Router, Vite 8, Tailwind CSS v4, Zustand, Zod, Lucide Icons
- **Server / DB**: Node.js (`v22+`), Nitro (`vercel` preset), PGLite (zero-config local WASM Postgres), `pg` (Neon / Supabase Postgres)
- **QA & Tooling**: Node test runner, ESLint, Prettier, Playwright Chromium

## Quick Start (Local Development)

1. Copy `.env.example` to `.env` and populate your own API keys (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run development server (port `8080`):
   ```bash
   npm run dev
   ```
4. Verify types, lint, tests, and production build:
   ```bash
   npm run typecheck
   npm run lint
   npm test
   npm run build
   ```

## Documentation Index

- [docs/AUDIT.md](docs/AUDIT.md) — Full 13-point evidence-based repository audit and gap analysis
- [ARCHITECTURE.md](ARCHITECTURE.md) — Modular system architecture and verification stages
- [SECURITY.md](SECURITY.md) — BYOK policy, path containment, command policy, and RLS design
- [DATABASE.md](DATABASE.md) — Dual PGLite/PostgreSQL schema and Supabase RLS strategy
- [PROGRESS.md](PROGRESS.md) — Milestone-by-milestone completion and test evidence tracker
- [CHANGELOG.md](CHANGELOG.md) — Engineering changelog
