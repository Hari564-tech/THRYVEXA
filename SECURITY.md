# NEXUS IDE Security Architecture

Security is enforced through explicit server-side boundaries under [`src/modules/security/`](src/modules/security/), SSRF validators across remote endpoints, approval gates on side effects, and PostgreSQL Row Level Security under [`supabase/migrations/0001_nexus_core.sql`](supabase/migrations/0001_nexus_core.sql).

## 1. Credential & BYOK Protection

- **Zero Hardcoded Keys**: API keys are prohibited in source code, documentation, logs, DB tables, and Git history. `scanWorkspaceForLeakedSecrets()` (`src/modules/deploy/readiness.server.ts`) continuously scans source trees prior to release preflight.
- **OpenRouter BYOK Policy**: User-supplied OpenRouter keys live only in session memory (`sessionStorage` tab session) and are forwarded transiently via `x-openrouter-key`. Keys are never saved in PostgreSQL or `localStorage`.
- **Automated Secret Redaction (`src/modules/security/redact.ts`)**: `redactSecrets()`, `redactUnknown()`, and `maskApiKey()` scrub OpenRouter, Groq, Google, Anthropic, GitHub, Bearer, and PostgreSQL credentials across chat, runner stdout/stderr, Browser QA logs, project memory, and Git outputs.

## 2. Filesystem, Command & Remote SSRF Isolation

- **Workspace Path Containment (`src/modules/security/path-guard.ts`)**: `resolveSafeWorkspacePath(root, path)` blocks empty paths, null bytes, CRLF, URI/UNC schemes, parent directory traversals (`..`), and symlink escapes via `realpathSync`.
- **Protected Paths**: `isProtectedWorkspacePath()` blocks autonomous edits and Git commits targeting `.env*`, `.git/`, SSH keys, `.grok/`, `public/__grok/`, and private keys.
- **Command Classification Policy (`src/modules/security/command-policy.ts` & `src/modules/terminal/runner.server.ts`)**:
  - `allow` (`read` / `build_test`): safe inspection and verification commands; child processes run with `scrubbedChildEnv()` stripping `API_KEY`, `SECRET`, `TOKEN`, `PASSWORD`, `DATABASE_URL`, `AUTH_`.
  - `approval_required`: package installs, pushes, destructive resets, deletions (`409` gated until human confirmation).
  - `blocked`: privilege escalation (`sudo`), remote pipe-to-shell, subshell substitution, `.env` dumps (`403` blocked).
- **SSRF Protection**: Playwright QA (`validateBrowserQaTarget` + subresource `context.route`) and MCP Client (`validateMcpHttpsUrl`) reject `file://`, redirects, cloud metadata (`169.254.169.254`), and private RFC1918 networks via DNS lookup verification.

## 3. Multi-Tenant Ownership & Review Gates

- **Session Authentication & Ownership**: Every state-changing and workspace API route enforces `requireApiUser(request)` (`401`) and project/agent `owner_id` authorization (`403`).
- **Independent Security/Review Rollback**: Self-correction patches passing tests still pass through independent `code-review`/security verification and are automatically rolled back via `ide_change_sets` if critical vulnerabilities appear.
- **Cloud Supabase RLS**: `supabase/migrations/0001_nexus_core.sql` enables RLS across user/project tables scoped strictly to `auth.uid()` and `can_access_project()`.
