// Pure input validation for the subscribe/unsubscribe edge functions (no Deno APIs).

export const MAX_BODY_BYTES = 4096;
export const MAX_ENDPOINT_LENGTH = 2048;

/** Generous bounding box around Paraguay. */
export const PARAGUAY_BOUNDS = Object.freeze({ minLat: -27.7, maxLat: -19.2, minLon: -62.7, maxLon: -54.2 });

/** Push services we are willing to POST to (SSRF / abuse guard). Suffix match on the hostname. */
export const ALLOWED_PUSH_HOSTS = Object.freeze([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
]);

const B64URL = /^[A-Za-z0-9_-]+$/;
const fail = (error) => ({ ok: false, error });

function validEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > MAX_ENDPOINT_LENGTH) return false;
  let u;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  return ALLOWED_PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** @returns {{ok:true, value:{endpoint,p256dh,auth,cityId,lat,lon}}|{ok:false,error:string}} */
export function validateSubscribe(body, cities) {
  if (!isObject(body)) return fail('body must be an object');
  if (!validEndpoint(body.endpoint)) return fail('invalid endpoint');
  const keys = body.keys;
  if (!isObject(keys)) return fail('invalid keys');
  const { p256dh, auth } = keys;
  // p256dh: 65-byte uncompressed P-256 point -> 87 base64url chars. auth: 16 bytes -> 22 chars.
  if (typeof p256dh !== 'string' || p256dh.length < 86 || p256dh.length > 90 || !B64URL.test(p256dh)) return fail('invalid p256dh');
  if (typeof auth !== 'string' || auth.length < 20 || auth.length > 24 || !B64URL.test(auth)) return fail('invalid auth');
  if (typeof body.cityId !== 'string') return fail('invalid cityId');
  const city = cities.find((c) => c.id === body.cityId);
  if (!city) return fail('unknown cityId');
  const b = PARAGUAY_BOUNDS;
  const { lat, lon } = body;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return fail('invalid coordinates');
  if (lat < b.minLat || lat > b.maxLat || lon < b.minLon || lon > b.maxLon) return fail('coordinates outside Paraguay');
  // Store the canonical city coordinates, not the client-supplied ones.
  return { ok: true, value: { endpoint: body.endpoint, p256dh, auth, cityId: city.id, lat: city.lat, lon: city.lon } };
}

export function validateUnsubscribe(body) {
  if (!isObject(body)) return fail('body must be an object');
  if (!validEndpoint(body.endpoint)) return fail('invalid endpoint');
  return { ok: true, value: { endpoint: body.endpoint } };
}

/** CORS headers limited to one allowed origin (ALLOWED_ORIGIN env). No match -> no allow-origin header. */
export function corsHeaders(origin, allowedOrigin) {
  const h = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    Vary: 'Origin',
  };
  if (allowedOrigin && origin === allowedOrigin) h['Access-Control-Allow-Origin'] = origin;
  return h;
}
