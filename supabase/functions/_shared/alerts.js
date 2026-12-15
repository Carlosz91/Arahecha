// Pure alert-derivation rules over Open-Meteo hourly arrays.
// No DOM, no network, no Date.now(): everything is deterministic and testable.
//
// Time convention: Open-Meteo returns local-time strings ("2026-12-15T13:00")
// without an offset. We treat them as opaque wall-clock values and only do
// hour arithmetic on them. `end` is the EXCLUSIVE end of the last affected hour.

/** All thresholds live here. */
export const THRESHOLDS = Object.freeze({
  WIND_WATCH_KMH: 60,
  WIND_WARNING_KMH: 80,
  WIND_EXTREME_KMH: 100, // extreme_wind (warning): tree/structure damage
  WIND_HURRICANE_KMH: 118, // hurricane-force gusts (message wording only)
  RAIN_WATCH_MM_H: 5,
  RAIN_WARNING_MM_H: 10,
  RAIN_24H_WARNING_MM: 50,
  RAIN_24H_WINDOW_HOURS: 24,
  CAPE_ESCALATION: 1500, // J/kg: thunderstorm -> warning
  GUST_ESCALATION_KMH: 70, // thunderstorm -> warning
  CAPE_CONVECTIVE: 2500, // J/kg
  PROB_CONVECTIVE: 50, // %
  HAIL_CODES: Object.freeze([96, 99]),
  THUNDERSTORM_CODE: 95,
  // Hail INFERENCE. Open-Meteo only emits hail codes (96/99) for Central Europe,
  // so in Paraguay hail is inferred from storm energy instead.
  // WARNING: these values are UNCALIBRATED defaults. They must be reviewed
  // against local Paraguayan data (reported hail events vs. forecast CAPE).
  HAIL_STORM_CODES: Object.freeze([95, 96, 99]),
  HAIL_CAPE_WATCH: 2000, // J/kg, thunderstorm code -> hail watch
  HAIL_CAPE_WARNING: 3000, // J/kg, thunderstorm code -> hail warning
  HAIL_GUST_WARNING_KMH: 70, // thunderstorm code + CAPE >= watch + gusts -> warning
  HAIL_CAPE_NO_CODE: 2500, // J/kg, watch even without a thunderstorm code...
  HAIL_PROB_NO_CODE: 60, // %, ...when precipitation probability is at least this...
  // ...and precipitation > 0 (models often miss the thunderstorm code).
});

export const SEVERITY_RANK = Object.freeze({ info: 0, watch: 1, warning: 2 });

export const ALERT_TYPES = Object.freeze({
  HAIL: 'hail',
  THUNDERSTORM: 'thunderstorm',
  CONVECTIVE: 'convective',
  WIND: 'wind',
  EXTREME_WIND: 'extreme_wind',
  HEAVY_RAIN: 'heavy_rain',
  ACCUMULATED_RAIN: 'accumulated_rain',
});

/** Spanish message text keyed by `alert.<type>`, with severity variants where useful. */
export const MESSAGES = Object.freeze({
  'alert.hail': 'Posible granizo (inferido por la energía de la tormenta, no confirmado). Proteja vehículos y cultivos.',
  'alert.thunderstorm': 'Tormenta eléctrica prevista.',
  'alert.convective': 'Alto potencial convectivo: posible tormenta severa.',
  'alert.wind': 'Ráfagas de viento fuertes.',
  'alert.extreme_wind': 'Vientos extremos: peligro de caída de árboles y estructuras. Manténgase a resguardo.',
  'alert.heavy_rain': 'Lluvia intensa: riesgo de anegamientos y raudales.',
  'alert.accumulated_rain': 'Lluvia acumulada muy alta en 24 horas: riesgo de inundación y raudales.',
});

/** Message for an extreme-wind window given its peak gust (km/h). */
export function extremeWindMessage(peakKmh) {
  const g = Math.round(peakKmh);
  const base = `Vientos extremos (ráfagas de ${g} km/h), peligro de caída de árboles y estructuras. Manténgase a resguardo.`;
  return peakKmh >= THRESHOLDS.WIND_HURRICANE_KMH ? `${base} Ráfagas de intensidad de huracán.` : base;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rank = (s) => SEVERITY_RANK[s];

function hourPlus(timeStr, hours) {
  const d = new Date(`${timeStr}:00Z`);
  d.setUTCHours(d.getUTCHours() + hours);
  return d.toISOString().slice(0, 16);
}

/** Hail severity for one hour (explicit codes plus CAPE-based inference), or null. */
function hailSeverity({ code, cape, gust, rain, prob }) {
  const T = THRESHOLDS;
  if (code !== null && T.HAIL_CODES.includes(code)) return 'warning';
  const isStorm = code !== null && T.HAIL_STORM_CODES.includes(code);
  if (isStorm && cape !== null && cape >= T.HAIL_CAPE_WATCH) {
    if (cape >= T.HAIL_CAPE_WARNING || (gust !== null && gust >= T.HAIL_GUST_WARNING_KMH)) return 'warning';
    return 'watch';
  }
  if (
    cape !== null && prob !== null && rain !== null &&
    cape >= T.HAIL_CAPE_NO_CODE && prob >= T.HAIL_PROB_NO_CODE && rain > 0
  ) {
    return 'watch';
  }
  return null;
}

/** Per-hour evaluation. Returns array of {type, severity} for hour i. */
function evaluateHour(h, i) {
  const T = THRESHOLDS;
  const out = [];
  const code = num(h.weather_code?.[i]);
  const cape = num(h.cape?.[i]);
  const gust = num(h.wind_gusts_10m?.[i]);
  const rain = num(h.precipitation?.[i]);
  const prob = num(h.precipitation_probability?.[i]);

  const hail = hailSeverity({ code, cape, gust, rain, prob });
  if (hail) out.push({ type: ALERT_TYPES.HAIL, severity: hail });
  if (code === T.THUNDERSTORM_CODE) {
    const severe = (cape !== null && cape >= T.CAPE_ESCALATION) || (gust !== null && gust >= T.GUST_ESCALATION_KMH);
    out.push({ type: ALERT_TYPES.THUNDERSTORM, severity: severe ? 'warning' : 'watch' });
  }
  if (cape !== null && prob !== null && cape >= T.CAPE_CONVECTIVE && prob >= T.PROB_CONVECTIVE) {
    out.push({ type: ALERT_TYPES.CONVECTIVE, severity: 'watch' });
  }
  if (gust !== null && gust >= T.WIND_WATCH_KMH) {
    out.push({ type: ALERT_TYPES.WIND, severity: gust >= T.WIND_WARNING_KMH ? 'warning' : 'watch' });
  }
  if (gust !== null && gust >= T.WIND_EXTREME_KMH) {
    out.push({ type: ALERT_TYPES.EXTREME_WIND, severity: 'warning', value: gust });
  }
  if (rain !== null && rain >= T.RAIN_WATCH_MM_H) {
    out.push({ type: ALERT_TYPES.HEAVY_RAIN, severity: rain >= T.RAIN_WARNING_MM_H ? 'warning' : 'watch' });
  }
  return out;
}

/** Hours (indexes) covered by any full 24h window whose rain sum reaches the threshold. */
function accumulatedRainHits(h, n) {
  const T = THRESHOLDS;
  const w = T.RAIN_24H_WINDOW_HOURS;
  const hits = new Map(); // hour index -> [{type, severity}]
  for (let end = w - 1; end < n; end++) {
    let sum = 0;
    for (let k = end - w + 1; k <= end; k++) sum += num(h.precipitation?.[k]) ?? 0;
    // Round to avoid float drift (e.g. 0.1 + 0.2) at the boundary.
    if (Math.round(sum * 1e6) / 1e6 >= T.RAIN_24H_WARNING_MM) {
      for (let k = end - w + 1; k <= end; k++) {
        hits.set(k, [{ type: ALERT_TYPES.ACCUMULATED_RAIN, severity: 'warning' }]);
      }
    }
  }
  return hits;
}

/**
 * Derive alerts from hourly arrays.
 * @param {{time:string[], weather_code?:number[], cape?:number[], wind_gusts_10m?:number[],
 *          precipitation?:number[], precipitation_probability?:number[]}} hourly
 * @returns {{type:string, severity:'info'|'watch'|'warning', start:string, end:string,
 *            messageKey:string, message:string}[]}
 */
export function deriveAlerts(hourly) {
  const time = hourly?.time;
  if (!Array.isArray(time) || time.length === 0) return [];
  const n = time.length;

  const accumulated = accumulatedRainHits(hourly, n);
  /** type -> open window {startIdx, lastIdx, severity} */
  const open = new Map();
  const windows = [];

  const close = (type) => {
    const w = open.get(type);
    if (w) {
      windows.push({ type, ...w });
      open.delete(type);
    }
  };

  for (let i = 0; i < n; i++) {
    const hits = [...evaluateHour(hourly, i), ...(accumulated.get(i) ?? [])];
    const seen = new Set();
    for (const { type, severity, value } of hits) {
      seen.add(type);
      const w = open.get(type);
      if (w && w.lastIdx === i - 1) {
        w.lastIdx = i;
        if (rank(severity) > rank(w.severity)) w.severity = severity;
        if (value !== undefined && value > w.peak) w.peak = value;
      } else {
        close(type);
        open.set(type, { startIdx: i, lastIdx: i, severity, peak: value ?? null });
      }
    }
    for (const type of [...open.keys()]) if (!seen.has(type)) close(type);
  }
  for (const type of [...open.keys()]) close(type);

  return windows
    .map((w) => ({
      type: w.type,
      severity: w.severity,
      start: time[w.startIdx],
      end: hourPlus(time[w.lastIdx], 1),
      messageKey: `alert.${w.type}`,
      message: w.type === ALERT_TYPES.EXTREME_WIND ? extremeWindMessage(w.peak) : MESSAGES[`alert.${w.type}`],
      // Peak gust (km/h) is only tracked for extreme_wind windows.
      ...(w.type === ALERT_TYPES.EXTREME_WIND ? { peakGust: w.peak } : {}),
    }))
    .sort((a, b) => a.start.localeCompare(b.start) || rank(b.severity) - rank(a.severity) || a.type.localeCompare(b.type));
}

/**
 * Slice hourly arrays to [current hour, current hour + hours).
 * @param {object} hourly Open-Meteo hourly object
 * @param {string=} nowLocal local time string such as current.time ("2026-12-15T13:30")
 */
export function sliceHourlyWindow(hourly, nowLocal, hours = 48) {
  const time = hourly?.time ?? [];
  let start = 0;
  if (nowLocal) {
    const floor = `${nowLocal.slice(0, 13)}:00`;
    const idx = time.findIndex((t) => t >= floor);
    start = idx === -1 ? time.length : idx;
  }
  const end = Math.min(time.length, start + hours);
  const out = {};
  for (const [key, value] of Object.entries(hourly ?? {})) {
    out[key] = Array.isArray(value) ? value.slice(start, end) : value;
  }
  return out;
}

/**
 * Group overlapping/adjacent alert windows into timeline events.
 * @returns {{start:string, end:string, severity:string, types:string[], alerts:object[]}[]}
 */
export function buildTimeline(alerts) {
  const sorted = [...alerts].sort((a, b) => a.start.localeCompare(b.start));
  const events = [];
  for (const a of sorted) {
    const last = events[events.length - 1];
    if (last && a.start <= last.end) {
      if (a.end > last.end) last.end = a.end;
      if (rank(a.severity) > rank(last.severity)) last.severity = a.severity;
      if (!last.types.includes(a.type)) last.types.push(a.type);
      last.alerts.push(a);
    } else {
      events.push({ start: a.start, end: a.end, severity: a.severity, types: [a.type], alerts: [a] });
    }
  }
  return events;
}

/**
 * Summarise hail risk from derived alerts: highest-severity hail window, earliest on ties.
 * @returns {{hasRisk:boolean, severity:'watch'|'warning'|null, alert:object|null}}
 */
export function hailStatus(alerts) {
  let best = null;
  for (const a of alerts ?? []) {
    if (a.type !== ALERT_TYPES.HAIL) continue;
    if (!best || rank(a.severity) > rank(best.severity) || (rank(a.severity) === rank(best.severity) && a.start < best.start)) best = a;
  }
  return best ? { hasRisk: true, severity: best.severity, alert: best } : { hasRisk: false, severity: null, alert: null };
}

/**
 * Daily hail RISK level (not a probability) from the hourly arrays, using exactly the same
 * per-hour hail rules as deriveAlerts: any hour meeting hail-warning criteria -> 'high',
 * else any hour meeting hail-watch criteria -> 'medium', else 'low'.
 * Days are grouped by the local date prefix of each hourly timestamp.
 * @returns {{date:string, level:'low'|'medium'|'high', peakCape:number|null}[]}
 */
export function dailyHailRisk(hourly) {
  const time = hourly?.time;
  if (!Array.isArray(time)) return [];
  const days = new Map();
  for (let i = 0; i < time.length; i++) {
    const date = String(time[i]).slice(0, 10);
    let day = days.get(date);
    if (!day) days.set(date, (day = { date, level: 'low', peakCape: null }));
    const cape = num(hourly.cape?.[i]);
    if (cape !== null && (day.peakCape === null || cape > day.peakCape)) day.peakCape = cape;
    const sev = hailSeverity({
      code: num(hourly.weather_code?.[i]),
      cape,
      gust: num(hourly.wind_gusts_10m?.[i]),
      rain: num(hourly.precipitation?.[i]),
      prob: num(hourly.precipitation_probability?.[i]),
    });
    if (sev === 'warning') day.level = 'high';
    else if (sev === 'watch' && day.level === 'low') day.level = 'medium';
  }
  return [...days.values()];
}
