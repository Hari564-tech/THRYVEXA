-- Encrypted per-user model provider keys & external SaaS/OAuth connectors
-- Compatible with PostgreSQL 15+ and PGLite

create table if not exists ide_user_provider_keys (
  user_id text not null references ide_user_profiles(id) on delete cascade,
  provider_id text not null,
  encrypted_secret text not null,
  masked_key text not null default '',
  base_url text not null default '',
  custom_model text not null default '',
  status text not null default 'configured' check (status in ('configured', 'connected', 'error')),
  account_label text not null default '',
  last_error text not null default '',
  last_tested_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, provider_id)
);

create index if not exists idx_ide_user_provider_keys_user
  on ide_user_provider_keys (user_id);

create table if not exists ide_user_connectors (
  user_id text not null references ide_user_profiles(id) on delete cascade,
  connector_id text not null,
  status text not null default 'disconnected' check (status in ('connected', 'configured', 'error', 'disconnected')),
  auth_method text not null default 'api_key',
  account_email text not null default '',
  account_label text not null default '',
  config_json text not null default '{}',
  encrypted_secrets text not null default '',
  auto_send_in_chat boolean not null default false,
  last_error text not null default '',
  last_tested_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, connector_id)
);

create index if not exists idx_ide_user_connectors_user
  on ide_user_connectors (user_id);
