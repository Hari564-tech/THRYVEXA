-- THRYVEXA LOOP ENGINE Relational Persistence Schema (PGLite & PostgreSQL compatible)
-- Rule: Never store plaintext API keys, OAuth tokens, or secrets in any table.

alter table ide_agent_runs
  add column if not exists loop_type text not null default 'feature_development',
  add column if not exists loop_phase text not null default 'CREATED',
  add column if not exists trigger_source text not null default 'user_objective',
  add column if not exists authority_level integer not null default 3,
  add column if not exists context_snapshot_id text,
  add column if not exists stop_reason text,
  add column if not exists budget_json jsonb not null default '{}'::jsonb,
  add column if not exists delivery_status text,
  add column if not exists recovery_checkpoint jsonb not null default '{}'::jsonb;

create index if not exists idx_ide_agent_runs_loop_phase
  on ide_agent_runs(owner_id, loop_phase, started_at desc);

create table if not exists ide_loop_contexts (
  id text primary key,
  run_id text not null references ide_agent_runs(id) on delete cascade,
  project_id text not null references ide_projects(id) on delete cascade,
  owner_id text not null references ide_user_profiles(id) on delete cascade,
  workspace_root_hash text not null,
  framework text not null default 'unknown',
  git_branch text not null default 'local',
  git_dirty boolean not null default false,
  tech_stack jsonb not null default '[]'::jsonb,
  file_hashes jsonb not null default '{}'::jsonb,
  summary_markdown text not null default '',
  stale boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_loop_contexts_run
  on ide_loop_contexts(run_id, created_at desc);

create table if not exists ide_loop_observations (
  id bigserial primary key,
  run_id text not null references ide_agent_runs(id) on delete cascade,
  task_id text references ide_tasks(id) on delete set null,
  project_id text not null references ide_projects(id) on delete cascade,
  agent_id text not null,
  tool_name text not null,
  authority_level integer not null default 1 check (authority_level between 1 and 5),
  input_summary text not null default '',
  output_summary text not null default '',
  ok boolean not null default true,
  exit_code integer,
  file_hashes_after jsonb not null default '{}'::jsonb,
  duration_ms integer not null default 0 check (duration_ms >= 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_loop_observations_run
  on ide_loop_observations(run_id, id asc);

create table if not exists ide_loop_verifications (
  id text primary key,
  run_id text not null references ide_agent_runs(id) on delete cascade,
  task_id text references ide_tasks(id) on delete set null,
  project_id text not null references ide_projects(id) on delete cascade,
  verifier_tool text not null,
  command_or_check text not null,
  input_snapshot_hash text not null,
  passed boolean not null,
  exit_code integer,
  stale boolean not null default false,
  evidence_summary text not null default '',
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_loop_verifications_run
  on ide_loop_verifications(run_id, created_at asc);

create table if not exists ide_loop_approvals (
  id text primary key,
  run_id text not null references ide_agent_runs(id) on delete cascade,
  task_id text references ide_tasks(id) on delete set null,
  project_id text not null references ide_projects(id) on delete cascade,
  owner_id text not null references ide_user_profiles(id) on delete cascade,
  authority_level integer not null check (authority_level between 1 and 5),
  action_type text not null,
  target text not null,
  artifact_hash text not null,
  reason text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'stale')),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_loop_approvals_run
  on ide_loop_approvals(run_id, status, created_at asc);

create table if not exists ide_loop_reviews (
  id text primary key,
  run_id text not null references ide_agent_runs(id) on delete cascade,
  project_id text not null references ide_projects(id) on delete cascade,
  reviewer_agent text not null,
  verdict text not null check (verdict in ('approved', 'changes_requested', 'rejected')),
  findings jsonb not null default '[]'::jsonb,
  scope_verified boolean not null default false,
  security_checked boolean not null default false,
  summary text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_loop_reviews_run
  on ide_loop_reviews(run_id, created_at desc);

create table if not exists ide_loop_deliveries (
  id text primary key,
  run_id text not null references ide_agent_runs(id) on delete cascade,
  project_id text not null references ide_projects(id) on delete cascade,
  delivery_state text not null check (
    delivery_state in (
      'completed_verified',
      'completed_with_warnings',
      'blocked',
      'failed',
      'waiting_for_approval'
    )
  ),
  summary text not null default '',
  changed_files jsonb not null default '[]'::jsonb,
  verification_summary jsonb not null default '{}'::jsonb,
  review_summary jsonb not null default '{}'::jsonb,
  unresolved_risks jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_loop_deliveries_run
  on ide_loop_deliveries(run_id, created_at desc);
