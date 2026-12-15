import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CITIES, DEFAULT_CITY_ID, getCityById, groupCitiesByDepartment } from '../src/cities.js';
import { PARAGUAY_BOUNDS } from '../supabase/functions/_shared/validate.js';

const DEPARTMENTS = [
  'Alto Paraguay', 'Alto Paraná', 'Amambay', 'Boquerón', 'Caaguazú', 'Caazapá', 'Canindeyú', 'Capital',
  'Central', 'Concepción', 'Cordillera', 'Guairá', 'Itapúa', 'Misiones', 'Paraguarí', 'Presidente Hayes',
  'San Pedro', 'Ñeembucú',
];
const CAPITALS = [
  'Concepción', 'San Pedro de Ycuamandyyú', 'Caacupé', 'Villarrica', 'Coronel Oviedo', 'Caazapá', 'Encarnación',
  'San Juan Bautista', 'Paraguarí', 'Ciudad del Este', 'Areguá', 'Pilar', 'Pedro Juan Caballero',
  'Salto del Guairá', 'Villa Hayes', 'Filadelfia', 'Fuerte Olimpo', 'Asunción',
];

test('city ids are unique lowercase slugs', () => {
  const ids = CITIES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z0-9]+(-[a-z0-9]+)*$/, id);
});

test('city names are unique', () => {
  const names = CITIES.map((c) => c.name);
  assert.equal(new Set(names).size, names.length);
});

test('every city has a known department, a name and numeric coordinates', () => {
  for (const c of CITIES) {
    assert.ok(DEPARTMENTS.includes(c.department), `${c.id}: department ${c.department}`);
    assert.ok(c.name && typeof c.name === 'string', c.id);
    assert.ok(Number.isFinite(c.lat) && Number.isFinite(c.lon), c.id);
  }
});

test('all coordinates fall inside the Paraguay bounding box', () => {
  const b = PARAGUAY_BOUNDS;
  for (const c of CITIES) {
    assert.ok(c.lat >= b.minLat && c.lat <= b.maxLat, `${c.id} lat ${c.lat}`);
    assert.ok(c.lon >= b.minLon && c.lon <= b.maxLon, `${c.id} lon ${c.lon}`);
  }
});

test('all departmental capitals and Asunción are present', () => {
  const names = CITIES.map((c) => c.name);
  for (const n of CAPITALS) assert.ok(names.includes(n), n);
  assert.ok(CITIES.length >= 40);
});

test('default city exists and is Asunción', () => {
  assert.equal(DEFAULT_CITY_ID, 'asuncion');
  assert.equal(getCityById(DEFAULT_CITY_ID).name, 'Asunción');
});

test('groupCitiesByDepartment: departments and cities sorted alphabetically (Spanish collation)', () => {
  const groups = groupCitiesByDepartment(CITIES);
  const deps = groups.map((g) => g.department);
  assert.deepEqual(deps, [...deps].sort((a, b) => a.localeCompare(b, 'es')));
  for (const g of groups) {
    const names = g.cities.map((c) => c.name);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'es')));
  }
  assert.equal(groups.reduce((n, g) => n + g.cities.length, 0), CITIES.length);
  assert.ok(groups.find((g) => g.department === 'Central').cities.some((c) => c.id === 'luque'));
});

test('groupCitiesByDepartment: empty input and does not mutate input', () => {
  assert.deepEqual(groupCitiesByDepartment([]), []);
  const input = [{ id: 'b', name: 'B', department: 'X' }, { id: 'a', name: 'A', department: 'X' }];
  groupCitiesByDepartment(input);
  assert.equal(input[0].id, 'b');
});
