// Edge function: scheduled alert check + Web Push delivery. Deno runtime.
// Trigger: pg_cron every 30 min with `Authorization: Bearer <service role key>`.
// Env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:... or https://...),
//      SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (injected automatically).
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';
import { CITIES } from '../_shared/cities.js';
import { deriveAlerts, sliceHourlyWindow } from '../_shared/alerts.js';
import { selectAlertsToSend, buildPushPayload } from '../_shared/notify-logic.js';

const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const WINDOW_HOURS = 48;
const SENT_RETENTION_DAYS = 7;
const HOURLY = 'precipitation_probability,precipitation,weather_code,wind_gusts_10m,cape';

function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

function authorized(req: Request): boolean {
  const m = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '');
  return Boolean(SERVICE_KEY && m && safeEqual(m[1], SERVICE_KEY));
}

async function fetchForecast(lat: number, lon: number) {
  const p = new URLSearchParams({
    latitude: lat.toFixed(2),
    longitude: lon.toFixed(2),
    timezone: 'America/Asuncion',
    forecast_days: '3',
    current: 'temperature_2m',
    hourly: HOURLY,
    wind_speed_unit: 'kmh',
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${p}`);
  if (!res.ok) throw new Error(`open-meteo HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.current?.time || !Array.isArray(data?.hourly?.time)) throw new Error('unexpected open-meteo shape');
  return data;
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  if (!authorized(req)) return new Response('unauthorized', { status: 401 });

  const vapidPublic = Deno.env.get('VAPID_PUBLIC_KEY');
  const vapidPrivate = Deno.env.get('VAPID_PRIVATE_KEY');
  const vapidSubject = Deno.env.get('VAPID_SUBJECT');
  if (!vapidPublic || !vapidPrivate || !vapidSubject) return new Response('vapid not configured', { status: 500 });
  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE_KEY);
  const summary = { cities: 0, claimed: 0, sent: 0, removed: 0, failed: 0, errors: [] as string[] };

  // Housekeeping.
  const cutoff = new Date(Date.now() - SENT_RETENTION_DAYS * 86400000).toISOString();
  await db.from('sent_alerts').delete().lt('sent_at', cutoff);

  const { data: subs, error: subsErr } = await db.from('push_subscriptions').select('id, endpoint, p256dh, auth, city_id');
  if (subsErr) return new Response('db error', { status: 500 });

  const byCity = new Map<string, typeof subs>();
  for (const s of subs ?? []) {
    if (!byCity.has(s.city_id)) byCity.set(s.city_id, []);
    byCity.get(s.city_id)!.push(s);
  }

  for (const [cityId, citySubs] of byCity) {
    const city = CITIES.find((c: { id: string }) => c.id === cityId);
    if (!city) continue; // stale city id; ignore
    summary.cities++;
    try {
      const data = await fetchForecast(city.lat, city.lon); // one Open-Meteo call per city
      const nowLocal: string = data.current.time;
      const alerts = deriveAlerts(sliceHourlyWindow(data.hourly, nowLocal, WINDOW_HOURS));

      const { data: sentRows } = await db.from('sent_alerts').select('city_id, alert_type, window_start, severity, stage').eq('city_id', cityId);
      const toSend = selectAlertsToSend({ cityId, alerts, sentRows: sentRows ?? [], nowLocal });

      for (const alert of toSend) {
        // Claim this window+severity+stage first: the unique constraint makes concurrent runs race-safe.
        // `alert.stage` ('early' | 'imminent') comes from selectAlertsToSend.
        const { data: claimed, error: claimErr } = await db
          .from('sent_alerts')
          .upsert(
            { city_id: cityId, alert_type: alert.type, window_start: alert.start, severity: alert.severity, stage: alert.stage },
            { onConflict: 'city_id,alert_type,window_start,severity,stage', ignoreDuplicates: true },
          )
          .select();
        if (claimErr || !claimed || claimed.length === 0) continue;
        summary.claimed++;

        const payload = JSON.stringify(buildPushPayload(city, alert, nowLocal));
        const dead: string[] = [];
        await Promise.all(
          citySubs.map(async (s) => {
            try {
              await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600, urgency: 'high' });
              summary.sent++;
            } catch (err) {
              const status = (err as { statusCode?: number }).statusCode;
              if (status === 404 || status === 410) dead.push(s.id);
              else summary.failed++;
            }
          }),
        );
        if (dead.length) {
          await db.from('push_subscriptions').delete().in('id', dead);
          summary.removed += dead.length;
        }
      }
    } catch (err) {
      summary.errors.push(`${cityId}: ${(err as Error).message}`);
    }
  }

  return new Response(JSON.stringify(summary), { status: 200, headers: { 'Content-Type': 'application/json' } });
});
