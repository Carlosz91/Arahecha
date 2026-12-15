import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemoStore, createSupabaseStore, createReportsStore } from '../src/reports-store.js';

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
};
const T0 = Date.parse('2026-12-15T15:00:00Z');
const good = { type: 'flood', lat: -25.28646, lon: -57.64749, note: 'Calle anegada' };

test('createReportsStore picks demo when unconfigured and supabase when configured', () => {
  assert.equal(createReportsStore({ config: { supabaseUrl: '', supabaseAnonKey: '' }, storage: memStorage() }).mode, 'demo');
  assert.equal(createReportsStore({ config: { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'k' }, storage: memStorage() }).mode, 'supabase');
});

test('demo store starts empty (no seeded reports)', async () => {
  const s = createDemoStore({ storage: memStorage(), now: () => T0 });
  assert.deepEqual(await s.list(), []);
});

test('demo store creates, persists, expires and emits events', async () => {
  const storage = memStorage();
  let t = T0;
  const s = createDemoStore({ storage, now: () => t });
  const events = [];
  const off = s.subscribe((e) => events.push(e));
  const r = await s.create(good);
  assert.equal(r.lat, -25.286);
  assert.equal(r.mine, true);
  assert.equal(Date.parse(r.expires_at) - Date.parse(r.created_at), 6 * 3600000);
  assert.equal(events[0].eventType, 'INSERT');
  off();
  // reload from the same storage
  const s2 = createDemoStore({ storage, now: () => t });
  assert.equal((await s2.list()).length, 1);
  t = T0 + 7 * 3600000;
  assert.equal((await s2.list()).length, 0, 'expired after 6h');
});

test('demo store rejects invalid input with a Spanish message and blocks votes', async () => {
  const s = createDemoStore({ storage: memStorage(), now: () => T0 });
  await assert.rejects(() => s.create({ ...good, lat: 40, lon: -3 }), (e) => /fuera de Paraguay/.test(e.userMessage));
  await assert.rejects(() => s.create({ ...good, note: 'x'.repeat(141) }), (e) => /140/.test(e.userMessage));
  const r = await s.create(good);
  await assert.rejects(() => s.vote(r.id, 'confirm'), (e) => /propio reporte/.test(e.userMessage));
});

test('demo store applies the client rate-limit hint', async () => {
  const s = createDemoStore({ storage: memStorage(), now: () => T0 });
  await s.create(good);
  await s.create(good);
  await assert.rejects(() => s.create(good), (e) => /similar/.test(e.userMessage));
});

// Minimal fake of the supabase-js surface the adapter uses.
function fakeLib({ rpcError = null, session = null, insertError = null, voteError = null, rows = [] } = {}) {
  const calls = [];
  const builder = (table) => {
    const q = { table, filters: [] };
    const chain = new Proxy(q, {
      get(target, prop) {
        if (prop === 'then') return (res) => res(table !== 'report_votes' ? { data: rows, error: null } : { data: [], error: null });
        return (...args) => {
          target.filters.push([prop, ...args]);
          if (prop === 'insert') target.inserted = args[0];
          return chain;
        };
      },
    });
    calls.push(q);
    return chain;
  };
  const client = {
    calls,
    auth: {
      getSession: async () => ({ data: { session } }),
      signInAnonymously: async () => ({ data: { user: { id: 'u1' } }, error: null }),
    },
    from: (table) => {
      const b = builder(table);
      return new Proxy(b, {
        get(t, prop) {
          if (prop === 'insert') {
            return (row) => ({
              select: () => ({ single: async () => (insertError ? { data: null, error: insertError } : { data: { id: 'new1', ...row, status: 'active', created_at: new Date(T0).toISOString(), expires_at: new Date(T0 + 1e7).toISOString() }, error: null }) }),
              then: (res) => res({ error: voteError }),
            });
          }
          return t[prop];
        },
      });
    },
    rpc: async (name, args) => { calls.push({ rpc: name, args }); return { error: rpcError }; },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: () => {},
  };
  return { createClient: () => client, client };
}
const cfg = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'k' };

test('supabase store: create signs in anonymously, marks the report as mine, maps server errors', async () => {
  const lib = fakeLib();
  const s = createSupabaseStore({ config: cfg, storage: memStorage(), now: () => T0, loadLib: async () => lib });
  const r = await s.create(good);
  assert.equal(r.mine, true);
  assert.equal(s.isMine('new1'), true);

  const bad = fakeLib({ insertError: { message: 'rate_limit_hour' } });
  const s2 = createSupabaseStore({ config: cfg, storage: memStorage(), now: () => T0, loadLib: async () => bad });
  await assert.rejects(() => s2.create(good), (e) => /demasiados reportes/.test(e.userMessage));

  const off = fakeLib({ insertError: { message: 'Failed to fetch' } });
  const s3 = createSupabaseStore({ config: cfg, storage: memStorage(), now: () => T0, loadLib: async () => off });
  await assert.rejects(() => s3.create(good), (e) => /conexión/.test(e.userMessage));
});

test('supabase store: duplicate vote is treated as already voted, other errors mapped', async () => {
  const dup = fakeLib({ voteError: { code: '23505', message: 'duplicate key' } });
  const s = createSupabaseStore({ config: cfg, storage: memStorage(), now: () => T0, loadLib: async () => dup });
  await s.vote('r1', 'confirm');
  assert.equal((await s.myVotes()).r1, 'confirm');
  const own = fakeLib({ voteError: { message: 'own_report_vote' } });
  const s2 = createSupabaseStore({ config: cfg, storage: memStorage(), now: () => T0, loadLib: async () => own });
  await assert.rejects(() => s2.vote('r1', 'confirm'), (e) => /propio/.test(e.userMessage));
});

test('supabase store: list never requests reporter_id and decorates mine', async () => {
  const lib = fakeLib({ rows: [{ id: 'a', type: 'flood' }, { id: 'b', type: 'flood' }] });
  const storage = memStorage();
  const s = createSupabaseStore({ config: cfg, storage, now: () => T0, loadLib: async () => lib });
  const out = await s.list({ center: { lat: -25, lon: -57 }, radiusKm: 50 });
  assert.equal(out.length, 2);
  const sel = lib.client.calls[0].filters.find((f) => f[0] === 'select');
  assert.ok(!/reporter_id|\*/.test(sel[1]));
  assert.ok(lib.client.calls[0].filters.some((f) => f[0] === 'gte' && f[1] === 'lat'));
});

test('demo power: own vote draws an unconfirmed zone (never reaches quorum alone), can be changed, expires', async () => {
  let t = T0;
  const storage = memStorage();
  const s = createDemoStore({ storage, now: () => t });
  assert.deepEqual(await s.listPowerZones(), []);
  const events = [];
  s.subscribePowerZones((e) => events.push(e));
  const { cell } = await s.castPowerVote(-25.2867, -57.647, 'out');
  assert.deepEqual(cell, { x: -5765, y: -2529 });
  let zones = await s.listPowerZones({ center: { lat: -25.28, lon: -57.64 }, radiusKm: 10 });
  assert.equal(zones.length, 1);
  assert.deepEqual([zones[0].status, zones[0].confirmed, zones[0].fresh_votes], ['out', false, 1]);
  assert.equal((await s.myPowerVote(cell)).state, 'out');
  t += 60000;
  await s.castPowerVote(-25.2867, -57.647, 'on'); // red -> green replaces the old vote
  zones = await s.listPowerZones();
  assert.equal(zones.length, 1);
  assert.deepEqual([zones[0].status, zones[0].out_count, zones[0].on_count, zones[0].confirmed], ['on', 0, 1, false]);
  assert.equal(events.length, 2);
  t += 2 * 3600000; // "on" votes last 2 h
  assert.deepEqual(await s.listPowerZones(), []);
  // persisted
  const again = createDemoStore({ storage, now: () => t - 3600000 });
  assert.equal((await again.listPowerZones()).length, 1);
});

test('demo power: validation and rate limit', async () => {
  const s = createDemoStore({ storage: memStorage(), now: () => T0 });
  await assert.rejects(() => s.castPowerVote(40, -3, 'out'), (e) => /fuera de Paraguay/.test(e.userMessage));
  await assert.rejects(() => s.castPowerVote(-25.3, -57.6, 'maybe'), (e) => /no es válido/.test(e.userMessage));
  for (let i = 0; i < 10; i++) await s.castPowerVote(-25.3 - i * 0.02, -57.6, 'out');
  await assert.rejects(() => s.castPowerVote(-25.9, -57.6, 'out'), (e) => /demasiados cambios de voto/.test(e.userMessage));
});

test('supabase power: sends only the cell center to the RPC and remembers my vote', async () => {
  const lib = fakeLib();
  const s = createSupabaseStore({ config: cfg, storage: memStorage(), now: () => T0, loadLib: async () => lib });
  const { cell } = await s.castPowerVote(-25.28646, -57.64749, 'out');
  const call = lib.client.calls.find((c) => c.rpc === 'cast_power_vote');
  assert.deepEqual(call.args, { p_lat: -25.285, p_lon: -57.645, p_state: 'out' });
  assert.equal((await s.myPowerVote(cell)).state, 'out');
  const bad = fakeLib({ rpcError: { message: 'rate_limit_power' } });
  const s2 = createSupabaseStore({ config: cfg, storage: memStorage(), now: () => T0, loadLib: async () => bad });
  await assert.rejects(() => s2.castPowerVote(-25.3, -57.6, 'on'), (e) => /demasiados cambios de voto/.test(e.userMessage));
});

test('supabase power: list drops stale zones client-side', async () => {
  const fresh = { cell_x: -5765, cell_y: -2529, status: 'out', last_vote_at: new Date(T0 - 60000).toISOString(), last_out_at: new Date(T0 - 60000).toISOString(), last_on_at: null };
  const stale = { ...fresh, cell_x: 1, last_vote_at: new Date(T0 - 7 * 3600000).toISOString(), last_out_at: new Date(T0 - 7 * 3600000).toISOString() };
  const lib = fakeLib({ rows: [fresh, stale] });
  const s = createSupabaseStore({ config: cfg, storage: memStorage(), now: () => T0, loadLib: async () => lib });
  const zones = await s.listPowerZones({ center: { lat: -25.28, lon: -57.64 }, radiusKm: 50 });
  assert.deepEqual(zones.map((z) => z.cell_x), [-5765]);
});
