# Arahecha Web Push backend (Supabase)

Nothing here has been deployed or run. These are the steps YOU do yourself.
Requirements: a Supabase account, Node.js, and the [Supabase CLI](https://supabase.com/docs/guides/cli).

## What it does
- `subscribe` / `unsubscribe` (Edge Functions): store/delete a browser push subscription for one city.
- `check-alerts` (Edge Function, every 30 min via pg_cron): one Open-Meteo call per city that has subscribers, runs the same rules as the app (`src/alerts.js`), skips windows/stages already in `sent_alerts`, sends Web Push, deletes subscriptions that answer 404/410.
- Tables `push_subscriptions` and `sent_alerts` have RLS enabled with no policies; only the service role (edge functions) can touch them.

### Notification policy (decision)
Notify on every `warning`, plus `watch` for hail only (damaging and actionable). Thunderstorm/wind watches are frequent in summer and would cause fatigue. At most 3 notifications per city per run. `extreme_wind` replaces an overlapping plain `wind` alert. Edit `NOTIFY_POLICY` in `supabase/functions/_shared/notify-logic.js`. Because dedupe is per city (not per subscriber), someone who subscribes after an alert was already sent will not receive that one.

**Two stages per alert window** (constants `HORIZON_EARLY_HOURS = 12` and `IMMINENT_HOURS = 3`, in `notify-logic.js`; times are America/Asuncion wall-clock as returned by Open-Meteo):
- `early`: the window starts more than 3 h and up to 12 h ahead. Title: "Se viene: <alerta> en <ciudad> desde las HH:MM aprox."
- `imminent`: the window starts within 3 h (exactly 3 h counts as imminent) or is already active. Title: "Llega en ~N h: <alerta> en <ciudad>, entre HH y HH" plus ", ráfagas de hasta X km/h" when the alert carries a peak gust (today only `extreme_wind` does); "Ahora: ..." if already active.
- An alert first seen within 3 h only gets `imminent` (early is skipped). A sent `imminent` also suppresses a late `early` (e.g. the forecast slips later).
- Each window gets at most one `early` and one `imminent` push. A severity escalation (watch to warning) in the same window re-notifies once at the current stage.
- Dedupe and claim-before-send use the unique key `(city_id, alert_type, window_start, severity, stage)`; the notification tag includes severity and stage so the imminent push shows as a new notification instead of replacing the heads-up.
- Known limit: hours between wall-clock strings are computed without a DST offset, so around a Paraguay DST change the 3 h / 12 h cut-offs can be off by one hour.

**Schema note:** `sent_alerts` gained a `stage` column and the unique key above. Because nothing had been deployed yet, `0001_push.sql` was edited in place. If you already ran the old version, drop `sent_alerts` (it is only a dedupe cache) and re-run that part, or add: `alter table public.sent_alerts add column stage text not null default 'imminent' check (stage in ('early','imminent')); alter table public.sent_alerts drop constraint sent_alerts_unique; alter table public.sent_alerts add constraint sent_alerts_unique unique (city_id, alert_type, window_start, severity, stage);`

## Steps
1. **Create a project** at https://supabase.com/dashboard (note the project ref, the URL `https://<ref>.supabase.co`, and the `anon` key under Project Settings > API).
2. **Link the CLI** (from the repo root): `supabase login` then `supabase link --project-ref <ref>`.
3. **Run the migration**: `supabase db push` (applies `supabase/migrations/0001_push.sql`), or paste that file into the SQL editor.
4. **Generate VAPID keys**: `npx web-push generate-vapid-keys`. Keep the private key secret.
5. **Set secrets** (`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically):
   ```
   supabase secrets set VAPID_PUBLIC_KEY=<public> VAPID_PRIVATE_KEY=<private> VAPID_SUBJECT=mailto:you@example.com ALLOWED_ORIGIN=https://<where-the-app-is-hosted>
   ```
   `ALLOWED_ORIGIN` is the exact origin (no path, no trailing slash) serving the PWA, e.g. `https://user.github.io`. For local testing you may temporarily use `http://localhost:3000` (push needs https or localhost).
6. **Sync shared modules** (only needed after editing `src/alerts.js` or `src/cities.js` (this also covers the city list used to validate subscriptions)): `node scripts/sync-shared.mjs`. `node --test` fails if the copies in `supabase/functions/_shared/` drift.
7. **Deploy functions**: `supabase functions deploy subscribe`, `supabase functions deploy unsubscribe`, `supabase functions deploy check-alerts`.
8. **Enable the schedule**: open `supabase/migrations/0001_push.sql`, copy the commented pg_cron/pg_net block at the bottom, fill in `<project-ref>` and the service role key (prefer Supabase Vault), and run it in the SQL editor.
9. **Fill `src/config.js`**: `vapidPublicKey` (public key from step 4), `supabaseUrl`, `supabaseAnonKey`. Never put the VAPID private key or service role key there. Then bump `VERSION` in `sw.js` so installed copies refresh, and redeploy the static site.
10. **Smoke test**: open the app, enable notifications, then call check-alerts by hand:
    ```
    curl -X POST https://<ref>.supabase.co/functions/v1/check-alerts -H "Authorization: Bearer <service-role-key>"
    ```
    It returns a JSON summary (`sent`, `removed`, `failed`). A notification only appears when a qualifying alert exists.

## Notes
- iOS (16.4+) only delivers Web Push to the app installed to the home screen.
- `icons/icon.svg` is used as the notification icon; some platforms (notably Android) ignore SVG notification icons. Add a 192x192 PNG and point `sw.js` at it for reliable icons.
- Alerts are derived from forecast models and are not official DMH warnings.

## Stage 2: reports (the "Reportes" tab)
Migration `supabase/migrations/0002_reports.sql`. Nothing has been deployed or run against a real project; the SQL was only executed in a local in-memory Postgres (PGlite) with stubs for `auth.uid()`, the `anon`/`authenticated` roles and the `supabase_realtime` publication. Without the config below the tab runs in **demonstration mode** (only your own reports/votes, stored in this browser, with a visible banner).

### What it does
- **Raudales (floods)**: point reports (`reports` table). TTL 6 h, coordinates rounded to 3 decimals (~100 m) by the server, optional severity and a 140-character note, confirm / "ya se resolvió" / "es falso" votes (`report_votes`, one per person, never on your own report). 2 "resolved" votes (more than the confirmations) mark it resolved; 3 "false" votes (more than the confirmations) hide it. Limits: 5 reports/hour per device, 2 per type within ~300 m in 15 minutes.
- **Luz (power)**: zone votes, not point reports. The map is a grid of 0.01-degree cells (~1.1 km; `cell_x = floor(lon/0.01)`, `cell_y = floor(lat/0.01)`). Each person has one current state vote per cell, "out" (no hay luz) or "on" (ya hay luz), and can change it. A vote counts for 6 h ("out") or 2 h ("on"). Zone status = majority of fresh votes (tie = unconfirmed gray); a zone is "confirmada" only with at least 3 fresh votes, otherwise it is drawn dashed and labelled "sin confirmar". Clients call the RPC `cast_power_vote(lat, lon, state)` (max 10 vote changes/hour); the server computes the cell, so only the cell is stored. `power_votes` is private (no client grants, no policies); `power_zones` (public read) is maintained by `recompute_power_zone`.
- Constants live in two places that must match: `src/reports-logic.js` (`OUT_FRESH_HOURS`, `ON_FRESH_HOURS`, `MIN_QUORUM`, `CELL_SIZE_DEG`, `REPORT_TYPES[*].ttlHours`) and the SQL. A unit test checks the flood TTL.

### Steps (you do these)
1. **Run the migration**: `supabase db push` or paste `supabase/migrations/0002_reports.sql` in the SQL editor. It is idempotent. (Run `0001_push.sql` first only if you also use push.)
2. **Auth settings** (Authentication > Sign In / Providers): enable **Anonymous Sign-Ins**, and enable **CAPTCHA protection** (Cloudflare Turnstile or hCaptcha) so bots cannot mint unlimited anonymous identities. Note: with CAPTCHA on, `signInAnonymously` needs a captcha token; the app does not render a captcha widget yet, so either add one in `src/reports-store.js` (`signInAnonymously({ options: { captchaToken } })`) or leave CAPTCHA off while testing and accept weaker abuse protection.
3. **Realtime**: the migration adds `public.reports` and `public.power_zones` to the `supabase_realtime` publication. Confirm it under Database > Replication (or Realtime > tables). Realtime obeys RLS: a report that turns resolved/hidden stops being visible, so its removal may never arrive as an event. The app therefore re-syncs every 60 s even when live, and ignores expired reports/zones locally.
4. **Schedule the zone refresh** (needed because votes expire with time, not only when someone votes): enable `pg_cron` and run the commented examples in the migration: `select cron.schedule('arahecha-power-refresh', '*/5 * * * *', $$ select public.refresh_power_zones() $$);` and the daily cleanup that deletes reports expired more than 7 days ago.
5. **Fill `src/config.js`**: `REPORTS_CONFIG` reuses `PUSH_CONFIG.supabaseUrl` / `supabaseAnonKey` by default, so filling the existing two values is enough (or override them in `REPORTS_CONFIG`). Then bump `VERSION` in `sw.js` and redeploy the static site.
6. **Smoke test**: open the Reportes tab (banner "Modo demostración" disappears, indicator shows "En vivo"), send a flood report, cast a power vote from your location, and open the app on a second device to see it appear without refreshing.

### Security notes
- The `anon` key is public by design. It is safe **only because of RLS and the minimal grants** in the migration: clients can read active reports and fresh zones, insert reports (only the columns `type, severity, note, lat, lon, city_id`; `reporter_id`, `expires_at`, `status` and the counters are forced by triggers) and vote through the RPC / `report_votes` insert. They cannot update or delete anything, read other people's votes, or read `reporter_id` through the REST API.
- **Never** put the `service_role` key in `src/config.js` or anywhere in the client.
- User notes are untrusted text: the app only renders them with `textContent`.
- Abuse limits are per anonymous identity; a determined person can create many identities. CAPTCHA (step 2) is the main mitigation. Moderation of persistent abusers is out of scope for now.
- Supabase Realtime payloads may include `reporter_id` (a random per-device uuid) even though the REST API hides it.
- Report text and zone votes are crowd-sourced and unverified; the UI says so.
