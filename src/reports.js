// Reportes tab controller: flood point reports + power zone votes (map / list), live updates.
// Mount contract used by app.js: createReports() -> { show, hide, setLocation }.
// All dynamic text goes through textContent (user notes are UNTRUSTED).
import { el, clear } from './ui.js';
import { createReportsStore } from './reports-store.js';
import { openReportForm, confirmDialog } from './reports-form.js';
import { addBasemap } from './reports-map.js';
import {
  REPORT_TYPES,
  SEVERITIES,
  RADIUS_OPTIONS,
  DEFAULT_RADIUS_KM,
  MIN_QUORUM,
  ageLabel,
  distanceLabel,
  haversineKm,
  filterReports,
  filterZones,
  sortNewest,
  sortZonesRecent,
  mergeEvent,
  mergeZoneEvent,
  canVote,
  applyVoteLocally,
  VOTE_MESSAGES,
  insideParaguay,
  cellOf,
  cellBounds,
  cellCenter,
  zoneKey,
  zoneView,
  zoneCountsText,
  legendItems,
  zoneIsFresh,
} from './reports-logic.js';

const POLL_MS = 30000;
const ZOOM_BY_RADIUS = { 10: 12, 25: 11, 50: 10, 100: 9, null: 7 };
const RECT_MIN_ZOOM = 11; // below this a ~1.1 km cell is smaller than a fingertip: draw a circle instead
const LABEL_MIN_ZOOM = 13;
const VOTE_LABEL = { confirm: 'Confirmar', resolved: 'Ya se resolvió', false: 'Es falso' };
const VOTE_DONE = { confirm: 'Confirmado por usted', resolved: 'Marcado como resuelto por usted', false: 'Marcado como falso por usted' };
const POWER_LABEL = { out: 'No hay luz aquí', on: 'Ya hay luz aquí' };
const POWER_MINE = { out: 'Sin luz', on: 'Con luz' };
const ZONE_COLOR = { out: '#ff6b64', on: '#3ddc84', unknown: '#c3ccd3' };
const $ = (id) => document.getElementById(id);

export function createReports({ store = createReportsStore() } = {}) {
  const s = {
    built: false,
    visible: false,
    location: null,
    reports: [],
    zones: [],
    votes: {},
    uid: null,
    view: 'map',
    type: 'all', // all | flood | power
    radiusKm: DEFAULT_RADIUS_KM,
    selectedId: null,
    target: null, // { lat, lon, cell }
    myPower: null,
    powerMsg: '',
    loadState: 'idle', // idle | loading | ok | error
    error: '',
    map: null,
    markers: new Map(),
    zoneLayer: null,
    targetRect: null,
    cityPin: null,
    recenter: true,
    unsubs: [],
    liveStatus: store.status,
    timer: null,
    tick: 0,
    toastTimer: null,
    loadToken: 0,
    reduceMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  };
  const r = {};
  const now = () => Date.now();
  const showFloods = () => s.type === 'all' || s.type === 'flood';
  const showPower = () => s.type === 'all' || s.type === 'power';
  const center = () => (s.location ? { lat: s.location.lat, lon: s.location.lon } : null);
  const cityName = () => s.location?.name ?? 'la ciudad';

  // ---------------------------------------------------------------- derived data
  const visibleReports = () => (showFloods() ? sortNewest(filterReports(s.reports, { now: now(), center: center(), radiusKm: s.radiusKm, type: 'flood' })) : []);
  const visibleZones = () => (showPower() ? sortZonesRecent(filterZones(s.zones, { now: now(), center: center(), radiusKm: s.radiusKm })) : []);
  const distFromCity = (lat, lon) => (s.location ? distanceLabel(haversineKm(s.location.lat, s.location.lon, lat, lon)) : '');
  const votesFor = (rep) => canVote(rep, s.uid ?? 'pending-session', {}, 'confirm', now());

  function toast(msg) {
    r.toast.textContent = msg;
    r.toast.hidden = false;
    clearTimeout(s.toastTimer);
    s.toastTimer = setTimeout(() => {
      r.toast.hidden = true;
      r.toast.textContent = '';
    }, 5000);
  }

  // ---------------------------------------------------------------- skeleton
  function radioGroup(group, label, items, get, onPick) {
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', label);
    const paint = () => {
      for (const b of group.querySelectorAll('[role="radio"]')) {
        const on = b.dataset.value === String(get());
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
    };
    for (const it of items) group.append(el('button', { type: 'button', role: 'radio', 'data-value': String(it.value), text: it.label }));
    group.addEventListener('click', (e) => {
      const b = e.target.closest('[role="radio"]');
      if (b) {
        onPick(b.dataset.value);
        paint();
      }
    });
    group.addEventListener('keydown', (e) => {
      const btns = [...group.querySelectorAll('[role="radio"]')];
      const i = btns.findIndex((b) => b.dataset.value === String(get()));
      let n = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (i + 1) % btns.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (i - 1 + btns.length) % btns.length;
      if (n !== null) {
        e.preventDefault();
        onPick(btns[n].dataset.value);
        paint();
        btns[n].focus();
      }
    });
    group.repaint = paint;
    paint();
  }

  function build() {
    const root = $('reports-content');
    clear(root);
    r.root = root;
    r.demo = el('p', { class: 'banner banner-offline', role: 'note', hidden: store.mode !== 'demo', text: 'Modo demostración: los reportes de esta pantalla no se comparten con otras personas hasta conectar el servidor.' });
    r.live = el('p', { class: 'rp-live', role: 'status' });
    r.viewGroup = el('div', { class: 'segmented rp-view' });
    r.reportBtn = el('button', { type: 'button', class: 'btn-primary rp-report', text: '➕ Reportar raudal', onclick: openForm });
    r.typeGroup = el('div', { class: 'segmented rp-types' });
    r.radius = el(
      'select',
      {
        id: 'rp-radius',
        'aria-label': 'Radio desde la ciudad seleccionada',
        onchange: (e) => {
          s.radiusKm = e.target.value === 'all' ? null : Number(e.target.value);
          s.recenter = true;
          if (s.map) recenterMap();
          loadAll();
        },
      },
      RADIUS_OPTIONS.map((o) => el('option', { value: o.km == null ? 'all' : String(o.km), text: o.km == null ? o.label : `Radio ${o.label}`, selected: o.km === s.radiusKm })),
    );
    r.status = el('div', { class: 'banner rp-status', role: 'status', hidden: true });
    r.statusText = el('span');
    r.retry = el('button', { type: 'button', text: 'Reintentar', hidden: true, onclick: () => loadAll() });
    r.status.append(r.statusText, r.retry);
    r.mapWrap = el('div', { class: 'rp-mapwrap' });
    r.map = el('div', { id: 'reports-map', class: 'radar-map rp-map', role: 'region', 'aria-label': 'Mapa de reportes de raudales y zonas de luz' });
    r.mapMsg = el('p', { class: 'muted', hidden: true, text: 'No se pudo cargar el mapa. Use la vista de lista.' });
    r.legend = el('ul', { class: 'rp-legend', 'aria-label': 'Leyenda de zonas de luz' });
    r.mapWrap.append(r.map, r.mapMsg, r.legend);
    r.detail = el('div', { class: 'rp-detail', 'aria-live': 'polite' });
    r.power = el('section', { class: 'card rp-power', 'aria-labelledby': 'rp-power-title' });
    r.listWrap = el('div', { class: 'rp-lists' });
    r.floodList = el('ul', { class: 'rp-list', 'aria-label': 'Reportes de raudales' });
    r.zoneList = el('ul', { class: 'rp-list', 'aria-label': 'Zonas de luz' });
    r.listWrap.append(r.floodList, r.zoneList);
    r.toast = el('p', { class: 'rp-toast', role: 'status', hidden: true });
    r.disclaimer = el('p', {
      class: 'disclaimer',
      text: 'Los reportes los envían personas usuarias y no están verificados. En una emergencia llame al 911. El mapa de luz usa zonas de unos 1,1 km: solo se guarda la zona, nunca su ubicación exacta.',
    });

    radioGroup(r.viewGroup, 'Vista', [{ value: 'map', label: 'Mapa' }, { value: 'list', label: 'Lista' }], () => s.view, (v) => setView(v));
    radioGroup(
      r.typeGroup,
      'Filtro de tipo',
      [{ value: 'all', label: 'Todos' }, { value: 'flood', label: REPORT_TYPES.flood.filterLabel }, { value: 'power', label: 'Luz' }],
      () => s.type,
      (v) => {
        s.type = v;
        render();
      },
    );
    for (const l of legendItems()) {
      r.legend.append(
        el('li', { class: `rp-legend-item rp-legend-${l.kind}` }, [
          el('span', { class: 'rp-swatch', 'aria-hidden': 'true' }),
          el('span', {}, [el('strong', { text: `${l.icon} ${l.label}: ` }), l.description]),
        ]),
      );
    }
    root.append(
      r.demo,
      el('div', { class: 'rp-bar' }, [r.viewGroup, r.live]),
      el('div', { class: 'rp-bar' }, [r.reportBtn, r.radius]),
      r.typeGroup,
      r.status,
      r.mapWrap,
      r.detail,
      r.power,
      r.listWrap,
      r.disclaimer,
      r.toast,
    );
    s.built = true;
  }

  // ---------------------------------------------------------------- rendering
  function indicatorText() {
    if (store.mode === 'demo') return '○ Solo en este dispositivo';
    if (s.liveStatus === 'live') return '● En vivo';
    if (s.liveStatus === 'connecting') return '○ Conectando…';
    return '○ Reconectando…';
  }

  function renderStatus(reports, zones) {
    let msg = '';
    let retry = false;
    if (s.loadState === 'loading' && !s.reports.length && !s.zones.length) msg = 'Cargando reportes…';
    else if (s.loadState === 'error') {
      msg = s.error;
      retry = true;
    } else if (s.loadState === 'ok' && !reports.length && !zones.length) {
      msg = s.radiusKm == null ? 'No hay reportes activos en todo el país.' : `No hay reportes activos a menos de ${s.radiusKm} km de ${cityName()}. Puede ser la primera persona en reportar, o puede ampliar el radio.`;
    }
    r.status.hidden = !msg;
    r.statusText.textContent = msg;
    r.retry.hidden = !retry;
  }

  function render() {
    if (!s.built) return;
    r.live.textContent = indicatorText();
    r.reportBtn.hidden = !showFloods();
    const reports = visibleReports();
    const zones = visibleZones();
    renderStatus(reports, zones);
    const isMap = s.view === 'map';
    r.mapWrap.hidden = !isMap;
    r.listWrap.hidden = isMap;
    r.legend.hidden = !showPower();
    r.detail.hidden = !(isMap && showFloods());
    r.power.hidden = !showPower();
    // The power panel sits right after the map, or above the lists.
    if (isMap) r.detail.after(r.power);
    else r.listWrap.before(r.power);
    renderPowerPanel();
    renderFloodDetail(reports);
    renderLists(reports, zones);
    if (isMap && s.map) syncMap(reports, zones);
  }

  function floodCard(rep, { headingLevel = 'h4' } = {}) {
    const t = REPORT_TYPES[rep.type] ?? { emoji: '❔', label: 'Reporte' };
    const sev = SEVERITIES.find((x) => x.value === rep.severity);
    const dist = distFromCity(rep.lat, rep.lon);
    const can = votesFor(rep);
    const myVote = s.votes[rep.id];
    const counts = [`${rep.confirm_count ?? 0} ${rep.confirm_count === 1 ? 'confirmación' : 'confirmaciones'}`];
    if (rep.resolved_count) counts.push(`${rep.resolved_count} dicen que ya se resolvió`);
    if (rep.false_count) counts.push(`${rep.false_count} dicen que es falso`);
    const buttons = ['confirm', 'resolved', 'false'].map((kind) =>
      el('button', {
        type: 'button',
        class: 'rp-vote',
        text: myVote === kind ? `✓ ${VOTE_DONE[kind]}` : VOTE_LABEL[kind],
        disabled: !can.ok || Boolean(myVote),
        'data-kind': kind,
        onclick: (e) => doVote(rep, kind, e.currentTarget),
      }),
    );
    return el('article', { class: 'card rp-card', 'aria-label': `${t.label}, ${ageLabel(rep.created_at, now())}` }, [
      el(headingLevel, { class: 'rp-card-title' }, [el('span', { 'aria-hidden': 'true', text: `${t.emoji} ` }), t.label, sev ? el('span', { class: 'badge', text: sev.label }) : null]),
      el('p', { class: 'muted', text: [ageLabel(rep.created_at, now()), dist ? `${dist} de ${cityName()}` : ''].filter(Boolean).join(' · ') }),
      rep.note ? el('p', { class: 'rp-note', text: rep.note }) : null,
      el('p', { class: 'rp-counts', text: counts.join(' · ') }),
      el('div', { class: 'rp-vote-row' }, buttons),
      !can.ok && can.reason !== 'already_voted' ? el('p', { class: 'muted', text: rep.mine ? 'Es su reporte: no puede votar en él.' : (VOTE_MESSAGES[can.reason] ?? '') }) : null,
    ]);
  }

  function renderFloodDetail(reports) {
    clear(r.detail);
    if (!showFloods()) return;
    const rep = reports.find((x) => x.id === s.selectedId);
    if (rep) r.detail.append(floodCard(rep, { headingLevel: 'h3' }));
    else if (reports.length) r.detail.append(el('p', { class: 'muted', text: 'Toque un marcador de raudal para ver el detalle y votar.' }));
  }

  function zoneCard(z) {
    const v = zoneView(z);
    const c = cellCenter({ x: z.cell_x, y: z.cell_y });
    const dist = distFromCity(c.lat, c.lon);
    return el('li', { class: `card rp-card rp-zone rp-zone-${v.kind}${v.confirmed ? '' : ' rp-zone-unconfirmed'}` }, [
      el('h4', { class: 'rp-card-title' }, [el('span', { 'aria-hidden': 'true', text: `${v.icon} ` }), v.label]),
      el('p', { class: 'rp-counts', text: zoneCountsText(z) }),
      el('p', { class: 'muted', text: `Último voto ${ageLabel(z.last_vote_at, now())} · ${z.fresh_votes} ${z.fresh_votes === 1 ? 'voto reciente' : 'votos recientes'}${dist ? ` · ${dist} de ${cityName()}` : ''}` }),
      el('button', { type: 'button', class: 'rp-vote', text: 'Elegir esta zona para votar', onclick: () => chooseZone(c) }),
    ]);
  }

  function renderLists(reports, zones) {
    if (s.view !== 'list') return;
    clear(r.floodList);
    clear(r.zoneList);
    if (showFloods() && reports.length) {
      r.floodList.append(el('li', { class: 'rp-list-title' }, [el('h3', { class: 'section-title', text: 'Raudales (más recientes primero)' })]));
      for (const rep of reports) r.floodList.append(el('li', {}, [floodCard(rep)]));
    }
    if (showPower() && zones.length) {
      r.zoneList.append(el('li', { class: 'rp-list-title' }, [el('h3', { class: 'section-title', text: 'Zonas de luz (actividad más reciente primero)' })]));
      for (const z of zones) r.zoneList.append(zoneCard(z));
    }
  }

  function renderPowerPanel() {
    clear(r.power);
    if (!showPower()) return;
    const t = s.target;
    const zone = t ? s.zones.find((z) => zoneKey(z) === `${t.cell.x}:${t.cell.y}` && zoneIsFresh(z, now())) : null;
    r.power.append(el('h3', { id: 'rp-power-title', tabindex: '-1', text: '💡 Luz en su zona' }));
    r.power.append(el('p', { class: 'muted', text: 'Cada persona vota el estado actual de su zona: gana la mayoría de los votos recientes. Puede cambiar su voto cuando vuelva la luz.' }));
    r.power.append(el('button', { type: 'button', class: 'btn-secondary', id: 'rp-gps', text: '📍 Usar mi ubicación', onclick: useGps }));
    if (s.powerMsg) r.power.append(el('p', { class: 'banner banner-error', role: 'alert', text: s.powerMsg }));
    if (!t) {
      r.power.append(el('p', { class: 'rp-target', text: 'Elija la zona: toque el mapa, una zona de la lista o use su ubicación.' }));
    } else {
      const c = cellCenter(t.cell);
      r.power.append(el('p', { class: 'rp-target', text: `Zona elegida: unos 1,1 km alrededor de ${c.lat.toFixed(3)}, ${c.lon.toFixed(3)} (${distFromCity(c.lat, c.lon)} de ${cityName()}).` }));
      if (zone) {
        const v = zoneView(zone);
        r.power.append(el('p', { class: 'rp-zone-state' }, [el('strong', { text: `${v.icon} ${v.label}` })]));
        r.power.append(el('p', { text: zoneCountsText(zone) }));
        const quorum = v.confirmed
          ? 'Zona confirmada.'
          : v.kind === 'unknown'
            ? `Empate: sin confirmar (hacen falta al menos ${MIN_QUORUM} votos recientes y una mayoría).`
            : `Sin confirmar: hacen falta al menos ${MIN_QUORUM} votos recientes (hay ${zone.fresh_votes}).`;
        r.power.append(el('p', { class: 'muted', text: `Último voto ${ageLabel(zone.last_vote_at, now())}. ${quorum}` }));
      } else {
        r.power.append(el('p', { class: 'muted', text: 'Todavía no hay votos recientes en esta zona.' }));
      }
      const mine = s.myPower;
      if (mine) {
        const at = new Date(mine.at).toISOString();
        const fresh = zoneIsFresh({ last_out_at: mine.state === 'out' ? at : null, last_on_at: mine.state === 'on' ? at : null }, now());
        r.power.append(el('p', { class: 'rp-mine', text: `Su voto: ${POWER_MINE[mine.state]} (${ageLabel(mine.at, now())}).${fresh ? ' Puede cambiarlo.' : ' Ya no cuenta: vote de nuevo si sigue igual.'}` }));
      }
    }
    const row = el('div', { class: 'rp-power-actions' });
    for (const state of ['out', 'on']) {
      const current = s.myPower?.state === state;
      row.append(
        el('button', {
          type: 'button',
          class: `rp-power-btn rp-power-${state}`,
          'aria-pressed': t ? String(current) : null,
          disabled: !t,
          text: `${state === 'out' ? '🔴' : '🟢'} ${current ? '✓ ' : ''}${POWER_LABEL[state]}`,
          onclick: (e) => castPower(state, e.currentTarget),
        }),
      );
    }
    r.power.append(row);
  }

  // ---------------------------------------------------------------- power actions
  async function setTarget(lat, lon, { fromGps = false } = {}) {
    if (!insideParaguay(lat, lon)) {
      s.powerMsg = 'Esa ubicación está fuera de Paraguay. Elija una zona dentro del país.';
      renderPowerPanel();
      return;
    }
    s.powerMsg = '';
    const cell = cellOf(lat, lon);
    s.target = { lat, lon, cell };
    s.myPower = await store.myPowerVote(cell);
    if (fromGps && s.map && s.view === 'map') s.map.setView([lat, lon], Math.max(s.map.getZoom(), 13), { animate: false });
    render();
  }

  function chooseZone(c) {
    setTarget(c.lat, c.lon).then(() => {
      r.power.scrollIntoView?.({ block: 'nearest', behavior: s.reduceMotion ? 'auto' : 'smooth' });
      $('rp-power-title')?.focus();
    });
  }

  function useGps() {
    if (!('geolocation' in navigator)) {
      s.powerMsg = 'Su navegador no permite obtener la ubicación. Toque el mapa para elegir la zona.';
      renderPowerPanel();
      return;
    }
    const btn = $('rp-gps');
    btn.disabled = true;
    btn.textContent = 'Obteniendo ubicación…';
    navigator.geolocation.getCurrentPosition(
      (pos) => setTarget(pos.coords.latitude, pos.coords.longitude, { fromGps: true }),
      (err) => {
        s.powerMsg =
          { 1: 'Permiso de ubicación denegado. Toque el mapa para elegir la zona.', 3: 'Se agotó el tiempo para obtener la ubicación. Intente de nuevo o toque el mapa.' }[err.code] ??
          'No se pudo determinar su ubicación. Toque el mapa para elegir la zona.';
        renderPowerPanel();
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 },
    );
  }

  async function castPower(state, btn) {
    const t = s.target;
    if (!t) return;
    const c = cellCenter(t.cell);
    const ok = await confirmDialog({
      title: 'Confirmar voto',
      lines: [
        `Se registrará «${POWER_LABEL[state]}» para la zona de unos 1,1 km alrededor de ${c.lat.toFixed(3)}, ${c.lon.toFixed(3)} (${distFromCity(c.lat, c.lon)} de ${cityName()}).`,
        'Solo se guarda la zona, no su ubicación exacta. Puede cambiar el voto más tarde.',
      ],
      confirmLabel: 'Confirmar voto',
      restoreFocusTo: btn,
    });
    if (!ok) return;
    if (store.mode === 'supabase' && navigator.onLine === false) {
      s.powerMsg = 'Sin conexión. Votar necesita internet.';
      renderPowerPanel();
      return;
    }
    btn.disabled = true;
    try {
      await store.castPowerVote(t.lat, t.lon, state);
      s.powerMsg = '';
      s.myPower = await store.myPowerVote(t.cell);
      toast('Voto registrado. Gracias.');
      await refreshZones();
    } catch (err) {
      s.powerMsg = err?.userMessage ?? 'No se pudo registrar el voto.';
    }
    render();
  }

  async function doVote(rep, kind, btn) {
    const chk = canVote(rep, s.uid ?? 'pending-session', s.votes, kind, now());
    if (!chk.ok) return toast(VOTE_MESSAGES[chk.reason]);
    btn.disabled = true;
    try {
      await store.vote(rep.id, kind);
      s.votes = { ...s.votes, [rep.id]: kind };
      s.reports = s.reports.map((x) => (x.id === rep.id ? applyVoteLocally(x, kind) : x));
      toast('Voto registrado. Gracias.');
    } catch (err) {
      toast(err?.userMessage ?? 'No se pudo registrar el voto.');
    }
    render();
  }

  // ---------------------------------------------------------------- map
  function ensureMap() {
    if (s.map || !s.location) return;
    const L = window.L;
    if (!L) {
      r.mapMsg.hidden = false;
      return;
    }
    s.map = L.map(r.map, { center: [s.location.lat, s.location.lon], zoom: ZOOM_BY_RADIUS[String(s.radiusKm)] ?? 10, minZoom: 5, maxZoom: 16, worldCopyJump: false });
    addBasemap(L, s.map, 16);
    s.cityPin = L.marker([s.location.lat, s.location.lon], {
      icon: L.divIcon({ className: 'radar-pin', html: el('span', { 'aria-hidden': 'true', text: '📍' }), iconSize: [28, 28], iconAnchor: [14, 26] }),
      keyboard: false,
      interactive: false,
    }).addTo(s.map);
    s.zoneLayer = L.layerGroup().addTo(s.map);
    s.map.on('click', (e) => showPower() && setTarget(e.latlng.lat, e.latlng.lng));
    s.map.on('zoomend', () => s.view === 'map' && syncMap(visibleReports(), visibleZones()));
    s.recenter = false;
  }

  function recenterMap() {
    if (!s.map || !s.location) return;
    s.cityPin.setLatLng([s.location.lat, s.location.lon]);
    s.map.setView([s.location.lat, s.location.lon], ZOOM_BY_RADIUS[String(s.radiusKm)] ?? 10, { animate: false });
    s.recenter = false;
  }

  function markerIcon(rep, selected) {
    const t = REPORT_TYPES[rep.type];
    const node = el('div', { class: `rm${selected ? ' rm-selected' : ''}` }, [
      el('span', { class: 'rm-emoji', 'aria-hidden': 'true', text: t.emoji }),
      el('span', { class: 'rm-age', 'aria-hidden': 'true', text: ageLabel(rep.created_at, now()) }),
    ]);
    return window.L.divIcon({ className: 'report-marker', html: node, iconSize: [66, 46], iconAnchor: [33, 23] });
  }

  function zoneStyle(v) {
    const color = ZONE_COLOR[v.kind];
    return v.confirmed
      ? { color, fillColor: color, fillOpacity: 0.5, weight: 2, opacity: 1 }
      : { color, fillColor: color, fillOpacity: 0.16, weight: 2, opacity: 1, dashArray: '6 4' };
  }

  function syncMap(reports, zones) {
    const L = window.L;
    if (!s.map) return;
    const keep = new Set(reports.map((x) => x.id));
    for (const [id, m] of s.markers) {
      if (!keep.has(id)) {
        m.remove();
        s.markers.delete(id);
      }
    }
    for (const rep of reports) {
      const t = REPORT_TYPES[rep.type];
      const title = `${t.label}, ${ageLabel(rep.created_at, now())}`;
      let m = s.markers.get(rep.id);
      if (!m) {
        m = L.marker([rep.lat, rep.lon], { icon: markerIcon(rep, false), title, alt: title, keyboard: true, riseOnHover: true });
        m.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          s.selectedId = rep.id;
          render();
        });
        m.addTo(s.map);
        s.markers.set(rep.id, m);
      }
      m.setIcon(markerIcon(rep, rep.id === s.selectedId));
      m.getElement()?.setAttribute('title', title);
    }
    s.zoneLayer.clearLayers();
    s.targetRect?.remove();
    s.targetRect = null;
    const zoom = s.map.getZoom();
    for (const z of zones) {
      const v = zoneView(z);
      const cell = { x: z.cell_x, y: z.cell_y };
      const b = cellBounds(cell);
      const ctr = cellCenter(cell);
      const layer =
        zoom >= RECT_MIN_ZOOM
          ? L.rectangle([[b.latMin, b.lonMin], [b.latMax, b.lonMax]], zoneStyle(v))
          : L.circleMarker([ctr.lat, ctr.lon], { ...zoneStyle(v), radius: 8 });
      layer.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        setTarget(ctr.lat, ctr.lon);
      });
      if (zoom >= LABEL_MIN_ZOOM) layer.bindTooltip(el('span', { text: `${v.icon} ${v.label}` }), { permanent: true, direction: 'center', className: 'zone-label' });
      layer.addTo(s.zoneLayer);
    }
    if (s.target && showPower()) {
      const b = cellBounds(s.target.cell);
      s.targetRect = L.rectangle([[b.latMin, b.lonMin], [b.latMax, b.lonMax]], { color: '#ffffff', weight: 3, fill: false, dashArray: '2 5', interactive: false }).addTo(s.map);
    }
  }

  function setView(v) {
    s.view = v;
    render();
    if (v === 'map') {
      ensureMap();
      if (s.map) {
        s.map.invalidateSize({ pan: false });
        if (s.recenter) recenterMap();
        render();
      }
    }
  }

  // ---------------------------------------------------------------- data + live updates
  async function refreshZones() {
    try {
      s.zones = await store.listPowerZones({ center: center(), radiusKm: s.radiusKm });
    } catch {
      /* keep the previous zones */
    }
  }

  async function loadAll({ silent = false } = {}) {
    if (!s.location) return;
    const token = ++s.loadToken;
    if (!silent) {
      s.loadState = 'loading';
      render();
    }
    try {
      const [reports, zones, votes, uid] = await Promise.all([
        store.list({ center: center(), radiusKm: s.radiusKm }),
        store.listPowerZones({ center: center(), radiusKm: s.radiusKm }),
        store.myVotes(),
        store.userId().catch(() => null),
      ]);
      if (token !== s.loadToken) return;
      s.reports = reports;
      s.zones = zones;
      s.votes = votes;
      s.uid = uid;
      s.loadState = 'ok';
      s.error = '';
    } catch (err) {
      if (token !== s.loadToken) return;
      if (!silent || !s.reports.length) {
        s.loadState = 'error';
        s.error = navigator.onLine === false ? 'Sin conexión. Los reportes necesitan internet para mostrarse.' : (err?.userMessage ?? 'No se pudieron cargar los reportes. Intente de nuevo en unos minutos.');
      }
    }
    if (s.target) s.myPower = await store.myPowerVote(s.target.cell);
    render();
  }

  function startUpdates() {
    if (s.unsubs.length) return;
    s.unsubs.push(
      store.subscribe(
        (ev) => {
          s.reports = mergeEvent(s.reports, ev, now());
          render();
        },
        (st) => {
          const was = s.liveStatus;
          s.liveStatus = st;
          if (st === 'live' && was !== 'live') loadAll({ silent: true }); // catch up on anything missed
          else render();
        },
      ),
      store.subscribePowerZones((ev) => {
        s.zones = mergeZoneEvent(s.zones, ev, now());
        render();
      }),
    );
    clearInterval(s.timer);
    s.timer = setInterval(onTick, POLL_MS);
  }

  function stopUpdates() {
    for (const u of s.unsubs.splice(0)) u();
    clearInterval(s.timer);
    s.timer = null;
  }

  // Every 30 s: polling fallback while realtime is down, plus a 60 s safety resync even when live (RLS hides rows
  // that turn resolved/hidden, so those removals may never arrive as events). Otherwise only refresh ages/expiry.
  function onTick() {
    if (!s.visible || document.hidden) return;
    s.tick++;
    if (store.mode === 'supabase' && (s.liveStatus !== 'live' || s.tick % 2 === 0)) loadAll({ silent: true });
    else if (!r.root.contains(document.activeElement) || document.activeElement === document.body) render();
  }

  document.addEventListener('visibilitychange', () => {
    if (!s.visible) return;
    if (document.hidden) stopUpdates();
    else {
      startUpdates();
      loadAll({ silent: true });
    }
  });

  // ---------------------------------------------------------------- flood form
  function openForm(e) {
    if (!s.location) return;
    openReportForm({
      store,
      location: s.location,
      restoreFocusTo: e?.currentTarget ?? r.reportBtn,
      onSubmitted: (rep) => {
        s.reports = mergeEvent(s.reports, { eventType: 'INSERT', new: rep }, now());
        s.selectedId = rep.id;
        if (s.type === 'power') {
          s.type = 'all';
          r.typeGroup.repaint();
        }
        toast('Reporte enviado. Gracias por avisar.');
        if (s.map && s.view === 'map') s.map.setView([rep.lat, rep.lon], Math.max(s.map.getZoom(), 12), { animate: false });
        render();
      },
    });
  }

  function activate() {
    if (!s.built) build();
    if (!s.location) return; // the first location arrives right after boot
    startUpdates();
    render();
    loadAll({ silent: s.loadState === 'ok' });
    if (s.view === 'map') setView('map');
  }

  // ---------------------------------------------------------------- public API
  return {
    setLocation(loc) {
      const first = !s.location;
      const changed = first || s.location.lat !== loc.lat || s.location.lon !== loc.lon;
      s.location = loc;
      if (!changed) return;
      s.recenter = true;
      if (!s.visible) return;
      if (first) activate();
      else {
        if (s.map) recenterMap();
        loadAll();
      }
    },
    show() {
      s.visible = true;
      activate();
    },
    hide() {
      s.visible = false;
      stopUpdates();
    },
  };
}
