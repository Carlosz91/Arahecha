import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  THRESHOLDS,
  deriveAlerts,
  sliceHourlyWindow,
  buildTimeline,
  hailStatus,
  dailyHailRisk,
} from '../src/alerts.js';

/** Build an hourly object of `n` hours starting 2026-12-15T00:00 with overrides per index. */
function makeHourly(n, overrides = {}) {
  const time = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(2026, 11, 15, i));
    time.push(d.toISOString().slice(0, 16));
  }
  const base = {
    time,
    weather_code: Array(n).fill(0),
    cape: Array(n).fill(0),
    wind_gusts_10m: Array(n).fill(10),
    precipitation: Array(n).fill(0),
    precipitation_probability: Array(n).fill(0),
  };
  for (const [key, map] of Object.entries(overrides)) {
    for (const [i, v] of Object.entries(map)) base[key][Number(i)] = v;
  }
  return base;
}

const ofType = (alerts, type) => alerts.filter((a) => a.type === type);

test('no alerts for calm weather', () => {
  assert.deepEqual(deriveAlerts(makeHourly(48)), []);
});

test('empty or missing input returns []', () => {
  assert.deepEqual(deriveAlerts(undefined), []);
  assert.deepEqual(deriveAlerts({ time: [] }), []);
});

test('alert object shape', () => {
  const [a] = deriveAlerts(makeHourly(24, { weather_code: { 3: 96 } }));
  assert.equal(a.type, 'hail');
  assert.equal(a.severity, 'warning');
  assert.equal(a.start, '2026-12-15T03:00');
  assert.equal(a.end, '2026-12-15T04:00'); // exclusive end of the last hour
  assert.equal(a.messageKey, 'alert.hail');
  assert.equal(typeof a.message, 'string');
  assert.ok(a.message.length > 0);
});

// ---- Hail ----
test('hail: code 96 and 99 are warning', () => {
  for (const code of [96, 99]) {
    const alerts = ofType(deriveAlerts(makeHourly(24, { weather_code: { 5: code } })), 'hail');
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].severity, 'warning');
  }
});

// ---- Thunderstorm ----
test('thunderstorm: code 95 is watch by default', () => {
  const alerts = ofType(deriveAlerts(makeHourly(24, { weather_code: { 5: 95 } })), 'thunderstorm');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].severity, 'watch');
});

test('thunderstorm: escalates to warning at cape >= 1500 (boundary)', () => {
  const below = deriveAlerts(makeHourly(24, { weather_code: { 5: 95 }, cape: { 5: 1499 } }));
  assert.equal(ofType(below, 'thunderstorm')[0].severity, 'watch');
  const at = deriveAlerts(makeHourly(24, { weather_code: { 5: 95 }, cape: { 5: 1500 } }));
  assert.equal(ofType(at, 'thunderstorm')[0].severity, 'warning');
});

test('thunderstorm: escalates to warning at gusts >= 70 (boundary)', () => {
  const below = deriveAlerts(makeHourly(24, { weather_code: { 5: 95 }, wind_gusts_10m: { 5: 69.9 } }));
  assert.equal(ofType(below, 'thunderstorm')[0].severity, 'watch');
  const at = deriveAlerts(makeHourly(24, { weather_code: { 5: 95 }, wind_gusts_10m: { 5: 70 } }));
  assert.equal(ofType(at, 'thunderstorm')[0].severity, 'warning');
});

test('thunderstorm: escalation in any hour of the window raises the whole window', () => {
  const h = makeHourly(24, { weather_code: { 5: 95, 6: 95, 7: 95 }, cape: { 6: 2000 } });
  const alerts = ofType(deriveAlerts(h), 'thunderstorm');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].severity, 'warning');
  assert.equal(alerts[0].start, '2026-12-15T05:00');
  assert.equal(alerts[0].end, '2026-12-15T08:00');
});

test('high cape without thunderstorm code does not create a thunderstorm alert', () => {
  const alerts = deriveAlerts(makeHourly(24, { cape: { 5: 3000 } }));
  assert.equal(ofType(alerts, 'thunderstorm').length, 0);
});

// ---- Convective potential ----
test('convective: cape >= 2500 and probability >= 50 is watch (boundaries)', () => {
  const ok = deriveAlerts(makeHourly(24, { cape: { 5: 2500 }, precipitation_probability: { 5: 50 } }));
  const conv = ofType(ok, 'convective');
  assert.equal(conv.length, 1);
  assert.equal(conv[0].severity, 'watch');

  const lowCape = deriveAlerts(makeHourly(24, { cape: { 5: 2499 }, precipitation_probability: { 5: 90 } }));
  assert.equal(ofType(lowCape, 'convective').length, 0);
  const lowProb = deriveAlerts(makeHourly(24, { cape: { 5: 4000 }, precipitation_probability: { 5: 49 } }));
  assert.equal(ofType(lowProb, 'convective').length, 0);
});

// ---- Wind ----
test('wind: >= 60 watch, >= 80 warning (boundaries)', () => {
  const sev = (g) => ofType(deriveAlerts(makeHourly(24, { wind_gusts_10m: { 5: g } })), 'wind')[0]?.severity;
  assert.equal(sev(59.9), undefined);
  assert.equal(sev(60), 'watch');
  assert.equal(sev(79.9), 'watch');
  assert.equal(sev(80), 'warning');
});

// ---- Heavy rain ----
test('heavy rain: >= 5 mm/h watch, >= 10 mm/h warning (boundaries)', () => {
  const sev = (p) => ofType(deriveAlerts(makeHourly(24, { precipitation: { 5: p } })), 'heavy_rain')[0]?.severity;
  assert.equal(sev(4.9), undefined);
  assert.equal(sev(5), 'watch');
  assert.equal(sev(9.9), 'watch');
  assert.equal(sev(10), 'warning');
});

test('accumulated rain: sum >= 50 mm in 24 h is warning (boundary)', () => {
  // 24 hours of 2.0 mm = 48 mm -> no alert; 2.0833.. not needed, use 50 exactly
  const none = makeHourly(24, {});
  none.precipitation = Array(24).fill(2); // 48 mm, below 5 mm/h too
  assert.equal(ofType(deriveAlerts(none), 'accumulated_rain').length, 0);

  const edge = makeHourly(24, {});
  edge.precipitation = Array(24).fill(0);
  for (let i = 0; i < 10; i++) edge.precipitation[i] = 4; // 40
  for (let i = 10; i < 20; i++) edge.precipitation[i] = 1; // +10 = 50 exactly
  const alerts = ofType(deriveAlerts(edge), 'accumulated_rain');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].severity, 'warning');

  const justBelow = makeHourly(24, {});
  justBelow.precipitation = edge.precipitation.slice();
  justBelow.precipitation[19] = 0.9; // 49.9
  assert.equal(ofType(deriveAlerts(justBelow), 'accumulated_rain').length, 0);
});

test('accumulated rain: float-safe sum (0.1 steps)', () => {
  const h = makeHourly(24, {});
  h.precipitation = Array(24).fill(0);
  // 500 x 0.1 cannot be represented in 24 slots; use 24 x (50/24) rounded checks instead
  for (let i = 0; i < 24; i++) h.precipitation[i] = 2.1; // 50.4
  assert.equal(ofType(deriveAlerts(h), 'accumulated_rain').length, 1);
});

test('accumulated rain: needs the 24h window to exist (short series does not alert)', () => {
  const h = makeHourly(12, {});
  h.precipitation = Array(12).fill(4.5); // 54 mm but only 12 h of data, hourly < 5
  assert.equal(ofType(deriveAlerts(h), 'accumulated_rain').length, 0);
});

// ---- Merging ----
test('merges consecutive hours of the same type, keeps highest severity', () => {
  const h = makeHourly(24, { wind_gusts_10m: { 4: 65, 5: 85, 6: 62 } });
  const wind = ofType(deriveAlerts(h), 'wind');
  assert.equal(wind.length, 1);
  assert.equal(wind[0].severity, 'warning');
  assert.equal(wind[0].start, '2026-12-15T04:00');
  assert.equal(wind[0].end, '2026-12-15T07:00');
});

test('does not merge non-consecutive hours', () => {
  const h = makeHourly(24, { wind_gusts_10m: { 4: 65, 6: 65 } });
  assert.equal(ofType(deriveAlerts(h), 'wind').length, 2);
});

test('different types in the same hours stay separate', () => {
  const h = makeHourly(24, { wind_gusts_10m: { 4: 65 }, weather_code: { 4: 96 } });
  const alerts = deriveAlerts(h);
  assert.deepEqual(alerts.map((a) => a.type).sort(), ['hail', 'wind']);
});

test('results are sorted by start time, then severity desc', () => {
  const h = makeHourly(24, { wind_gusts_10m: { 8: 65 }, weather_code: { 2: 96 } });
  const alerts = deriveAlerts(h);
  assert.equal(alerts[0].type, 'hail');
  assert.equal(alerts[1].type, 'wind');
});

test('null values are ignored', () => {
  const h = makeHourly(24, {});
  h.cape[3] = null;
  h.wind_gusts_10m[3] = null;
  h.precipitation[3] = null;
  h.weather_code[3] = null;
  h.precipitation_probability[3] = null;
  assert.deepEqual(deriveAlerts(h), []);
});

test('thresholds are exposed as named constants', () => {
  assert.equal(THRESHOLDS.WIND_WATCH_KMH, 60);
  assert.equal(THRESHOLDS.WIND_WARNING_KMH, 80);
  assert.equal(THRESHOLDS.RAIN_WATCH_MM_H, 5);
  assert.equal(THRESHOLDS.RAIN_WARNING_MM_H, 10);
  assert.equal(THRESHOLDS.RAIN_24H_WARNING_MM, 50);
  assert.equal(THRESHOLDS.CAPE_ESCALATION, 1500);
  assert.equal(THRESHOLDS.GUST_ESCALATION_KMH, 70);
  assert.equal(THRESHOLDS.CAPE_CONVECTIVE, 2500);
  assert.equal(THRESHOLDS.PROB_CONVECTIVE, 50);
});

// ---- Window slicing ----
test('sliceHourlyWindow starts at the current hour and spans N hours', () => {
  const h = makeHourly(72);
  const s = sliceHourlyWindow(h, '2026-12-15T13:30', 48);
  assert.equal(s.time.length, 48);
  assert.equal(s.time[0], '2026-12-15T13:00');
  assert.equal(s.cape.length, 48);
});

test('sliceHourlyWindow returns what is available at the end of the series', () => {
  const h = makeHourly(24);
  const s = sliceHourlyWindow(h, '2026-12-15T20:10', 48);
  assert.equal(s.time.length, 4);
});

test('sliceHourlyWindow with no now starts at index 0', () => {
  const s = sliceHourlyWindow(makeHourly(24), undefined, 10);
  assert.equal(s.time.length, 10);
  assert.equal(s.time[0], '2026-12-15T00:00');
});

// ---- Timeline ----
test('buildTimeline merges overlapping alerts into one event with max severity', () => {
  const h = makeHourly(24, {
    wind_gusts_10m: { 4: 65, 5: 65 },
    weather_code: { 5: 95, 6: 95 },
  });
  const events = buildTimeline(deriveAlerts(h));
  assert.equal(events.length, 1);
  assert.equal(events[0].start, '2026-12-15T04:00');
  assert.equal(events[0].end, '2026-12-15T07:00');
  assert.equal(events[0].severity, 'watch');
  assert.deepEqual(events[0].types.sort(), ['thunderstorm', 'wind']);
});

test('buildTimeline keeps separate events apart and ignores info-only noise', () => {
  const h = makeHourly(24, { wind_gusts_10m: { 2: 65, 12: 90 } });
  const events = buildTimeline(deriveAlerts(h));
  assert.equal(events.length, 2);
  assert.equal(events[1].severity, 'warning');
});

// ---- Hail inference (uncalibrated thresholds) ----
const hailOf = (h) => ofType(deriveAlerts(h), 'hail');
const storm = (code, cape, extra = {}) =>
  makeHourly(24, { weather_code: { 5: code }, cape: { 5: cape }, ...extra });

test('hail inference: thresholds are named constants', () => {
  assert.equal(THRESHOLDS.HAIL_CAPE_WATCH, 2000);
  assert.equal(THRESHOLDS.HAIL_CAPE_WARNING, 3000);
  assert.equal(THRESHOLDS.HAIL_GUST_WARNING_KMH, 70);
  assert.equal(THRESHOLDS.HAIL_CAPE_NO_CODE, 2500);
  assert.equal(THRESHOLDS.HAIL_PROB_NO_CODE, 60);
});

test('hail inference: thunderstorm code boundaries on cape (1999/2000/2999/3000)', () => {
  assert.equal(hailOf(storm(95, 1999)).length, 0);
  assert.equal(hailOf(storm(95, 2000))[0].severity, 'watch');
  assert.equal(hailOf(storm(95, 2999))[0].severity, 'watch');
  assert.equal(hailOf(storm(95, 3000))[0].severity, 'warning');
});

test('hail inference: cape >= 2000 with gusts >= 70 is warning; 69 stays watch', () => {
  const w = hailOf(storm(95, 2000, { wind_gusts_10m: { 5: 70 } }));
  assert.equal(w[0].severity, 'warning');
  const s = hailOf(storm(95, 2000, { wind_gusts_10m: { 5: 69 } }));
  assert.equal(s[0].severity, 'watch');
});

test('hail inference: gusts alone with low cape do not fire', () => {
  assert.equal(hailOf(storm(95, 1999, { wind_gusts_10m: { 5: 90 } })).length, 0);
});

test('hail inference: code 96/99 stay warning regardless of cape', () => {
  assert.equal(hailOf(storm(96, 0))[0].severity, 'warning');
  assert.equal(hailOf(storm(99, 0))[0].severity, 'warning');
});

test('hail inference: non-thunderstorm code with high cape and rain is watch', () => {
  const h = storm(3, 2500, { precipitation_probability: { 5: 60 }, precipitation: { 5: 0.1 } });
  const a = hailOf(h);
  assert.equal(a.length, 1);
  assert.equal(a[0].severity, 'watch');
});

test('hail inference: no-code rule boundaries (cape 2499, prob 59, precip 0)', () => {
  const ok = { precipitation_probability: { 5: 60 }, precipitation: { 5: 0.1 } };
  assert.equal(hailOf(storm(3, 2499, ok)).length, 0);
  assert.equal(hailOf(storm(3, 2500, { ...ok, precipitation_probability: { 5: 59 } })).length, 0);
  assert.equal(hailOf(storm(3, 2500, { ...ok, precipitation: { 5: 0 } })).length, 0);
});

test('hail inference: very high cape without precipitation and without storm code does not fire', () => {
  assert.equal(hailOf(storm(3, 4500, { precipitation_probability: { 5: 90 } })).length, 0);
  assert.equal(hailOf(storm(3, 4500)).length, 0);
});

test('hail inference: non-thunderstorm code never reaches warning via cape alone', () => {
  const h = storm(61, 4000, { precipitation_probability: { 5: 90 }, precipitation: { 5: 2 } });
  assert.equal(hailOf(h)[0].severity, 'watch');
});

test('hail inference: consecutive hours merge and highest severity wins', () => {
  const h = makeHourly(24, {
    weather_code: { 5: 95, 6: 95, 7: 95 },
    cape: { 5: 2000, 6: 3200, 7: 2100 },
  });
  const a = hailOf(h);
  assert.equal(a.length, 1);
  assert.equal(a[0].severity, 'warning');
  assert.equal(a[0].start, '2026-12-15T05:00');
  assert.equal(a[0].end, '2026-12-15T08:00');
});

test('hail inference: gap splits windows', () => {
  const h = makeHourly(24, { weather_code: { 5: 95, 7: 95 }, cape: { 5: 2000, 7: 2000 } });
  assert.equal(hailOf(h).length, 2);
});

test('hail inference: message says possible hail, inferred and unconfirmed', () => {
  const [a] = hailOf(storm(95, 2000));
  assert.match(a.message, /Posible granizo/);
  assert.match(a.message, /inferido/);
  assert.match(a.message, /no confirmado/);
});

// ---- hailStatus helper ----
test('hailStatus: no hail alerts -> no risk', () => {
  const s = hailStatus(deriveAlerts(makeHourly(48)));
  assert.equal(s.hasRisk, false);
  assert.equal(s.alert, null);
});

test('hailStatus: ignores non-hail alerts', () => {
  const s = hailStatus(deriveAlerts(makeHourly(24, { wind_gusts_10m: { 4: 90 } })));
  assert.equal(s.hasRisk, false);
});

test('hailStatus: picks highest severity, then earliest', () => {
  const h = makeHourly(48, {
    weather_code: { 2: 95, 10: 95, 20: 95 },
    cape: { 2: 2000, 10: 3000, 20: 3500 },
  });
  const s = hailStatus(deriveAlerts(h));
  assert.equal(s.hasRisk, true);
  assert.equal(s.severity, 'warning');
  assert.equal(s.alert.start, '2026-12-15T10:00');
});

test('hailStatus: tolerates undefined', () => {
  assert.equal(hailStatus(undefined).hasRisk, false);
});

// ---- extreme wind tier ----
test('extreme wind: threshold constants', () => {
  assert.equal(THRESHOLDS.WIND_EXTREME_KMH, 100);
  assert.equal(THRESHOLDS.WIND_HURRICANE_KMH, 118);
});

test('extreme wind: boundaries 99/100/117/118', () => {
  const ext = (g) => ofType(deriveAlerts(makeHourly(24, { wind_gusts_10m: { 5: g } })), 'extreme_wind');
  assert.equal(ext(99).length, 0);
  assert.equal(ext(100).length, 1);
  assert.equal(ext(100)[0].severity, 'warning');
  assert.equal(ext(117)[0].severity, 'warning');
  assert.equal(ext(118)[0].severity, 'warning');
});

test('extreme wind: message includes peak gust; hurricane-force wording only from 118', () => {
  const msg = (g) => ofType(deriveAlerts(makeHourly(24, { wind_gusts_10m: { 5: g } })), 'extreme_wind')[0].message;
  assert.match(msg(100), /^Vientos extremos \(ráfagas de 100 km\/h\), peligro de caída de árboles y estructuras\. Manténgase a resguardo\./);
  assert.doesNotMatch(msg(117), /huracán/i);
  assert.match(msg(118), /huracán/i);
  assert.match(msg(118), /118 km\/h/);
});

test('extreme wind: window uses the peak gust and merges adjacent hours', () => {
  const h = makeHourly(24, { wind_gusts_10m: { 4: 101, 5: 120, 6: 105 } });
  const ext = ofType(deriveAlerts(h), 'extreme_wind');
  assert.equal(ext.length, 1);
  assert.equal(ext[0].start, '2026-12-15T04:00');
  assert.equal(ext[0].end, '2026-12-15T07:00');
  assert.match(ext[0].message, /120 km\/h/);
  assert.match(ext[0].message, /huracán/i);
  assert.equal(ext[0].messageKey, 'alert.extreme_wind');
});

test('extreme wind: existing wind rules are unchanged and still emitted alongside', () => {
  const sev = (g) => ofType(deriveAlerts(makeHourly(24, { wind_gusts_10m: { 5: g } })), 'wind')[0]?.severity;
  assert.equal(sev(59.9), undefined);
  assert.equal(sev(60), 'watch');
  assert.equal(sev(80), 'warning');
  assert.equal(sev(105), 'warning');
  // a single continuous wind window even when the middle hour is extreme
  const h = makeHourly(24, { wind_gusts_10m: { 4: 85, 5: 105, 6: 85 } });
  assert.equal(ofType(deriveAlerts(h), 'wind').length, 1);
});

// ---- extreme_wind exposes its peak gust (used by the imminent push) ----
test('extreme_wind alert carries peakGust; other alert types do not', () => {
  const h = makeHourly(24, { wind_gusts_10m: { 5: 105, 6: 121, 7: 90 } });
  const alerts = deriveAlerts(h);
  assert.equal(alerts.find((a) => a.type === 'extreme_wind').peakGust, 121);
  assert.equal('peakGust' in alerts.find((a) => a.type === 'wind'), false);
});

// ---- dailyHailRisk: per-day risk from the same hail rules as the alerts ----
const T = THRESHOLDS;
const stormHour = (cape, gust = 10) => ({ weather_code: 95, cape, wind_gusts_10m: gust });
function hourlyWith(n, perHour) {
  const h = makeHourly(n);
  for (const [i, o] of Object.entries(perHour)) for (const [k, v] of Object.entries(o)) h[k][Number(i)] = v;
  return h;
}

test('dailyHailRisk: groups by local date and returns one entry per day in order', () => {
  const r = dailyHailRisk(makeHourly(72));
  assert.deepEqual(r.map((d) => d.date), ['2026-12-15', '2026-12-16', '2026-12-17']);
  assert.ok(r.every((d) => d.level === 'low'));
});

test('dailyHailRisk: watch criteria -> medium, warning criteria -> high, per day', () => {
  const h = hourlyWith(72, {
    14: stormHour(T.HAIL_CAPE_WATCH), // day 1: watch
    38: stormHour(T.HAIL_CAPE_WARNING), // day 2: warning by CAPE
  });
  const r = dailyHailRisk(h);
  assert.deepEqual(r.map((d) => d.level), ['medium', 'high', 'low']);
});

test('dailyHailRisk: boundaries just below/at thresholds', () => {
  const below = dailyHailRisk(hourlyWith(24, { 14: stormHour(T.HAIL_CAPE_WATCH - 1) }));
  assert.equal(below[0].level, 'low');
  const watch = dailyHailRisk(hourlyWith(24, { 14: stormHour(T.HAIL_CAPE_WARNING - 1) }));
  assert.equal(watch[0].level, 'medium');
  const gust = dailyHailRisk(hourlyWith(24, { 14: stormHour(T.HAIL_CAPE_WATCH, T.HAIL_GUST_WARNING_KMH) }));
  assert.equal(gust[0].level, 'high');
  const gustBelow = dailyHailRisk(hourlyWith(24, { 14: stormHour(T.HAIL_CAPE_WATCH, T.HAIL_GUST_WARNING_KMH - 1) }));
  assert.equal(gustBelow[0].level, 'medium');
});

test('dailyHailRisk: no-code path (CAPE + probability + rain) is medium; explicit hail code is high', () => {
  const noCode = dailyHailRisk(hourlyWith(24, { 15: { cape: T.HAIL_CAPE_NO_CODE, precipitation_probability: T.HAIL_PROB_NO_CODE, precipitation: 0.2 } }));
  assert.equal(noCode[0].level, 'medium');
  const code = dailyHailRisk(hourlyWith(24, { 15: { weather_code: 96 } }));
  assert.equal(code[0].level, 'high');
});

test('dailyHailRisk: highest level of any hour wins; peakCape is the day maximum', () => {
  const h = hourlyWith(24, { 10: stormHour(2100), 16: stormHour(3200), 20: { cape: 3900 } });
  const [d] = dailyHailRisk(h);
  assert.equal(d.level, 'high');
  assert.equal(d.peakCape, 3900);
});

test('dailyHailRisk: matches deriveAlerts hail severity (single source of truth)', () => {
  const h = hourlyWith(48, { 14: stormHour(2500), 40: stormHour(3500) });
  const alerts = deriveAlerts(h).filter((a) => a.type === 'hail');
  const levels = dailyHailRisk(h).map((d) => d.level);
  assert.deepEqual(alerts.map((a) => a.severity), ['watch', 'warning']);
  assert.deepEqual(levels, ['medium', 'high']);
});

test('dailyHailRisk: empty/missing data and null CAPE do not crash', () => {
  assert.deepEqual(dailyHailRisk(undefined), []);
  assert.deepEqual(dailyHailRisk({}), []);
  assert.deepEqual(dailyHailRisk({ time: [] }), []);
  const h = makeHourly(24);
  h.cape = Array(24).fill(null);
  h.weather_code[3] = null;
  const [d] = dailyHailRisk(h);
  assert.equal(d.level, 'low');
  assert.equal(d.peakCape, null);
  const noCapeArray = { time: h.time }; // arrays absent entirely
  assert.deepEqual(dailyHailRisk(noCapeArray).map((x) => [x.level, x.peakCape]), [['low', null]]);
});
