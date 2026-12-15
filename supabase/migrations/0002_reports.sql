-- Arahecha stage 2: crowd-sourced reports.
--   * floods ("raudales"): point reports with a TTL (table reports)
--   * power: per-zone STATE votes ("no hay luz" / "ya hay luz") on a 0.01-degree grid, decided by majority
--     of fresh votes (tables power_votes [private] and power_zones [public], RPC cast_power_vote)
-- NOT DEPLOYED. Run it yourself (see supabase/README.md, "Stage 2: reports").
--
-- Trust model: the browser holds only the public anon key and an anonymous-auth JWT. Everything that
-- must not be client-controlled (expiry, status, counters, coordinate precision, rate limits, vote
-- rules) is forced by triggers below; RLS + minimal grants decide who can read/insert at all.
-- Errors the client maps to Spanish messages are raised as plain codes:
--   outside_paraguay, rate_limit_hour, rate_limit_type_area, own_report_vote, report_inactive, invalid_type,
--   rate_limit_power, invalid_state, not_authenticated

-- ---------------------------------------------------------------------------
-- TTL table. Keep in sync with REPORT_TYPES in src/reports-logic.js (a unit test checks this).
-- ---------------------------------------------------------------------------
create or replace function public.report_ttl(p_type text)
returns interval
language sql
immutable
set search_path = ''
as $$
  select case p_type
    when 'flood' then interval '6 hours'
  end
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.reports (
  id             uuid primary key default gen_random_uuid(),
  type           text not null check (type in ('flood')),
  severity       smallint check (severity between 1 and 3),
  note           text check (char_length(note) <= 140),
  lat            numeric(8,5) not null check (lat between -27.7 and -19.2),
  lon            numeric(8,5) not null check (lon between -62.7 and -54.2),
  reporter_id    uuid not null default auth.uid(),
  city_id        text check (char_length(city_id) <= 40),
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  status         text not null default 'active' check (status in ('active', 'resolved', 'hidden')),
  confirm_count  integer not null default 0,
  resolved_count integer not null default 0,
  false_count    integer not null default 0
);

create table if not exists public.report_votes (
  report_id  uuid not null references public.reports (id) on delete cascade,
  voter_id   uuid not null default auth.uid(),
  kind       text not null check (kind in ('confirm', 'resolved', 'false')),
  created_at timestamptz not null default now(),
  primary key (report_id, voter_id)
);

create index if not exists reports_status_expires_idx on public.reports (status, expires_at);
create index if not exists reports_created_idx on public.reports (created_at desc);
create index if not exists reports_lat_lon_idx on public.reports (lat, lon);
create index if not exists reports_reporter_idx on public.reports (reporter_id, created_at desc);

-- ---------------------------------------------------------------------------
-- BEFORE INSERT on reports: normalise everything the client must not control, enforce rate limits.
-- ---------------------------------------------------------------------------
create or replace function public.reports_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ttl interval;
begin
  if new.reporter_id is null then
    raise exception 'not_authenticated';
  end if;
  v_ttl := public.report_ttl(new.type);
  if v_ttl is null then
    raise exception 'invalid_type';
  end if;

  if new.lat is null or new.lon is null
     or new.lat not between -27.7 and -19.2 or new.lon not between -62.7 and -54.2 then
    raise exception 'outside_paraguay';
  end if;

  -- ~100 m precision, privacy by design.
  new.lat := round(new.lat, 3);
  new.lon := round(new.lon, 3);

  new.created_at := now();
  new.expires_at := now() + v_ttl;
  new.status := 'active';
  new.confirm_count := 0;
  new.resolved_count := 0;
  new.false_count := 0;

  -- Strip control chars, collapse whitespace, cap length (the client also enforces 140).
  new.note := left(nullif(btrim(regexp_replace(regexp_replace(coalesce(new.note, ''), '[[:cntrl:]]+', ' ', 'g'), '\s+', ' ', 'g')), ''), 140);

  -- Serialise concurrent inserts of one reporter so the limits below cannot be raced.
  perform pg_advisory_xact_lock(hashtext(new.reporter_id::text));

  if (select count(*) from public.reports r
        where r.reporter_id = new.reporter_id and r.created_at > now() - interval '1 hour') >= 5 then
    raise exception 'rate_limit_hour';
  end if;

  -- Same type within ~300 m (0.003 deg bounding box) in 15 minutes: max 2.
  if (select count(*) from public.reports r
        where r.reporter_id = new.reporter_id
          and r.type = new.type
          and r.created_at > now() - interval '15 minutes'
          and abs(r.lat - new.lat) <= 0.003
          and abs(r.lon - new.lon) <= 0.003) >= 2 then
    raise exception 'rate_limit_type_area';
  end if;

  return new;
end;
$$;

drop trigger if exists reports_before_insert on public.reports;
create trigger reports_before_insert
  before insert on public.reports
  for each row execute function public.reports_before_insert();

-- Clients have no UPDATE grant, but make the immutable columns explicit for service-role/dashboard edits too.
create or replace function public.reports_before_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.id := old.id;
  new.reporter_id := old.reporter_id;
  new.created_at := old.created_at;
  new.type := old.type;
  new.lat := old.lat;
  new.lon := old.lon;
  new.expires_at := old.expires_at;
  return new;
end;
$$;

drop trigger if exists reports_before_update on public.reports;
create trigger reports_before_update
  before update on public.reports
  for each row execute function public.reports_before_update();

-- ---------------------------------------------------------------------------
-- BEFORE INSERT on report_votes: no voting on your own report or on an inactive one.
-- ---------------------------------------------------------------------------
create or replace function public.report_votes_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_report public.reports%rowtype;
begin
  select * into v_report from public.reports where id = new.report_id;
  if not found or v_report.status <> 'active' or v_report.expires_at <= now() then
    raise exception 'report_inactive';
  end if;
  if v_report.reporter_id = new.voter_id then
    raise exception 'own_report_vote';
  end if;
  new.created_at := now();
  return new;
end;
$$;

drop trigger if exists report_votes_before_insert on public.report_votes;
create trigger report_votes_before_insert
  before insert on public.report_votes
  for each row execute function public.report_votes_before_insert();

-- ---------------------------------------------------------------------------
-- AFTER INSERT/UPDATE/DELETE on report_votes: recount and move the report out of 'active' when
-- the crowd says so. Rules (simple on purpose, tune here):
--   hidden   : false_count >= 3 and false_count > confirm_count
--   resolved : resolved_count >= 2 and resolved_count > confirm_count
-- hidden wins over resolved. Only 'active' reports change status; nothing is ever reactivated.
-- ---------------------------------------------------------------------------
create or replace function public.report_votes_recount()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_confirm int;
  v_resolved int;
  v_false int;
begin
  v_id := case when tg_op = 'DELETE' then old.report_id else new.report_id end;
  select count(*) filter (where kind = 'confirm'),
         count(*) filter (where kind = 'resolved'),
         count(*) filter (where kind = 'false')
    into v_confirm, v_resolved, v_false
    from public.report_votes where report_id = v_id;

  update public.reports r
     set confirm_count = v_confirm,
         resolved_count = v_resolved,
         false_count = v_false,
         status = case
           when r.status <> 'active' then r.status
           when v_false >= 3 and v_false > v_confirm then 'hidden'
           when v_resolved >= 2 and v_resolved > v_confirm then 'resolved'
           else r.status
         end
   where r.id = v_id;
  return null;
end;
$$;

drop trigger if exists report_votes_recount on public.report_votes;
create trigger report_votes_recount
  after insert or update or delete on public.report_votes
  for each row execute function public.report_votes_recount();

-- Trigger functions are never meant to be called directly.
revoke all on function public.reports_before_insert() from public, anon, authenticated;
revoke all on function public.reports_before_update() from public, anon, authenticated;
revoke all on function public.report_votes_before_insert() from public, anon, authenticated;
revoke all on function public.report_votes_recount() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- RLS + grants (minimal). Anonymous sign-in users have the 'authenticated' role.
-- ---------------------------------------------------------------------------
alter table public.reports enable row level security;
alter table public.report_votes enable row level security;

revoke all on table public.reports from public, anon, authenticated;
revoke all on table public.report_votes from public, anon, authenticated;

-- reporter_id is deliberately NOT selectable through the API: it would let anyone link one person's reports
-- together. The app marks the reports created on this device locally. (Supabase Realtime payloads are built
-- from the replication stream and may still include it; it is a random per-device uuid, not an identity.)
grant select (id, type, severity, note, lat, lon, city_id, created_at, expires_at, status,
              confirm_count, resolved_count, false_count) on public.reports to anon, authenticated;
-- Column-level INSERT: the client cannot even name reporter_id, expires_at, status or the counters.
grant insert (type, severity, note, lat, lon, city_id) on public.reports to authenticated;

grant select on public.report_votes to authenticated;
grant insert (report_id, kind) on public.report_votes to authenticated;

drop policy if exists reports_select_active on public.reports;
create policy reports_select_active on public.reports
  for select to anon, authenticated
  using (status = 'active' and expires_at > now());

drop policy if exists reports_insert_own on public.reports;
create policy reports_insert_own on public.reports
  for insert to authenticated
  with check (reporter_id = auth.uid());

drop policy if exists report_votes_select_own on public.report_votes;
create policy report_votes_select_own on public.report_votes
  for select to authenticated
  using (voter_id = auth.uid());

drop policy if exists report_votes_insert_own on public.report_votes;
create policy report_votes_insert_own on public.report_votes
  for insert to authenticated
  with check (voter_id = auth.uid());
-- No UPDATE / DELETE policies and no such grants: clients cannot edit or delete anything.

-- ---------------------------------------------------------------------------
-- Realtime. RLS applies to realtime too: subscribers only receive rows their SELECT policy allows.
-- Consequence: when a report turns 'resolved'/'hidden' the row stops being visible, so the UPDATE may
-- not reach clients. The app therefore also re-syncs periodically and drops expired reports locally.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'reports'
     ) then
    alter publication supabase_realtime add table public.reports;
  end if;
end
$$;

-- ===========================================================================
-- POWER ZONES
-- Cell = floor(lon / 0.01) -> cell_x, floor(lat / 0.01) -> cell_y (about 1.1 km). Only the cell is stored,
-- never the exact point. One CURRENT vote per voter per cell; changing your vote replaces it and refreshes
-- updated_at. Freshness: an 'out' vote counts 6 h, an 'on' vote counts 2 h (strictly less than the window).
-- Zone status = majority of fresh votes (tie -> 'unknown'); confirmed = at least 3 fresh votes and not a tie.
-- Keep these numbers in sync with src/reports-logic.js (OUT_FRESH_HOURS, ON_FRESH_HOURS, MIN_QUORUM).
-- ===========================================================================
create table if not exists public.power_votes (
  cell_x     integer not null,
  cell_y     integer not null,
  voter_id   uuid not null default auth.uid(),
  state      text not null check (state in ('out', 'on')),
  updated_at timestamptz not null default now(),
  primary key (cell_x, cell_y, voter_id)
);

-- Per-vote-change log used only for rate limiting (10 changes / hour / voter). Never readable by clients.
create table if not exists public.power_vote_log (
  voter_id uuid not null,
  at       timestamptz not null default now()
);
create index if not exists power_vote_log_idx on public.power_vote_log (voter_id, at desc);
create index if not exists power_votes_updated_idx on public.power_votes (updated_at);

create table if not exists public.power_zones (
  cell_x       integer not null,
  cell_y       integer not null,
  out_count    integer not null default 0,
  on_count     integer not null default 0,
  fresh_votes  integer not null default 0,
  status       text not null check (status in ('out', 'on', 'unknown')),
  confirmed    boolean not null default false,
  last_vote_at timestamptz not null,
  last_out_at  timestamptz,
  last_on_at   timestamptz,
  primary key (cell_x, cell_y)
);
create index if not exists power_zones_last_vote_idx on public.power_zones (last_vote_at desc);

-- Recount FRESH votes of one cell and upsert / delete its zone row.
create or replace function public.recompute_power_zone(p_x integer, p_y integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_out integer; v_on integer;
  v_last timestamptz; v_last_out timestamptz; v_last_on timestamptz;
  v_status text;
begin
  select count(*) filter (where state = 'out'),
         count(*) filter (where state = 'on'),
         max(updated_at),
         max(updated_at) filter (where state = 'out'),
         max(updated_at) filter (where state = 'on')
    into v_out, v_on, v_last, v_last_out, v_last_on
    from public.power_votes
   where cell_x = p_x and cell_y = p_y
     and ((state = 'out' and updated_at > now() - interval '6 hours')
       or (state = 'on' and updated_at > now() - interval '2 hours'));

  if v_out + v_on = 0 then
    delete from public.power_zones where cell_x = p_x and cell_y = p_y;
    return;
  end if;

  v_status := case when v_out > v_on then 'out' when v_on > v_out then 'on' else 'unknown' end;
  insert into public.power_zones as z (cell_x, cell_y, out_count, on_count, fresh_votes, status, confirmed, last_vote_at, last_out_at, last_on_at)
  values (p_x, p_y, v_out, v_on, v_out + v_on, v_status, (v_out + v_on) >= 3 and v_status <> 'unknown', v_last, v_last_out, v_last_on)
  on conflict (cell_x, cell_y) do update
    set out_count = excluded.out_count, on_count = excluded.on_count, fresh_votes = excluded.fresh_votes,
        status = excluded.status, confirmed = excluded.confirmed,
        last_vote_at = excluded.last_vote_at, last_out_at = excluded.last_out_at, last_on_at = excluded.last_on_at;
end;
$$;

-- The ONLY way a client votes. Validates, computes the cell server-side, upserts, rate-limits, recomputes.
create or replace function public.cast_power_vote(p_lat numeric, p_lon numeric, p_state text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_x integer;
  v_y integer;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_state is null or p_state not in ('out', 'on') then
    raise exception 'invalid_state';
  end if;
  if p_lat is null or p_lon is null
     or p_lat not between -27.7 and -19.2 or p_lon not between -62.7 and -54.2 then
    raise exception 'outside_paraguay';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_uid::text));
  if (select count(*) from public.power_vote_log l where l.voter_id = v_uid and l.at > now() - interval '1 hour') >= 10 then
    raise exception 'rate_limit_power';
  end if;

  v_x := floor(p_lon / 0.01)::integer;
  v_y := floor(p_lat / 0.01)::integer;

  insert into public.power_votes as pv (cell_x, cell_y, voter_id, state, updated_at)
  values (v_x, v_y, v_uid, p_state, now())
  on conflict (cell_x, cell_y, voter_id) do update set state = excluded.state, updated_at = now();

  insert into public.power_vote_log (voter_id, at) values (v_uid, now());
  perform public.recompute_power_zone(v_x, v_y);
  return json_build_object('cell_x', v_x, 'cell_y', v_y, 'state', p_state);
end;
$$;

-- Freshness expires with TIME, not only on new votes: run this every few minutes (pg_cron example below).
create or replace function public.refresh_power_zones()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  n integer := 0;
begin
  delete from public.power_votes where updated_at <= now() - interval '6 hours';
  delete from public.power_vote_log where at <= now() - interval '1 day';
  for r in select cell_x, cell_y from public.power_zones loop
    perform public.recompute_power_zone(r.cell_x, r.cell_y);
    n := n + 1;
  end loop;
  return n;
end;
$$;

revoke all on function public.recompute_power_zone(integer, integer) from public, anon, authenticated;
revoke all on function public.refresh_power_zones() from public, anon, authenticated;
revoke all on function public.cast_power_vote(numeric, numeric, text) from public, anon;
grant execute on function public.cast_power_vote(numeric, numeric, text) to authenticated;

alter table public.power_votes enable row level security;
alter table public.power_vote_log enable row level security;
alter table public.power_zones enable row level security;
revoke all on table public.power_votes from public, anon, authenticated;
revoke all on table public.power_vote_log from public, anon, authenticated;
revoke all on table public.power_zones from public, anon, authenticated;
-- power_votes / power_vote_log: RLS on, NO policies, NO grants: clients cannot read or write them directly.
grant select on public.power_zones to anon, authenticated;
drop policy if exists power_zones_select_fresh on public.power_zones;
create policy power_zones_select_fresh on public.power_zones
  for select to anon, authenticated
  using (last_vote_at > now() - interval '6 hours');

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'power_zones'
     ) then
    alter publication supabase_realtime add table public.power_zones;
  end if;
end
$$;

-- Periodic recompute (DOCUMENTATION ONLY): run it yourself once pg_cron is enabled.
--
-- select cron.schedule('arahecha-power-refresh', '*/5 * * * *', $$ select public.refresh_power_zones() $$);

-- ---------------------------------------------------------------------------
-- Cleanup (DOCUMENTATION ONLY): delete reports that expired more than 7 days ago (votes cascade).
-- Run it yourself in the SQL editor once pg_cron is enabled (Database > Extensions).
--
-- create extension if not exists pg_cron;
-- select cron.schedule(
--   'arahecha-reports-cleanup',
--   '17 3 * * *',
--   $$ delete from public.reports where expires_at < now() - interval '7 days' $$
-- );
