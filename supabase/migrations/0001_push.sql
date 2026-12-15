-- Arahecha Web Push backend schema.
-- Both tables are touched ONLY by edge functions using the service role key.
-- RLS is enabled with NO policies, so the anon/authenticated roles can read or write nothing.

create extension if not exists pgcrypto;

create table if not exists public.push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  endpoint     text not null unique,
  p256dh       text not null,
  auth         text not null,
  city_id      text not null,
  lat          double precision not null,
  lon          double precision not null,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create index if not exists push_subscriptions_city_idx on public.push_subscriptions (city_id);

-- Subscription-independent dedupe: one row per alert window, severity and stage per city, however many
-- subscribers. stage is 'early' (heads-up, 3-12 h ahead) or 'imminent' (within 3 h / already active).
-- window_start is the Open-Meteo local wall-clock string (America/Asuncion), e.g. '2026-12-15T14:00'.
create table if not exists public.sent_alerts (
  city_id      text not null,
  alert_type   text not null,
  window_start text not null,
  severity     text not null,
  stage        text not null check (stage in ('early', 'imminent')),
  sent_at      timestamptz not null default now(),
  constraint sent_alerts_unique unique (city_id, alert_type, window_start, severity, stage)
);

create index if not exists sent_alerts_sent_at_idx on public.sent_alerts (sent_at);

alter table public.push_subscriptions enable row level security;
alter table public.sent_alerts enable row level security;
-- Intentionally no policies. The service role bypasses RLS.

-- ---------------------------------------------------------------------------
-- Scheduling (DOCUMENTATION ONLY, run it yourself after deploying check-alerts).
-- Replace <project-ref> and <service-role-key>. Prefer Supabase Vault over a literal key:
-- https://supabase.com/docs/guides/functions/schedule-functions
--
-- create extension if not exists pg_cron;
-- create extension if not exists pg_net;
--
-- select cron.schedule(
--   'arahecha-check-alerts',
--   '*/30 * * * *',
--   $$
--   select net.http_post(
--     url     := 'https://<project-ref>.supabase.co/functions/v1/check-alerts',
--     headers := jsonb_build_object(
--       'Content-Type',  'application/json',
--       'Authorization', 'Bearer <service-role-key>'
--     ),
--     body    := '{}'::jsonb
--   );
--   $$
-- );
--
-- Remove with: select cron.unschedule('arahecha-check-alerts');
