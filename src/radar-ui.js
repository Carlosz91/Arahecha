// Radar tab: Leaflet map + animated RainViewer / NASA GIBS layers.
// Leaflet (vendor/leaflet) is a classic script exposing window.L. The map is created lazily
// the first time the tab is shown (Leaflet needs a visible container).
import {
  RAINVIEWER_URL,
  RAINVIEWER_MAX_ZOOM,
  GIBS_LAYERS,
  rainViewerFrames,
  rainViewerTileUrl,
  gibsFrameTimes,
  gibsTileUrl,
  tileForLatLng,
  frameLabel,
  clampIndex,
  nextIndex,
} from './radar.js';

const FRAME_MS = 500;
const REFRESH_MS = 5 * 60000;
const FETCH_TIMEOUT_MS = 10000;
const MAP_MAX_ZOOM = 8; // overlays are upscaled past their native zoom
const TRANSPARENT_PX = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const MODES = {
  rain: { opacity: 0.7, attribution: 'Weather data by <a href="https://www.rainviewer.com" target="_blank" rel="noopener noreferrer">RainViewer</a>' },
  ir: { opacity: 0.8, attribution: 'Imagery: <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noopener noreferrer">NASA GIBS</a> / NOAA GOES-East' },
  geocolor: { opacity: 0.9, attribution: 'Imagery: <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noopener noreferrer">NASA GIBS</a> / NOAA GOES-East' },
};

const $ = (id) => document.getElementById(id);

function probeImage(url, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve(false), timeoutMs);
    img.onload = () => (clearTimeout(timer), resolve(true));
    img.onerror = () => (clearTimeout(timer), resolve(false));
    img.src = url;
  });
}

export function createRadar() {
  const s = {
    map: null,
    pin: null,
    location: null,
    pendingCenter: false,
    mode: 'rain',
    frames: [], // { time, layer }
    index: 0,
    playing: false,
    timer: null,
    loadedAt: 0,
    loadToken: 0,
    visible: false,
    reduceMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  };

  const mapEl = () => $('radar-map');
  const slider = () => $('radar-slider');

  function setStatus(msg, { retry = false } = {}) {
    $('radar-status').hidden = !msg;
    $('radar-status-text').textContent = msg;
    $('radar-retry').hidden = !retry;
  }

  function setControlsEnabled(enabled) {
    $('radar-play').disabled = !enabled;
    slider().disabled = !enabled;
  }

  // ---- map ----
  function initMap() {
    const L = window.L;
    s.map = L.map(mapEl(), { center: [s.location.lat, s.location.lon], zoom: 6, minZoom: 4, maxZoom: MAP_MAX_ZOOM, worldCopyJump: false });
    // Basemap: Esri World Dark Gray (no API key). CARTO's free basemaps now answer HTTP 200 with a
    // "API KEY REQUIRED" placeholder image, so they cannot be used here.
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: MAP_MAX_ZOOM,
      attribution: 'Tiles © Esri — Esri, HERE, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors',
    }).addTo(s.map);
    // Place names go in their own pane above the radar/satellite frames so they stay readable.
    s.map.createPane('labels');
    s.map.getPane('labels').style.zIndex = '450';
    s.map.getPane('labels').style.pointerEvents = 'none';
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
      pane: 'labels',
      maxZoom: MAP_MAX_ZOOM,
    }).addTo(s.map);
    s.pin = L.marker([s.location.lat, s.location.lon], {
      icon: L.divIcon({ className: 'radar-pin', html: '<span aria-hidden="true">📍</span>', iconSize: [28, 28], iconAnchor: [14, 26] }),
      keyboard: false,
      interactive: false,
    }).addTo(s.map);
  }

  function applyLocation() {
    if (!s.map || !s.location) return;
    const ll = [s.location.lat, s.location.lon];
    s.pin.setLatLng(ll);
    s.map.setView(ll, s.map.getZoom(), { animate: false });
    s.pendingCenter = false;
  }

  // ---- frames / animation ----
  function clearFrames() {
    stop();
    for (const f of s.frames) f.layer.remove();
    s.frames = [];
  }

  function buildFrames(descriptors, { urlOf, maxNativeZoom, opacityOn, attribution }) {
    const L = window.L;
    s.frames = descriptors.map((d) => {
      const layer = L.tileLayer(urlOf(d), {
        opacity: 0,
        maxNativeZoom,
        maxZoom: MAP_MAX_ZOOM,
        errorTileUrl: TRANSPARENT_PX, // missing frame tiles stay transparent instead of broken images
        attribution,
        keepBuffer: 1,
      });
      layer.addTo(s.map);
      return { time: d.time, layer, opacityOn };
    });
    const sl = slider();
    sl.min = '0';
    sl.max = String(s.frames.length - 1);
    s.index = s.frames.length - 1;
    showFrame(s.index);
    setControlsEnabled(s.frames.length > 1);
    s.loadedAt = Date.now();
  }

  function showFrame(i) {
    if (!s.frames.length) return;
    s.index = clampIndex(i, s.frames.length);
    s.frames.forEach((f, k) => f.layer.setOpacity(k === s.index ? f.opacityOn : 0));
    const label = frameLabel(s.frames[s.index].time, Date.now());
    slider().value = String(s.index);
    slider().setAttribute('aria-valuetext', label);
    $('radar-time').textContent = label;
  }

  function tick() {
    showFrame(nextIndex(s.index, s.frames.length));
    s.timer = setTimeout(tick, FRAME_MS);
  }

  function play() {
    if (s.playing || s.frames.length < 2) return;
    s.playing = true;
    s.timer = setTimeout(tick, FRAME_MS);
    syncPlayButton();
  }

  function stop() {
    s.playing = false;
    clearTimeout(s.timer);
    s.timer = null;
    syncPlayButton();
  }

  function syncPlayButton() {
    const b = $('radar-play');
    b.setAttribute('aria-pressed', String(s.playing));
    b.textContent = s.playing ? '⏸ Pausar' : '▶ Reproducir';
  }

  // ---- data loading ----
  async function loadRain(token) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    let json;
    try {
      const res = await fetch(RAINVIEWER_URL, { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      json = await res.json();
    } finally {
      clearTimeout(timer);
    }
    if (token !== s.loadToken) return false;
    const { host, frames } = rainViewerFrames(json);
    if (!frames.length) throw new Error('no frames');
    buildFrames(frames, {
      urlOf: (f) => rainViewerTileUrl(host, f.path),
      maxNativeZoom: RAINVIEWER_MAX_ZOOM,
      opacityOn: MODES.rain.opacity,
      attribution: MODES.rain.attribution,
    });
    return true;
  }

  async function loadGibs(key, token) {
    const layer = GIBS_LAYERS[key];
    // GIBS publishes frames ~30 min late and occasionally skips one: probe a center tile to find
    // the newest frame that really exists before building the window.
    const { x, y } = tileForLatLng(s.location.lat, s.location.lon, 3);
    let shift = -1;
    for (let k = 0; k < 4; k++) {
      const newest = gibsFrameTimes(Date.now(), { stepMin: layer.stepMin, count: 1, shiftSteps: k })[0];
      if (await probeImage(gibsTileUrl(key, newest).replace('{z}', '3').replace('{y}', y).replace('{x}', x))) {
        shift = k;
        break;
      }
      if (token !== s.loadToken) return false;
    }
    if (token !== s.loadToken) return false;
    if (shift < 0) throw new Error('no gibs frames');
    const times = gibsFrameTimes(Date.now(), { stepMin: layer.stepMin, count: 12, shiftSteps: shift });
    buildFrames(times.map((time) => ({ time })), {
      urlOf: (f) => gibsTileUrl(key, f.time),
      maxNativeZoom: layer.maxNativeZoom,
      opacityOn: MODES[key].opacity,
      attribution: MODES[key].attribution,
    });
    return true;
  }

  async function loadMode() {
    if (!s.map) return;
    const token = ++s.loadToken;
    clearFrames();
    setControlsEnabled(false);
    $('radar-time').textContent = '';
    if (!navigator.onLine) {
      setStatus('Sin conexión. El radar necesita internet para mostrarse.', { retry: true });
      return;
    }
    setStatus('Cargando radar…');
    try {
      const ok = s.mode === 'rain' ? await loadRain(token) : await loadGibs(s.mode, token);
      if (!ok || token !== s.loadToken) return;
      setStatus('');
      if (!s.reduceMotion && s.visible) play();
    } catch (err) {
      if (token !== s.loadToken) return;
      const offline = !navigator.onLine;
      setStatus(
        offline
          ? 'Sin conexión. El radar necesita internet para mostrarse.'
          : s.mode === 'rain'
            ? 'No hay imágenes de radar disponibles en este momento. Intente de nuevo en unos minutos.'
            : 'Las imágenes de satélite no están disponibles en este momento. Pruebe con la capa de lluvia o intente más tarde.',
        { retry: true },
      );
    }
  }

  // ---- controls ----
  function setMode(mode, { focus = false } = {}) {
    for (const btn of document.querySelectorAll('#radar-modes [role="radio"]')) {
      const on = btn.dataset.mode === mode;
      btn.setAttribute('aria-checked', String(on));
      btn.tabIndex = on ? 0 : -1;
      if (on && focus) btn.focus();
    }
    if (mode === s.mode && s.frames.length) return;
    s.mode = mode;
    loadMode();
  }

  function setupControls() {
    const group = $('radar-modes');
    const order = [...group.querySelectorAll('[role="radio"]')].map((b) => b.dataset.mode);
    group.addEventListener('click', (e) => {
      const btn = e.target.closest('[role="radio"]');
      if (btn) setMode(btn.dataset.mode);
    });
    group.addEventListener('keydown', (e) => {
      const i = order.indexOf(s.mode);
      let n = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (i + 1) % order.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (i - 1 + order.length) % order.length;
      if (n !== null) {
        e.preventDefault();
        setMode(order[n], { focus: true });
      }
    });
    $('radar-play').addEventListener('click', () => (s.playing ? stop() : play()));
    slider().addEventListener('input', () => {
      stop();
      showFrame(Number(slider().value));
    });
    $('radar-retry').addEventListener('click', loadMode);
    window.addEventListener('online', () => s.visible && s.map && loadMode());
    window.addEventListener('offline', () => s.visible && !s.frames.length && setStatus('Sin conexión. El radar necesita internet para mostrarse.', { retry: true }));
    syncPlayButton();
    setControlsEnabled(false);
  }

  let wired = false;
  function show() {
    s.visible = true;
    if (!wired) {
      wired = true;
      setupControls();
    }
    if (!window.L) {
      setStatus('No se pudo cargar el mapa. Revise su conexión e intente de nuevo más tarde.');
      return;
    }
    if (!s.location) return;
    if (!s.map) {
      initMap();
      loadMode();
      return;
    }
    s.map.invalidateSize({ pan: false });
    if (s.pendingCenter) applyLocation();
    if (!s.frames.length || Date.now() - s.loadedAt > REFRESH_MS) loadMode();
    else if (!s.reduceMotion) play();
  }

  return {
    setLocation(loc) {
      s.location = loc;
      if (!s.map) {
        if (s.visible) show(); // tab was opened before the first location arrived
      } else if (s.visible) applyLocation();
      else s.pendingCenter = true;
    },
    show,
    hide() {
      s.visible = false;
      stop();
    },
  };
}
