// Open-Meteo client. Falls back to a localStorage copy when the network fails.
const BASE = 'https://api.open-meteo.com/v1/forecast';
const CACHE_PREFIX = 'arahecha:forecast:';

const CURRENT = 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m';
const HOURLY = 'temperature_2m,precipitation_probability,precipitation,weather_code,wind_gusts_10m,cape';
const DAILY = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_gusts_10m_max';

export function buildForecastUrl(lat, lon) {
  const p = new URLSearchParams({
    latitude: lat.toFixed(2),
    longitude: lon.toFixed(2),
    timezone: 'America/Asuncion',
    forecast_days: '7',
    current: CURRENT,
    hourly: HOURLY,
    daily: DAILY,
    wind_speed_unit: 'kmh',
  });
  // URLSearchParams encodes "/" and ","; both are accepted by Open-Meteo.
  return `${BASE}?${p}`;
}

function isValid(data) {
  return Boolean(data?.current && Array.isArray(data?.hourly?.time) && Array.isArray(data?.daily?.time));
}

function storageGet(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function storageSet(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or unavailable: ignore */
  }
}

/**
 * @returns {Promise<{data:object, stale:boolean, savedAt:number|null}>}
 * `stale` is true when data came from a cache instead of a fresh network response.
 */
export async function fetchForecast(lat, lon, { signal } = {}) {
  const url = buildForecastUrl(lat, lon);
  const key = `${CACHE_PREFIX}${lat.toFixed(2)},${lon.toFixed(2)}`;
  try {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!isValid(data)) throw new Error('Unexpected response shape');
    // The service worker marks responses it served from its cache.
    const fromSwCache = res.headers.get('x-arahecha-cache') === 'hit';
    const saved = storageGet(key);
    if (!fromSwCache) storageSet(key, { savedAt: Date.now(), data });
    return { data, stale: fromSwCache, savedAt: fromSwCache ? saved?.savedAt ?? null : Date.now() };
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    const saved = storageGet(key);
    if (saved && isValid(saved.data)) return { data: saved.data, stale: true, savedAt: saved.savedAt ?? null };
    throw err;
  }
}
