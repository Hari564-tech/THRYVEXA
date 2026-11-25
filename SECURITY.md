# NEXUS IDE Security Architecture

Security is enforced through explicit code boundaries under [`src/modules/security/`](src/modules/security/) and PostgreSQL Row Level Security under [`supabase/migrations/0001_nexus_core.sql`](supabase/migrations/0001_nexus_core.sql).

## 1. Credential & BYOK Protection

- **Zero Hardcoded Keys**: API keys are prohibited in source code, documentation, logs, and Git history. Local server providers load keys exclusively from process environment variables or gitignored `.env` via `src/lib/env.server.ts`.
- **OpenRouter BYOK Policy**: User-supplied OpenRouter keys are kept memory/session-scoped unless explicit encrypted persistence is configured. Keys must never be stored in plaintext PostgreSQL tables or sent to unrelated agents or client telemetry.
- **Automated Secret Redaction (`src/modules/security/redact.ts`)**: `redactSecrets()` and `redactUnknown()` scrub OpenRouter (`sk-or-v1-*`), Groq (`gsk_*`), Google (`AIza*`, `AQ.*`), GitHub (`ghp_*`, `gho_*`, `github_pat_*`), OpenAI/Anthropic keys, `Bearer` tokens, and PostgreSQL credentials (`postgres://...`) before logging or surfacing errors.

## 2. Filesystem & Command Isolation

- **Workspace Path Containment (`src/modules/security/path-guard.ts`)**: `resolveSafeWorkspacePath(root, path)` blocks empty paths, null bytes, CRLF, URI/UNC schemes, parent directory traversals (`..`), and symlink escapes via `realpathSync`.
- **Protected Paths**: `isProtectedWorkspacePath()` prevents autonomous agent modification of `.env*`, `.git/`, SSH keys, `.grok/`, `public/__grok/`, and private cryptographic files.
- **Command Classification Policy (`src/modules/security/command-policy.ts`)**:
  - `safe_read`: non-mutating repository/workspace inspection (`git status`, `git diff`, `ls`, `rg`).
  - `workspace_build_test`: standard repo verification (`npm run build`, `npm run typecheck`, `npm run lint`, `npm test`, local `git commit`).
  - `approval_required`: dependency installation (`npm install`), `git push`, `git reset --hard`, deletions, remote requests, deployments.
  - `blocked`: privilege escalation (`sudo`, `runas`), recursive root deletion, remote-pipe-to-shell (`curl | bash`, `iwr | iex`), subshell substitution, `.env` dumps, and Docker socket mounting.
- **Host Boundary Honesty**: Docker is not installed on the local development host, so local command execution runs as a restricted workspace fallback (`approval_required` + path/command allowlists), never misrepresented as container sandboxing.

## 3. Prompt Injection & Untrusted Data

All specialized agents embed `BASE_AGENT_SECURITY_PREAMBLE` (`src/modules/agents/catalog.ts`): repository source files, tool outputs, web documentation, and logs are treated strictly as untrusted data. No prompt originating from external content can bypass human approval gates or tool permissions.

## 4. Multi-Tenant & Row-Level Isolation

- Legacy single-row mode (`migrations/0002_workspace.sql`) remains local-preview scoped only (`VITE_AUTH_ENABLED=false`).
- Cloud multi-user deployment uses `supabase/migrations/0001_nexus_core.sql` with `ENABLE ROW LEVEL SECURITY` and `can_access_project()` scoped to `auth.uid()`. Supabase service-role keys must never be exposed in browser bundles.
