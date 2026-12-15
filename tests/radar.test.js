import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rainViewerFrames,
  rainViewerTileUrl,
  gibsFrameTimes,
  gibsTimeParam,
  gibsTileUrl,
  GIBS_LAYERS,
  relativeTimeLabel,
  clockLabelAsuncion,
  frameLabel,
  clampIndex,
  nextIndex,
  RAINVIEWER_MAX_ZOOM,
} from '../src/radar.js';

const RV = {
  version: '2.0',
  generated: 1797353725,
  host: 'https://tilecache.rainviewer.com',
  radar: {
    past: [
      { time: 1797352200, path: '/v2/radar/d6e571a7de1c' },
      { time: 1797351600, path: '/v2/radar/530461c2543a' },
      { time: 1797352800, path: '/v2/radar/e1f23b66d2f5' },
    ],
    nowcast: [{ time: 1797354000, path: '/v2/radar/nowcast_x' }],
  },
  satellite: { infrared: [] },
};

test('rainViewerFrames: past frames only, sorted ascending, time in ms', () => {
  const { host, frames } = rainViewerFrames(RV);
  assert.equal(host, 'https://tilecache.rainviewer.com');
  assert.deepEqual(frames.map((f) => f.time), [1797351600000, 1797352200000, 1797352800000]);
  assert.equal(frames[0].path, '/v2/radar/530461c2543a');
});

test('rainViewerFrames: honours maxFrames (keeps the newest)', () => {
  const { frames } = rainViewerFrames(RV, { maxFrames: 2 });
  assert.deepEqual(frames.map((f) => f.time), [1797352200000, 1797352800000]);
});

test('rainViewerFrames: malformed input yields no frames', () => {
  for (const bad of [null, undefined, {}, { host: 'x' }, { host: 'https://h', radar: {} }, { host: 'https://h', radar: { past: 'no' } }, 42]) {
    assert.deepEqual(rainViewerFrames(bad).frames, []);
  }
});

test('rainViewerFrames: drops invalid entries and non-https hosts', () => {
  const j = { host: 'https://h.example', radar: { past: [{ time: 'x', path: '/a' }, { time: 10, path: 'nopath' }, { time: 20, path: '/ok' }] } };
  assert.deepEqual(rainViewerFrames(j).frames, [{ time: 20000, path: '/ok' }]);
  assert.deepEqual(rainViewerFrames({ ...j, host: 'http://h.example' }).frames, []);
  assert.deepEqual(rainViewerFrames({ ...j, host: 'javascript:alert(1)' }).frames, []);
});

test('rainViewerTileUrl: documented format (size/z/x/y/color/options)', () => {
  assert.equal(
    rainViewerTileUrl('https://tilecache.rainviewer.com', '/v2/radar/abc'),
    'https://tilecache.rainviewer.com/v2/radar/abc/256/{z}/{x}/{y}/2/1_1.png',
  );
});

test('RAINVIEWER_MAX_ZOOM is the empirically verified free-tier limit', () => {
  assert.equal(RAINVIEWER_MAX_ZOOM, 7);
});

test('gibsFrameTimes: rounds down to the step, ascending, count frames, latency applied', () => {
  const now = Date.UTC(2026, 11, 15, 17, 1, 30); // 17:01:30Z
  const times = gibsFrameTimes(now, { stepMin: 10, count: 4, latencyMin: 30 });
  assert.deepEqual(times.map(gibsTimeParam), [
    '2026-12-15T16:00:00Z',
    '2026-12-15T16:10:00Z',
    '2026-12-15T16:20:00Z',
    '2026-12-15T16:30:00Z',
  ]);
});

test('gibsFrameTimes: exact boundary is kept; default covers ~2 h', () => {
  const now = Date.UTC(2026, 11, 15, 17, 0, 0);
  const times = gibsFrameTimes(now, { latencyMin: 0 });
  assert.equal(gibsTimeParam(times.at(-1)), '2026-12-15T17:00:00Z');
  assert.equal(times.length, 12);
  assert.equal(times.at(-1) - times[0], 11 * 10 * 60000);
});

test('gibsFrameTimes: shiftSteps moves the window back (used when the newest frame is missing)', () => {
  const now = Date.UTC(2026, 11, 15, 17, 0, 0);
  const a = gibsFrameTimes(now, { latencyMin: 0, count: 2 });
  const b = gibsFrameTimes(now, { latencyMin: 0, count: 2, shiftSteps: 1 });
  assert.equal(a.at(-1) - b.at(-1), 600000);
});

test('gibsFrameTimes: invalid args fall back to safe defaults', () => {
  assert.deepEqual(gibsFrameTimes(NaN), []);
  assert.equal(gibsFrameTimes(Date.now(), { count: 0 }).length, 0);
  assert.equal(gibsFrameTimes(Date.now(), { stepMin: 0 }).length, 12);
});

test('gibsTileUrl: epsg3857 WMTS REST template with row before col', () => {
  const t = Date.UTC(2026, 11, 15, 16, 30);
  assert.equal(
    gibsTileUrl('ir', t),
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_Band13_Clean_Infrared/default/2026-12-15T16:30:00Z/GoogleMapsCompatible_Level6/{z}/{y}/{x}.png',
  );
  assert.equal(
    gibsTileUrl('geocolor', t),
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_GeoColor/default/2026-12-15T16:30:00Z/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png',
  );
  assert.throws(() => gibsTileUrl('nope', t));
});

test('GIBS_LAYERS: native zoom limits match the capabilities matrix set', () => {
  assert.equal(GIBS_LAYERS.ir.maxNativeZoom, 6);
  assert.equal(GIBS_LAYERS.geocolor.maxNativeZoom, 7);
  assert.equal(GIBS_LAYERS.ir.stepMin, 10);
});

test('relativeTimeLabel', () => {
  const now = 1_000_000_000_000;
  const min = 60000;
  assert.equal(relativeTimeLabel(now, now), 'ahora');
  assert.equal(relativeTimeLabel(now - 30000, now), 'ahora');
  assert.equal(relativeTimeLabel(now - 20 * min, now), 'hace 20 min');
  assert.equal(relativeTimeLabel(now - 60 * min, now), 'hace 1 h');
  assert.equal(relativeTimeLabel(now - 80 * min, now), 'hace 1 h 20 min');
  assert.equal(relativeTimeLabel(now - 120 * min, now), 'hace 2 h');
  assert.equal(relativeTimeLabel(now + 10 * min, now), 'en 10 min');
  assert.equal(relativeTimeLabel(NaN, now), '');
});

test('clockLabelAsuncion: HH:MM in America/Asuncion (UTC-3 in December)', () => {
  assert.equal(clockLabelAsuncion(Date.UTC(2026, 11, 15, 16, 30)), '13:30');
  assert.equal(clockLabelAsuncion(Date.UTC(2026, 11, 15, 3, 5)), '00:05');
});

test('frameLabel combines relative and local clock', () => {
  const t = Date.UTC(2026, 11, 15, 16, 30);
  assert.equal(frameLabel(t, t + 20 * 60000), 'hace 20 min · 13:30');
});

test('clampIndex / nextIndex', () => {
  assert.equal(clampIndex(-3, 5), 0);
  assert.equal(clampIndex(9, 5), 4);
  assert.equal(clampIndex(2.7, 5), 2);
  assert.equal(clampIndex(NaN, 5), 0);
  assert.equal(clampIndex(3, 0), 0);
  assert.equal(nextIndex(4, 5), 0);
  assert.equal(nextIndex(1, 5), 2);
  assert.equal(nextIndex(0, 0), 0);
});

test('tileForLatLng: slippy-map tile for Asuncion', async () => {
  const { tileForLatLng } = await import('../src/radar.js');
  assert.deepEqual(tileForLatLng(-25.26, -57.58, 3), { x: 2, y: 4 });
  assert.deepEqual(tileForLatLng(-25.26, -57.58, 5), { x: 10, y: 18 });
  assert.deepEqual(tileForLatLng(-25.26, -57.58, 7), { x: 43, y: 73 });
});
