// Web Push client. Pure helpers (tested) first; thin browser-API wrappers at the bottom.
import { PUSH_CONFIG } from './config.js';
import { CITIES, getCityById, GEO_ID } from './cities.js';

const STORE_KEY = 'arahecha:push';

// ---------- pure helpers ----------

/** Decode a URL-safe base64 string (VAPID public key) to bytes. */
export function urlBase64ToUint8Array(b64) {
  const padded = `${b64}${'='.repeat((4 - (b64.length % 4)) % 4)}`.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function isPushConfigured(cfg) {
  return Boolean(cfg?.vapidPublicKey && cfg?.supabaseUrl && cfg?.supabaseAnonKey);
}

export function functionUrl(cfg, name) {
  return `${cfg.supabaseUrl.replace(/\/+$/, '')}/functions/v1/${name}`;
}

/**
 * Build the body sent to the `subscribe` function, or null if anything is unusable.
 * @param {{toJSON:()=>{endpoint:string, keys:{p256dh:string, auth:string}}}} subscription
 * @param {{id:string, lat:number, lon:number}} city
 */
export function buildSubscriptionPayload(subscription, city) {
  const json = subscription?.toJSON?.();
  if (!json || typeof json.endpoint !== 'string' || !json.endpoint.startsWith('https://')) return null;
  const { p256dh, auth } = json.keys ?? {};
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || !p256dh || !auth) return null;
  if (!city || typeof city.id !== 'string' || !Number.isFinite(city.lat) || !Number.isFinite(city.lon)) return null;
  return { endpoint: json.endpoint, keys: { p256dh, auth }, cityId: city.id, lat: city.lat, lon: city.lon };
}

/** iPadOS 13+ reports a Mac user agent, so touch support is the tie-breaker. */
export function detectIOS({ userAgent = '', platform = '', maxTouchPoints = 0 } = {}) {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  return platform === 'MacIntel' && maxTouchPoints > 1;
}

/**
 * Decide what the notifications control shows. `cityName(id)` maps a city id to its name.
 * @returns {{kind:string, message:string, canEnable:boolean, canDisable:boolean, enableLabel:string}}
 */
export function getPushUiState(s, cityName) {
  const disableLabel = 'Desactivar avisos';
  const out = (kind, message, canEnable = false, canDisable = false, enableLabel = 'Activar avisos') => ({
    kind, message, canEnable, canDisable, enableLabel, disableLabel,
  });
  if (s.ios && !s.standalone && !s.supported) {
    return out('ios-install', 'En iPhone y iPad los avisos solo funcionan si instala la app: toque Compartir y elija "Agregar a pantalla de inicio", luego ábrala desde allí.');
  }
  if (!s.supported) return out('unsupported', 'Su navegador no admite notificaciones push.');
  if (!s.configured) return out('not-configured', 'Los avisos push aún no están configurados.');
  if (s.permission === 'denied') {
    return out('denied', 'El permiso de notificaciones está bloqueado. Habilítelo en los ajustes del navegador para activar los avisos.');
  }
  const canDisable = Boolean(s.subscribedCityId);
  if (s.selectedCityId === GEO_ID || !s.selectedCityId) {
    return out('needs-city', 'Elija una ciudad de la lista para recibir avisos (no disponible con "Mi ubicación").', false, canDisable);
  }
  if (s.subscribedCityId === s.selectedCityId) {
    return out('active', `Avisos activos para ${cityName(s.subscribedCityId) ?? s.subscribedCityId}.`, false, true);
  }
  if (s.subscribedCityId) {
    return out(
      'active-other',
      `Avisos activos para ${cityName(s.subscribedCityId) ?? s.subscribedCityId}.`,
      true,
      true,
      `Cambiar a ${cityName(s.selectedCityId) ?? s.selectedCityId}`,
    );
  }
  return out('inactive', 'Reciba avisos de alertas severas (advertencias) de la ciudad seleccionada.', true, false,
    `Activar avisos para ${cityName(s.selectedCityId) ?? s.selectedCityId}`);
}

// ---------- thin browser layer (not unit-tested; needs a real browser) ----------

export const pushSupported = () =>
  typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches === true || navigator.standalone === true;

export function readEnvironment() {
  return {
    supported: pushSupported(),
    configured: isPushConfigured(PUSH_CONFIG),
    ios: detectIOS(navigator),
    standalone: isStandalone(),
    permission: typeof Notification === 'undefined' ? 'default' : Notification.permission,
    subscribedCityId: readStoredCityId(),
  };
}

function readStoredCityId() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY));
    return getCityById(v?.cityId) ? v.cityId : null;
  } catch {
    return null;
  }
}

function storeCityId(cityId) {
  try {
    if (cityId) localStorage.setItem(STORE_KEY, JSON.stringify({ cityId }));
    else localStorage.removeItem(STORE_KEY);
  } catch {
    /* ignore */
  }
}

async function post(name, body) {
  const res = await fetch(functionUrl(PUSH_CONFIG, name), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      // Publishable keys (sb_publishable_...) are not JWTs: send them only as `apikey`, never as a Bearer token.
      apikey: PUSH_CONFIG.supabaseAnonKey,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/** Ask permission, subscribe and register with the backend. Returns the city id. Throws on failure. */
export async function enablePush(cityId) {
  const city = CITIES.find((c) => c.id === cityId);
  if (!city) throw new Error('unknown city');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(`permission ${permission}`);
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(PUSH_CONFIG.vapidPublicKey),
    });
  }
  const payload = buildSubscriptionPayload(sub, city);
  if (!payload) throw new Error('invalid subscription');
  try {
    await post('subscribe', payload);
  } catch (err) {
    // Do not keep a browser subscription the backend does not know about.
    await sub.unsubscribe().catch(() => {});
    throw err;
  }
  storeCityId(city.id);
  return city.id;
}

/** Tell the backend, then drop the browser subscription. */
export async function disablePush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await post('unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe().catch(() => {});
  }
  storeCityId(null);
}
