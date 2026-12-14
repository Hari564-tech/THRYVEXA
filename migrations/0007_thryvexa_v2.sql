-- THRYVEXA v2 Schema Additions (PGLite & PostgreSQL compatible, idempotent)
-- Rule: Never store plaintext API keys, OAuth tokens, headers, or env secrets in any table.

create table if not exists ide_mcp_servers (
  id text primary key,
  user_id text not null,
  name text not null,
  transport text not null check (transport in ('stdio', 'sse', 'streamable_http')),
  command text,
  args_json text not null default '[]',
  url text,
  allow_localhost boolean not null default false,
  encrypted_headers text,
  encrypted_env text,
  enabled boolean not null default true,
  allowed_tools_json text not null default '["*"]',
  approval_policy text not null default 'mutating' check (approval_policy in ('always', 'mutating', 'never')),
  last_status text not null default 'disconnected',
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ide_mcp_servers_user_updated
  on ide_mcp_servers (user_id, updated_at desc);

create table if not exists ide_skills (
  id text primary key,
  user_id text,
  slug text not null,
  name text not null,
  category text not null,
  source_type text not null check (source_type in ('bundled', 'workspace', 'user')),
  source_path text not null,
  manifest_json text not null,
  enabled boolean not null default true,
  version text not null default '1.0.0',
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_ide_skills_user_slug
  on ide_skills ((coalesce(user_id, '__global__')), slug);

alter table ide_agents
  add column if not exists agents_rules text not null default '',
  add column if not exists skill_slugs_json text not null default '[]',
  add column if not exists mcp_server_ids_json text not null default '[]',
  add column if not exists capability_permissions_json text not null default '{"read":true,"write":true,"terminal":true,"mcp":true,"plugins":false,"deploy":false,"browser":true}';

alter table ide_agent_versions
  add column if not exists temperature real not null default 0.3,
  add column if not exists max_tokens integer not null default 2400,
  add column if not exists agents_rules text not null default '',
  add column if not exists skill_slugs_json text not null default '[]',
  add column if not exists mcp_server_ids_json text not null default '[]';

alter table ide_tasks
  add column if not exists model_id text;

create table if not exists ide_approval_requests (
  id text primary key,
  user_id text not null,
  project_id text,
  source text not null check (source in ('workspace_agent', 'loop_engine', 'terminal', 'plugin', 'deploy', 'mcp')),
  run_id text,
  action_type text not null,
  authority_level integer not null check (authority_level between 1 and 5),
  target text not null,
  payload_preview text not null default '',
  artifact_hash text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'expired')),
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_ide_approval_requests_user_status
  on ide_approval_requests (user_id, status, created_at desc);

create table if not exists ide_deployments (
  id text primary key,
  user_id text not null,
  project_id text not null,
  target text not null check (target in ('vercel', 'netlify', 'cloudflare', 'docker', 'github')),
  environment text not null check (environment in ('preview', 'production')),
  status text not null check (status in ('pending_approval', 'building', 'succeeded', 'failed', 'cancelled')),
  deployment_url text,
  external_id text,
  commit_sha text,
  build_logs text not null default '',
  env_keys_json text not null default '[]',
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ide_deployments_user_project
  on ide_deployments (user_id, project_id, created_at desc);

create table if not exists ide_project_env_vars (
  id text primary key,
  user_id text not null,
  project_id text not null,
  target text not null,
  environment text not null,
  env_key text not null,
  encrypted_value text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_ide_project_env_vars_unique
  on ide_project_env_vars (user_id, project_id, target, environment, env_key);
