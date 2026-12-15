// Edge function: register/refresh a Web Push subscription. Deno runtime.
// Env: ALLOWED_ORIGIN (e.g. https://user.github.io), SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY (both injected automatically by Supabase).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { CITIES } from '../_shared/cities.js';
import { validateSubscribe, corsHeaders, MAX_BODY_BYTES } from '../_shared/validate.js';

const ALLOWED_ORIGIN = Deno.env.get('ALLOWED_ORIGIN') ?? '';

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req.headers.get('origin') ?? '', ALLOWED_ORIGIN);
  const reply = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'method not allowed' });

  // Browsers cannot spoof Origin; this also blocks casual cross-site abuse. Non-browser clients are
  // not blocked by it, which is why validation below is strict.
  if (ALLOWED_ORIGIN && req.headers.get('origin') !== ALLOWED_ORIGIN) return reply(403, { error: 'origin not allowed' });

  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) return reply(413, { error: 'payload too large' });
  const raw = await req.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return reply(413, { error: 'payload too large' });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return reply(400, { error: 'invalid json' });
  }
  const result = validateSubscribe(body, CITIES);
  if (!result.ok) return reply(400, { error: result.error });
  const v = result.value;

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { error } = await db.from('push_subscriptions').upsert(
    { endpoint: v.endpoint, p256dh: v.p256dh, auth: v.auth, city_id: v.cityId, lat: v.lat, lon: v.lon, last_seen_at: new Date().toISOString() },
    { onConflict: 'endpoint' },
  );
  if (error) {
    console.error('subscribe upsert failed', error.code);
    return reply(500, { error: 'could not save subscription' });
  }
  return reply(200, { ok: true });
});
