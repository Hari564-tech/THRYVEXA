# THRYVEXA — Autonomous AI Development Platform

> **Build Beyond Limits.**  
> **Powered by Traya Yukti Core**

Open-source, local-first + desktop-native autonomous multi-agent AI engineering workstation evolving directly from the **TYC AI (`Traya Yukti Core`)** platform.

> Current Status: **Public Beta Candidate (`M0`–`M13` Complete)**.  
> See [PROGRESS.md](PROGRESS.md), [CHANGELOG.md](CHANGELOG.md), and [docs/AUDIT.md](docs/AUDIT.md) for milestone verification logs.

## Implemented Capabilities (`M0`–`M13`)

- **Authentication & Multi-Tenant Project Isolation (`M3`)**: Better Auth email/password sessions (`/login`, `/api/auth/$`), `requireApiUser` guards, `ide_projects` ownership checks (`401`/`403`), and Supabase Row Level Security (`supabase/migrations/0001_nexus_core.sql`).
- **OpenRouter BYOK & Multi-Provider Model Gateway (`M4`)**: Live OpenRouter `/api/v1/models` catalog normalization, `/api/v1/key` validation, session-memory BYOK header forwarding (`x-openrouter-key` — zero DB/`localStorage` persistence), automatic retry/fallback chain (`groq-gpt-120b`, `groq-qwen-27b`, `gemini-flash`, OpenRouter slugs), and per-call USD cost accounting.
- **15-Agent Server DAG Runtime & Streaming SSE (`M5`)**: Supervisor decomposition + 15 specialized agents (`supervisor`, `planner`, `architect`, `researcher`, `ui-ux`, `frontend`, `backend`, `database`, `debugger`, `testing`, `browser`, `security`, `code-review`, `devops`, `documentation`), file write locks, dependency scheduling, human approval pausing/resumption, and live `Plan`/`Activity`/`Approvals`/`History` UI (`RightIntelligencePanel`), preserving all legacy TYC rooms (`ChatWindow`, `CrewRoom`, `GroupRoom`, `BotsFloor`, `SitesView`).
- **Project Memory & Symbol Indexing (`M6`)**: Language-aware symbol extraction (`TypeScript`/`JS`/`SQL`/`Markdown`), DB-persisted file indexing (`ide_project_files`), secret-redacted scoped memory (`ide_project_memory`), and token-budgeted context retrieval filtered by agent scope (`/api/context/memory`, `KnowledgeHub`).
- **Atomic File Operations & Rollback (`M7`)**: Path-guarded workspace writes (`resolveSafeWorkspacePath`), `.env`/`.git`/`.grok` blocks, SHA-256 optimistic conflict checks (`409`), line-level unified diffs, persistent `ide_change_sets` rollback history, and local Monaco Editor (`Save`, `Diff`, `Rollback`, `+ New File`).
- **Restricted Local Companion Runner (`M8`)**: `classifyCommand` policy (`allow` / `approval_required` / `block`), env secret scrubbing before child spawn, `stdout`/`stderr` secret redaction, timeout/byte caps, TypeScript/generic diagnostic parsing, `ide_audit_logs`, `/api/runner`, and `BottomPanel` Terminal execution.
- **SSRF-Guarded Playwright Browser QA (`M9`)**: Loopback/public-HTTPS/`srcDoc` Playwright audits checking Desktop (`1280×800`) + Mobile (`390×844`) horizontal overflow, DOM visibility, console/page/network errors, basic a11y checks, and screenshot thumbnails (`/api/browser-qa` + `Preview -> Run QA`).
- **Bounded Debugger Self-Correction & Security Review Loop (`M10`)**: Reproducible command failure -> `debugger` diagnosis & minimal patch -> atomic `ide_change_sets` write -> immediate re-verification -> independent `code-review` & security verdict with automatic rollback on critical issues (`/api/orchestrator/repair`).
- **Custom Agents, Live MCP Tools & Git/GitHub Sync (`M11`)**: Versioned custom agents (`ide_agents`, `ide_agent_versions`, `ide_agent_tool_permissions`) with `403` isolation, SSRF-safe HTTPS JSON-RPC MCP `initialize` + `tools/list` + approval-gated `tools/call`, and local Git commit + approval-gated push/PR controls (`/api/agents/custom`, `/api/mcp/tools`, `/api/git`).
- **Zero-Budget Cloudflare & Supabase Deployment Center (`M12`)**: Free-tier Cloudflare Pages (`wrangler.toml`), Supabase RLS parity, `.env.example` validator, live `src/` secret leak scanner, live `/api/health` probe, and rollback checklist (`/api/deploy/readiness`, [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).

## Tech Stack

- **Frontend**: React 19, TypeScript, TanStack Start / Router, Vite 8, Tailwind CSS v4, Monaco Editor, Zustand, Zod, Lucide Icons
- **Server / DB**: Node.js (`v22+`), Nitro (`vercel` preset), PGLite (zero-config local WASM Postgres), `pg` (Neon / Supabase Postgres), Better Auth
- **QA & Tooling**: Node test runner (`--experimental-strip-types`), ESLint, Prettier, Playwright Chromium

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
4. Verify production build, types, lint, and full automated test suite:
   ```bash
   npm run build
   npm run typecheck
   npm run lint
   npm test
   ```
   - `npm test` runs all 24 application unit and integration suites via `scripts/run-tests.mjs`.
   - `npm run test:scripts` executes the inherited upstream starter-template harness self-tests (which assert an unconfigured starter with `VITE_AUTH_ENABLED=false` and empty `migrations/` rather than THRYVEXA's auth-enabled configuration).

## Documentation Index

- [docs/AUDIT.md](docs/AUDIT.md) — Full 13-point evidence-based repository audit and gap analysis
- [docs/DESKTOP_ARCHITECTURE.md](docs/DESKTOP_ARCHITECTURE.md) — Electron Desktop architecture, embedded backend lifecycle, and `userData` persistence
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Zero-budget Cloudflare Pages Free + Supabase RLS deployment & rollback guide
- [ARCHITECTURE.md](ARCHITECTURE.md) — Modular system architecture and verification stages
- [SECURITY.md](SECURITY.md) — BYOK policy, path containment, SSRF guards, command policy, and RLS design
- [DATABASE.md](DATABASE.md) — Dual PGLite/PostgreSQL schema and Supabase RLS strategy
- [PROGRESS.md](PROGRESS.md) — Milestone-by-milestone completion and test evidence tracker
- [CHANGELOG.md](CHANGELOG.md) — Engineering changelog

---

## Desktop Application (Standalone Installable Builds)

**THRYVEXA** ships as a standalone desktop application powered by Electron + an automatically managed embedded Nitro Node backend (`ELECTRON_RUN_AS_NODE=1`) + local PGLite persistence inside the OS application data directory (`%APPDATA%\THRYVEXA` on Windows). End users do **not** need Node.js, npm, browsers, or terminals to run the installed desktop app.

### Installing THRYVEXA (End Users)

#### Windows (`.exe`)
1. Download **`THRYVEXA-Setup-<version>-x64.exe`** (NSIS installer built on Windows via `npm run desktop:dist`) from GitHub Releases.
2. Double-click the executable.
   - **Unsigned build notice:** Local/community builds are unsigned by default unless release signing secrets are supplied in CI. If Windows SmartScreen displays *"Windows protected your PC"*, click **More info** -> **Run anyway**.
3. Complete the installer wizard (creates Start Menu and Desktop shortcuts and allows custom installation directory selection).
4. Launch **THRYVEXA** directly from the Desktop or Start Menu icon. An animated THRYVEXA splash reveal runs while the embedded backend and local database initialize on a private loopback port (`127.0.0.1`).

#### macOS (`.dmg`) & Linux (`.AppImage` / `.deb`)
- Configuration targets are defined cleanly in [electron-builder.yml](electron-builder.yml) and the CI matrix template [docs/ci/release-desktop.yml](docs/ci/release-desktop.yml) (copy to `.github/workflows/release-desktop.yml` in a repo authorized with GitHub `workflow` scope) for native GitHub Actions runners (`macos-latest`, `ubuntu-latest`).
- On Linux: `chmod +x THRYVEXA-<version>-x64.AppImage && ./THRYVEXA-<version>-x64.AppImage` or `sudo apt install ./THRYVEXA-<version>-x64.deb`.

### First Launch, Workspaces & API Keys
1. On first launch after installation, the **Welcome to THRYVEXA** animated onboarding modal guides you through local runtime checks, workspace folder selection (`Open Folder...`), and model setup.
2. **Offline local models (Ollama):** Install Ollama locally, then verify connection under **Settings -> Models & Ollama**.
3. **Cloud models / OpenRouter BYOK / Groq / Gemini:** Configure OpenRouter BYOK under **Settings -> API Keys (BYOK)** or set environment keys in your user data `.env` file.
4. **Opening a local project:** Click **Open Folder** in Explorer, **File -> Open Folder...** (`Ctrl+O` / `Cmd+O`), or pick from **File -> Open Recent**.

### Updating, Uninstalling & Troubleshooting
- **Checking for updates:** Open **Settings -> Desktop & Updates** (or **Help -> Check for Updates...**). Updates check GitHub Releases and prompt before downloading/restarting.
- **Uninstalling (Windows):** Use **Settings -> Apps -> Installed apps -> THRYVEXA -> Uninstall**. By default (`deleteAppDataOnUninstall: false`), your local database, workspaces, and logs under `%APPDATA%\THRYVEXA` are preserved safely.
- **Troubleshooting & Logs:**
  - If the backend fails to boot, the **THRYVEXA Engine Recovery** window displays backend diagnostic output alongside **Retry & Restart Backend**, **Open Logs Folder**, and **Clear Safe Cache** (which preserves your database and projects).
  - Desktop & backend logs rotate under `<userData>/logs/main.log`.

### Building Desktop Installers from Source (Maintainers)

```powershell
# 1. Install dependencies & download Electron runtime binary
npm install
node node_modules/electron/install.js

# 2. Launch live Vite + Electron dev desktop
npm run desktop:dev

# 3. Build standalone Nitro backend + Electron main process
npm run desktop:build

# 4a. Package unpacked desktop directory only (fast smoke artifact under dist-electron/)
npm run desktop:package

# 4b. Package native distributable installer (run on Windows for .exe, macOS for .dmg, Linux for .AppImage/.deb)
npm run desktop:dist
```
