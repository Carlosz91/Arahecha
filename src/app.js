import { CITIES, DEFAULT_CITY_ID, GEO_ID, getCityById, groupCitiesByDepartment } from './cities.js';
import { fetchForecast } from './api.js';
import { deriveAlerts, sliceHourlyWindow, buildTimeline, hailStatus } from './alerts.js';
import { renderCurrent, renderAlerts, renderHailStatus, renderTimeline, renderWeek, el } from './ui.js';
import { createReports } from './reports.js';
import { setupPushControl } from './push-ui.js';
import { createRadar } from './radar-ui.js';

const STORE_KEY = 'arahecha:location';
const TAB_KEY = 'arahecha:tab';
const WINDOW_HOURS = 48;

const $ = (id) => document.getElementById(id);
const state = { location: null, controller: null, refreshPush: () => {}, activeTab: null };
const radar = createRadar();
const reports = createReports();

// ---- storage (always guarded) ----
function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

// ---- tabs (registry keeps stage 2 additions simple) ----
const TABS = [
  { id: 'alertas', render: () => {} },
  { id: 'semana', render: () => {} },
  { id: 'radar', render: () => radar.show(), leave: () => radar.hide() },
  { id: 'reportes', render: () => reports.show(), leave: () => reports.hide() },
];

function selectTab(id, focus = false) {
  if (!TABS.some((t) => t.id === id)) id = 'alertas';
  for (const t of TABS) {
    const btn = $(`tab-${t.id}`);
    const panel = $(`panel-${t.id}`);
    const active = t.id === id;
    btn.setAttribute('aria-selected', String(active));
    btn.tabIndex = active ? 0 : -1;
    panel.hidden = !active;
    if (active && focus) btn.focus();
  }
  // Let the tab being left clean up (e.g. stop the radar animation).
  for (const t of TABS) if (t.id !== id) t.leave?.();
  const tab = TABS.find((t) => t.id === id);
  tab.render();
  save(TAB_KEY, id);
}

function setupTabs() {
  const list = document.querySelector('[role="tablist"]');
  list.addEventListener('click', (e) => {
    const btn = e.target.closest('[role="tab"]');
    if (btn) selectTab(btn.dataset.tab);
  });
  list.addEventListener('keydown', (e) => {
    const idx = TABS.findIndex((t) => `tab-${t.id}` === document.activeElement?.id);
    if (idx === -1) return;
    let next = null;
    if (e.key === 'ArrowRight') next = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next !== null) {
      e.preventDefault();
      selectTab(TABS[next].id, true);
    }
  });
}

// ---- location ----
function populateCities() {
  const sel = $('city-select');
  for (const g of groupCitiesByDepartment(CITIES)) {
    sel.append(el('optgroup', { label: g.department }, g.cities.map((c) => el('option', { value: c.id, text: c.name }))));
  }
  sel.append(el('option', { value: GEO_ID, text: 'Mi ubicación', hidden: true }));
}

function setLocation(loc, { persist = true } = {}) {
  state.location = loc;
  $('city-select').value = loc.id;
  $('location-name').textContent = loc.name;
  if (persist) save(STORE_KEY, loc);
  state.refreshPush();
  radar.setLocation(loc);
  reports.setLocation(loc);
  refresh();
}

function initialLocation() {
  const saved = load(STORE_KEY);
  if (saved?.id === GEO_ID && Number.isFinite(saved.lat) && Number.isFinite(saved.lon)) {
    return { id: GEO_ID, name: 'Mi ubicación', lat: saved.lat, lon: saved.lon };
  }
  return getCityById(saved?.id) ?? getCityById(DEFAULT_CITY_ID);
}

function setGeoStatus(msg) {
  $('geo-status').textContent = msg;
}

function useMyLocation() {
  if (!('geolocation' in navigator)) {
    setGeoStatus('Su navegador no permite obtener la ubicación.');
    return;
  }
  const btn = $('geo-btn');
  btn.disabled = true;
  setGeoStatus('Obteniendo ubicación…');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      btn.disabled = false;
      setGeoStatus('');
      setLocation({ id: GEO_ID, name: 'Mi ubicación', lat: pos.coords.latitude, lon: pos.coords.longitude });
    },
    (err) => {
      btn.disabled = false;
      const msgs = {
        1: 'Permiso de ubicación denegado. Elija una ciudad de la lista.',
        2: 'No se pudo determinar su ubicación. Elija una ciudad de la lista.',
        3: 'Se agotó el tiempo para obtener la ubicación. Intente de nuevo o elija una ciudad.',
      };
      setGeoStatus(msgs[err.code] ?? 'No se pudo obtener la ubicación.');
    },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 },
  );
}

// ---- data ----
function setStatus({ loading = false, error = '', offline = false, savedAt = null }) {
  $('loading').hidden = !loading;
  const err = $('error');
  err.hidden = !error;
  $('error-text').textContent = error;
  const off = $('offline');
  off.hidden = !offline;
  if (offline) {
    const when = savedAt ? ` (guardado ${new Date(savedAt).toLocaleString('es-PY')})` : '';
    off.textContent = `Sin conexión o datos guardados: mostrando información almacenada${when}.`;
  }
}

async function refresh() {
  const loc = state.location;
  if (!loc) return;
  state.controller?.abort();
  const controller = new AbortController();
  state.controller = controller;
  setStatus({ loading: true });
  try {
    const { data, stale, savedAt } = await fetchForecast(loc.lat, loc.lon, { signal: controller.signal });
    if (controller.signal.aborted) return;
    try {
      render(data);
    } catch (renderErr) {
      // A rendering bug is not a network problem: report it as such and keep the real error visible in the console.
      console.error('Arahecha: failed to render forecast', renderErr);
      setStatus({ error: 'El pronóstico se descargó, pero no se pudo mostrar. Intente recargar la página.' });
      return;
    }
    setStatus({ offline: stale || !navigator.onLine, savedAt });
  } catch (err) {
    if (err?.name === 'AbortError') return;
    console.error('Arahecha: failed to fetch forecast', err);
    setStatus({ error: 'No se pudo obtener el pronóstico y no hay datos guardados. Revise su conexión e intente de nuevo.' });
  }
}

function render(data) {
  const now = data.current.time;
  const today = now.slice(0, 10);
  const windowed = sliceHourlyWindow(data.hourly, now, WINDOW_HOURS);
  const alerts = deriveAlerts(windowed);
  renderCurrent($('current'), data);
  renderAlerts($('alert-list'), alerts, today);
  renderHailStatus($('hail-status'), hailStatus(alerts), today);
  renderTimeline($('timeline'), buildTimeline(alerts), today);
  renderWeek($('week-list'), data);
  $('updated').textContent = `Actualizado: ${now.replace('T', ' ')}`;
}

// ---- boot ----
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

function boot() {
  populateCities();
  setupTabs();
  $('city-select').addEventListener('change', (e) => {
    const city = getCityById(e.target.value);
    if (city) setLocation(city);
  });
  $('geo-btn').addEventListener('click', useMyLocation);
  $('retry-btn').addEventListener('click', refresh);
  window.addEventListener('online', refresh);
  window.addEventListener('offline', () => setStatus({ offline: true }));
  state.refreshPush = setupPushControl(() => state.location?.id ?? null);
  const tab = load(TAB_KEY);
  // A notification click opens ./#alertas.
  selectTab(location.hash === '#alertas' ? 'alertas' : typeof tab === 'string' ? tab : 'alertas');
  setLocation(initialLocation(), { persist: false });
  registerServiceWorker();
}

boot();
