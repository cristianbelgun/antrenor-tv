const test = require('node:test');
const assert = require('node:assert');
require('../js/program.js'); require('../js/schedule.js');
const ST = require('../js/store.js');

function memStorage() { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; }, _m: m }; }
const throwing = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
const ok = (obj) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(obj) });
const NOW = new Date('2026-11-25T18:00:00');
const empty = { ok: true, workouts: [], sets: [], state: null };

test('newId is unique', () => {
  const a = new Set(); for (let i = 0; i < 500; i++) a.add(ST.newId());
  assert.strictEqual(a.size, 500);
});

test('load merges remote and local without duplicates', async () => {
  const storage = memStorage();
  storage.setItem('at.u.u-1.history', JSON.stringify({ workouts: [{ id: 'w1', type: 'A', startedAt: '2026-11-25T17:00:00', finishedAt: '2026-11-25T17:40:00' }],
    sets: [{ id: 's1', workoutId: 'w1', at: '2026-11-25T17:05:00' }], state: { firstWorkoutAt: '2026-11-01', progression: {} } }));
  const remote = { ok: true,
    workouts: [{ id: 'w1', type: 'A', startedAt: '2026-11-25T17:00:00', finishedAt: null }, { id: 'w0', type: 'B', startedAt: '2026-11-23T17:00:00', finishedAt: '2026-11-23T17:40:00' }],
    sets: [{ id: 's1', workoutId: 'w1', at: '2026-11-25T17:05:00' }, { id: 's0', workoutId: 'w0', at: '2026-11-23T17:05:00' }],
    state: { firstWorkoutAt: '2026-11-01', progression: { pushup: { level: 1, extraSets: 0 } } } };
  const calls = [];
  const store = ST.create({ userId: 'u-1', storage, url: 'api.php', secret: 'k', fetchFn: (u, o) => { calls.push(u); return ok(remote); }, now: () => NOW });
  const r = await store.load();
  assert.strictEqual(r.online, true);
  assert.ok(calls[0].indexOf('api.php?action=all&user=u-1&secret=k') === 0, calls[0]);
  assert.deepStrictEqual(r.history.workouts.map(w => w.id).sort(), ['w0', 'w1']);
  assert.strictEqual(r.history.workouts.find(w => w.id === 'w1').finishedAt, '2026-11-25T17:40:00');
  assert.strictEqual(r.history.sets.length, 2);
  assert.strictEqual(r.history.state.progression.pushup.level, 1);
});

test('load times out and falls back to local', async () => {
  const store = ST.create({ userId: 'u-1', storage: memStorage(), url: 'api.php', secret: 'k', timeoutMs: 50, fetchFn: () => new Promise(() => {}), now: () => NOW });
  const t0 = Date.now();
  const r = await store.load();
  assert.ok(Date.now() - t0 < 1000);
  assert.strictEqual(r.online, false);
  assert.deepStrictEqual(r.history.workouts, []);
});

test('flush retries and server dedupes by id', async () => {
  const storage = memStorage();
  let fail = true; const posted = [];
  const fetchFn = (u, o) => {
    if (o && o.method === 'POST') { posted.push(JSON.parse(o.body)); return fail ? Promise.reject(new Error('offline')) : ok({ ok: true, applied: 1 }); }
    return ok(empty);
  };
  const s1 = ST.create({ userId: 'u-1', storage, url: 'api.php', secret: 'k', fetchFn, now: () => NOW });
  await s1.load();
  s1.saveSet({ id: 'set-1', workoutId: 'w', at: '2026-11-25T18:01:00' });
  await s1.flush();
  assert.strictEqual(JSON.parse(storage.getItem('at.u.u-1.outbox')).length, 1);
  fail = false;
  const s2 = ST.create({ userId: 'u-1', storage, url: 'api.php', secret: 'k', fetchFn, now: () => NOW });
  await s2.load();
  await s2.flush();
  assert.deepStrictEqual(JSON.parse(storage.getItem('at.u.u-1.outbox')), []);
  const ids = posted.map(p => p.ops.map(o => o.data.id).join(','));
  assert.ok(ids.every(x => x.indexOf('set-1') >= 0));
  assert.strictEqual(posted[posted.length - 1].secret, 'k');
  assert.strictEqual(JSON.parse(storage.getItem('at.u.u-1.history')).sets.length, 1);
});

test('POST uses text/plain', async () => {
  let hdr;
  const store = ST.create({ userId: 'u-1', storage: memStorage(), url: 'api.php', secret: 'k', now: () => NOW,
    fetchFn: (u, o) => { if (o && o.method === 'POST') hdr = o.headers['Content-Type']; return ok({ ok: true, applied: 1 }); } });
  store.saveState({ firstWorkoutAt: null, progression: {} });
  await store.flush();
  assert.strictEqual(hdr, 'text/plain;charset=utf-8');
});

test('stale unfinished workout is closed on load and queued', async () => {
  const storage = memStorage();
  storage.setItem('at.u.u-1.history', JSON.stringify({ workouts: [{ id: 'y', type: 'A', startedAt: '2026-11-24T18:00:00', finishedAt: null }],
    sets: [{ id: 'a', workoutId: 'y', at: '2026-11-24T18:10:00' }], state: { firstWorkoutAt: null, progression: {} } }));
  const store = ST.create({ userId: 'u-1', storage, url: 'api.php', secret: 'k', fetchFn: () => Promise.reject(new Error('x')), now: () => NOW });
  const r = await store.load();
  assert.strictEqual(r.history.workouts[0].finishedAt, '2026-11-24T18:10:00');
  const out = JSON.parse(storage.getItem('at.u.u-1.outbox'));
  assert.ok(out.some(o => o.kind === 'workout' && o.data.id === 'y'));
});

test('throwing storage still loads', async () => {
  const store = ST.create({ userId: 'u-1', storage: throwing, url: 'api.php', secret: 'k', fetchFn: () => ok(empty), now: () => NOW });
  const r = await store.load();
  assert.ok(r.history);
  store.saveSet({ id: 'z', workoutId: 'w', at: 'x' });
});

test('no secret means local only, no network', async () => {
  let called = false;
  const store = ST.create({ userId: 'u-1', storage: memStorage(), url: 'api.php', secret: '', fetchFn: () => { called = true; return ok(empty); }, now: () => NOW });
  const r = await store.load();
  store.saveSet({ id: 'z', workoutId: 'w', at: 'x' });
  await store.flush();
  assert.strictEqual(called, false);
  assert.strictEqual(r.online, false);
});

const res = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

test('per-user keys: two users on one TV do not see each other', async () => {
  const storage = memStorage();
  const a = ST.create({ userId: 'u-a', storage, url: 'api.php', secret: '', now: () => NOW });
  const b = ST.create({ userId: 'u-b', storage, url: 'api.php', secret: '', now: () => NOW });
  await a.load(); await b.load();
  a.saveSet({ id: 's1', workoutId: 'w', at: 'x' });
  const b2 = ST.create({ userId: 'u-b', storage, url: 'api.php', secret: '', now: () => NOW });
  await b2.load();
  assert.strictEqual(b2.history.sets.length, 0);
  assert.strictEqual(JSON.parse(storage.getItem('at.u.u-a.history')).sets.length, 1);
});

test('posts carry user and gen', async () => {
  let body;
  const fetchFn = (u, o) => { if (o && o.method === 'POST') { body = JSON.parse(o.body); return res(200, { ok: true, applied: 1 }); } return res(200, Object.assign({}, empty, { gen: 3 })); };
  const st = ST.create({ userId: 'u-1', storage: memStorage(), url: 'api.php', secret: 'k', fetchFn, now: () => NOW });
  await st.load();
  st.saveSet({ id: 's1', workoutId: 'w', at: 'x' });
  await st.flush();
  assert.deepStrictEqual([body.user, body.gen, body.ops.length], ['u-1', 3, 1]);
});

test('409 stale drops outbox and reloads from the server', async () => {
  const storage = memStorage();
  let server = { ok: true, workouts: [], sets: [{ id: 'old', workoutId: 'w', at: 'x' }], state: null, gen: 1 };
  const fetchFn = (u, o) => {
    if (o && o.method === 'POST') return res(409, { ok: false, error: 'stale', gen: 2 });
    return res(200, server);
  };
  const st = ST.create({ userId: 'u-1', storage, url: 'api.php', secret: 'k', fetchFn, now: () => NOW });
  await st.load();
  server = { ok: true, workouts: [], sets: [], state: null, gen: 2 };   // someone reset meanwhile
  st.saveSet({ id: 'new', workoutId: 'w', at: 'y' });
  await st.flush();
  assert.deepStrictEqual(JSON.parse(storage.getItem('at.u.u-1.outbox')), []);
  assert.strictEqual(st.gen, 2);
  assert.deepStrictEqual(st.history.sets, []);
});

test('reset clears outbox only after server OK', async () => {
  const storage = memStorage();
  const st = ST.create({ userId: 'u-1', storage, url: 'api.php', secret: 'k', now: () => NOW,
    fetchFn: (u, o) => (o && o.method === 'POST') ? Promise.reject(new Error('offline')) : res(200, Object.assign({}, empty, { gen: 1 })) });
  await st.load();
  st.saveSet({ id: 's1', workoutId: 'w', at: 'x' });
  await st.flush();
  const failing = { reset: () => Promise.reject({ code: 'offline' }) };
  assert.strictEqual(await st.reset(failing), false);
  assert.strictEqual(JSON.parse(storage.getItem('at.u.u-1.outbox')).length, 1);
  assert.strictEqual(st.history.sets.length, 1);
  const okApi = { reset: (id) => { assert.strictEqual(id, 'u-1'); return Promise.resolve({ ok: true, gen: 2 }); } };
  assert.strictEqual(await st.reset(okApi), true);
  assert.deepStrictEqual(JSON.parse(storage.getItem('at.u.u-1.outbox')), []);
  assert.deepStrictEqual([st.history.sets.length, st.history.workouts.length, st.gen], [0, 0, 2]);
  assert.strictEqual(JSON.parse(storage.getItem('at.u.u-1.history')).sets.length, 0);
});

test('migrateLegacy moves the old keys to the user', () => {
  const storage = memStorage();
  storage.setItem('at.history', '{"workouts":[],"sets":[{"id":"s"}],"state":null}');
  storage.setItem('at.outbox', '[{"kind":"set","data":{"id":"s"}}]');
  ST.migrateLegacy(storage, 'u-9');
  assert.strictEqual(storage.getItem('at.history'), null);
  assert.strictEqual(storage.getItem('at.outbox'), null);
  assert.strictEqual(JSON.parse(storage.getItem('at.u.u-9.history')).sets[0].id, 's');
  assert.strictEqual(JSON.parse(storage.getItem('at.u.u-9.outbox')).length, 1);
});

test('dropLegacy removes old data, which is then never posted', async () => {
  const storage = memStorage();
  storage.setItem('at.history', '{"workouts":[],"sets":[{"id":"ghost"}],"state":null}');
  storage.setItem('at.outbox', '[{"kind":"set","data":{"id":"ghost"}}]');
  ST.dropLegacy(storage);
  const posted = [];
  const st = ST.create({ userId: 'u-1', storage, url: 'api.php', secret: 'k', now: () => NOW,
    fetchFn: (u, o) => { if (o && o.method === 'POST') { posted.push(o.body); return res(200, { ok: true }); } return res(200, Object.assign({}, empty, { gen: 1 })); } });
  await st.load(); await st.flush();
  assert.ok(!posted.some(b => b.indexOf('ghost') >= 0));
  assert.strictEqual(storage.getItem('at.history'), null);
});

test('usersApi: offline and server errors', async () => {
  const off = ST.usersApi({ fetchFn: () => Promise.reject(new Error('x')), url: 'api.php', secret: 'k', timeoutMs: 50 });
  await assert.rejects(off.list(), e => e.code === 'offline');
  const hang = ST.usersApi({ fetchFn: () => new Promise(() => {}), url: 'api.php', secret: 'k', timeoutMs: 50 });
  await assert.rejects(hang.reset('u-1'), e => e.code === 'offline');
  const sent = [];
  const api = ST.usersApi({ url: 'api.php', secret: 'k', fetchFn: (u, o) => { sent.push(o && o.body ? JSON.parse(o.body) : u); return res(400, { ok: false, error: 'name_taken' }); } });
  await assert.rejects(api.add({ id: 'u-2', name: 'A' }, true), e => e.code === 'name_taken');
  assert.deepStrictEqual(sent[0], { secret: 'k', action: 'addUser', user: { id: 'u-2', name: 'A' }, adoptLegacy: true });
  const good = ST.usersApi({ url: 'api.php', secret: 'k', fetchFn: (u) => { sent.push(u); return res(200, { ok: true, users: [], legacy: true }); } });
  assert.deepStrictEqual(await good.list(), { ok: true, users: [], legacy: true });
  assert.strictEqual(sent[sent.length - 1], 'api.php?action=users&secret=k');
});

test('load after a reset elsewhere (server gen changed) drops old local data and queue', async () => {
  const storage = memStorage();
  storage.setItem('at.u.u-1.gen', '1');
  storage.setItem('at.u.u-1.history', JSON.stringify({ workouts: [{ id: 'w0', type: 'A', startedAt: '2026-11-25T18:00:00', finishedAt: '2026-11-25T18:40:00' }], sets: [{ id: 'old', workoutId: 'w0', at: 'x' }], state: null }));
  storage.setItem('at.u.u-1.outbox', JSON.stringify([{ kind: 'set', data: { id: 'queued', workoutId: 'w0', at: 'y' } }]));
  const posted = [];
  const st = ST.create({ userId: 'u-1', storage, url: 'api.php', secret: 'k', now: () => NOW,
    fetchFn: (u, o) => { if (o && o.method === 'POST') { posted.push(JSON.parse(o.body)); return res(200, { ok: true, applied: 1 }); }
      return res(200, { ok: true, workouts: [], sets: [], state: null, gen: 2 }); } });
  await st.load();
  await st.flush();
  assert.deepStrictEqual([st.history.sets.length, st.history.workouts.length, st.gen], [0, 0, 2]);
  assert.deepStrictEqual(JSON.parse(storage.getItem('at.u.u-1.outbox')), []);
  assert.deepStrictEqual(posted, []);
});
