import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSubscribe,
  validateUnsubscribe,
  PARAGUAY_BOUNDS,
  MAX_BODY_BYTES,
  corsHeaders,
} from '../supabase/functions/_shared/validate.js';
import { CITIES } from '../src/cities.js';

const good = () => ({
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
  keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
  cityId: 'asuncion',
  lat: -25.2637,
  lon: -57.5759,
});

test('valid subscribe body passes and uses the canonical city coordinates', () => {
  const r = validateSubscribe(good(), CITIES);
  assert.equal(r.ok, true);
  assert.equal(r.value.cityId, 'asuncion');
  assert.equal(r.value.lat, CITIES[0].lat);
  assert.equal(r.value.lon, CITIES[0].lon);
  assert.equal(r.value.p256dh.length, 87);
});

test('rejects non-objects', () => {
  for (const b of [null, undefined, 'x', 5, []]) assert.equal(validateSubscribe(b, CITIES).ok, false);
});

test('endpoint must be https, a URL, within length and an allowed push host', () => {
  const bad = ['http://fcm.googleapis.com/x', 'ftp://a/b', 'not a url', '', 'https://evil.example.com/x', 'https://localhost/x', 'https://fcm.googleapis.com.evil.com/x', 'https://' + 'a'.repeat(3000) + '.push.apple.com/x'];
  for (const endpoint of bad) assert.equal(validateSubscribe({ ...good(), endpoint }, CITIES).ok, false, endpoint);
  const ok = ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/x', 'https://wns2-par02p.notify.windows.com/w/?token=x'];
  for (const endpoint of ok) assert.equal(validateSubscribe({ ...good(), endpoint }, CITIES).ok, true, endpoint);
});

test('endpoint with credentials is rejected', () => {
  assert.equal(validateSubscribe({ ...good(), endpoint: 'https://user:pw@fcm.googleapis.com/x' }, CITIES).ok, false);
});

test('key lengths and charset are enforced', () => {
  const g = good();
  assert.equal(validateSubscribe({ ...g, keys: { ...g.keys, p256dh: 'B'.repeat(10) } }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...g, keys: { ...g.keys, auth: 'a'.repeat(60) } }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...g, keys: { ...g.keys, auth: 'a!'.repeat(11) } }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...g, keys: undefined }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...g, keys: { p256dh: 5, auth: 6 } }, CITIES).ok, false);
});

test('cityId must be in the allowed list', () => {
  assert.equal(validateSubscribe({ ...good(), cityId: 'geo' }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...good(), cityId: 'buenos-aires' }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...good(), cityId: 5 }, CITIES).ok, false);
});

test('lat/lon must be finite numbers inside Paraguay bounds', () => {
  const b = PARAGUAY_BOUNDS;
  assert.equal(validateSubscribe({ ...good(), lat: b.minLat }, CITIES).ok, true);
  assert.equal(validateSubscribe({ ...good(), lat: b.minLat - 0.01 }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...good(), lat: b.maxLat + 0.01 }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...good(), lon: b.minLon - 0.01 }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...good(), lon: b.maxLon + 0.01 }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...good(), lat: '-25' }, CITIES).ok, false);
  assert.equal(validateSubscribe({ ...good(), lon: NaN }, CITIES).ok, false);
});

test('all built-in cities sit inside the Paraguay bounds', () => {
  const b = PARAGUAY_BOUNDS;
  for (const c of CITIES) {
    assert.ok(c.lat >= b.minLat && c.lat <= b.maxLat && c.lon >= b.minLon && c.lon <= b.maxLon, c.id);
  }
});

test('unsubscribe needs only a valid https endpoint', () => {
  assert.equal(validateUnsubscribe({ endpoint: 'https://fcm.googleapis.com/x' }).ok, true);
  assert.equal(validateUnsubscribe({ endpoint: 'http://fcm.googleapis.com/x' }).ok, false);
  assert.equal(validateUnsubscribe({}).ok, false);
  assert.equal(validateUnsubscribe(null).ok, false);
});

test('payload size cap constant is small', () => {
  assert.ok(MAX_BODY_BYTES > 0 && MAX_BODY_BYTES <= 8192);
});

test('corsHeaders only echoes the allowed origin', () => {
  assert.equal(corsHeaders('https://a.example', 'https://a.example')['Access-Control-Allow-Origin'], 'https://a.example');
  assert.equal(corsHeaders('https://evil.example', 'https://a.example')['Access-Control-Allow-Origin'], undefined);
  assert.equal(corsHeaders('https://a.example', '')['Access-Control-Allow-Origin'], undefined);
  assert.equal(corsHeaders('https://a.example', 'https://a.example').Vary, 'Origin');
});
