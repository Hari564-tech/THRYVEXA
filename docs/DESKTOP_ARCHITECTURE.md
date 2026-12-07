# NEXUS IDE — Desktop Architecture & Packaging Specification

> **Product:** `NEXUS IDE` by **Traya Yukti Core** (`com.trayayukticore.nexuside`)  
> **Baseline audited:** `feat/nexus-v2` (checkpoint `backup/pre-desktop`)

---

## 1. Repository & Runtime Audit Summary

NEXUS IDE is a full-stack TypeScript application built with:

- **Frontend / UI:** React 19, TanStack Router/Start, Tailwind CSS v4, Zustand, `@monaco-editor/react` + `monaco-editor`, `react-resizable-panels`, Lucide icons, Sonner toasts.
- **Backend / APIs:** Nitro server routes under `src/routes/api/*` (25 API modules covering `/api/health`, `/api/health/ready`, `/api/health/live`, `/api/auth/$`, `/api/ide-files`, `/api/ide-status`, `/api/runner`, `/api/git`, `/api/orchestrator/*`, `/api/projects*`, `/api/settings`, `/api/ollama`, `/api/gateway/openrouter`, `/api/mcp/tools`, `/api/context/memory`, `/api/deploy/readiness`, `/api/system/status`).
- **Database & Migrations:** `@electric-sql/pglite` (embedded PostgreSQL in WebAssembly, persisted on disk via `PGLITE_DATA_DIR`) or remote PostgreSQL via `DATABASE_URL`, initialized with SQL migrations `migrations/0001_auth.sql` through `migrations/0004_rate_limits.sql`.
- **Authentication:** Better Auth (`src/lib/auth/server.ts`) with email/password + optional OAuth, database-verified instant session revocation (`cookieCache: { enabled: false }`), and local persisted dev/desktop signing secret.
- **AI & Autonomous Execution:** 15 specialized agents (`src/modules/orchestrator/`), OpenRouter BYOK, Groq, Gemini, local Ollama (`src/modules/model-gateway/ollama.server.ts`), and shell-free workspace runner (`src/modules/terminal/runner.server.ts` with `shell: false`, `ALLOWED_BINARIES`, secret scrubbing, and `path-guard.ts` confinement).

### Gaps Addressed for Standalone Desktop Execution

1. **Zero external tooling requirement:** End users must launch NEXUS IDE from a desktop icon without installing Node.js, npm, browsers, or terminals. Electron bundles Chromium and Node (`ELECTRON_RUN_AS_NODE=1`).
2. **Writable runtime storage (`userData`):** Packaged Windows/macOS/Linux install paths (e.g. `C:\Program Files\NEXUS IDE`) are read-only. PGLite data, Better Auth secrets, recent project lists, window bounds, and logs MUST live inside `app.getPath("userData")`.
3. **Standalone Nitro `node-server` target:** The existing `vite.config.ts` uses Nitro's `vercel` preset for cloud deployment. Adding a dedicated `vite.desktop.config.ts` using Nitro's `node-server` preset emits a standalone HTTP/SSR/API server (`.desktop-output/server/index.mjs` + `.desktop-output/public/`) while keeping Vercel builds intact.
4. **Desktop workspace resolution:** Several routes defaulted to `process.cwd()`. A centralized `resolveWorkspaceRoot()` module allows desktop users to open any folder via native `dialog.showOpenDialog` (defaulting to a writable `<Documents>/NEXUS-IDE-Workspace` / `<userData>/workspaces/starter` starter folder) while keeping multi-tenant web mode locked to the repository root.
5. **Loopback Auth & Cookies:** Better Auth under `http://127.0.0.1:<ephemeralPort>` uses dynamic `BETTER_AUTH_URL` origin trust, persists its signing secret in `<userData>/auth/.auth-dev-secret` even when `NODE_ENV=production`, and drops the HTTPS-only `__Host-` prefix on plain HTTP loopback desktop origins so cookies work reliably across restarts.
6. **Desktop PGLite WASM resolution:** When packaged, `pglite.data`, `pglite.wasm`, and `initdb.wasm` are resolved via `NEXUS_PGLITE_ASSETS_DIR` / `resources/pglite` cleanly without depending on `process.cwd()/node_modules`.

---

## 2. Electron Desktop Architecture

```mermaid
flowchart TB
  User(["End User Launches NEXUS IDE.exe / App Icon"])
  Main["Electron Main Process (electron/main.ts)"]
  Splash["Splash / Recovery Window (electron/renderer-pages/splash.html)"]
  Window["Primary IDE BrowserWindow (contextIsolation: true, sandbox: true)"]
  Preload["Strict Preload Bridge (electron/preload.ts -> window.nexusDesktop)"]
  Backend["Packaged Nitro Node Server (ELECTRON_RUN_AS_NODE=1)"]
  PGLite[("PGLite Disk DB (userData/data/pglite)")]
  WorkspaceDir[("Active Workspace Folder (Selected or Starter Workspace)")]
  Updater["Auto-Updater (electron-updater -> GitHub Releases)"]

  User --> Main
  Main -->|Single-instance lock & bounds restore| Splash
  Main -->|Allocates free 127.0.0.1:PORT & spawns| Backend
  Backend --> PGLite
  Backend --> WorkspaceDir
  Main -->|Polls /api/health/ready with retry| Backend
  Main -->|Loads http://127.0.0.1:PORT| Window
  Window <--> Preload
  Preload <-->|Allowlisted IPC channels| Main
  Main --> Updater
```

---

## 3. Process Boundaries & Security Model

### 3.1 Main Process (`electron/main.ts`)
- Enforces `app.requestSingleInstanceLock()`; focuses existing window when launched again.
- Manages application lifecycle, native splash/loading window, main `BrowserWindow`, persistent window state (`userData/desktop-state.json`), native menus, system tray notifications, native file/folder dialogs, backend child-process supervision, crash recovery UI, and `electron-updater`.
- Allocates an ephemeral free port on `127.0.0.1` only (`server.listen(0, "127.0.0.1")`) — never `0.0.0.0` in desktop mode unless explicitly opted into elsewhere.
- Guarantees clean child-process teardown on `before-quit` / `will-quit` / `SIGINT` / `SIGTERM` (`SIGTERM` -> timed `SIGKILL` / `taskkill /T /F` fallback on Windows if needed) so zero orphaned backend processes survive app exit.

### 3.2 Renderer & Preload Security (`electron/preload.ts`)
- `nodeIntegration: false`
- `contextIsolation: true`
- `sandbox: true`
- `webSecurity: true`
- `setWindowOpenHandler`: Blocks arbitrary popups; allows only external `https://` / `http://` links to open in the user's default system browser via `shell.openExternal` (rejecting `file://`, `javascript:`, `vbscript:`, etc.).
- `will-navigate`: Restricts main-frame navigation strictly to the active local backend origin (`http://127.0.0.1:<port>` or `http://localhost:<port>`).
- Typed IPC bridge exposed exclusively via `contextBridge.exposeInMainWorld("nexusDesktop", ...)` for:
  - Native folder picker (`dialog:openFolder`) & file picker (`dialog:openFile`)
  - Reading/setting active workspace & recent workspaces (`workspace:getState`, `workspace:setActive`, `workspace:removeRecent`, `workspace:reveal`)
  - Desktop diagnostics, logs folder open, backend restart, safe cache reset (`app:getInfo`, `app:openLogs`, `app:restartBackend`, `app:resetCache`, `app:openExternal`)
  - Onboarding status persistence (`onboarding:get`, `onboarding:complete`)
  - Update checks & consent-gated install (`updater:check`, `updater:download`, `updater:install`)
  - Menu / shortcut command events forwarded to React (`desktop:command`)

### 3.3 Storage Layout Under `app.getPath("userData")`
```text
<userData>/ (e.g. %APPDATA%\NEXUS IDE on Windows)
├── desktop-state.json        # Window bounds, recent folders, active workspace, onboarding flag
├── data/pglite/              # Persistent PGLite PostgreSQL cluster (users, sessions, projects, runs, rate limits, settings)
├── auth/.auth-dev-secret     # Persistent Better Auth HMAC secret (mode 0600)
├── logs/main.log             # Rotating Electron + backend stdout/stderr logs
├── cache/                    # Optional non-database UI cache (safe to clear from Recovery)
└── workspaces/starter/       # Default starter project initialized on first launch if no folder is opened
```

---

## 4. Packaging & Distribution Strategy

- **Packager:** `electron-builder` via `electron-builder.yml`
  - **Windows:** NSIS installer (`NEXUS-IDE-Setup-${version}-x64.exe`, desktop + Start Menu shortcuts, optional uninstaller data retention) + Portable executable (`NEXUS-IDE-Portable-${version}-x64.exe`).
  - **macOS:** Universal / `arm64` + `x64` `.dmg` and `.zip` configurations (built cleanly on macOS CI runners).
  - **Linux:** `.AppImage` and `.deb` configurations (built cleanly on Ubuntu CI runners).
- **Icons:** Generated multi-resolution `.ico` (`build/icon.ico`) and `.png` (`build/icon.png` 512x512) directly from existing TYC official mark `public/tyc-mark.png`.
- **Code Signing Honesty Policy:** Unsigned local builds carry no forged self-signed certificate; `README.md` documents expected Windows SmartScreen / macOS Gatekeeper prompts for unsigned builds and required CI secret environment variables (`CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, etc.) for signed releases.
