-- Distributed rate-limit counter store (compatible with PostgreSQL 15+ and PGLite)

create table if not exists ide_rate_limits (
  bucket_key text primary key,
  hit_count integer not null default 1,
  window_ms integer not null,
  reset_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create index if not exists idx_ide_rate_limits_reset_at
  on ide_rate_limits (reset_at);
