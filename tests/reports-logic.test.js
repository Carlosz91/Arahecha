import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REPORT_TYPES,
  TYPE_IDS,
  PARAGUAY_BOUNDS,
  NOTE_MAX,
  RADIUS_OPTIONS,
  roundCoord,
  insideParaguay,
  sanitizeNote,
  validateReportInput,
  expiresAtFor,
  isActive,
  ageLabel,
  haversineKm,
  distanceLabel,
  filterReports,
  sortNewest,
  mergeEvent,
  canVote,
  applyVoteLocally,
  rateLimitHint,
  mapReportError,
  isConfigured,
  CELL_SIZE_DEG, OUT_FRESH_HOURS, ON_FRESH_HOURS, MIN_QUORUM, POWER_RATE_PER_HOUR,
  cellOf, cellId, cellBounds, cellCenter, powerVoteFresh, evaluateZone, zoneIsFresh, zoneView, zoneCountsText,
  legendItems, mergeZoneEvent, filterZones, sortZonesRecent, applyPowerVote, powerRateHint,
  bboxFor,
} from '../src/reports-logic.js';

const NOW = Date.parse('2026-12-15T15:00:00Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const MIN = 60000;

test('report type table: single source with ttl hours', () => {
  assert.deepEqual([...TYPE_IDS].sort(), ['flood']); // power is a zone vote model, not a point report
  assert.equal(REPORT_TYPES.flood.ttlHours, 6);
  for (const t of Object.values(REPORT_TYPES)) {
    assert.ok(t.label && t.emoji && t.icon && t.filterLabel);
  }
});

test('TTLs match the SQL migration trigger table', () => {
  const sql = readFileSync(new URL('../supabase/migrations/0002_reports.sql', import.meta.url), 'utf8');
  for (const [id, t] of Object.entries(REPORT_TYPES)) {
    assert.match(sql, new RegExp(`'${id}'\\s*(then|=>)?[^;]*?${t.ttlHours}\\s*hours`, 's'), `ttl for ${id}`);
  }
  assert.doesNotMatch(sql.split('create table')[0], /power_outage/, 'power_outage is gone from the reports model');
});

test('roundCoord rounds to 3 decimals (~100 m)', () => {
  assert.equal(roundCoord(-25.28646), -25.286);
  assert.equal(roundCoord(-57.64749), -57.647);
  assert.equal(roundCoord(-25.2865), -25.287);
  assert.equal(roundCoord('x'), null);
});

test('insideParaguay uses the bounding box', () => {
  assert.equal(insideParaguay(-25.28, -57.63), true);
  assert.equal(insideParaguay(-19.2, -54.2), true);
  assert.equal(insideParaguay(-19.1, -57), false);
  assert.equal(insideParaguay(-27.8, -57), false);
  assert.equal(insideParaguay(-25, -62.8), false);
  assert.equal(insideParaguay(-25, -54.1), false);
  assert.equal(insideParaguay(NaN, -57), false);
  assert.equal(insideParaguay(null, null), false);
  assert.deepEqual(Object.keys(PARAGUAY_BOUNDS).sort(), ['latMax', 'latMin', 'lonMax', 'lonMin']);
});

test('sanitizeNote trims, strips control chars and collapses whitespace', () => {
  assert.equal(sanitizeNote('  Agua \u0000en la\u0007 calle \n\n  principal  '), 'Agua en la calle principal');
  assert.equal(sanitizeNote('\u202Eabc\u200B'), 'abc'); // bidi override + zero width stripped
  assert.equal(sanitizeNote('   '), null);
  assert.equal(sanitizeNote(null), null);
  assert.equal(sanitizeNote(42), null);
  assert.equal(sanitizeNote('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>'); // kept as data; rendered via textContent
});

test('validateReportInput accepts a good report and normalises it', () => {
  const r = validateReportInput({ type: 'flood', severity: 2, note: ' Calle inundada ', lat: -25.28646, lon: -57.64749 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { type: 'flood', severity: 2, note: 'Calle inundada', lat: -25.286, lon: -57.647 });
});

test('validateReportInput: optional fields may be missing', () => {
  const r = validateReportInput({ type: 'flood', lat: -25.3, lon: -57.6 });
  assert.equal(r.ok, true);
  assert.equal(r.value.severity, null);
  assert.equal(r.value.note, null);
});

test('validateReportInput rejects bad type, severity, note and location', () => {
  assert.equal(validateReportInput({ type: 'fire', lat: -25, lon: -57 }).errors.type, 'invalid_type');
  assert.equal(validateReportInput({ type: '__proto__', lat: -25, lon: -57 }).errors.type, 'invalid_type');
  assert.equal(validateReportInput({ type: 'flood', severity: 4, lat: -25, lon: -57 }).errors.severity, 'invalid_severity');
  assert.equal(validateReportInput({ type: 'flood', severity: 0, lat: -25, lon: -57 }).errors.severity, 'invalid_severity');
  assert.equal(validateReportInput({ type: 'flood', severity: 1.5, lat: -25, lon: -57 }).errors.severity, 'invalid_severity');
  assert.equal(validateReportInput({ type: 'flood', note: 'x'.repeat(NOTE_MAX + 1), lat: -25, lon: -57 }).errors.note, 'note_too_long');
  assert.equal(validateReportInput({ type: 'flood', note: 'x'.repeat(NOTE_MAX), lat: -25, lon: -57 }).ok, true);
  assert.equal(validateReportInput({ type: 'flood', lat: 40.4, lon: -3.7 }).errors.location, 'outside_paraguay');
  assert.equal(validateReportInput({ type: 'flood' }).errors.location, 'missing_location');
  assert.equal(validateReportInput(null).ok, false);
});

test('validateReportInput counts the note length after sanitising', () => {
  const note = 'a' + ' '.repeat(300) + 'b'; // collapses to "a b"
  assert.equal(validateReportInput({ type: 'flood', note, lat: -25, lon: -57 }).ok, true);
});

test('expiresAtFor and isActive follow the type TTL', () => {
  const created = Date.parse('2026-12-15T10:00:00Z');
  assert.equal(expiresAtFor('flood', created), created + 6 * 3600000);
  assert.equal(expiresAtFor('nope', created), null);
  const base = { id: 'a', type: 'flood', status: 'active', expires_at: iso(-MIN) };
  assert.equal(isActive(base, NOW), true);
  assert.equal(isActive({ ...base, expires_at: iso(MIN) }, NOW), false);
  assert.equal(isActive({ ...base, status: 'resolved' }, NOW), false);
  assert.equal(isActive({ ...base, status: 'hidden' }, NOW), false);
  assert.equal(isActive({ ...base, expires_at: 'garbage' }, NOW), false);
});

test('ageLabel in Spanish', () => {
  assert.equal(ageLabel(iso(10000), NOW), 'hace un momento');
  assert.equal(ageLabel(iso(5 * MIN), NOW), 'hace 5 min');
  assert.equal(ageLabel(iso(59 * MIN), NOW), 'hace 59 min');
  assert.equal(ageLabel(iso(60 * MIN), NOW), 'hace 1 h');
  assert.equal(ageLabel(iso(5 * 3600000 + 20 * MIN), NOW), 'hace 5 h');
  assert.equal(ageLabel(iso(30 * 3600000), NOW), 'hace 1 d');
  assert.equal(ageLabel(iso(-5 * MIN), NOW), 'hace un momento'); // clock skew
  assert.equal(ageLabel('nope', NOW), '');
});

test('haversineKm', () => {
  assert.equal(haversineKm(-25.2867, -57.647, -25.2867, -57.647), 0);
  // Asuncion -> Ciudad del Este is ~ 270 km
  const d = haversineKm(-25.2867, -57.647, -25.5097, -54.6111);
  assert.ok(d > 300 && d < 320, String(d));
  assert.ok(Math.abs(haversineKm(0, 0, 0, 1) - 111.19) < 0.2);
});

test('distanceLabel', () => {
  assert.equal(distanceLabel(0.04), 'a menos de 1 km');
  assert.equal(distanceLabel(3.46), 'a 3.5 km');
  assert.equal(distanceLabel(12.4), 'a 12 km');
  assert.equal(distanceLabel(NaN), '');
});

test('filterReports: type, radius, active only', () => {
  const center = { lat: -25.2867, lon: -57.647 };
  const mk = (id, type, lat, lon, extra = {}) => ({ id, type, lat, lon, status: 'active', created_at: iso(MIN), expires_at: iso(-MIN), ...extra });
  const list = [
    mk('near-flood', 'flood', -25.3, -57.6),
    mk('near-power', 'other', -25.29, -57.65),
    mk('far-flood', 'flood', -25.5097, -54.6111),
    mk('expired', 'flood', -25.3, -57.6, { expires_at: iso(MIN) }),
    mk('hidden', 'flood', -25.3, -57.6, { status: 'hidden' }),
  ];
  const ids = (xs) => xs.map((r) => r.id).sort();
  assert.deepEqual(ids(filterReports(list, { now: NOW })), ['far-flood', 'near-flood', 'near-power']);
  assert.deepEqual(ids(filterReports(list, { now: NOW, center, radiusKm: 50 })), ['near-flood', 'near-power']);
  assert.deepEqual(ids(filterReports(list, { now: NOW, center, radiusKm: 10, type: 'flood' })), ['near-flood']);
  assert.deepEqual(ids(filterReports(list, { now: NOW, center, radiusKm: null, type: 'other' })), ['near-power']);
  assert.deepEqual(RADIUS_OPTIONS.map((o) => o.km), [10, 25, 50, 100, null]);
});

test('sortNewest is stable and does not mutate', () => {
  const list = [
    { id: 'a', created_at: iso(5 * MIN) },
    { id: 'b', created_at: iso(1 * MIN) },
    { id: 'c', created_at: iso(9 * MIN) },
    { id: 'd', created_at: iso(1 * MIN) },
  ];
  const copy = list.slice();
  assert.deepEqual(sortNewest(list).map((r) => r.id), ['b', 'd', 'a', 'c']);
  assert.deepEqual(list, copy);
});

test('mergeEvent: insert, update, delete are idempotent', () => {
  const r1 = { id: '1', type: 'flood', status: 'active', confirm_count: 0, expires_at: iso(-MIN), created_at: iso(MIN) };
  let list = [];
  list = mergeEvent(list, { eventType: 'INSERT', new: r1 }, NOW);
  list = mergeEvent(list, { eventType: 'INSERT', new: r1 }, NOW);
  assert.equal(list.length, 1);
  list = mergeEvent(list, { eventType: 'UPDATE', new: { ...r1, confirm_count: 2 } }, NOW);
  assert.equal(list.length, 1);
  assert.equal(list[0].confirm_count, 2);
  list = mergeEvent(list, { eventType: 'UPDATE', new: { ...r1, status: 'resolved' } }, NOW);
  assert.equal(list.length, 0, 'inactive updates remove the report');
  list = mergeEvent(list, { eventType: 'UPDATE', new: { ...r1, confirm_count: 3 } }, NOW);
  assert.equal(list.length, 1, 'update of unknown active report inserts it');
  list = mergeEvent(list, { eventType: 'DELETE', old: { id: '1' } }, NOW);
  list = mergeEvent(list, { eventType: 'DELETE', old: { id: '1' } }, NOW);
  assert.equal(list.length, 0);
});

test('mergeEvent ignores malformed events and returns a new array', () => {
  const list = [{ id: '1', type: 'flood', status: 'active', expires_at: iso(-MIN), created_at: iso(MIN) }];
  assert.equal(mergeEvent(list, null, NOW), list);
  assert.equal(mergeEvent(list, { eventType: 'INSERT', new: {} }, NOW), list);
  assert.equal(mergeEvent(list, { eventType: 'WAT', new: { id: '2' } }, NOW), list);
  const out = mergeEvent(list, { eventType: 'DELETE', old: { id: '9' } }, NOW);
  assert.deepEqual(out, list);
});

test('canVote blocks own reports, repeated votes, inactive reports, bad kinds', () => {
  const rep = { id: 'r1', reporter_id: 'me', status: 'active', expires_at: iso(-MIN) };
  assert.deepEqual(canVote(rep, 'other', {}, 'confirm', NOW), { ok: true });
  assert.equal(canVote(rep, 'me', {}, 'confirm', NOW).reason, 'own_report');
  assert.equal(canVote({ id: 'r2', mine: true, status: 'active', expires_at: iso(-MIN) }, 'other', {}, 'confirm', NOW).reason, 'own_report');
  assert.equal(canVote(rep, 'other', { r1: 'confirm' }, 'false', NOW).reason, 'already_voted');
  assert.equal(canVote(rep, 'other', {}, 'banana', NOW).reason, 'invalid_kind');
  assert.equal(canVote({ ...rep, status: 'resolved' }, 'other', {}, 'confirm', NOW).reason, 'inactive');
  assert.equal(canVote(rep, null, {}, 'confirm', NOW).reason, 'no_session');
});

test('applyVoteLocally increments the matching counter only', () => {
  const rep = { id: 'r', confirm_count: 1, resolved_count: 0, false_count: 2 };
  assert.deepEqual(applyVoteLocally(rep, 'confirm'), { ...rep, confirm_count: 2 });
  assert.deepEqual(applyVoteLocally(rep, 'resolved'), { ...rep, resolved_count: 1 });
  assert.deepEqual(applyVoteLocally(rep, 'false'), { ...rep, false_count: 3 });
  assert.deepEqual(applyVoteLocally(rep, 'zzz'), rep);
  assert.equal(rep.confirm_count, 1);
});

test('rateLimitHint mirrors the server limits (5/hour, 2 per type / 15 min)', () => {
  const at = (minAgo, type = 'flood') => ({ type, at: NOW - minAgo * MIN });
  assert.equal(rateLimitHint([], 'flood', NOW).ok, true);
  assert.equal(rateLimitHint([at(1), at(2)], 'flood', NOW).ok, false);
  assert.equal(rateLimitHint([at(1), at(2)], 'flood', NOW).reason, 'rate_limit_type');
  assert.equal(rateLimitHint([at(1), at(2)], 'other', NOW).ok, true);
  assert.equal(rateLimitHint([at(1), at(16)], 'flood', NOW).ok, true);
  const five = [at(10, 'flood'), at(20, 'other'), at(30, 'flood'), at(40, 'other'), at(50, 'flood')];
  const h = rateLimitHint(five, 'other', NOW);
  assert.equal(h.ok, false);
  assert.equal(h.reason, 'rate_limit_hour');
  assert.ok(h.retryAfterMs > 0 && h.retryAfterMs <= 60 * MIN);
  assert.equal(rateLimitHint([at(61), at(62), at(63), at(64), at(65)], 'flood', NOW).ok, true);
});

test('mapReportError maps server codes to Spanish messages', () => {
  assert.match(mapReportError({ message: 'rate_limit_hour' }), /demasiados reportes/i);
  assert.match(mapReportError({ message: 'rate_limit_type_area' }), /similar/i);
  assert.match(mapReportError({ message: 'outside_paraguay' }), /Paraguay/);
  assert.match(mapReportError({ message: 'own_report_vote' }), /propio/);
  assert.match(mapReportError({ message: 'report_inactive' }), /ya no está activo/);
  assert.match(mapReportError({ message: 'duplicate key value violates unique constraint', code: '23505' }), /ya votó/i);
  assert.match(mapReportError({ message: 'Failed to fetch' }), /conexión/i);
  assert.match(mapReportError(undefined), /No se pudo/);
  assert.match(mapReportError({ message: 'something weird' }), /No se pudo/);
  assert.doesNotMatch(mapReportError({ message: 'secret internal detail xyz' }), /xyz/);
});

test('isConfigured requires a safe URL and an anon key', () => {
  assert.equal(isConfigured({ supabaseUrl: '', supabaseAnonKey: '' }), false);
  assert.equal(isConfigured({ supabaseUrl: 'https://abc.supabase.co', supabaseAnonKey: '' }), false);
  assert.equal(isConfigured({ supabaseUrl: '', supabaseAnonKey: 'k' }), false);
  assert.equal(isConfigured({ supabaseUrl: 'https://abc.supabase.co', supabaseAnonKey: 'k' }), true);
  assert.equal(isConfigured({ supabaseUrl: 'http://localhost:54321', supabaseAnonKey: 'k' }), true);
  assert.equal(isConfigured({ supabaseUrl: 'http://evil.example', supabaseAnonKey: 'k' }), false);
  assert.equal(isConfigured({ supabaseUrl: 'javascript:alert(1)', supabaseAnonKey: 'k' }), false);
  assert.equal(isConfigured(undefined), false);
});

test('bboxFor builds a degree box around the center', () => {
  assert.equal(bboxFor({ lat: -25, lon: -57 }, null), null);
  const b = bboxFor({ lat: -25, lon: -57 }, 50);
  assert.ok(Math.abs(b.latMax - b.latMin - 2 * 50 / 111.19) < 1e-9);
  assert.ok(b.lonMax - b.lonMin > b.latMax - b.latMin, 'longitude degrees are shorter than latitude degrees');
});

// ================= power zones =================
const vote = (voter, state, minAgo, cell = { x: -5729, y: -2529 }) => ({ cell_x: cell.x, cell_y: cell.y, voter_id: voter, state, updated_at: new Date(NOW - minAgo * MIN).toISOString() });

test('power constants', () => {
  assert.equal(CELL_SIZE_DEG, 0.01);
  assert.equal(OUT_FRESH_HOURS, 6);
  assert.equal(ON_FRESH_HOURS, 2);
  assert.equal(MIN_QUORUM, 3);
  assert.equal(POWER_RATE_PER_HOUR, 10);
});

test('cellOf uses floor(lon/0.01) as x and floor(lat/0.01) as y (negative coordinates floor downwards)', () => {
  assert.deepEqual(cellOf(-25.2867, -57.647), { x: -5765, y: -2529 });
  assert.deepEqual(cellOf(-25.28, -57.64), { x: -5764, y: -2528 }); // exact multiples are not shifted by float noise
  assert.deepEqual(cellOf(-25.29, -57.65), { x: -5765, y: -2529 });
  assert.deepEqual(cellOf(-25.2801, -57.6401), { x: -5765, y: -2529 });
  assert.equal(cellOf(NaN, 1), null);
  assert.equal(cellId({ x: 3, y: -4 }), '3:-4');
});

test('cellBounds / cellCenter describe the same ~1.1 km cell and round-trip through cellOf', () => {
  const c = cellOf(-25.2867, -57.647);
  const b = cellBounds(c);
  assert.ok(Math.abs(b.latMax - b.latMin - 0.01) < 1e-9 && Math.abs(b.lonMax - b.lonMin - 0.01) < 1e-9);
  assert.ok(b.latMin <= -25.2867 && -25.2867 < b.latMax);
  assert.ok(b.lonMin <= -57.647 && -57.647 < b.lonMax);
  const ctr = cellCenter(c);
  assert.deepEqual(cellOf(ctr.lat, ctr.lon), c);
  assert.ok(Math.abs(ctr.lat - (b.latMin + b.latMax) / 2) < 1e-9);
  const km = haversineKm(b.latMin, b.lonMin, b.latMax, b.lonMin);
  assert.ok(km > 1.0 && km < 1.2);
});

test('powerVoteFresh: out lasts 6 h, on lasts 2 h, boundary is stale', () => {
  const at = (state, ageMs) => ({ state, updated_at: new Date(NOW - ageMs).toISOString() });
  const H = 3600000;
  assert.equal(powerVoteFresh(at('out', 6 * H - 1), NOW), true);
  assert.equal(powerVoteFresh(at('out', 6 * H), NOW), false);
  assert.equal(powerVoteFresh(at('on', 2 * H - 1), NOW), true);
  assert.equal(powerVoteFresh(at('on', 2 * H), NOW), false);
  assert.equal(powerVoteFresh(at('out', 3 * H), NOW), true);
  assert.equal(powerVoteFresh(at('on', 3 * H), NOW), false);
  assert.equal(powerVoteFresh({ state: 'x', updated_at: iso(0) }, NOW), false);
  assert.equal(powerVoteFresh({ state: 'out', updated_at: 'bad' }, NOW), false);
});

test('evaluateZone: no fresh votes -> null', () => {
  assert.equal(evaluateZone([], NOW), null);
  assert.equal(evaluateZone([vote('a', 'out', 400), vote('b', 'on', 130)], NOW), null);
});

test('evaluateZone: majority, tie and quorum boundaries', () => {
  let z = evaluateZone([vote('a', 'out', 10), vote('b', 'out', 20), vote('c', 'on', 5)], NOW);
  assert.equal(z.status, 'out'); assert.equal(z.out_count, 2); assert.equal(z.on_count, 1); assert.equal(z.fresh_votes, 3); assert.equal(z.confirmed, true);
  z = evaluateZone([vote('a', 'on', 10), vote('b', 'on', 20), vote('c', 'out', 5)], NOW);
  assert.equal(z.status, 'on'); assert.equal(z.confirmed, true);
  z = evaluateZone([vote('a', 'out', 10), vote('b', 'out', 20)], NOW);
  assert.equal(z.status, 'out'); assert.equal(z.fresh_votes, 2); assert.equal(z.confirmed, false, '2 votes are below quorum');
  z = evaluateZone([vote('a', 'out', 10), vote('b', 'on', 20)], NOW);
  assert.equal(z.status, 'unknown'); assert.equal(z.confirmed, false);
  z = evaluateZone([vote('a', 'out', 10), vote('b', 'on', 20), vote('c', 'out', 30), vote('d', 'on', 40)], NOW);
  assert.equal(z.status, 'unknown'); assert.equal(z.confirmed, false, 'a tie is never confirmed, even with 4 votes');
  z = evaluateZone([vote('a', 'out', 10)], NOW);
  assert.equal(z.status, 'out'); assert.equal(z.confirmed, false);
});

test('evaluateZone ignores stale votes and reports last vote times', () => {
  const z = evaluateZone([vote('a', 'out', 10), vote('b', 'on', 119), vote('c', 'on', 121), vote('d', 'out', 359), vote('e', 'out', 361)], NOW);
  assert.equal(z.out_count, 2); assert.equal(z.on_count, 1);
  assert.equal(z.last_vote_at, iso(10 * MIN));
  assert.equal(z.last_out_at, iso(10 * MIN));
  assert.equal(z.last_on_at, iso(119 * MIN));
});

test('zoneIsFresh uses last_out_at / last_on_at and falls back to last_vote_at', () => {
  assert.equal(zoneIsFresh({ last_out_at: iso(5 * 3600000), last_on_at: null }, NOW), true);
  assert.equal(zoneIsFresh({ last_out_at: iso(7 * 3600000), last_on_at: iso(3 * 3600000) }, NOW), false);
  assert.equal(zoneIsFresh({ last_out_at: null, last_on_at: iso(1 * 3600000) }, NOW), true);
  assert.equal(zoneIsFresh({ last_vote_at: iso(1 * 3600000) }, NOW), true);
  assert.equal(zoneIsFresh({ last_vote_at: iso(7 * 3600000) }, NOW), false);
  assert.equal(zoneIsFresh({}, NOW), false);
});

test('zoneView: labels never rely on colour alone', () => {
  const base = { cell_x: 1, cell_y: 1 };
  const a = zoneView({ ...base, status: 'out', confirmed: true });
  assert.deepEqual([a.kind, a.confirmed, a.label], ['out', true, 'Sin luz']);
  const b = zoneView({ ...base, status: 'on', confirmed: true });
  assert.deepEqual([b.kind, b.label], ['on', 'Con luz']);
  const c = zoneView({ ...base, status: 'out', confirmed: false });
  assert.equal(c.label, 'Sin luz (sin confirmar)'); assert.equal(c.confirmed, false); assert.equal(c.kind, 'out');
  const d = zoneView({ ...base, status: 'on', confirmed: false });
  assert.equal(d.label, 'Con luz (sin confirmar)');
  const e = zoneView({ ...base, status: 'unknown', confirmed: false });
  assert.deepEqual([e.kind, e.label], ['unknown', 'Sin confirmar']);
  for (const v of [a, b, c, d, e]) assert.ok(v.icon && v.short);
});

test('zoneCountsText pluralises in Spanish', () => {
  assert.equal(zoneCountsText({ out_count: 5, on_count: 1 }), '5 dicen sin luz, 1 dice con luz');
  assert.equal(zoneCountsText({ out_count: 1, on_count: 0 }), '1 dice sin luz, nadie dice con luz');
  assert.equal(zoneCountsText({ out_count: 0, on_count: 2 }), 'nadie dice sin luz, 2 dicen con luz');
});

test('legendItems lists red, green and unconfirmed with text', () => {
  const l = legendItems();
  assert.deepEqual(l.map((x) => x.kind), ['out', 'on', 'unknown']);
  assert.ok(l.every((x) => x.label && x.description));
  assert.match(l[2].description, /3/);
});

test('mergeZoneEvent: upsert, stale removal, delete, idempotent', () => {
  const z = { cell_x: 1, cell_y: 2, out_count: 1, on_count: 0, fresh_votes: 1, status: 'out', confirmed: false, last_vote_at: iso(MIN), last_out_at: iso(MIN), last_on_at: null };
  let list = [];
  list = mergeZoneEvent(list, { eventType: 'INSERT', new: z }, NOW);
  list = mergeZoneEvent(list, { eventType: 'INSERT', new: z }, NOW);
  assert.equal(list.length, 1);
  list = mergeZoneEvent(list, { eventType: 'UPDATE', new: { ...z, out_count: 3 } }, NOW);
  assert.equal(list.length, 1); assert.equal(list[0].out_count, 3);
  list = mergeZoneEvent(list, { eventType: 'UPDATE', new: { ...z, last_vote_at: iso(7 * 3600000), last_out_at: iso(7 * 3600000) } }, NOW);
  assert.equal(list.length, 0, 'stale zones are dropped locally');
  list = mergeZoneEvent(list, { eventType: 'INSERT', new: z }, NOW);
  list = mergeZoneEvent(list, { eventType: 'DELETE', old: { cell_x: 1, cell_y: 2 } }, NOW);
  list = mergeZoneEvent(list, { eventType: 'DELETE', old: { cell_x: 1, cell_y: 2 } }, NOW);
  assert.equal(list.length, 0);
  assert.equal(mergeZoneEvent(list, { eventType: 'INSERT', new: {} }, NOW), list);
  assert.equal(mergeZoneEvent(list, null, NOW), list);
});

test('filterZones by radius/freshness and sortZonesRecent', () => {
  const center = { lat: -25.2867, lon: -57.647 };
  const mk = (x, y, minAgo) => ({ cell_x: x, cell_y: y, status: 'out', last_vote_at: iso(minAgo * MIN), last_out_at: iso(minAgo * MIN), last_on_at: null });
  const near = mk(-5765, -2529, 30);
  const near2 = mk(-5764, -2529, 5);
  const far = mk(-5461, -2551, 5); // Ciudad del Este area
  const stale = mk(-5765, -2528, 400);
  const out = filterZones([near, far, stale, near2], { now: NOW, center, radiusKm: 50 });
  assert.deepEqual(out.map((z) => z.cell_x).sort((a, b) => a - b), [-5765, -5764]);
  assert.equal(filterZones([near, far], { now: NOW, center, radiusKm: null }).length, 2);
  assert.deepEqual(sortZonesRecent([near, near2]).map((z) => z.cell_x), [-5764, -5765]);
});

test('applyPowerVote replaces the voter vote for a cell and refreshes the timestamp', () => {
  const cell = { x: -5765, y: -2529 };
  let votes = [vote('me', 'out', 120, cell), vote('other', 'on', 10, cell), vote('me', 'on', 30, { x: 1, y: 1 })];
  votes = applyPowerVote(votes, 'me', cell, 'on', NOW);
  assert.equal(votes.length, 3);
  const mine = votes.find((v) => v.voter_id === 'me' && v.cell_x === cell.x);
  assert.equal(mine.state, 'on'); assert.equal(mine.updated_at, new Date(NOW).toISOString());
  assert.equal(votes.find((v) => v.voter_id === 'me' && v.cell_x === 1).state, 'on', 'other cells untouched');
  assert.throws(() => applyPowerVote(votes, 'me', cell, 'maybe', NOW));
  // majority flips red -> green when voters change their state
  let v2 = [vote('a', 'out', 50, cell), vote('b', 'out', 40, cell), vote('c', 'out', 30, cell)];
  assert.equal(evaluateZone(v2, NOW).status, 'out');
  v2 = applyPowerVote(v2, 'a', cell, 'on', NOW);
  v2 = applyPowerVote(v2, 'b', cell, 'on', NOW);
  assert.equal(evaluateZone(v2, NOW).status, 'on');
});

test('powerRateHint: max 10 vote changes per hour', () => {
  const hist = (n) => Array.from({ length: n }, (_, i) => NOW - (i + 1) * MIN);
  assert.equal(powerRateHint(hist(9), NOW).ok, true);
  const r = powerRateHint(hist(10), NOW);
  assert.equal(r.ok, false);
  assert.ok(r.retryAfterMs > 0 && r.retryAfterMs <= 60 * MIN);
  assert.equal(powerRateHint(hist(10).map((t) => t - 3600000), NOW).ok, true);
});

test('mapReportError knows the power vote codes', () => {
  assert.match(mapReportError({ message: 'rate_limit_power' }), /cambios de voto/i);
  assert.match(mapReportError({ message: 'invalid_state' }), /no es válido/i);
});
