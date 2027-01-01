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

-- Routine hourly responses are tidied away after two weeks; the ones from the one-off
-- twelve-month history load are marked to keep.
alter table raw_responses add column if not exists keep boolean not null default false;

-- One row per recorded activity. The first group of columns comes from the Coros activity
-- list; the second from that activity's summary, fetched afterwards. Start coordinates are
-- deliberately not stored.
create table if not exists activities (
  label_id       text primary key,          -- Coros's id for the activity
  sport_type     integer not null,          -- Coros's sport code, e.g. 100 outdoor run
  sport_name     text not null,
  local_date     date not null,             -- the day it started, in the account's time zone
  start_ts       bigint,                    -- seconds since 1970
  end_ts         bigint,
  duration_s     integer,
  distance_m     integer,
  avg_hr         integer,
  calories       integer,
  location       text,

  training_load  integer,
  elev_gain_m    integer,
  elev_loss_m    integer,
  aerobic_te     numeric,
  anaerobic_te   numeric,
  training_focus text,
  max_hr         integer,
  summary        jsonb,                     -- every line of the summary, as received
  summary_at     timestamptz,
  summary_tries  integer not null default 0,

  updated_at     timestamptz not null default now()
);

create index if not exists activities_local_date on activities (local_date desc);

alter table activities enable row level security;

-- Added with the run analysis (M10): how heart rate fell after the workout was stopped.
-- { startHr, oneMinHr, twoMinHr, samples: [one reading per second] }, or null when Coros has
-- none. detail_at says when Coros was asked, so each workout is asked about once.
alter table activities add column if not exists recovery jsonb;
alter table activities add column if not exists detail_at timestamptz;
alter table activities add column if not exists detail_tries integer not null default 0;

-- Added with time in zone (M13): seconds in each of the six heart-rate zones, worked out by
-- the sync from the workout's laps ([z1, z2, z3, z4, z5, z6]), or null when the workout has
-- no heart rate. zones_at says when it was worked out, so each workout is done once;
-- laps_tries counts lap requests Coros could not answer.
alter table activities add column if not exists hr_zone_s jsonb;
alter table activities add column if not exists zones_at timestamptz;
alter table activities add column if not exists laps_tries integer not null default 0;

-- A run's lap-by-lap zone reading, worked out in the same step: whether its pace zones and
-- heart-rate zones agreed, and where it sat on the zone scale by each. Insights draws from
-- it, so the chart there and the run's own page always say the same thing. Null for other
-- sports and for runs whose laps cannot be read that way.
alter table activities add column if not exists zone_read jsonb;

-- Runs whose time in zone was worked out before that column existed are put back in the
-- sync's queue, so their reading is filled in. Their laps are already stored, so this costs
-- no request to Coros. Safe to run again: it only touches runs without a reading.
update activities set zones_at = null
  where zones_at is not null and zone_read is null and hr_zone_s is not null and laps_tries < 3
    and sport_type in (100, 101, 102, 103);

-- One row per day: health, sleep, overnight HRV, training load and recovery.
create table if not exists daily_metrics (
  day               date primary key,       -- in the account's time zone; sleep by wake-up day

  steps             integer,
  calories          integer,
  exercise_min      integer,
  floors            integer,
  stress_avg        integer,
  hr_avg            integer,
  hr_min            integer,
  hr_max            integer,
  test_rhr          integer,
  resting_hr        integer,                -- Coros's current resting heart rate, noted each sync
  sleep_total_min   integer,
  sleep_deep_min    integer,
  sleep_light_min   integer,
  sleep_rem_min     integer,
  sleep_awake_min   integer,
  sleep_hr_avg      integer,
  sleep_hr_min      integer,
  sleep_hr_max      integer,

  sleep_score       integer,
  sleep_daily_min   integer,                -- including naps
  sleep_asleep_min  integer,                -- main sleep, time asleep
  sleep_period_min  integer,                -- main sleep, including time awake
  sleep_awake_count integer,
  sleep_start       text,                   -- local time, YYYY-MM-DD HH:MM
  sleep_end         text,
  naps_min          integer,

  hrv_avg           integer,
  hrv_status        text,
  hrv_low           integer,                -- Coros's normal range for that day
  hrv_high          integer,
  hrv_baseline      integer,

  load_7d           numeric,                -- Coros short-term training load
  load_6w           numeric,                -- Coros long-term training load
  load_ratio        numeric,
  vo2max            numeric,
  running_level     numeric,
  threshold_pace_s  integer,                -- seconds per km
  threshold_hr      integer,
  recovery_pct      integer,

  updated_at        timestamptz not null default now()
);

alter table daily_metrics enable row level security;

-- An activity's laps, exactly as Coros sent them, fetched the first time it is opened.
-- Deleting an activity removes its laps.
create table if not exists activity_laps (
  label_id   text primary key references activities (label_id) on delete cascade,
  data       jsonb not null,
  fetched_at timestamptz not null default now()
);

alter table activity_laps enable row level security;

-- Workouts planned ahead on the calendar (M14). These are the dashboard's own: nothing here
-- comes from Coros and nothing here is sent to Coros. A plan has a distance or a time, never
-- both; sport is one of the dashboard's five sport groups; zone is 1 to 6, or null for none.
create table if not exists planned_workouts (
  id          bigint generated always as identity primary key,
  day         date not null,
  sport       text not null,
  distance_m  integer,
  duration_s  integer,
  zone        smallint,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists planned_workouts_day on planned_workouts (day);

alter table planned_workouts enable row level security;
