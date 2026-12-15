// Pure logic for the "Reportes" tab (no DOM, no network): validation, expiry, distances,
// filtering, realtime merging, vote rules and error mapping. Everything here is unit tested.

// ---- report types: ONE table. Add a new type here (and in supabase/migrations/0002_reports.sql). ----
// ttlHours MUST match the SQL function public.report_ttl (a test enforces this).
// Power outages are NOT point reports: they use the zone vote model further down.
export const REPORT_TYPES = Object.freeze({
  flood: Object.freeze({ label: 'Raudal / inundación', filterLabel: 'Raudales', emoji: '🌊', icon: 'Raudal', ttlHours: 6 }),
});
export const TYPE_IDS = Object.keys(REPORT_TYPES);
const isType = (t) => typeof t === 'string' && Object.prototype.hasOwnProperty.call(REPORT_TYPES, t);

export const SEVERITIES = Object.freeze([
  { value: 1, label: 'Leve' },
  { value: 2, label: 'Moderado' },
  { value: 3, label: 'Grave' },
]);
export const VOTE_KINDS = Object.freeze(['confirm', 'resolved', 'false']);
export const NOTE_MAX = 140;
export const PARAGUAY_BOUNDS = Object.freeze({ latMin: -27.7, latMax: -19.2, lonMin: -62.7, lonMax: -54.2 });
export const RADIUS_OPTIONS = Object.freeze([
  { km: 10, label: '10 km' },
  { km: 25, label: '25 km' },
  { km: 50, label: '50 km' },
  { km: 100, label: '100 km' },
  { km: null, label: 'Todo el país' },
]);
export const DEFAULT_RADIUS_KM = 50;

const MIN = 60000;
const HOUR = 3600000;

// ---- coordinates ----
export function roundCoord(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  // Half away from zero, like Postgres round(), so client and server agree on the stored value.
  return (Math.sign(n) * Math.round(Math.abs(n) * 1000 + 1e-7)) / 1000;
}

export function insideParaguay(lat, lon) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const b = PARAGUAY_BOUNDS;
  return lat >= b.latMin && lat <= b.latMax && lon >= b.lonMin && lon <= b.lonMax;
}

// ---- input ----
// Control chars, zero-width and bidi override/isolate characters are removed; whitespace collapses.
// eslint-disable-next-line no-control-regex
const STRIP = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]+/g;
export function sanitizeNote(s) {
  if (typeof s !== 'string') return null;
  const out = s.replace(STRIP, ' ').replace(/\s+/g, ' ').trim();
  return out === '' ? null : out;
}

export function validateReportInput(input) {
  const errors = {};
  if (!input || typeof input !== 'object') return { ok: false, errors: { form: 'invalid_input' } };
  if (!isType(input.type)) errors.type = 'invalid_type';
  let severity = null;
  if (input.severity != null && input.severity !== '') {
    const sv = Number(input.severity);
    if (Number.isInteger(sv) && sv >= 1 && sv <= 3) severity = sv;
    else errors.severity = 'invalid_severity';
  }
  const note = sanitizeNote(input.note);
  if (note && note.length > NOTE_MAX) errors.note = 'note_too_long';
  const { lat, lon } = input;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    errors.location = 'missing_location';
  } else if (!insideParaguay(lat, lon)) {
    errors.location = 'outside_paraguay';
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { type: input.type, severity, note, lat: roundCoord(lat), lon: roundCoord(lon) } };
}

export const VALIDATION_MESSAGES = Object.freeze({
  invalid_type: 'Elija el tipo de reporte.',
  invalid_severity: 'La gravedad elegida no es válida.',
  note_too_long: `La nota no puede superar los ${NOTE_MAX} caracteres.`,
  missing_location: 'Indique la ubicación del reporte.',
  outside_paraguay: 'La ubicación está fuera de Paraguay. Elija un punto dentro del país.',
  invalid_input: 'Los datos del reporte no son válidos.',
});

// ---- expiry / age ----
export function expiresAtFor(type, createdAtMs) {
  if (!isType(type)) return null;
  return createdAtMs + REPORT_TYPES[type].ttlHours * HOUR;
}

export function isActive(report, now = Date.now()) {
  if (!report || report.status !== 'active') return false;
  const exp = Date.parse(report.expires_at);
  return Number.isFinite(exp) && exp > now;
}

export function ageLabel(createdAt, now = Date.now()) {
  const t = typeof createdAt === 'number' ? createdAt : Date.parse(createdAt);
  if (!Number.isFinite(t)) return '';
  const diff = now - t;
  if (diff < MIN) return 'hace un momento';
  if (diff < HOUR) return `hace ${Math.floor(diff / MIN)} min`;
  if (diff < 24 * HOUR) return `hace ${Math.floor(diff / HOUR)} h`;
  return `hace ${Math.floor(diff / (24 * HOUR))} d`;
}

// ---- distance / filtering ----
export function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function distanceLabel(km) {
  if (!Number.isFinite(km)) return '';
  if (km < 1) return 'a menos de 1 km';
  if (km < 10) return `a ${km.toFixed(1)} km`;
  return `a ${Math.round(km)} km`;
}

export function filterReports(list, { now = Date.now(), center = null, radiusKm = null, type = null } = {}) {
  return list.filter((r) => {
    if (!isActive(r, now)) return false;
    if (type && r.type !== type) return false;
    if (center && radiusKm != null && haversineKm(center.lat, center.lon, r.lat, r.lon) > radiusKm) return false;
    return true;
  });
}

export function sortNewest(list) {
  return list
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (Date.parse(b.r.created_at) || 0) - (Date.parse(a.r.created_at) || 0) || a.i - b.i)
    .map((x) => x.r);
}

// ---- realtime merge (idempotent) ----
// event: Supabase postgres_changes payload { eventType, new, old }. Returns the SAME array when nothing changed.
export function mergeEvent(list, event, now = Date.now()) {
  if (!event || typeof event !== 'object') return list;
  const type = event.eventType;
  if (type === 'DELETE') {
    const id = event.old?.id;
    if (id == null || !list.some((r) => r.id === id)) return list;
    return list.filter((r) => r.id !== id);
  }
  if (type !== 'INSERT' && type !== 'UPDATE') return list;
  const rec = event.new;
  if (!rec || rec.id == null) return list;
  const has = list.some((r) => r.id === rec.id);
  if (!isActive(rec, now)) return has ? list.filter((r) => r.id !== rec.id) : list;
  if (!has) return [...list, rec];
  return list.map((r) => (r.id === rec.id ? rec : r));
}

// ---- votes ----
export function canVote(report, userId, myVotes, kind, now = Date.now()) {
  if (!VOTE_KINDS.includes(kind)) return { ok: false, reason: 'invalid_kind' };
  if (!userId) return { ok: false, reason: 'no_session' };
  if (!report) return { ok: false, reason: 'inactive' };
  // The REST API does not expose reporter_id: the store marks reports created on this device with `mine`.
  if (report.mine === true || report.reporter_id === userId) return { ok: false, reason: 'own_report' };
  if (myVotes && myVotes[report.id]) return { ok: false, reason: 'already_voted' };
  if (!isActive(report, now)) return { ok: false, reason: 'inactive' };
  return { ok: true };
}

export const VOTE_MESSAGES = Object.freeze({
  invalid_kind: 'Voto no válido.',
  no_session: 'No se pudo identificar este dispositivo. Intente de nuevo.',
  own_report: 'No puede votar en su propio reporte.',
  already_voted: 'Ya votó en este reporte.',
  inactive: 'Este reporte ya no está activo.',
});

const COUNTER = { confirm: 'confirm_count', resolved: 'resolved_count', false: 'false_count' };
export function applyVoteLocally(report, kind) {
  const key = COUNTER[kind];
  if (!key) return report;
  return { ...report, [key]: (report[key] ?? 0) + 1 };
}

// ---- client-side rate-limit hint (the server enforces the real limit) ----
export const RATE_LIMITS = Object.freeze({ perHour: 5, perTypeWindowMin: 15, perTypeMax: 2 });

export function rateLimitHint(history, type, now = Date.now()) {
  const inHour = history.filter((h) => now - h.at < HOUR && now - h.at >= 0).sort((a, b) => a.at - b.at);
  if (inHour.length >= RATE_LIMITS.perHour) {
    return { ok: false, reason: 'rate_limit_hour', retryAfterMs: inHour[inHour.length - RATE_LIMITS.perHour].at + HOUR - now };
  }
  const win = RATE_LIMITS.perTypeWindowMin * MIN;
  const sameType = inHour.filter((h) => h.type === type && now - h.at < win);
  if (sameType.length >= RATE_LIMITS.perTypeMax) {
    return { ok: false, reason: 'rate_limit_type', retryAfterMs: sameType[sameType.length - RATE_LIMITS.perTypeMax].at + win - now };
  }
  return { ok: true };
}

// ---- error mapping: server codes (raised by the SQL triggers) -> Spanish ----
const ERROR_MESSAGES = {
  rate_limit_hour: 'Hizo demasiados reportes en la última hora. Espere un poco antes de enviar otro.',
  rate_limit_type_area: 'Ya envió un reporte similar en esta zona hace poco. Espere unos minutos.',
  rate_limit_type: 'Ya envió un reporte similar hace poco. Espere unos minutos.',
  outside_paraguay: 'La ubicación está fuera de Paraguay.',
  own_report_vote: 'No puede votar en su propio reporte.',
  report_inactive: 'Este reporte ya no está activo.',
  rate_limit_power: 'Hizo demasiados cambios de voto en la última hora. Espere un poco antes de votar de nuevo.',
  invalid_state: 'El estado elegido no es válido.',
  not_authenticated: 'No se pudo identificar este dispositivo. Recargue la página e intente de nuevo.',
};

export function mapReportError(err) {
  const msg = typeof err?.message === 'string' ? err.message : '';
  for (const [code, text] of Object.entries(ERROR_MESSAGES)) {
    if (msg.includes(code)) return text;
  }
  if (err?.code === '23505') return 'Ya votó en este reporte.';
  if (err?.code === '42501' || /row-level security/i.test(msg)) return 'No tiene permiso para esta acción. Recargue la página e intente de nuevo.';
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg) || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return 'Sin conexión. Enviar reportes necesita internet.';
  }
  return 'No se pudo completar la acción. Intente de nuevo en unos minutos.';
}

// ---- configuration ----
// Supabase mode needs an https project URL (http only for a local dev stack) and an anon key.
export function isConfigured(cfg) {
  if (!cfg || typeof cfg.supabaseUrl !== 'string' || typeof cfg.supabaseAnonKey !== 'string') return false;
  const url = cfg.supabaseUrl.trim();
  const key = cfg.supabaseAnonKey.trim();
  if (!key) return false;
  return /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url);
}

// Bounding box (degrees) around a center for a radius in km; null radius = whole country.
export function bboxFor(center, radiusKm) {
  if (!center || radiusKm == null) return null;
  const dLat = radiusKm / 111.19;
  const dLon = radiusKm / (111.19 * Math.max(0.1, Math.cos((center.lat * Math.PI) / 180)));
  return { latMin: center.lat - dLat, latMax: center.lat + dLat, lonMin: center.lon - dLon, lonMax: center.lon + dLon };
}

// ================= power zones (majority vote per ~1.1 km grid cell) =================
export const CELL_SIZE_DEG = 0.01;
export const OUT_FRESH_HOURS = 6; // an "out" (no hay luz) vote counts for 6 h
export const ON_FRESH_HOURS = 2; // an "on" (ya hay luz) vote counts for 2 h
export const MIN_QUORUM = 3; // fresh votes needed for a zone to be "confirmada"
export const POWER_STATES = Object.freeze(['out', 'on']);
export const POWER_RATE_PER_HOUR = 10; // vote changes per voter per hour (the server enforces the same number)
const FRESH_MS = { out: OUT_FRESH_HOURS * HOUR, on: ON_FRESH_HOURS * HOUR };

// Cell x indexes longitude, y indexes latitude. Integer micro-degrees avoid float noise at exact multiples.
const cellIndex = (deg) => Math.floor(Math.round(deg * 1e6) / (CELL_SIZE_DEG * 1e6));
export function cellOf(lat, lon) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { x: cellIndex(lon), y: cellIndex(lat) };
}
export const cellId = (c) => `${c.x}:${c.y}`;
const r6 = (n) => Math.round(n * 1e6) / 1e6;
export function cellBounds(c) {
  return { latMin: r6(c.y * CELL_SIZE_DEG), latMax: r6((c.y + 1) * CELL_SIZE_DEG), lonMin: r6(c.x * CELL_SIZE_DEG), lonMax: r6((c.x + 1) * CELL_SIZE_DEG) };
}
export function cellCenter(c) {
  const b = cellBounds(c);
  return { lat: r6((b.latMin + b.latMax) / 2), lon: r6((b.lonMin + b.lonMax) / 2) };
}
export const zoneKey = (z) => `${z.cell_x}:${z.cell_y}`;

const ts = (v) => (typeof v === 'number' ? v : Date.parse(v));

// Strictly newer than the window: a vote exactly 6 h (out) / 2 h (on) old no longer counts.
export function powerVoteFresh(v, now = Date.now()) {
  const win = v && FRESH_MS[v.state];
  const t = ts(v?.updated_at);
  return Boolean(win) && Number.isFinite(t) && now - t < win;
}

// Mirrors the SQL recompute: majority of FRESH votes, quorum, tie = unknown. Returns null when nothing is fresh.
export function evaluateZone(votes, now = Date.now()) {
  const fresh = votes.filter((v) => powerVoteFresh(v, now));
  if (!fresh.length) return null;
  const outs = fresh.filter((v) => v.state === 'out');
  const ons = fresh.filter((v) => v.state === 'on');
  const latest = (xs) => (xs.length ? new Date(Math.max(...xs.map((v) => ts(v.updated_at)))).toISOString() : null);
  const status = outs.length > ons.length ? 'out' : ons.length > outs.length ? 'on' : 'unknown';
  return {
    out_count: outs.length,
    on_count: ons.length,
    fresh_votes: fresh.length,
    status,
    confirmed: fresh.length >= MIN_QUORUM && status !== 'unknown',
    last_vote_at: latest(fresh),
    last_out_at: latest(outs),
    last_on_at: latest(ons),
  };
}

// Clients ignore stale zones themselves so a missed server cleanup never shows old data.
export function zoneIsFresh(zone, now = Date.now()) {
  if (!zone) return false;
  if ('last_out_at' in zone || 'last_on_at' in zone) {
    return powerVoteFresh({ state: 'out', updated_at: zone.last_out_at }, now) || powerVoteFresh({ state: 'on', updated_at: zone.last_on_at }, now);
  }
  const t = ts(zone.last_vote_at);
  return Number.isFinite(t) && now - t < FRESH_MS.out;
}

const KIND = {
  out: { icon: '🔴', short: 'Sin luz' },
  on: { icon: '🟢', short: 'Con luz' },
  unknown: { icon: '⚪', short: 'Sin confirmar' },
};
export function zoneView(zone) {
  const kind = KIND[zone.status] ? zone.status : 'unknown';
  const confirmed = kind !== 'unknown' && zone.confirmed === true;
  const label = kind === 'unknown' ? KIND.unknown.short : confirmed ? KIND[kind].short : `${KIND[kind].short} (sin confirmar)`;
  return { kind, confirmed, label, icon: KIND[kind].icon, short: KIND[kind].short };
}

export function zoneCountsText(zone) {
  const part = (n, what) => (n === 0 ? `nadie dice ${what}` : n === 1 ? `1 dice ${what}` : `${n} dicen ${what}`);
  return `${part(zone.out_count ?? 0, 'sin luz')}, ${part(zone.on_count ?? 0, 'con luz')}`;
}

export function legendItems() {
  return [
    { kind: 'out', icon: KIND.out.icon, label: 'Sin luz', description: `Más personas dicen que no hay luz (confirmada con ${MIN_QUORUM} votos o más).` },
    { kind: 'on', icon: KIND.on.icon, label: 'Con luz', description: `Más personas dicen que ya hay luz (confirmada con ${MIN_QUORUM} votos o más).` },
    { kind: 'unknown', icon: KIND.unknown.icon, label: 'Sin confirmar', description: `Contorno punteado: menos de ${MIN_QUORUM} votos recientes o empate.` },
  ];
}

export function mergeZoneEvent(list, event, now = Date.now()) {
  if (!event || typeof event !== 'object') return list;
  const t = event.eventType;
  if (t === 'DELETE') {
    const o = event.old;
    if (!o || o.cell_x == null || o.cell_y == null) return list;
    const key = zoneKey(o);
    return list.some((z) => zoneKey(z) === key) ? list.filter((z) => zoneKey(z) !== key) : list;
  }
  if (t !== 'INSERT' && t !== 'UPDATE') return list;
  const z = event.new;
  if (!z || z.cell_x == null || z.cell_y == null) return list;
  const key = zoneKey(z);
  const has = list.some((x) => zoneKey(x) === key);
  if (!zoneIsFresh(z, now)) return has ? list.filter((x) => zoneKey(x) !== key) : list;
  return has ? list.map((x) => (zoneKey(x) === key ? z : x)) : [...list, z];
}

export function filterZones(list, { now = Date.now(), center = null, radiusKm = null } = {}) {
  return list.filter((z) => {
    if (!zoneIsFresh(z, now)) return false;
    if (center && radiusKm != null) {
      const c = cellCenter({ x: z.cell_x, y: z.cell_y });
      if (haversineKm(center.lat, center.lon, c.lat, c.lon) > radiusKm) return false;
    }
    return true;
  });
}

export function sortZonesRecent(list) {
  return list
    .map((z, i) => ({ z, i }))
    .sort((a, b) => (Date.parse(b.z.last_vote_at) || 0) - (Date.parse(a.z.last_vote_at) || 0) || a.i - b.i)
    .map((x) => x.z);
}

// One current vote per voter per cell: a new vote replaces the old one and refreshes its timestamp.
export function applyPowerVote(votes, voterId, cell, state, now = Date.now()) {
  if (!POWER_STATES.includes(state)) throw new Error('invalid_state');
  const rest = votes.filter((v) => !(v.voter_id === voterId && v.cell_x === cell.x && v.cell_y === cell.y));
  return [...rest, { cell_x: cell.x, cell_y: cell.y, voter_id: voterId, state, updated_at: new Date(now).toISOString() }];
}

export function powerRateHint(history, now = Date.now()) {
  const recent = history.filter((t) => now - t < HOUR && now - t >= 0).sort((a, b) => a - b);
  if (recent.length >= POWER_RATE_PER_HOUR) {
    return { ok: false, reason: 'rate_limit_power', retryAfterMs: recent[recent.length - POWER_RATE_PER_HOUR] + HOUR - now };
  }
  return { ok: true };
}
