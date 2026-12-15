import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NOTIFY_POLICY,
  HORIZON_EARLY_HOURS,
  IMMINENT_HOURS,
  STAGES,
  alertStage,
  formatHM,
  shouldNotify,
  hoursUntil,
  dedupeKey,
  isAlreadySent,
  selectAlertsToSend,
  buildPushPayload,
  TYPE_LABELS_ES,
} from '../supabase/functions/_shared/notify-logic.js';
import { ALERT_TYPES } from '../src/alerts.js';

const NOW = '2026-12-15T10:30';
const alert = (over = {}) => ({
  type: 'wind', severity: 'warning', start: '2026-12-15T14:00', end: '2026-12-15T16:00',
  messageKey: 'alert.wind', message: 'Ráfagas de viento fuertes.', ...over,
});

test('policy: warnings notify; watch only for hail; info never', () => {
  assert.equal(shouldNotify(alert({ severity: 'warning' })), true);
  assert.equal(shouldNotify(alert({ type: 'extreme_wind', severity: 'warning' })), true);
  assert.equal(shouldNotify(alert({ type: 'hail', severity: 'watch' })), true);
  assert.equal(shouldNotify(alert({ type: 'thunderstorm', severity: 'watch' })), false);
  assert.equal(shouldNotify(alert({ type: 'wind', severity: 'watch' })), false);
  assert.equal(shouldNotify(alert({ severity: 'info' })), false);
  assert.deepEqual([...NOTIFY_POLICY.WATCH_TYPES], ['hail']);
});

test('hoursUntil treats local timestamps as wall-clock', () => {
  assert.equal(hoursUntil('2026-12-15T10:30', '2026-12-15T14:00'), 3.5);
  assert.equal(hoursUntil('2026-12-15T10:30', '2026-12-16T10:30'), 24);
  assert.equal(hoursUntil('2026-12-15T10:30', '2026-12-15T08:00'), -2.5);
});

test('dedupeKey is stable and includes all five unique-constraint columns (stage too)', () => {
  assert.equal(dedupeKey('asuncion', alert(), 'early'), 'asuncion|wind|2026-12-15T14:00|warning|early');
  assert.notEqual(dedupeKey('asuncion', alert(), 'early'), dedupeKey('asuncion', alert(), 'imminent'));
});

test('isAlreadySent: exact key match', () => {
  const sent = [{ city_id: 'asuncion', alert_type: 'wind', window_start: '2026-12-15T14:00', severity: 'warning', stage: 'imminent' }];
  assert.equal(isAlreadySent('asuncion', alert(), sent, 'imminent'), true);
  assert.equal(isAlreadySent('luque', alert(), sent, 'imminent'), false);
});

test('isAlreadySent: same type shifted within tolerance and same/higher severity counts as sent', () => {
  const sent = [{ city_id: 'asuncion', alert_type: 'wind', window_start: '2026-12-15T14:00', severity: 'warning', stage: 'imminent' }];
  assert.equal(isAlreadySent('asuncion', alert({ start: '2026-12-15T16:00' }), sent, 'imminent'), true);
  assert.equal(isAlreadySent('asuncion', alert({ start: '2026-12-15T20:00' }), sent, 'imminent'), true); // +6h boundary
  assert.equal(isAlreadySent('asuncion', alert({ start: '2026-12-15T21:00' }), sent, 'imminent'), false);
});

test('isAlreadySent: escalation to higher severity is NOT suppressed', () => {
  const sent = [{ city_id: 'asuncion', alert_type: 'hail', window_start: '2026-12-15T14:00', severity: 'watch', stage: 'imminent' }];
  assert.equal(isAlreadySent('asuncion', alert({ type: 'hail', severity: 'warning' }), sent, 'imminent'), false);
  assert.equal(isAlreadySent('asuncion', alert({ type: 'hail', severity: 'watch' }), sent, 'imminent'), true);
});

test('selectAlertsToSend: filters by policy, horizon, past windows and dedupe; sorts warning first', () => {
  const alerts = [
    alert({ type: 'thunderstorm', severity: 'watch' }),                       // policy: no
    alert({ type: 'heavy_rain', severity: 'warning', start: '2026-12-17T10:00', end: '2026-12-17T12:00' }), // beyond horizon
    alert({ type: 'accumulated_rain', severity: 'warning', start: '2026-12-15T02:00', end: '2026-12-15T09:00' }), // already ended
    alert({ type: 'hail', severity: 'watch', start: '2026-12-15T18:00', end: '2026-12-15T20:00' }),
    alert({ type: 'wind', severity: 'warning' }),                              // already sent below
    alert({ type: 'convective', severity: 'warning', start: '2026-12-15T12:00', end: '2026-12-15T13:00' }),
  ];
  const sent = [{ city_id: 'asuncion', alert_type: 'wind', window_start: '2026-12-15T14:00', severity: 'warning', stage: 'imminent' }];
  const out = selectAlertsToSend({ cityId: 'asuncion', alerts, sentRows: sent, nowLocal: NOW });
  assert.deepEqual(out.map((a) => a.type), ['convective', 'hail']);
});

test('selectAlertsToSend: an alert already in progress (started before now, not ended) is eligible', () => {
  const a = alert({ start: '2026-12-15T09:00', end: '2026-12-15T12:00' });
  const out = selectAlertsToSend({ cityId: 'asuncion', alerts: [a], sentRows: [], nowLocal: NOW });
  assert.equal(out.length, 1);
});

test('selectAlertsToSend: extreme_wind supersedes an overlapping wind alert', () => {
  const alerts = [
    alert({ type: 'wind', severity: 'warning', start: '2026-12-15T13:00', end: '2026-12-15T17:00' }),
    alert({ type: 'extreme_wind', severity: 'warning', start: '2026-12-15T14:00', end: '2026-12-15T15:00' }),
  ];
  const out = selectAlertsToSend({ cityId: 'asuncion', alerts, sentRows: [], nowLocal: NOW });
  assert.deepEqual(out.map((a) => a.type), ['extreme_wind']);
});

test('selectAlertsToSend: caps the number of notifications per run', () => {
  const alerts = ['hail', 'convective', 'heavy_rain', 'accumulated_rain', 'wind'].map((type, i) =>
    alert({ type, severity: 'warning', start: `2026-12-15T1${i + 1}:00`, end: `2026-12-15T1${i + 2}:00` }));
  const out = selectAlertsToSend({ cityId: 'asuncion', alerts, sentRows: [], nowLocal: NOW });
  assert.equal(out.length, NOTIFY_POLICY.MAX_PER_RUN);
});

test('buildPushPayload: {title, body, tag, url} in Spanish', () => {
  const p = buildPushPayload({ id: 'asuncion', name: 'Asunción' }, alert(), NOW);
  assert.equal(p.title, 'Se viene: Viento fuerte en Asunción desde las 14:00 aprox.');
  assert.match(p.body, /Advertencia/);
  assert.match(p.body, /hoy/);
  assert.match(p.body, /14:00/);
  assert.match(p.body, /Ráfagas de viento fuertes\./);
  assert.equal(p.tag, 'asuncion-wind-2026-12-15T14:00-warning-early');
  assert.equal(p.url, './#alertas');
  assert.deepEqual(Object.keys(p).sort(), ['body', 'tag', 'title', 'url']);
});

test('buildPushPayload: tomorrow wording and watch label', () => {
  const p = buildPushPayload({ id: 'luque', name: 'Luque' }, alert({ type: 'hail', severity: 'watch', start: '2026-12-16T03:00', end: '2026-12-16T05:00' }), NOW);
  assert.equal(p.title, 'Se viene: Granizo en Luque desde las 03:00 aprox.');
  assert.match(p.body, /Vigilancia/);
  assert.match(p.body, /mañana/);
});

test('every alert type has a Spanish label', () => {
  for (const t of Object.values(ALERT_TYPES)) assert.ok(TYPE_LABELS_ES[t], t);
});

// ---- two-stage notifications (early heads-up 3-12 h ahead, imminent within 3 h) ----
const at = (h, m = 0) => `2026-12-15T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
const row = (stage, over = {}) => ({ city_id: 'asuncion', alert_type: 'wind', window_start: at(14), severity: 'warning', stage, ...over });
const pick = (alerts, sentRows = [], nowLocal = NOW) => selectAlertsToSend({ cityId: 'asuncion', alerts, sentRows, nowLocal });

test('stage constants are named and have the agreed values', () => {
  assert.equal(HORIZON_EARLY_HOURS, 12);
  assert.equal(IMMINENT_HOURS, 3);
  assert.deepEqual({ ...STAGES }, { EARLY: 'early', IMMINENT: 'imminent' });
});

test('alertStage: boundaries at exactly 3 h and 12 h', () => {
  const now = at(10);
  assert.equal(alertStage(alert({ start: at(13), end: at(15) }), now), 'imminent'); // exactly 3 h
  assert.equal(alertStage(alert({ start: at(13, 1), end: at(15) }), now), 'early'); // 3 h 1 min
  assert.equal(alertStage(alert({ start: at(22), end: '2026-12-16T00:00' }), now), 'early'); // exactly 12 h
  assert.equal(alertStage(alert({ start: at(22, 1), end: '2026-12-16T00:00' }), now), null); // beyond horizon
  assert.equal(alertStage(alert({ start: at(9), end: at(11) }), now), 'imminent'); // already active
  assert.equal(alertStage(alert({ start: at(8), end: at(10) }), now), null); // already ended
});

test('selectAlertsToSend tags each alert with its stage', () => {
  const out = pick([alert({ start: at(12), end: at(13) }), alert({ type: 'hail', severity: 'watch', start: at(20), end: at(22) })]);
  assert.deepEqual(out.map((a) => [a.type, a.stage]).sort(), [['hail', 'early'], ['wind', 'imminent']]);
});

test('skip-early: first seen within 3 h yields only imminent, and a later early-stage pass cannot follow', () => {
  const first = pick([alert({ start: at(12), end: at(14) })]);
  assert.deepEqual(first.map((a) => a.stage), ['imminent']);
  const sent = [row('imminent', { window_start: at(12) })];
  assert.deepEqual(pick([alert({ start: at(12), end: at(14) })], sent), []);
  // forecast slips later (still same window within tolerance): early must not be sent after imminent
  assert.deepEqual(pick([alert({ start: at(14), end: at(16) })], sent), []);
});

test('early then imminent: each window gets at most one of each stage', () => {
  const w = alert({ start: at(14), end: at(16) });
  // 5 h before: early
  assert.deepEqual(pick([w], [], at(9)).map((a) => a.stage), ['early']);
  const afterEarly = [row('early')];
  assert.deepEqual(pick([w], afterEarly, at(9, 30)), []); // no duplicate early
  // 2 h before: imminent is still due even though early was sent
  assert.deepEqual(pick([w], afterEarly, at(12)).map((a) => a.stage), ['imminent']);
  const afterBoth = [row('early'), row('imminent')];
  assert.deepEqual(pick([w], afterBoth, at(12, 30)), []); // no duplicate imminent
  assert.deepEqual(pick([w], afterBoth, at(15)), []); // still active: nothing new
});

test('escalation watch->warning re-notifies once at the current stage', () => {
  const warning = alert({ type: 'hail', severity: 'warning', start: at(18), end: at(20) });
  const sentWatchEarly = [row('early', { alert_type: 'hail', severity: 'watch', window_start: at(18) })];
  const out = pick([warning], sentWatchEarly, at(10));
  assert.deepEqual(out.map((a) => [a.severity, a.stage]), [['warning', 'early']]);
  const sentBoth = [...sentWatchEarly, row('early', { alert_type: 'hail', severity: 'warning', window_start: at(18) })];
  assert.deepEqual(pick([warning], sentBoth, at(10, 30)), []); // only once
  // same escalation at the imminent stage
  const sentWatchImminent = [row('imminent', { alert_type: 'hail', severity: 'watch', window_start: at(12) })];
  const imminentWarning = alert({ type: 'hail', severity: 'warning', start: at(12), end: at(14) });
  assert.deepEqual(pick([imminentWarning], sentWatchImminent).map((a) => a.stage), ['imminent']);
});

test('isAlreadySent: an early row does not block imminent; an imminent row blocks early', () => {
  assert.equal(isAlreadySent('asuncion', alert(), [row('early')], 'imminent'), false);
  assert.equal(isAlreadySent('asuncion', alert(), [row('imminent')], 'early'), true);
  assert.equal(isAlreadySent('asuncion', alert(), [row('early')], 'early'), true);
});

test('per-run cap still applies across stages and imminent sorts before early at equal severity', () => {
  const alerts = [
    alert({ type: 'hail', start: at(20), end: at(21) }),
    alert({ type: 'convective', start: at(21), end: at(22) }),
    alert({ type: 'heavy_rain', start: at(11), end: at(12) }),
    alert({ type: 'accumulated_rain', start: at(22), end: at(23) }),
  ];
  const out = pick(alerts);
  assert.equal(out.length, NOTIFY_POLICY.MAX_PER_RUN);
  assert.equal(out[0].type, 'heavy_rain');
  assert.equal(out[0].stage, 'imminent');
});

test('formatHM uses the Asuncion wall-clock string, independent of host timezone', () => {
  assert.equal(formatHM('2026-12-15T09:05'), '09:05');
  assert.equal(formatHM('2026-12-16T00:00'), '00:00');
  const saved = process.env.TZ;
  process.env.TZ = 'Pacific/Auckland';
  try {
    assert.equal(formatHM('2026-12-15T23:30'), '23:30');
  } finally {
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

test('buildPushPayload early: "Se viene" with approximate start time', () => {
  const a = { ...alert({ type: 'hail', severity: 'watch', start: at(15), end: at(17) }), stage: 'early' };
  const p = buildPushPayload({ id: 'luque', name: 'Luque' }, a, at(8));
  assert.equal(p.title, 'Se viene: Granizo en Luque desde las 15:00 aprox.');
  assert.match(p.body, /Vigilancia/);
  assert.equal(p.tag, 'luque-hail-2026-12-15T15:00-watch-early');
});

test('buildPushPayload imminent: hours, range and gust when the alert carries one', () => {
  const a = { ...alert({ type: 'extreme_wind', start: at(12), end: at(14), peakGust: 104.4 }), stage: 'imminent' };
  const p = buildPushPayload({ id: 'asuncion', name: 'Asunción' }, a, at(10));
  assert.equal(p.title, 'Llega en ~2 h: Vientos extremos en Asunción, entre 12 y 14, ráfagas de hasta 104 km/h');
  assert.match(p.tag, /-imminent$/);
  const noGust = buildPushPayload({ id: 'asuncion', name: 'Asunción' }, { ...a, peakGust: undefined }, at(10));
  assert.equal(noGust.title, 'Llega en ~2 h: Vientos extremos en Asunción, entre 12 y 14');
});

test('buildPushPayload imminent: minimum 1 h, and "Ahora" when already active; stage derived if absent', () => {
  const soon = buildPushPayload({ id: 'a', name: 'A' }, alert({ start: at(10, 40), end: at(12) }), NOW);
  assert.match(soon.title, /^Llega en ~1 h: /);
  const active = buildPushPayload({ id: 'a', name: 'A' }, alert({ start: at(9), end: at(12) }), NOW);
  assert.match(active.title, /^Ahora: /);
});

test('buildPushPayload: window spanning midnight keeps wall-clock hours', () => {
  const a = { ...alert({ start: '2026-12-15T22:00', end: '2026-12-16T02:00' }), stage: 'imminent' };
  const p = buildPushPayload({ id: 'a', name: 'A' }, a, at(20));
  assert.match(p.title, /entre 22 y 02/);
});
