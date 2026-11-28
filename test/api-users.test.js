const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const { spawn } = require('child_process');

let dir, proc, URL_;
const D = () => path.join(dir, 'data');
function freePort() { return new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); }); }

test.before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apiu-'));
  fs.copyFileSync(path.join(__dirname, '..', 'api.php'), path.join(dir, 'api.php'));
  fs.writeFileSync(path.join(dir, 'config.php'), "<?php return ['secret' => 's'];\n");
  const port = await freePort();
  proc = spawn('php', ['-S', '127.0.0.1:' + port, '-t', dir], { stdio: 'ignore', env: Object.assign({}, process.env, { PHP_CLI_SERVER_WORKERS: '4' }) });
  URL_ = 'http://127.0.0.1:' + port + '/api.php';
  for (let i = 0; i < 50; i++) { try { await fetch(URL_ + '?action=users&secret=s'); return; } catch (e) { await new Promise(r => setTimeout(r, 100)); } }
  throw new Error('php did not start');
});
test.after(() => proc && proc.kill());

function fresh(legacyHistory) {
  fs.rmSync(D(), { recursive: true, force: true });
  fs.mkdirSync(D(), { recursive: true });
  if (legacyHistory) fs.writeFileSync(path.join(D(), 'history.json'), JSON.stringify(legacyHistory));
}
const get = (q) => fetch(URL_ + '?secret=s&' + q).then(async r => ({ status: r.status, body: await r.json() }));
const post = (b) => fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(Object.assign({ secret: 's' }, b)) })
  .then(async r => ({ status: r.status, body: await r.json() }));
const add = (id, name, adoptLegacy) => post({ action: 'addUser', user: { id, name }, adoptLegacy: !!adoptLegacy });
const W = (id, type, d, fin) => ({ id, type, startedAt: d, finishedAt: fin === undefined ? d : fin });
const setOp = (id, wid) => ({ kind: 'set', data: { id, workoutId: wid || 'w1', exerciseId: 'pushup', setIndex: 1, value: 10, unit: 'reps', method: 0, at: '2026-11-25T18:00:00Z' } });

test('legacy flag', async () => {
  fresh({ workouts: [W('w1', 'A', '2026-11-25T18:00:00Z')], sets: [], state: null });
  const r = await get('action=users');
  assert.deepStrictEqual(r.body, { ok: true, users: [], legacy: true });
  fresh(null);
  assert.strictEqual((await get('action=users')).body.legacy, false);
});

test('addUser adopts legacy history', async () => {
  fresh({ workouts: [W('w1', 'A', '2026-11-25T18:00:00Z')], sets: [setOp('s1').data], state: { firstWorkoutAt: 'x', progression: {} } });
  const r = await add('u-cristi1', 'Cristian', true);
  assert.strictEqual(r.body.ok, true);
  const h = await get('action=all&user=u-cristi1');
  assert.strictEqual(h.body.gen, 1);
  assert.strictEqual(h.body.sets.length, 1);
  assert.strictEqual(fs.existsSync(path.join(D(), 'history.json')), false);
  const u = await get('action=users');
  assert.strictEqual(u.body.legacy, false);
  assert.deepStrictEqual(u.body.users.map(x => x.name), ['Cristian']);
  assert.deepStrictEqual(u.body.users[0].last, { type: 'A', startedAt: '2026-11-25T18:00:00Z' });
});

test('name rules', async () => {
  fresh(null);
  assert.strictEqual((await add('u-aaa1', '   ')).body.error, 'name_empty');
  assert.strictEqual((await add('u-aaa1', 'Ștefan')).body.ok, true);
  const dup = await add('u-aaa2', '  ștefan ');
  assert.deepStrictEqual([dup.status, dup.body.error], [400, 'name_taken']);
  assert.strictEqual((await add('../x', 'X')).body.error, 'bad_id');
  for (let i = 0; i < 7; i++) assert.strictEqual((await add('u-n' + i, 'N' + i)).body.ok, true);
  assert.strictEqual((await add('u-n9', 'Nouă')).body.error, 'too_many');
  assert.strictEqual((await post({ action: 'renameUser', user: { id: 'u-aaa1', name: 'ȘTEFAN' } })).body.ok, true, 'own name in another case');
  assert.strictEqual((await post({ action: 'renameUser', user: { id: 'u-aaa1', name: 'n1' } })).body.error, 'name_taken');
});

test('per-user posts, last workout in list', async () => {
  fresh(null);
  await add('u-a1', 'A'); await add('u-b1', 'B');
  const r = await post({ user: 'u-a1', gen: 1, ops: [setOp('s1'), { kind: 'workout', data: W('w1', 'B', '2026-11-27T18:00:00Z') }] });
  assert.deepStrictEqual(r.body, { ok: true, applied: 2 });
  assert.strictEqual((await get('action=all&user=u-a1')).body.sets.length, 1);
  assert.strictEqual((await get('action=all&user=u-b1')).body.sets.length, 0);
  const users = (await get('action=users')).body.users;
  assert.deepStrictEqual(users.find(u => u.id === 'u-a1').last, { type: 'B', startedAt: '2026-11-27T18:00:00Z' });
  assert.strictEqual(users.find(u => u.id === 'u-b1').last, null);
  assert.strictEqual((await get('action=all&user=u-zz9')).status, 404);
  assert.strictEqual((await post({ user: 'u-zz9', gen: 1, ops: [setOp('x')] })).status, 404);
});

test('stale gen is refused; reset backs up and empties', async () => {
  fresh(null);
  await add('u-a1', 'A');
  await post({ user: 'u-a1', gen: 1, ops: [setOp('s1')] });
  const rs = await post({ action: 'resetUser', user: { id: 'u-a1' } });
  assert.deepStrictEqual(rs.body, { ok: true, gen: 2 });
  const backups = fs.readdirSync(path.join(D(), 'backup')).filter(f => f.startsWith('u-a1-'));
  assert.strictEqual(backups.length, 1);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(D(), 'backup', backups[0]))).sets.length, 1);
  const h = await get('action=all&user=u-a1');
  assert.deepStrictEqual([h.body.sets.length, h.body.workouts.length, h.body.gen], [0, 0, 2]);
  const stale = await post({ user: 'u-a1', gen: 1, ops: [setOp('s1')] });
  assert.deepStrictEqual([stale.status, stale.body.error, stale.body.gen], [409, 'stale', 2]);
  assert.strictEqual((await get('action=all&user=u-a1')).body.sets.length, 0);
});

test('backups keep 10 per user', async () => {
  fresh(null);
  await add('u-a1', 'A');
  for (let i = 0; i < 12; i++) await post({ action: 'resetUser', user: { id: 'u-a1' } });
  assert.strictEqual(fs.readdirSync(path.join(D(), 'backup')).filter(f => f.startsWith('u-a1-')).length, 10);
});

test('delete removes user and file, keeps a backup', async () => {
  fresh(null);
  await add('u-a1', 'A'); await add('u-b1', 'B');
  assert.strictEqual((await post({ action: 'deleteUser', user: { id: 'u-a1' } })).body.ok, true);
  assert.deepStrictEqual((await get('action=users')).body.users.map(u => u.id), ['u-b1']);
  assert.strictEqual(fs.existsSync(path.join(D(), 'users', 'u-a1.json')), false);
  assert.ok(fs.readdirSync(path.join(D(), 'backup')).some(f => f.startsWith('u-a1-deleted-')));
});

test('user_required after migration', async () => {
  fresh(null);
  await add('u-a1', 'A');
  assert.deepStrictEqual((await get('action=all')).body.error, 'user_required');
  assert.deepStrictEqual((await post({ ops: [setOp('s1')] })).body.error, 'user_required');
});

test('wrong secret on the new actions', async () => {
  fresh(null);
  const r = await fetch(URL_ + '?action=users&secret=no');
  assert.strictEqual(r.status, 403);
  const p = await fetch(URL_, { method: 'POST', body: JSON.stringify({ secret: 'no', action: 'addUser', user: { id: 'u-a1', name: 'A' } }) });
  assert.strictEqual(p.status, 403);
});

test('addUser says whether it adopted the old history', async () => {
  fresh({ workouts: [], sets: [], state: null });
  assert.strictEqual((await add('u-a1', 'A', true)).body.adopted, true);
  assert.strictEqual((await add('u-b1', 'B', true)).body.adopted, false, 'already migrated by someone else');
});

test('an old-style post waiting for the lock during migration does not recreate history.json', async () => {
  fresh({ workouts: [], sets: [], state: null });
  // hold the data lock from another process, send an old-style post, migrate meanwhile, then release
  const holder = spawn('php', ['-r', '$f=fopen($argv[1],"c");flock($f,LOCK_EX);fwrite(STDOUT,"locked\n");sleep(2);', path.join(D(), '.lock')]);
  await new Promise(r => holder.stdout.once('data', r));
  const pending = post({ ops: [setOp('late')] });
  await new Promise(r => setTimeout(r, 300));
  fs.writeFileSync(path.join(D(), 'users.json'), JSON.stringify({ users: [{ id: 'u-a1', name: 'A', createdAt: 'x' }] }));
  fs.mkdirSync(path.join(D(), 'users'), { recursive: true });
  fs.writeFileSync(path.join(D(), 'users', 'u-a1.json'), JSON.stringify({ workouts: [], sets: [], state: null, gen: 1 }));
  fs.unlinkSync(path.join(D(), 'history.json'));
  const r = await pending;
  holder.kill();
  assert.strictEqual(r.body.error, 'user_required');
  assert.strictEqual(fs.existsSync(path.join(D(), 'history.json')), false);
});
