// Data layer for the Reportes tab (adapter pattern).
//   store.mode          'supabase' | 'demo'
//   store.status        'live' | 'connecting' | 'reconnecting' | 'demo'
//   store.list({center, radiusKm})  -> Promise<report[]> (active reports, decorated with `mine`)
//   store.create(input) -> Promise<report>   (throws Error with a Spanish `.userMessage`)
//   store.vote(id, kind)-> Promise<report|null>
//   store.subscribe(onEvent, onStatus) -> unsubscribe   (onEvent gets { eventType, new, old })
//   store.userId() / store.myVotes() / store.isMine(id)
// Power (zone votes on a 0.01-degree grid, majority of fresh votes):
//   store.castPowerVote(lat, lon, state)      state: 'out' | 'on'; sends/stores only the cell center
//   store.listPowerZones({center, radiusKm})  -> Promise<zone[]>  (fresh zones only)
//   store.subscribePowerZones(onEvent, onStatus) -> unsubscribe
//   store.myPowerVote(cell) -> Promise<{state, at} | null>
// Reports created on this device are tracked in localStorage because the API deliberately does not expose reporter_id.
import { REPORTS_CONFIG } from './config.js';
import {
  validateReportInput,
  isConfigured,
  bboxFor,
  mapReportError,
  rateLimitHint,
  VALIDATION_MESSAGES,
  VOTE_MESSAGES,
  RATE_LIMITS,
  REPORT_TYPES,
  isActive,
  haversineKm,
  insideParaguay,
  cellOf,
  cellCenter,
  zoneKey,
  zoneIsFresh,
  evaluateZone,
  applyPowerVote,
  powerRateHint,
  filterZones,
  POWER_STATES,
  OUT_FRESH_HOURS,
} from './reports-logic.js';

const DEMO_KEY = 'arahecha:reports:demo';
const OWN_KEY = 'arahecha:reports:own';
const VOTES_KEY = 'arahecha:reports:votes';
const HISTORY_KEY = 'arahecha:reports:history';
const POWER_DEMO_KEY = 'arahecha:power:demo';
const POWER_MINE_KEY = 'arahecha:power:mine';
const POWER_HISTORY_KEY = 'arahecha:power:history';
const DEMO_USER = 'demo-user';
const ZONE_COLUMNS = 'cell_x,cell_y,out_count,on_count,fresh_votes,status,confirmed,last_vote_at,last_out_at,last_on_at';
const SUPABASE_SCRIPT = 'vendor/supabase/supabase.js';
// SHA-384 of vendor/supabase/supabase.js (supabase-js 2.119.1 UMD), see vendor/supabase/README.md.
const SUPABASE_SRI = 'sha384-2DeuFKyqIlpZfFmj+jl/+IbM3DwDM4vGKsvK0fI32E0ZDt24W33hB6pka4RAdbz2';
const REPORT_COLUMNS = 'id,type,severity,note,lat,lon,city_id,created_at,expires_at,status,confirm_count,resolved_count,false_count';
const LIST_LIMIT = 500;

function userError(message, cause) {
  const e = new Error(message);
  e.userMessage = message;
  e.cause = cause;
  return e;
}

function makeStorage(storage) {
  const read = (key, fallback) => {
    try {
      const v = JSON.parse(storage.getItem(key));
      return v ?? fallback;
    } catch {
      return fallback;
    }
  };
  const write = (key, value) => {
    try {
      storage.setItem(key, JSON.stringify(value));
    } catch {
      /* private mode / quota: keep working in memory only */
    }
  };
  return { read, write };
}

function defaultStorage() {
  try {
    return globalThis.localStorage ?? { getItem: () => null, setItem: () => {} };
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
}

// ---- state shared by both adapters: own report ids, own votes, own submission history ----
function createLocalState(storage) {
  const { read, write } = makeStorage(storage);
  const own = new Set(read(OWN_KEY, []).filter((x) => typeof x === 'string'));
  const votes = read(VOTES_KEY, {});
  let history = read(HISTORY_KEY, []).filter((h) => h && typeof h.at === 'number');
  const powerMine = read(POWER_MINE_KEY, {});
  let powerHistory = read(POWER_HISTORY_KEY, []).filter((t) => typeof t === 'number');
  return {
    myPowerVote: (cell) => powerMine[`${cell.x}:${cell.y}`] ?? null,
    setPowerVote(cell, state, at) {
      powerMine[`${cell.x}:${cell.y}`] = { state, at };
      const keys = Object.keys(powerMine);
      if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete powerMine[k];
      write(POWER_MINE_KEY, powerMine);
      powerHistory = [...powerHistory.filter((t) => at - t < 3600000), at];
      write(POWER_HISTORY_KEY, powerHistory);
    },
    powerHistory: () => powerHistory,
    isMine: (id) => own.has(id),
    addOwn(id) {
      own.add(id);
      write(OWN_KEY, [...own].slice(-200));
    },
    votes: () => ({ ...votes }),
    addVote(id, kind) {
      votes[id] = kind;
      const keys = Object.keys(votes);
      if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete votes[k];
      write(VOTES_KEY, votes);
    },
    history: () => history,
    addHistory(type, at) {
      history = [...history.filter((h) => at - h.at < 3600000), { type, at }];
      write(HISTORY_KEY, history);
    },
  };
}

function checkPowerVote(local, lat, lon, state, t) {
  if (!POWER_STATES.includes(state)) throw userError(mapReportError({ message: 'invalid_state' }));
  if (!insideParaguay(lat, lon)) throw userError(VALIDATION_MESSAGES.outside_paraguay);
  const hint = powerRateHint(local.powerHistory(), t);
  if (!hint.ok) throw userError(mapReportError({ message: hint.reason }));
  return cellOf(lat, lon);
}

// ---- demo adapter: only the user's own reports, never seeded ----
export function createDemoStore({ storage = defaultStorage(), now = () => Date.now() } = {}) {
  const local = createLocalState(storage);
  const { read, write } = makeStorage(storage);
  const listeners = new Set();
  let reports = read(DEMO_KEY, []).filter((r) => r && typeof r.id === 'string');
  const prune = () => {
    reports = reports.filter((r) => Date.parse(r.expires_at) > now());
    write(DEMO_KEY, reports);
  };
  prune();
  const decorate = (r) => ({ ...r, mine: true });
  const listeners2 = new Set();
  let powerVotes = read(POWER_DEMO_KEY, []).filter((v) => v && Number.isInteger(v.cell_x) && Number.isInteger(v.cell_y));
  const zoneFromVotes = (cell) => {
    const ev = evaluateZone(powerVotes.filter((v) => v.cell_x === cell.x && v.cell_y === cell.y), now());
    return ev ? { cell_x: cell.x, cell_y: cell.y, ...ev } : null;
  };
  const emit = (ev) => listeners.forEach((fn) => fn(ev));

  return {
    mode: 'demo',
    status: 'demo',
    isMine: (id) => local.isMine(id),
    async userId() {
      return DEMO_USER;
    },
    async myVotes() {
      return local.votes();
    },
    async list({ center = null, radiusKm = null } = {}) {
      prune();
      return reports
        .filter((r) => isActive(r, now()) && (!center || radiusKm == null || haversineKm(center.lat, center.lon, r.lat, r.lon) <= radiusKm))
        .map(decorate);
    },
    async create(input) {
      const v = validateReportInput(input);
      if (!v.ok) throw userError(VALIDATION_MESSAGES[Object.values(v.errors)[0]] ?? VALIDATION_MESSAGES.invalid_input);
      const t = now();
      const hint = rateLimitHint(local.history(), v.value.type, t);
      if (!hint.ok) throw userError(mapReportError({ message: hint.reason === 'rate_limit_hour' ? 'rate_limit_hour' : 'rate_limit_type_area' }));
      const rec = {
        id: globalThis.crypto?.randomUUID?.() ?? `demo-${t}-${Math.random().toString(16).slice(2)}`,
        ...v.value,
        city_id: input.city_id ?? null,
        reporter_id: DEMO_USER,
        created_at: new Date(t).toISOString(),
        expires_at: new Date(t + REPORT_TYPES[v.value.type].ttlHours * 3600000).toISOString(),
        status: 'active',
        confirm_count: 0,
        resolved_count: 0,
        false_count: 0,
      };
      reports = [...reports, rec];
      write(DEMO_KEY, reports);
      local.addOwn(rec.id);
      local.addHistory(rec.type, t);
      emit({ eventType: 'INSERT', new: decorate(rec) });
      return decorate(rec);
    },
    // Power zones are computed locally from this device's own votes only (never seeded, never faked):
    // a single voter can never reach the quorum, so demo zones always render as "sin confirmar".
    async castPowerVote(lat, lon, state) {
      const t = now();
      const cell = checkPowerVote(local, lat, lon, state, t);
      powerVotes = applyPowerVote(powerVotes, DEMO_USER, cell, state, t);
      write(POWER_DEMO_KEY, powerVotes);
      local.setPowerVote(cell, state, t);
      const zone = zoneFromVotes(cell);
      listeners2.forEach((fn) => fn(zone ? { eventType: 'UPDATE', new: zone } : { eventType: 'DELETE', old: { cell_x: cell.x, cell_y: cell.y } }));
      return { cell };
    },
    async listPowerZones({ center = null, radiusKm = null } = {}) {
      const keys = new Set(powerVotes.map((v) => `${v.cell_x}:${v.cell_y}`));
      const zones = [...keys].map((k) => {
        const [x, y] = k.split(':').map(Number);
        return zoneFromVotes({ x, y });
      });
      return filterZones(zones.filter(Boolean), { now: now(), center, radiusKm });
    },
    async myPowerVote(cell) {
      return local.myPowerVote(cell);
    },
    subscribePowerZones(onEvent) {
      listeners2.add(onEvent);
      return () => listeners2.delete(onEvent);
    },
    async vote() {
      // Mirrors the server rule: nobody can vote on their own report, and the demo only holds your own.
      throw userError(VOTE_MESSAGES.own_report);
    },
    subscribe(onEvent) {
      listeners.add(onEvent);
      return () => listeners.delete(onEvent);
    },
  };
}

// ---- supabase adapter ----
function loadSupabaseScript(doc = document) {
  if (globalThis.supabase?.createClient) return Promise.resolve(globalThis.supabase);
  return new Promise((resolve, reject) => {
    const s = doc.createElement('script');
    s.src = SUPABASE_SCRIPT;
    s.integrity = SUPABASE_SRI;
    s.crossOrigin = 'anonymous';
    s.onload = () => (globalThis.supabase?.createClient ? resolve(globalThis.supabase) : reject(new Error('supabase global missing')));
    s.onerror = () => reject(new Error('Failed to fetch supabase library'));
    doc.head.append(s);
  });
}

export function createSupabaseStore({ config = REPORTS_CONFIG, storage = defaultStorage(), now = () => Date.now(), loadLib = loadSupabaseScript } = {}) {
  const local = createLocalState(storage);
  let clientPromise = null;
  let status = 'connecting';
  let uidCache = null;
  const decorate = (r) => ({ ...r, mine: local.isMine(r.id) });

  function client() {
    clientPromise ??= loadLib().then((lib) =>
      lib.createClient(config.supabaseUrl.trim(), config.supabaseAnonKey.trim(), {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      }),
    );
    clientPromise.catch(() => {
      clientPromise = null; // allow a retry later
    });
    return clientPromise;
  }

  async function ensureUser({ create }) {
    const sb = await client();
    const { data } = await sb.auth.getSession();
    if (data?.session?.user) return (uidCache = data.session.user.id);
    if (!create) return null;
    const res = await sb.auth.signInAnonymously();
    if (res.error || !res.data?.user) throw userError('No se pudo identificar este dispositivo. Revise su conexión e intente de nuevo.', res.error);
    return (uidCache = res.data.user.id);
  }

  // Realtime subscription for one table. Only the reports channel drives the shared `status` indicator.
  function subscribeTable(table, name, onPayload, onStatus, drivesStatus) {
    let channel = null;
    let cancelled = false;
    const setStatus = (st) => {
      if (drivesStatus) status = st;
      onStatus(st);
    };
    setStatus('connecting');
    client()
      .then((sb) => {
        if (cancelled) return;
        channel = sb
          .channel(name)
          .on('postgres_changes', { event: '*', schema: 'public', table }, onPayload)
          .subscribe((st) => !cancelled && setStatus(st === 'SUBSCRIBED' ? 'live' : 'reconnecting'));
      })
      .catch(() => !cancelled && setStatus('reconnecting'));
    return () => {
      cancelled = true;
      if (channel) clientPromise?.then((sb) => sb.removeChannel(channel)).catch(() => {});
    };
  }

  return {
    mode: 'supabase',
    get status() {
      return status;
    },
    isMine: (id) => local.isMine(id),
    async userId() {
      return uidCache ?? (await ensureUser({ create: false }));
    },
    async myVotes() {
      const cached = local.votes();
      try {
        if (!(await ensureUser({ create: false }))) return cached;
        const sb = await client();
        const { data, error } = await sb.from('report_votes').select('report_id,kind');
        if (error) return cached;
        for (const v of data) cached[v.report_id] = v.kind;
      } catch {
        /* keep the cache */
      }
      return cached;
    },
    async list({ center = null, radiusKm = null } = {}) {
      const sb = await client();
      let q = sb.from('reports').select(REPORT_COLUMNS).eq('status', 'active').gt('expires_at', new Date(now()).toISOString());
      const box = bboxFor(center, radiusKm);
      if (box) q = q.gte('lat', box.latMin).lte('lat', box.latMax).gte('lon', box.lonMin).lte('lon', box.lonMax);
      const { data, error } = await q.order('created_at', { ascending: false }).limit(LIST_LIMIT);
      if (error) throw userError(mapReportError(error), error);
      return data.map(decorate);
    },
    async create(input) {
      const v = validateReportInput(input);
      if (!v.ok) throw userError(VALIDATION_MESSAGES[Object.values(v.errors)[0]] ?? VALIDATION_MESSAGES.invalid_input);
      const hint = rateLimitHint(local.history(), v.value.type, now());
      if (!hint.ok) throw userError(mapReportError({ message: hint.reason === 'rate_limit_hour' ? 'rate_limit_hour' : 'rate_limit_type_area' }));
      try {
        await ensureUser({ create: true });
        const sb = await client();
        const row = { ...v.value, city_id: typeof input.city_id === 'string' ? input.city_id.slice(0, 40) : null };
        const { data, error } = await sb.from('reports').insert(row).select(REPORT_COLUMNS).single();
        if (error) throw error;
        local.addOwn(data.id);
        local.addHistory(data.type, now());
        return decorate(data);
      } catch (err) {
        if (err?.userMessage) throw err;
        throw userError(mapReportError(err), err);
      }
    },
    async vote(reportId, kind) {
      try {
        await ensureUser({ create: true });
        const sb = await client();
        const { error } = await sb.from('report_votes').insert({ report_id: reportId, kind });
        if (error && error.code !== '23505') throw error;
        local.addVote(reportId, kind);
        return null; // counters arrive through realtime / the next sync
      } catch (err) {
        if (err?.userMessage) throw err;
        throw userError(mapReportError(err), err);
      }
    },
    async castPowerVote(lat, lon, state) {
      const t = now();
      const cell = checkPowerVote(local, lat, lon, state, t);
      const c = cellCenter(cell); // only the cell center leaves the device, never the exact point
      try {
        await ensureUser({ create: true });
        const sb = await client();
        const { error } = await sb.rpc('cast_power_vote', { p_lat: c.lat, p_lon: c.lon, p_state: state });
        if (error) throw error;
        local.setPowerVote(cell, state, t);
        return { cell };
      } catch (err) {
        if (err?.userMessage) throw err;
        throw userError(mapReportError(err), err);
      }
    },
    async listPowerZones({ center = null, radiusKm = null } = {}) {
      const sb = await client();
      let q = sb.from('power_zones').select(ZONE_COLUMNS).gt('last_vote_at', new Date(now() - OUT_FRESH_HOURS * 3600000).toISOString());
      const box = bboxFor(center, radiusKm);
      if (box) {
        const lo = cellOf(box.latMin, box.lonMin);
        const hi = cellOf(box.latMax, box.lonMax);
        q = q.gte('cell_x', lo.x).lte('cell_x', hi.x).gte('cell_y', lo.y).lte('cell_y', hi.y);
      }
      const { data, error } = await q.order('last_vote_at', { ascending: false }).limit(LIST_LIMIT);
      if (error) throw userError(mapReportError(error), error);
      return data.filter((z) => zoneIsFresh(z, now()));
    },
    async myPowerVote(cell) {
      return local.myPowerVote(cell);
    },
    subscribePowerZones(onEvent, onStatus = () => {}) {
      return subscribeTable('power_zones', 'arahecha-power', (p) => onEvent({ eventType: p.eventType, new: p.new, old: p.old }), onStatus, false);
    },
    subscribe(onEvent, onStatus = () => {}) {
      return subscribeTable('reports', 'arahecha-reports', (p) => onEvent({ eventType: p.eventType, new: p.new ? decorate(p.new) : undefined, old: p.old }), onStatus, true);
    },
  };
}

export function createReportsStore(opts = {}) {
  return isConfigured(opts.config ?? REPORTS_CONFIG) ? createSupabaseStore(opts) : createDemoStore(opts);
}

export { RATE_LIMITS };
