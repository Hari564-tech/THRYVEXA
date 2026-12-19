# THRYVEXA — Production Agentic Desktop IDE

> **Build Beyond Limits.** · **Powered by Traya Yukti Core**

**THRYVEXA v2** is a desktop-native and web-capable autonomous **Agentic IDE** built with **Electron 45 + TanStack Start + Nitro + React 19 + Tailwind CSS v4 + PostgreSQL / PGLite**. It plans, edits, previews, tests, verifies, and deploys full-stack web applications end-to-end with zero generic AI templates, zero simulated tool stubs, and native protocol implementations across Model Routing, MCP, Plugins, and Cloud Deployments.

---

## Architecture Highlights

### 1. Pure Multi-Agent Execution Engine & Custom Agent Studio
- **15 Specialized Built-In Agents (`src/modules/agents/catalog.ts`)**: `supervisor`, `planner`, `architect`, `researcher`, `ui-ux`, `frontend`, `backend`, `database`, `debugger`, `testing`, `browser`, `security`, `code-review`, `devops`, and `documentation`.
- **Autonomous DAG Orchestrator (`src/modules/orchestrator/`)**: Dependency-locked execution, write-path conflict detection, budget enforcement, structured single-retry planner JSON repair (zero hardcoded fallback DAGs), and per-task model assignment (`ide_tasks.model_id`).
- **Loop Engine & Self-Verification (`src/modules/loop-engine/`, `src/modules/verifier/`)**: 11-phase durable state machine with `runProjectVerification()` (`typecheck`, `lint`, `test`, `build`, static security guard) and bounded automated repair + independent review loops.
- **Full-Stack Scaffolding Blueprints & Security Guard (`src/modules/agent-runtime/scaffolder-guard.server.ts`)**: Blueprints for Next.js App Router, TanStack Start, Express + PostgreSQL, and Vite + React SPA, with automated checks for hardcoded live keys, `eval`/`new Function`/`exec`, SQL interpolation, missing Zod validation, and unauthenticated mutating endpoints.
- **Custom Agent Studio (`src/components/ide/CustomAgentBuilder.tsx`, `/api/agents/custom`, `/api/agents/custom/run`)**: Create, edit, version, roll back, and run custom agents with system prompts, `AGENTS.md` rules, assigned skills, bound MCP servers, capability permissions, temperature/maxTokens, and model routing.

### 2. `AGENTS.md` Standard & Hot-Loadable Skills Registry
- **Workspace Instructions (`src/modules/skills/agents-md.server.ts`)**: Discovers `AGENTS.md` and `AGENT.md` within 2 directory levels via `resolveSafeWorkspacePath()`, wrapping them in `[UNTRUSTED_WORKSPACE_INSTRUCTIONS]` delimiters against prompt injection.
- **6 Bundled Engineering & Design Skills (`skills/*/SKILL.md`)**:
  - `ui-ux-precision` — 4px/8px grid, modular typography, WCAG AA contrast, 60fps critically damped spring physics
  - `fullstack-architecture` — modular full-stack scaffolding & layering
  - `api-database-engineering` — Zod validation, parameterized SQL, dual PGLite/PostgreSQL migrations
  - `security-hardening` — AES-256-GCM vault, secret redaction, SSRF/path guards, HITL approval gates
  - `testing-verification` — real unit/integration tests and deterministic checks
  - `deployment-ops` — Vercel, Netlify, Cloudflare, Docker, and GitHub CI workflows
- **Hot-Loading (`src/modules/skills/registry.server.ts`)**: Precedence across packaged resources (`process.resourcesPath/skills`), repo `skills/`, workspace `.thryvexa/skills/` & `.agents/skills/`, and user `~/.thryvexa/skills/`, with debounced `fs.watch` reloading and `ide_skills` DB toggles.

### 3. Universal Streaming Model Router & Native Ollama Lifecycle
- **Native Streaming Parsers (`src/modules/model-gateway/stream.server.ts`)**: Zero external AI SDK. Supports OpenAI, Anthropic, Google Gemini, xAI (Grok), DeepSeek, Groq, Mistral, Together AI, Fireworks AI, Perplexity, Cohere, OpenRouter/OmniRouter-compatible endpoints, custom OpenAI-compatible base URLs, and local **Ollama**.
- **Routing & Hybrid Fallback**: Per-task (`ide_tasks.model_id`) → per-agent (`customAgent.modelId`) → role (`roleModels`) → default resolution with `auto`, `hybrid`, `local_only`, and `cloud_only` fallback policies.
- **Ollama Lifecycle (`src/modules/model-gateway/ollama.server.ts`, `/api/ollama`)**: Auto-detects `/api/version`, `/api/tags`, and `/api/ps` (loaded VRAM models), streams `/api/pull` progress, and supports `DELETE /api/delete`.

### 4. Real MCP Client & Sandboxed Plugin SDK
- **MCP Client (`src/modules/integrations/mcp-client.server.ts`)**: Genuine native implementations for `stdio` (pooled via `McpStdioPool` with scrubbed env, ring-buffered `stderr` logs, 10-min idle reaper), `sse`, and `streamable_http` transports supporting `initialize`, `tools/list`, `tools/call`, `resources/*`, and `prompts/*`. Includes SSRF guards (`allow_localhost` opt-in; link-local/metadata `169.254.0.0/16` always blocked).
- **Sandboxed Plugin SDK (`src/modules/plugins/`)**: Real adapters for **WhatsApp** (Meta Business Cloud API + HMAC-SHA256 webhook verification), **Email** (raw Node TLS/STARTTLS SMTP, native IMAP4rev1, Gmail OAuth2), **Slack** (Web API & webhooks), **GitHub** (REST v3), and custom HMAC-signed webhooks/REST connectors.
- See [docs/PLUGINS_AND_MCP.md](docs/PLUGINS_AND_MCP.md) for full configuration and security details.

### 5. Desktop Workbench, Embedded Browser & Real Deployment Engine
- **Workbench UI**: Monaco editor (`MonacoPane`), file explorer (`ExplorerPane`), persistent multi-tab pure-Node terminal (`session-manager.server.ts` with 500-line ANSI buffer and HITL gating on Level >= 3 commands), unified diff/patch viewer (`DiffReviewPanel`).
- **Embedded Live Preview Browser (`PreviewBrowserPanel.tsx`, `electron/preview.ts`)**: Isolated Electron `WebContentsView` (`persist:thryvexa-preview`) with console & network inspection, z-order coordination for modals, plus sandboxed iframe fallback in web mode and Playwright Browser QA (`/api/browser-qa`).
- **Real Deployment Engine (`src/modules/deploy/`)**: Real HTTP/CLI deployment adapters for **Vercel**, **Netlify**, **Cloudflare Pages/Workers**, **Docker** (hardened multi-stage non-root Dockerfile), and **GitHub** (Actions workflow generation, dispatch & run status), with AES-256-GCM encrypted per-project environment variables (`ide_project_env_vars`) and mandatory HITL gating for production deployments.

### 6. Authentication, Encrypted Secret Vault & Execution Safety
- **Authentication (`src/lib/auth/`)**: Better Auth email/password sessions + direct Google & GitHub OAuth buttons (configured via env vars), fail-closed `requireApiUser()` guards, and owner-scoped database queries.
- **Secret Vault (`src/modules/security/vault.server.ts`, `electron/vault.ts`)**: `v2:` AES-256-GCM encryption at rest backed by Electron `safeStorage` OS keychain (`<userData>/vault.key.enc`) on Desktop, with graceful `0o600` local keyfile fallback on headless hosts. Zero plaintext secrets in `localStorage`, DB columns, or logs.
- **Global HITL Approval Gate (`ApprovalGateModal.tsx`, `src/modules/security/approvals.server.ts`, `/api/approvals`)**: Blocks destructive file ops, Level >= 3 shell commands, outbound plugin messages, mutating MCP tools (per policy), and production deployments until explicitly approved.

### 7. Precision UI/UX & Motion Tokens
- Strict **4px/8px spatial grid** (`--space-1`..`--space-8`), modular typographic scale (`--text-xs`..`--text-2xl`), `tabular-nums` metrics, WCAG AA contrast across dark obsidian and light themes, and critically damped 60fps spring curves (`--ease-spring: cubic-bezier(0.22, 1, 0.36, 1)`) honoring `prefers-reduced-motion`.

---

## Setup & Development

### Prerequisites
- **Node.js 22+** (Node 23+ supported with `--experimental-strip-types`)
- **npm 10+**
- Optional: **Ollama** installed locally for offline/hybrid inference

### Installation & Local Dev

```bash
# 1. Copy environment template (never commit .env)
cp .env.example .env

# 2. Install dependencies
npm install

# 3. Start web dev server (http://127.0.0.1:8080)
npm run dev

# 4. Or launch live Electron + Vite desktop IDE
npm run desktop:dev
```

### Verification Commands

```bash
# Typecheck web & Electron main/preload
npm run typecheck
npx tsc -p electron/tsconfig.json --noEmit

# Lint & auth invariant checks
npm run lint
npm run check:auth

# Run full unit, integration & acceptance test suite (M1-M6)
npm test

# Production web build & DB migration
npm run build

# Standalone Electron + Nitro desktop build & packaging
npm run desktop:build
npm run desktop:package   # Unpacked directory in dist-electron/
npm run desktop:dist      # Native installer (.exe / .dmg / .AppImage)
```

---

## Documentation Index

- [AGENTS.md](AGENTS.md) — Engineering standard, architecture conventions, and security rules for agents and contributors
- [docs/PLUGINS_AND_MCP.md](docs/PLUGINS_AND_MCP.md) — MCP transport configuration (`stdio`/`sse`/`streamable_http`) & Sandboxed Plugin SDK guide
- [docs/DESKTOP_ARCHITECTURE.md](docs/DESKTOP_ARCHITECTURE.md) — Electron shell, embedded Nitro backend lifecycle, `safeStorage` vault, and `WebContentsView` preview
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Real deployment pipelines (Vercel, Netlify, Cloudflare, Docker, GitHub) & encrypted env vars
- [SECURITY.md](SECURITY.md) — Vault encryption, secret redaction, path containment, SSRF guards, command policy, and HITL design
- [ARCHITECTURE.md](ARCHITECTURE.md) — Modular runtime architecture overview
- [DATABASE.md](DATABASE.md) — Dual PGLite / PostgreSQL schema (`migrations/0001..0007`) and RLS policies
