-- Training dashboard tables.
--
-- Run this whole file in the Supabase SQL editor. It is safe to run again after an update:
-- every statement skips what already exists.
--
-- Row level security is switched on with no policies, so the public (anon) key can read and
-- write nothing. The server uses the secret key, which bypasses row level security.

create table if not exists settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

alter table settings enable row level security;
