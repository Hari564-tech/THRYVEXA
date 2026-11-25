-- Supabase Cloud PostgreSQL Migration with Row Level Security (RLS)
-- Compatible with Supabase Free Tier & Supabase Auth (auth.uid()).
-- NEVER store plaintext API keys, BYOK keys, or OAuth tokens in any database table.

create extension if not exists "pgcrypto";

create table if not exists public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text not null default 'Developer',
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_settings (
  user_id uuid primary key references public.user_profiles(id) on delete cascade,
  default_routing_mode text not null default 'smart',
  default_model_id text not null default 'openrouter/auto',
  layout_preferences jsonb not null default '{}'::jsonb,
  daily_token_quota integer not null default 500000,
  updated_at timestamptz not null default now()
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.user_profiles(id) on delete cascade,
  name text not null,
  description text not null default '',
  default_branch text not null default 'main',
  tech_stack jsonb not null default '[]'::jsonb,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.project_members (
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references public.user_profiles(id) on delete cascade,
  role text not null default 'editor' check (role in ('owner', 'editor', 'viewer')),
  added_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create table if not exists public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  relative_path text not null,
  language text not null default 'plaintext',
  content_sha256 text not null default '',
  size_bytes integer not null default 0,
  indexed_at timestamptz not null default now(),
  unique (project_id, relative_path)
);

create table if not exists public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  owner_id uuid not null references public.user_profiles(id) on delete cascade,
  user_instruction text not null,
  status text not null default 'queued',
  used_iterations integer not null default 0,
  max_iterations integer not null default 40,
  used_tokens integer not null default 0,
  estimated_cost_usd numeric(12, 6) not null default 0,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

create table if not exists public.agent_tasks (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.agent_runs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null,
  assigned_agent text not null,
  status text not null default 'pending',
  verification_stage text not null default 'planned',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.project_memory (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  owner_id uuid not null references public.user_profiles(id) on delete cascade,
  scope text not null,
  title text not null,
  content text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.model_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.user_profiles(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  provider text not null,
  model_id text not null,
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  estimated_cost_usd numeric(12, 6) not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.user_profiles(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  actor_type text not null,
  actor_id text not null,
  event_type text not null,
  severity text not null default 'info',
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Helper: check project ownership or membership without infinite recursion
create or replace function public.can_access_project(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.projects p
    where p.id = p_project_id and p.owner_id = auth.uid()
  ) or exists (
    select 1 from public.project_members pm
    where pm.project_id = p_project_id and pm.user_id = auth.uid()
  );
$$;

alter table public.user_profiles enable row level security;
alter table public.user_settings enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.project_files enable row level security;
alter table public.agent_runs enable row level security;
alter table public.agent_tasks enable row level security;
alter table public.project_memory enable row level security;
alter table public.model_usage enable row level security;
alter table public.audit_logs enable row level security;

create policy "profiles_self_select" on public.user_profiles for select using (id = auth.uid());
create policy "profiles_self_insert" on public.user_profiles for insert with check (id = auth.uid());
create policy "profiles_self_update" on public.user_profiles for update using (id = auth.uid());

create policy "settings_self_all" on public.user_settings for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "projects_member_select" on public.projects for select
  using (public.can_access_project(id));
create policy "projects_owner_insert" on public.projects for insert
  with check (owner_id = auth.uid());
create policy "projects_owner_update" on public.projects for update
  using (owner_id = auth.uid());
create policy "projects_owner_delete" on public.projects for delete
  using (owner_id = auth.uid());

create policy "members_select" on public.project_members for select
  using (public.can_access_project(project_id));
create policy "members_owner_manage" on public.project_members for all
  using (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()))
  with check (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()));

create policy "files_project_access" on public.project_files for all
  using (public.can_access_project(project_id))
  with check (public.can_access_project(project_id));

create policy "runs_project_access" on public.agent_runs for all
  using (public.can_access_project(project_id))
  with check (owner_id = auth.uid() and public.can_access_project(project_id));

create policy "tasks_project_access" on public.agent_tasks for all
  using (public.can_access_project(project_id))
  with check (public.can_access_project(project_id));

create policy "memory_project_access" on public.project_memory for all
  using (public.can_access_project(project_id))
  with check (owner_id = auth.uid() and public.can_access_project(project_id));

create policy "usage_self_select" on public.model_usage for select using (user_id = auth.uid());
create policy "usage_self_insert" on public.model_usage for insert with check (user_id = auth.uid());

create policy "audit_self_select" on public.audit_logs for select using (user_id = auth.uid());
create policy "audit_self_insert" on public.audit_logs for insert with check (user_id = auth.uid());
