// Pure logic for the Radar tab (no DOM, no Leaflet): frame lists, tile URLs, labels.

// RainViewer free tier: tiles exist up to zoom 7 only. Verified empirically: zoom >= 8 returns a
// 200 PNG that just says "Zoom Level Not Supported" (docs disagree: 7 vs 10).
export const RAINVIEWER_MAX_ZOOM = 7;
export const RAINVIEWER_URL = 'https://api.rainviewer.com/public/weather-maps.json';

const STEP_MS = 60000;

export function rainViewerFrames(json, { maxFrames = 12 } = {}) {
  const host = json?.host;
  const past = json?.radar?.past;
  if (typeof host !== 'string' || !host.startsWith('https://') || !Array.isArray(past)) {
    return { host: null, frames: [] };
  }
  const frames = past
    .filter((f) => f && Number.isFinite(f.time) && typeof f.path === 'string' && f.path.startsWith('/'))
    .map((f) => ({ time: f.time * 1000, path: f.path }))
    .sort((a, b) => a.time - b.time);
  return { host, frames: maxFrames > 0 ? frames.slice(-maxFrames) : [] };
}

// size 256, color scheme 2 (Universal Blue, the free one), smooth=1, snow=1.
export function rainViewerTileUrl(host, path) {
  return `${host}${path}/256/{z}/{x}/{y}/2/1_1.png`;
}

// NASA GIBS, GOES-East ABI. Time step is 10 min; tiles lag real time by ~30 min (observed).
// maxNativeZoom comes from each layer's TileMatrixSet in GetCapabilities.
export const GIBS_LAYERS = Object.freeze({
  ir: Object.freeze({
    id: 'GOES-East_ABI_Band13_Clean_Infrared',
    matrixSet: 'GoogleMapsCompatible_Level6',
    maxNativeZoom: 6,
    stepMin: 10,
  }),
  geocolor: Object.freeze({
    id: 'GOES-East_ABI_GeoColor',
    matrixSet: 'GoogleMapsCompatible_Level7',
    maxNativeZoom: 7,
    stepMin: 10,
  }),
});

export function gibsFrameTimes(nowMs, { stepMin = 10, count = 12, latencyMin = 30, shiftSteps = 0 } = {}) {
  if (!Number.isFinite(nowMs) || !(count > 0)) return [];
  const step = (stepMin > 0 ? stepMin : 10) * STEP_MS;
  const newest = Math.floor((nowMs - latencyMin * STEP_MS) / step) * step - shiftSteps * step;
  return Array.from({ length: count }, (_, i) => newest - (count - 1 - i) * step);
}

export const gibsTimeParam = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function gibsTileUrl(layerKey, timeMs) {
  const l = GIBS_LAYERS[layerKey];
  if (!l) throw new Error(`Unknown GIBS layer: ${layerKey}`);
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${l.id}/default/${gibsTimeParam(timeMs)}/${l.matrixSet}/{z}/{y}/{x}.png`;
}

export function relativeTimeLabel(frameMs, nowMs) {
  if (!Number.isFinite(frameMs) || !Number.isFinite(nowMs)) return '';
  if (Math.abs(nowMs - frameMs) < STEP_MS) return 'ahora';
  const diffMin = Math.round((nowMs - frameMs) / STEP_MS);
  const abs = Math.abs(diffMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const text = [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ');
  return diffMin > 0 ? `hace ${text}` : `en ${text}`;
}

const CLOCK = new Intl.DateTimeFormat('es-PY', {
  timeZone: 'America/Asuncion',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
export const clockLabelAsuncion = (ms) => CLOCK.format(new Date(ms));

export function frameLabel(frameMs, nowMs) {
  const rel = relativeTimeLabel(frameMs, nowMs);
  return rel ? `${rel} · ${clockLabelAsuncion(frameMs)}` : '';
}

export function clampIndex(i, len) {
  if (!(len > 0) || !Number.isFinite(i)) return 0;
  return Math.min(len - 1, Math.max(0, Math.floor(i)));
}

export const nextIndex = (i, len) => (len > 0 ? (i + 1) % len : 0);

// Slippy-map tile (x, y) containing a point; used to probe whether a frame actually exists.
export function tileForLatLng(lat, lon, z) {
  const n = 2 ** z;
  const rad = (lat * Math.PI) / 180;
  const x = Math.floor(((lon + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return { x, y };
}
