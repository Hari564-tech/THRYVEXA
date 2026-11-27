# NEXUS IDE Database Architecture

NEXUS IDE runs on a dual PostgreSQL strategy preserving zero-budget local development alongside multi-tenant cloud PostgreSQL deployment.

## 1. Database Engines & Migrations

| Mode | Trigger | Files |
| --- | --- | --- |
| Embedded Local PGLite | Default when `DATABASE_URL` is unset (`src/lib/db.ts`) | `migrations/0001_auth.sql`, `0002_workspace.sql`, `0003_nexus_ide.sql` |
| Hosted Neon / Postgres | `DATABASE_URL` configured (`scripts/migrate.mjs`, `src/lib/db.ts`) | `migrations/*.sql` |
| Hosted Supabase + RLS | Production Supabase PostgreSQL (`supabase/migrations/`) | `supabase/migrations/0001_nexus_core.sql` |

## 2. Schema Summary (`migrations/0001_auth.sql`–`0003_nexus_ide.sql`)

- **Better Auth Core (`0001_auth.sql`)**: `user`, `session`, `account`, `verification` backing email/password sign-in (`VITE_AUTH_ENABLED=true`).
- **Identity & Settings**: `ide_user_profiles`, `ide_user_settings` (preferences and routing mode only; zero secrets).
- **Workspaces & Files**: `ide_projects`, `ide_project_members`, `ide_project_files`, `ide_github_connections`, `ide_integrations`.
- **Chat & Scoped Memory**: `ide_conversations`, `ide_messages`, `ide_project_memory`.
- **Agents, Execution DAG & Diffs**: `ide_agents`, `ide_agent_versions`, `ide_agent_tool_permissions`, `ide_agent_runs`, `ide_tasks`, `ide_task_dependencies`, `ide_execution_events`, `ide_change_sets`.
- **Governance & Telemetry**: `ide_model_usage`, `ide_audit_logs`.

## 3. Nitro Bundle & Runtime Rules

- `src/lib/db.ts` bundles PGLite assets explicitly (`fsBundle` + WASM modules) so built Nitro previews migrate and run cleanly offline.
- Every user-owned entity enforces foreign keys (`on delete cascade` / `on delete set null`) and query-level `owner_id` filtering matching Supabase `auth.uid()` RLS policies.
