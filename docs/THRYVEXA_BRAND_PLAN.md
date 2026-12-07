# THRYVEXA — Complete Brand & Engineering Transformation Plan

> **Product:** THRYVEXA — Autonomous AI Development Platform  
> **Tagline:** Build Beyond Limits.  
> **Attribution:** Powered by Traya Yukti Core  
> **Safety Checkpoint:** `backup/pre-thryvexa-brand`

---

## 1. Repository Audit Findings

- **Frontend Stack:** React 19, TanStack Start/Router, Vite 8, Tailwind CSS v4, Zustand stores (`useTYC`, `useIdeStore`, `usePreferencesStore`, `useLibrary`, `useCrew`, `useIntegrations`), Monaco Editor (`@monaco-editor/react` + local workers).
- **Backend & Persistence:** Nitro (`vercel` preset for cloud, `node-server` preset for standalone desktop), Better Auth (`/api/auth/$`), PGLite (`userData/data/pglite` or `DATABASE_URL`), 25 API endpoints under `src/routes/api/*`.
- **Autonomous AI & Execution:** 15 specialized agents, OpenRouter BYOK + Groq + Gemini + local Ollama gateway, shell-free workspace runner, Playwright Browser QA, SSRF-safe MCP integration, local Git workflow.
- **Desktop Packaging:** Electron main (`electron/main.ts`), strict sandbox preload (`electron/preload.ts`), backend child process manager (`electron/backend-manager.ts`), `electron-builder.yml` (Windows NSIS + Portable `.exe`, macOS `.dmg`/`.zip`, Linux `.AppImage`/`.deb`).

## 2. Preservation Boundaries

- **Zero backend regressions:** Preserve all API route URLs (`/api/*`), SQL schemas (`migrations/*.sql`), agent catalog & orchestrator DAG, Better Auth revocation, PGLite persistence, runner security allowlists, and `window.nexusDesktop` / `window.thryvexaDesktop` IPC contracts.
- **Controlled compatibility:** Only visible brand strings, design tokens, typography, component styling, themes, Electron desktop identity/icons/splash/menus, and documentation transition cleanly to **THRYVEXA — Powered by Traya Yukti Core**.

## 3. Transformation Phases

1. **Brand Foundation:** Vector THRYVEXA logo variants (`full`, `symbol`, `dark`, `light`, `compact`, `favicon.svg`, Windows `.ico`), centralized `--tvx-*` design tokens (`#080A08` obsidian + `#B7FF00` electric lime), `Space Grotesk` + `Plus Jakarta Sans` / `Geist` + `JetBrains Mono` typography, and shared motion keyframes honoring `prefers-reduced-motion` + user reduced-motion setting.
2. **Core Workstation & UI Redesign:** Title bar, collapsible compact IDE sidebar with 2px lime active rail, Monaco `thryvexa-dark` / `thryvexa-light` editor themes + breadcrumbs + diff/tab indicators, AI Assistant & Agent Command Centre real execution graph, Project Explorer, Bottom Terminal/Diagnostics, and bottom IDE Status Bar.
3. **Settings, Auth, Onboarding & Empty States:** Branded Login/Sign-Up, 14-category Settings dialog (including Appearance presets + Updates + About THRYVEXA), and first-run THRYVEXA desktop welcome tour.
4. **Desktop Branding & Packaging:** Electron product identity (`THRYVEXA`), smooth non-obstructive splash reveal animation (`splash.html`), desktop recovery window, NSIS & Portable installers (`THRYVEXA-Setup-1.0.0-x64.exe`), verification in real packaged executable, and clean GitHub push.
