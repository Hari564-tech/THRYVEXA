create table if not exists ide_app_config (
  key text primary key,
  value_json text not null,
  updated_at timestamptz not null default now()
);
