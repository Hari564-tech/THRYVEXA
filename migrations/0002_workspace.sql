-- Shared TYC workspace. One unowned row: no accounts, no secrets.
-- Integration tokens stay in the browser and are never written here.
create table if not exists workspace_state (
  id text primary key,
  revision integer not null default 0,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists usage_log (
  id bigserial primary key,
  kind text not null,
  tokens integer not null default 0,
  provider text not null default '',
  created_at timestamptz not null default now()
);
