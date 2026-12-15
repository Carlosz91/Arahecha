// Date/time helpers for Open-Meteo local-time strings ("2026-12-15T13:00").
const DAY_FMT = new Intl.DateTimeFormat('es-PY', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const WEEKDAY_FMT = new Intl.DateTimeFormat('es-PY', { weekday: 'long', timeZone: 'UTC' });

const asUtc = (s) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
const dayDiff = (a, b) => Math.round((asUtc(a) - asUtc(b)) / 86400000);

export const hourLabel = (s) => s.slice(11, 16);

export function dayLabel(dateStr, todayStr) {
  const diff = dayDiff(dateStr, todayStr);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Mañana';
  const w = WEEKDAY_FMT.format(asUtc(dateStr));
  return w.charAt(0).toUpperCase() + w.slice(1);
}

export const shortDate = (dateStr) => DAY_FMT.format(asUtc(dateStr));

/** "Hoy 14:00 – 17:00" or "Hoy 22:00 – Mañana 02:00" */
export function rangeLabel(start, end, todayStr) {
  const d1 = start.slice(0, 10);
  const d2 = end.slice(0, 10);
  const left = `${dayLabel(d1, todayStr)} ${hourLabel(start)}`;
  const right = d1 === d2 ? hourLabel(end) : `${dayLabel(d2, todayStr)} ${hourLabel(end)}`;
  return `${left} – ${right}`;
}

export const isNightHour = (timeStr) => {
  const h = Number(timeStr.slice(11, 13));
  return h < 6 || h >= 19;
};

export const round = (n, d = 0) => (typeof n === 'number' ? n.toFixed(d) : '–');
