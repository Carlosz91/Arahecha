// Pure decision logic for check-alerts: which alerts to notify, dedupe, payload building.
// No network, no Deno APIs, no clock: `nowLocal` is the Open-Meteo local time string.
import { SEVERITY_RANK, ALERT_TYPES } from './alerts.js';

/** Early heads-up: window starts more than IMMINENT_HOURS and at most this many hours ahead. */
export const HORIZON_EARLY_HOURS = 12;
/** Imminent: window starts within this many hours (or is already active). */
export const IMMINENT_HOURS = 3;
export const STAGES = Object.freeze({ EARLY: 'early', IMMINENT: 'imminent' });

export const NOTIFY_POLICY = Object.freeze({
  // Warnings always notify. Watches notify only for these types: hail is damaging and
  // actionable (move vehicles), while thunderstorm/wind watches are frequent in summer
  // and would cause notification fatigue.
  WATCH_TYPES: Object.freeze(['hail']),
  HORIZON_EARLY_HOURS, // only alert about windows starting within this many hours (forecast drift)
  IMMINENT_HOURS,
  DEDUPE_TOLERANCE_HOURS: 6, // same type within +-6h of an already-sent window counts as sent
  MAX_PER_RUN: 3, // notifications per city per run
});

export const TYPE_LABELS_ES = Object.freeze({
  hail: 'Granizo',
  thunderstorm: 'Tormenta eléctrica',
  convective: 'Potencial convectivo',
  wind: 'Viento fuerte',
  extreme_wind: 'Vientos extremos',
  heavy_rain: 'Lluvia intensa',
  accumulated_rain: 'Lluvia acumulada',
});

const SEVERITY_LABELS_ES = Object.freeze({ info: 'Informativa', watch: 'Vigilancia', warning: 'Advertencia' });

const rank = (s) => SEVERITY_RANK[s] ?? -1;
const toMs = (local) => Date.parse(`${local}:00Z`);

export function shouldNotify(alert) {
  if (alert.severity === 'warning') return true;
  return alert.severity === 'watch' && NOTIFY_POLICY.WATCH_TYPES.includes(alert.type);
}

/** Hours from `fromLocal` to `toLocal` (wall-clock strings, may be negative). */
export function hoursUntil(fromLocal, toLocal) {
  return (toMs(toLocal) - toMs(fromLocal)) / 3600000;
}

export const dedupeKey = (cityId, a, stage) => `${cityId}|${a.type}|${a.start}|${a.severity}|${stage}`;

/**
 * Stage an alert window is in right now: 'imminent' (starts within IMMINENT_HOURS or already
 * active), 'early' (starts in (IMMINENT_HOURS, HORIZON_EARLY_HOURS]), or null (too far ahead / ended).
 */
export function alertStage(alert, nowLocal) {
  if (alert.end <= nowLocal) return null;
  const h = hoursUntil(nowLocal, alert.start);
  if (h <= IMMINENT_HOURS) return STAGES.IMMINENT;
  if (h <= HORIZON_EARLY_HOURS) return STAGES.EARLY;
  return null;
}

/**
 * @param sentRows rows of sent_alerts: {city_id, alert_type, window_start, severity, stage}
 * A sent imminent push also satisfies the early stage (the heads-up is moot once imminent went out);
 * a sent early push never satisfies imminent.
 */
export function isAlreadySent(cityId, alert, sentRows, stage) {
  const tol = NOTIFY_POLICY.DEDUPE_TOLERANCE_HOURS;
  return sentRows.some((r) => {
    if (r.city_id !== cityId || r.alert_type !== alert.type) return false;
    if (!(r.stage === stage || (stage === STAGES.EARLY && r.stage === STAGES.IMMINENT))) return false;
    if (r.window_start === alert.start && r.severity === alert.severity) return true;
    return rank(r.severity) >= rank(alert.severity) && Math.abs(hoursUntil(r.window_start, alert.start)) <= tol;
  });
}

const overlaps = (a, b) => a.start < b.end && b.start < a.end;

/** Alerts (each with its `stage`) that should be pushed now for one city, best first, capped. */
export function selectAlertsToSend({ cityId, alerts, sentRows, nowLocal }) {
  const extreme = alerts.filter((a) => a.type === ALERT_TYPES.EXTREME_WIND);
  return alerts
    .filter(shouldNotify)
    // extreme_wind already says everything the overlapping plain wind alert would.
    .filter((a) => !(a.type === ALERT_TYPES.WIND && extreme.some((e) => overlaps(a, e))))
    .map((a) => ({ ...a, stage: alertStage(a, nowLocal) }))
    .filter((a) => a.stage !== null)
    .filter((a) => !isAlreadySent(cityId, a, sentRows, a.stage))
    .sort(
      (a, b) =>
        rank(b.severity) - rank(a.severity) ||
        (a.stage === b.stage ? 0 : a.stage === STAGES.IMMINENT ? -1 : 1) ||
        a.start.localeCompare(b.start) ||
        a.type.localeCompare(b.type),
    )
    .slice(0, NOTIFY_POLICY.MAX_PER_RUN);
}

function nextDay(date) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function dayWord(date, today) {
  if (date === today) return 'hoy';
  if (date === nextDay(today)) return 'mañana';
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

function whenLabel(alert, nowLocal) {
  const today = nowLocal.slice(0, 10);
  const sd = alert.start.slice(0, 10);
  const ed = alert.end.slice(0, 10);
  const st = alert.start.slice(11, 16);
  const et = alert.end.slice(11, 16);
  return sd === ed
    ? `${dayWord(sd, today)} ${st}–${et}`
    : `${dayWord(sd, today)} ${st} – ${dayWord(ed, today)} ${et}`;
}

/** "HH:MM" of an Open-Meteo local (America/Asuncion) wall-clock string; no host-timezone conversion. */
export const formatHM = (local) => local.slice(11, 16);
const formatHH = (local) => local.slice(11, 13);

/**
 * Payload consumed by sw.js: {title, body, tag, url}. `alert.stage` (from selectAlertsToSend) picks the
 * wording; if absent it is derived. The tag includes severity and stage so each stage and each
 * escalation shows as its own notification instead of silently replacing the previous one.
 */
export function buildPushPayload(city, alert, nowLocal) {
  const stage = alert.stage ?? alertStage(alert, nowLocal) ?? STAGES.EARLY;
  const label = TYPE_LABELS_ES[alert.type] ?? alert.type;
  let title;
  if (stage === STAGES.IMMINENT) {
    const h = hoursUntil(nowLocal, alert.start);
    const lead = h <= 0 ? 'Ahora' : `Llega en ~${Math.max(1, Math.round(h))} h`;
    const gust = typeof alert.peakGust === 'number' && Number.isFinite(alert.peakGust)
      ? `, ráfagas de hasta ${Math.round(alert.peakGust)} km/h`
      : '';
    title = `${lead}: ${label} en ${city.name}, entre ${formatHH(alert.start)} y ${formatHH(alert.end)}${gust}`;
  } else {
    title = `Se viene: ${label} en ${city.name} desde las ${formatHM(alert.start)} aprox.`;
  }
  return {
    title,
    body: `${SEVERITY_LABELS_ES[alert.severity]}, ${whenLabel(alert, nowLocal)}. ${alert.message}`,
    tag: `${city.id}-${alert.type}-${alert.start}-${alert.severity}-${stage}`,
    url: './#alertas',
  };
}
