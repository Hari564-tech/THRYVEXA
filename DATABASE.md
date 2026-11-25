# NEXUS IDE Database Architecture

NEXUS IDE runs on a dual PostgreSQL strategy preserving full local development zero-budget execution alongside cloud PostgreSQL deployment.

## 1. Database Engines

| Mode | Trigger | Files |
| --- | --- | --- |
| Embedded Local PGLite | Default when `DATABASE_URL` is unset (`src/lib/db.ts`) | `migrations/0002_workspace.sql`, `migrations/0003_nexus_ide.sql` |
| Hosted Neon / Postgres | `DATABASE_URL` configured (`scripts/migrate.mjs`, `src/lib/db.ts`) | `migrations/*.sql` |
| Hosted Supabase + RLS | Planned M3 cloud integration | `supabase/migrations/0001_nexus_core.sql` |

## 2. Schema Summary (`migrations/0003_nexus_ide.sql`)

- **Identity & Settings**: `ide_user_profiles`, `ide_user_settings` (preferences and routing mode only; zero secrets).
- **Workspaces & Files**: `ide_projects`, `ide_project_members`, `ide_project_files`, `ide_github_connections`, `ide_integrations`.
- **Chat & Memory**: `ide_conversations`, `ide_messages`, `ide_project_memory`.
- **Agents & Execution DAG**: `ide_agents`, `ide_agent_versions`, `ide_agent_tool_permissions`, `ide_agent_runs`, `ide_tasks`, `ide_task_dependencies`, `ide_execution_events`, `ide_change_sets`.
- **Governance & Usage**: `ide_model_usage`, `ide_audit_logs`.

## 3. Migration & Backup Rules

- `migrations/auth/0001_auth.sql` remains isolated until authentication is explicitly activated (`VITE_AUTH_ENABLED=true`).
- Every table carrying user or project records enforces foreign keys, `on delete cascade` / `on delete set null`, and explicit indexes on lookup/sort columns.
- Backup strategy for public beta (free tier): export logical SQL dumps via `pg_dump` (when using external Postgres/Supabase) or workspace snapshot JSON + Git commits for repository state before destructive schema changes.
