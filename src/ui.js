// DOM rendering. All dynamic text goes through textContent (never innerHTML).
import { describeWeather } from './weather.js';
import { dailyHailRisk } from './alerts.js';
import { dayLabel, shortDate, rangeLabel, isNightHour, round } from './format.js';

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const clear = (node) => node.replaceChildren();

const SEVERITY = {
  info: { label: 'Informativa', icon: 'ℹ️' },
  watch: { label: 'Vigilancia', icon: '⚠️' },
  warning: { label: 'Advertencia', icon: '🚨' },
};

const TYPE_LABEL = {
  hail: 'Granizo',
  thunderstorm: 'Tormenta eléctrica',
  convective: 'Potencial convectivo',
  wind: 'Viento fuerte',
  extreme_wind: 'Vientos extremos',
  heavy_rain: 'Lluvia intensa',
  accumulated_rain: 'Lluvia acumulada',
};

export const typeLabel = (t) => TYPE_LABEL[t] ?? t;

export function renderCurrent(container, data) {
  clear(container);
  const c = data.current;
  const w = describeWeather(c.weather_code, isNightHour(c.time));
  container.append(
    el('div', { class: 'current-main' }, [
      el('span', { class: 'current-icon', 'aria-hidden': 'true', text: w.icon }),
      el('div', {}, [
        el('p', { class: 'current-temp', text: `${round(c.temperature_2m)}°C` }),
        el('p', { class: 'current-label', text: w.label }),
      ]),
    ]),
    el('dl', { class: 'current-stats' }, [
      stat('Sensación', `${round(c.apparent_temperature)}°C`),
      stat('Humedad', `${round(c.relative_humidity_2m)}%`),
      stat('Viento', `${round(c.wind_speed_10m)} km/h`),
      stat('Ráfagas', `${round(c.wind_gusts_10m)} km/h`),
      stat('Lluvia', `${round(c.precipitation, 1)} mm`),
    ]),
  );
}

function stat(label, value) {
  return el('div', {}, [el('dt', { text: label }), el('dd', { text: value })]);
}

export function renderAlerts(container, alerts, todayStr) {
  clear(container);
  if (alerts.length === 0) {
    container.append(
      el('li', { class: 'alert alert-info' }, [
        el('span', { class: 'alert-icon', 'aria-hidden': 'true', text: SEVERITY.info.icon }),
        el('div', {}, [
          el('p', { class: 'alert-title' }, [el('span', { class: 'sr-only', text: 'Informativa: ' }), 'Sin alertas en las próximas 48 horas']),
          el('p', { class: 'alert-msg', text: 'No se detectan condiciones severas según el modelo.' }),
        ]),
      ]),
    );
    return;
  }
  for (const a of alerts) {
    const sev = SEVERITY[a.severity];
    container.append(
      el('li', { class: `alert alert-${a.severity}` }, [
        el('span', { class: 'alert-icon', 'aria-hidden': 'true', text: sev.icon }),
        el('div', {}, [
          el('p', { class: 'alert-title' }, [el('span', { class: 'badge', text: sev.label }), ` ${typeLabel(a.type)}`]),
          el('p', { class: 'alert-time', text: rangeLabel(a.start, a.end, todayStr) }),
          el('p', { class: 'alert-msg', text: a.message }),
        ]),
      ]),
    );
  }
}

/** Dedicated hail status line: always rendered, textual (not color-only). */
export function renderHailStatus(container, status, todayStr) {
  clear(container);
  const sev = status.hasRisk ? SEVERITY[status.severity] : SEVERITY.info;
  container.className = `alert alert-${status.hasRisk ? status.severity : 'info'}`;
  const body = status.hasRisk
    ? [
        el('p', { class: 'alert-title' }, [el('span', { class: 'badge', text: sev.label }), ' Granizo']),
        el('p', { class: 'alert-time', text: rangeLabel(status.alert.start, status.alert.end, todayStr) }),
        el('p', { class: 'alert-msg', text: status.alert.message }),
      ]
    : [
        el('p', { class: 'alert-title' }, [el('span', { class: 'sr-only', text: 'Informativa: ' }), 'Granizo']),
        el('p', { class: 'alert-msg', text: 'Sin riesgo de granizo en las próximas 48 h' }),
      ];
  container.append(
    el('span', { class: 'alert-icon', 'aria-hidden': 'true', text: sev.icon }),
    el('div', {}, body),
  );
}

export function renderTimeline(container, events, todayStr) {
  clear(container);
  if (events.length === 0) {
    container.append(el('li', { class: 'timeline-empty', text: 'No hay eventos severos previstos.' }));
    return;
  }
  for (const e of events) {
    container.append(
      el('li', { class: `tl-item tl-${e.severity}` }, [
        el('p', { class: 'tl-range', text: rangeLabel(e.start, e.end, todayStr) }),
        el('p', { class: 'tl-types', text: e.types.map(typeLabel).join(' · ') }),
        el('p', { class: 'tl-sev', text: SEVERITY[e.severity].label }),
      ]),
    );
  }
}

const HAIL_RISK = {
  low: { label: 'Bajo', level: 1 },
  medium: { label: 'Medio', level: 2 },
  high: { label: 'Alto', level: 3 },
};

/** "Riesgo de granizo: Medio" + 3-segment bar. Text and segment count carry the level, not color alone. */
function hailRiskLine(risk) {
  const info = HAIL_RISK[risk?.level] ?? HAIL_RISK.low;
  const cape = typeof risk?.peakCape === 'number' ? `Energía máxima de tormenta (CAPE): ${Math.round(risk.peakCape)} J/kg` : 'Sin datos de energía de tormenta';
  const segments = [1, 2, 3].map((n) => el('span', { class: `hail-seg${n <= info.level ? ' on' : ''}` }));
  return el('div', { class: `hail-risk hail-${risk?.level ?? 'low'}`, title: cape }, [
    el('span', { class: 'hail-label', text: `Riesgo de granizo: ${info.label}` }),
    el('span', { class: 'hail-bar', 'aria-hidden': 'true' }, segments),
    el('span', { class: 'sr-only', text: `. ${cape}` }),
  ]);
}

export function renderWeek(container, data) {
  clear(container);
  const d = data.daily;
  const risks = new Map(dailyHailRisk(data.hourly).map((r) => [r.date, r]));
  const today = d.time[0];
  d.time.forEach((date, i) => {
    const w = describeWeather(d.weather_code[i]);
    container.append(
      el('li', { class: 'day-card' }, [
        el('div', { class: 'day-head' }, [
          el('p', { class: 'day-name', text: dayLabel(date, today) }),
          el('p', { class: 'day-date', text: shortDate(date) }),
        ]),
        el('span', { class: 'day-icon', role: 'img', 'aria-label': w.label, text: w.icon }),
        el('p', { class: 'day-temps' }, [
          el('span', { class: 'tmax', text: `${round(d.temperature_2m_max[i])}°` }),
          ' / ',
          el('span', { class: 'tmin', text: `${round(d.temperature_2m_min[i])}°` }),
        ]),
        el('ul', { class: 'day-meta' }, [
          el('li', { text: `Prob. lluvia ${round(d.precipitation_probability_max[i])}%` }),
          el('li', { text: `Lluvia ${round(d.precipitation_sum[i], 1)} mm` }),
          el('li', { text: `Ráfagas ${round(d.wind_gusts_10m_max[i])} km/h` }),
        ]),
        hailRiskLine(risks.get(date)),
      ]),
    );
  });
}

