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

-- The one Coros connection. Tokens, the registered client and a sign-in in progress are
-- stored encrypted with TOKEN_KEY; the server is the only thing that can open them.
create table if not exists coros_connection (
  id               smallint primary key default 1 check (id = 1),
  mcp_url          text,
  auth_server_url  text,
  client_enc       text,
  tokens_enc       text,
  pending_enc      text,
  connected_at     timestamptz,
  token_expires_at timestamptz,
  last_error       text,
  updated_at       timestamptz not null default now()
);

alter table coros_connection enable row level security;

-- Every Coros response exactly as received, so it can be parsed again if the format changes.
create table if not exists raw_responses (
  id         bigint generated always as identity primary key,
  tool       text not null,
  args       jsonb not null default '{}'::jsonb,
  is_error   boolean not null default false,
  body       jsonb not null,
  fetched_at timestamptz not null default now()
);

create index if not exists raw_responses_tool_time on raw_responses (tool, fetched_at desc);

alter table raw_responses enable row level security;
