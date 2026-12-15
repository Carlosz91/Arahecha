import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  urlBase64ToUint8Array,
  buildSubscriptionPayload,
  isPushConfigured,
  functionUrl,
  detectIOS,
  getPushUiState,
} from '../src/push.js';

const KEYS = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: KEYS }) };
const CITY = { id: 'asuncion', lat: -25.2637, lon: -57.5759 };

test('urlBase64ToUint8Array decodes url-safe base64 without padding', () => {
  // "hello?>" -> aGVsbG8/Pg  (standard) -> aGVsbG8_Pg (url-safe, unpadded)
  const out = urlBase64ToUint8Array('aGVsbG8_Pg');
  assert.ok(out instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(out), 'hello?>');
});

test('urlBase64ToUint8Array handles empty input', () => {
  assert.equal(urlBase64ToUint8Array('').length, 0);
});

test('buildSubscriptionPayload builds {endpoint, keys, cityId, lat, lon}', () => {
  assert.deepEqual(buildSubscriptionPayload(SUB, CITY), {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    keys: KEYS,
    cityId: 'asuncion',
    lat: -25.2637,
    lon: -57.5759,
  });
});

test('buildSubscriptionPayload returns null for missing keys, bad endpoint or non-finite coords', () => {
  assert.equal(buildSubscriptionPayload(null, CITY), null);
  assert.equal(buildSubscriptionPayload({ toJSON: () => ({ endpoint: 'https://x.y/z', keys: {} }) }, CITY), null);
  assert.equal(buildSubscriptionPayload({ toJSON: () => ({ endpoint: 'http://x.y/z', keys: KEYS }) }, CITY), null);
  assert.equal(buildSubscriptionPayload(SUB, { id: 'asuncion', lat: NaN, lon: 1 }), null);
  assert.equal(buildSubscriptionPayload(SUB, null), null);
});

test('isPushConfigured requires all three values', () => {
  assert.equal(isPushConfigured({ vapidPublicKey: '', supabaseUrl: '', supabaseAnonKey: '' }), false);
  assert.equal(isPushConfigured({ vapidPublicKey: 'k', supabaseUrl: 'https://a.supabase.co', supabaseAnonKey: '' }), false);
  assert.equal(isPushConfigured({ vapidPublicKey: 'k', supabaseUrl: 'https://a.supabase.co', supabaseAnonKey: 'x' }), true);
  assert.equal(isPushConfigured(undefined), false);
});

test('functionUrl joins without double slashes', () => {
  const cfg = { supabaseUrl: 'https://a.supabase.co/' };
  assert.equal(functionUrl(cfg, 'subscribe'), 'https://a.supabase.co/functions/v1/subscribe');
  assert.equal(functionUrl({ supabaseUrl: 'https://a.supabase.co' }, 'unsubscribe'), 'https://a.supabase.co/functions/v1/unsubscribe');
});

test('detectIOS: iPhone, iPad (desktop UA with touch) yes; Android and desktop no', () => {
  assert.equal(detectIOS({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 }), true);
  assert.equal(detectIOS({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 }), true);
  assert.equal(detectIOS({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 }), false);
  assert.equal(detectIOS({ userAgent: 'Mozilla/5.0 (Linux; Android 14)', platform: 'Linux armv8l', maxTouchPoints: 5 }), false);
});

const base = {
  supported: true, configured: true, ios: false, standalone: false,
  permission: 'default', subscribedCityId: null, selectedCityId: 'asuncion',
};
const cityName = (id) => ({ asuncion: 'Asunción', luque: 'Luque' })[id];

test('ui state: not configured wins over everything except unsupported/ios', () => {
  const s = getPushUiState({ ...base, configured: false }, cityName);
  assert.equal(s.kind, 'not-configured');
  assert.equal(s.canEnable, false);
});

test('ui state: unsupported', () => {
  const s = getPushUiState({ ...base, supported: false }, cityName);
  assert.equal(s.kind, 'unsupported');
  assert.equal(s.canEnable, false);
});

test('ui state: iOS in a normal Safari tab asks to install to home screen', () => {
  const s = getPushUiState({ ...base, supported: false, ios: true, standalone: false }, cityName);
  assert.equal(s.kind, 'ios-install');
  assert.match(s.message, /pantalla de inicio/);
  assert.equal(s.canEnable, false);
});

test('ui state: iOS installed (standalone) and supported behaves normally', () => {
  const s = getPushUiState({ ...base, ios: true, standalone: true }, cityName);
  assert.equal(s.kind, 'inactive');
  assert.equal(s.canEnable, true);
});

test('ui state: permission denied', () => {
  const s = getPushUiState({ ...base, permission: 'denied' }, cityName);
  assert.equal(s.kind, 'denied');
  assert.equal(s.canEnable, false);
});

test('ui state: geolocation selection cannot subscribe', () => {
  const s = getPushUiState({ ...base, selectedCityId: 'geo' }, cityName);
  assert.equal(s.kind, 'needs-city');
  assert.equal(s.canEnable, false);
});

test('ui state: inactive -> can enable for the selected city', () => {
  const s = getPushUiState(base, cityName);
  assert.equal(s.kind, 'inactive');
  assert.equal(s.canEnable, true);
  assert.equal(s.canDisable, false);
  assert.match(s.enableLabel, /Activar avisos/);
});

test('ui state: active for the selected city', () => {
  const s = getPushUiState({ ...base, permission: 'granted', subscribedCityId: 'asuncion' }, cityName);
  assert.equal(s.kind, 'active');
  assert.match(s.message, /Asunción/);
  assert.equal(s.canEnable, false);
  assert.equal(s.canDisable, true);
});

test('ui state: active for another city offers to switch', () => {
  const s = getPushUiState({ ...base, permission: 'granted', subscribedCityId: 'luque' }, cityName);
  assert.equal(s.kind, 'active-other');
  assert.match(s.message, /Luque/);
  assert.equal(s.canEnable, true);
  assert.match(s.enableLabel, /Asunción/);
  assert.equal(s.canDisable, true);
});
