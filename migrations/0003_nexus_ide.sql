-- NEXUS IDE / TYC AI Core Relational Schema (PGLite & PostgreSQL compatible)
-- Rule: Never store plaintext API keys, OAuth tokens, or secrets in any table.

create table if not exists ide_user_profiles (
  id text primary key,
  email text unique,
  display_name text not null default 'Developer',
  avatar_url text,
  role text not null default 'member' check (role in ('member', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists ide_user_settings (
  user_id text primary key references ide_user_profiles(id) on delete cascade,
  default_routing_mode text not null default 'smart' check (default_routing_mode in ('smart', 'expert', 'budget', 'quality', 'fallback')),
  default_model_id text not null default 'openrouter/auto',
  layout_preferences jsonb not null default '{}'::jsonb,
  daily_token_quota integer not null default 500000 check (daily_token_quota >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists ide_projects (
  id text primary key,
  owner_id text not null references ide_user_profiles(id) on delete cascade,
  name text not null,
  description text not null default '',
  workspace_path text,
  default_branch text not null default 'main',
  tech_stack jsonb not null default '[]'::jsonb,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ide_projects_owner on ide_projects(owner_id);

create table if not exists ide_project_members (
  project_id text not null references ide_projects(id) on delete cascade,
  user_id text not null references ide_user_profiles(id) on delete cascade,
  role text not null default 'editor' check (role in ('owner', 'editor', 'viewer')),
  added_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create index if not exists idx_ide_project_members_user on ide_project_members(user_id);

create table if not exists ide_project_files (
  id text primary key,
  project_id text not null references ide_projects(id) on delete cascade,
  relative_path text not null,
  language text not null default 'plaintext',
  content_sha256 text not null default '',
  size_bytes integer not null default 0 check (size_bytes >= 0),
  symbol_summary jsonb not null default '[]'::jsonb,
  indexed_at timestamptz not null default now(),
  unique (project_id, relative_path)
);

create index if not exists idx_ide_project_files_project on ide_project_files(project_id);

create table if not exists ide_conversations (
  id text primary key,
  project_id text not null references ide_projects(id) on delete cascade,
  owner_id text not null references ide_user_profiles(id) on delete cascade,
  title text not null default 'Workspace Thread',
  mode text not null default 'agent',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ide_conversations_project on ide_conversations(project_id, updated_at desc);

create table if not exists ide_messages (
  id text primary key,
  conversation_id text not null references ide_conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system', 'agent')),
  agent_id text,
  content text not null,
  reasoning text,
  model_id text,
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_messages_convo on ide_messages(conversation_id, created_at asc);

create table if not exists ide_agents (
  id text primary key,
  owner_id text references ide_user_profiles(id) on delete cascade,
  slug text not null,
  name text not null,
  role text not null,
  description text not null default '',
  is_builtin boolean not null default false,
  enabled boolean not null default true,
  active_version integer not null default 1 check (active_version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ide_agents_owner on ide_agents(owner_id);

create table if not exists ide_agent_versions (
  id text primary key,
  agent_id text not null references ide_agents(id) on delete cascade,
  version integer not null check (version >= 1),
  system_prompt text not null,
  routing_mode text not null default 'smart',
  model_id text,
  memory_scope jsonb not null default '["project_full"]'::jsonb,
  output_schema jsonb not null default '{}'::jsonb,
  max_iterations integer not null default 10 check (max_iterations > 0 and max_iterations <= 50),
  timeout_ms integer not null default 120000 check (timeout_ms >= 1000),
  created_at timestamptz not null default now(),
  unique (agent_id, version)
);

create table if not exists ide_agent_tool_permissions (
  agent_id text not null references ide_agents(id) on delete cascade,
  tool_name text not null,
  allowed boolean not null default false,
  requires_approval boolean not null default true,
  scope_config jsonb not null default '{}'::jsonb,
  primary key (agent_id, tool_name)
);

create table if not exists ide_agent_runs (
  id text primary key,
  project_id text not null references ide_projects(id) on delete cascade,
  owner_id text not null references ide_user_profiles(id) on delete cascade,
  user_instruction text not null,
  status text not null default 'queued' check (status in ('queued', 'planning', 'running', 'paused', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
  routing_mode text not null default 'smart',
  max_iterations integer not null default 40,
  used_iterations integer not null default 0,
  max_tokens integer not null default 250000,
  used_tokens integer not null default 0,
  estimated_cost_usd numeric(12, 6) not null default 0,
  error_message text,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists idx_ide_agent_runs_project on ide_agent_runs(project_id, started_at desc);

create table if not exists ide_tasks (
  id text primary key,
  run_id text not null references ide_agent_runs(id) on delete cascade,
  project_id text not null references ide_projects(id) on delete cascade,
  title text not null,
  description text not null default '',
  assigned_agent text not null,
  write_paths jsonb not null default '[]'::jsonb,
  worktree_branch text,
  status text not null default 'pending' check (status in ('pending', 'ready', 'running', 'awaiting_approval', 'completed', 'verified', 'failed', 'cancelled')),
  verification_stage text not null default 'planned' check (verification_stage in ('planned', 'generated', 'executed', 'tested', 'verified', 'failed', 'blocked')),
  iteration_count integer not null default 0,
  max_iterations integer not null default 5,
  result_summary text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ide_tasks_run on ide_tasks(run_id, status);

create table if not exists ide_task_dependencies (
  task_id text not null references ide_tasks(id) on delete cascade,
  depends_on_task_id text not null references ide_tasks(id) on delete cascade,
  primary key (task_id, depends_on_task_id),
  check (task_id <> depends_on_task_id)
);

create table if not exists ide_execution_events (
  id bigserial primary key,
  run_id text not null references ide_agent_runs(id) on delete cascade,
  task_id text references ide_tasks(id) on delete set null,
  project_id text not null references ide_projects(id) on delete cascade,
  agent_id text not null,
  event_type text not null,
  summary text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_execution_events_run on ide_execution_events(run_id, id asc);

create table if not exists ide_change_sets (
  id text primary key,
  project_id text not null references ide_projects(id) on delete cascade,
  run_id text references ide_agent_runs(id) on delete set null,
  task_id text references ide_tasks(id) on delete set null,
  agent_id text not null,
  summary text not null,
  diffs jsonb not null default '[]'::jsonb,
  status text not null default 'pending_review' check (status in ('pending_review', 'applied', 'rolled_back', 'rejected')),
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_change_sets_project on ide_change_sets(project_id, created_at desc);

create table if not exists ide_project_memory (
  id text primary key,
  project_id text not null references ide_projects(id) on delete cascade,
  owner_id text not null references ide_user_profiles(id) on delete cascade,
  scope text not null check (scope in ('architecture', 'decision', 'convention', 'file_index', 'defect', 'summary')),
  title text not null,
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ide_project_memory_project on ide_project_memory(project_id, scope);

create table if not exists ide_model_usage (
  id bigserial primary key,
  user_id text not null references ide_user_profiles(id) on delete cascade,
  project_id text references ide_projects(id) on delete set null,
  run_id text references ide_agent_runs(id) on delete set null,
  provider text not null,
  model_id text not null,
  prompt_tokens integer not null default 0 check (prompt_tokens >= 0),
  completion_tokens integer not null default 0 check (completion_tokens >= 0),
  estimated_cost_usd numeric(12, 6) not null default 0,
  latency_ms integer not null default 0 check (latency_ms >= 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_model_usage_user on ide_model_usage(user_id, created_at desc);

create table if not exists ide_github_connections (
  id text primary key,
  project_id text not null references ide_projects(id) on delete cascade,
  owner_id text not null references ide_user_profiles(id) on delete cascade,
  repo_full_name text not null,
  default_branch text not null default 'main',
  remote_url text not null,
  last_synced_sha text,
  updated_at timestamptz not null default now(),
  unique (project_id, repo_full_name)
);

create table if not exists ide_integrations (
  id text primary key,
  project_id text not null references ide_projects(id) on delete cascade,
  owner_id text not null references ide_user_profiles(id) on delete cascade,
  kind text not null check (kind in ('mcp', 'github', 'supabase', 'cloudflare', 'datadog')),
  display_name text not null,
  endpoint_url text,
  enabled boolean not null default true,
  config_metadata jsonb not null default '{}'::jsonb,
  last_status text not null default 'idle',
  checked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_integrations_project on ide_integrations(project_id);

create table if not exists ide_audit_logs (
  id text primary key,
  user_id text not null references ide_user_profiles(id) on delete cascade,
  project_id text references ide_projects(id) on delete set null,
  actor_type text not null check (actor_type in ('user', 'agent', 'system')),
  actor_id text not null,
  event_type text not null,
  severity text not null default 'info' check (severity in ('info', 'warning', 'critical')),
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_audit_logs_user on ide_audit_logs(user_id, created_at desc);
