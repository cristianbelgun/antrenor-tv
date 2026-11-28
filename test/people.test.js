const test = require('node:test');
const assert = require('node:assert');
require('../js/users.js');
const P = require('../js/people.js');

const users = [
  { id: 'u-c', name: 'Cristian', last: { type: 'A', startedAt: '2026-11-25T18:00:00Z' } },
  { id: 'u-m', name: 'Maria', last: null, createdAt: '2026-11-26T10:00:00Z' }
];
const ctx = (over) => Object.assign({ users, current: 'u-c', counts: { workouts: 3, sets: 30 } }, over || {});
const act = (p, type, value, c) => P.next(p, { type, value }, c || ctx());

test('start', () => {
  assert.deepStrictEqual(P.start([], true, null), { screen: 'name', mode: 'first', value: '', error: null, adopt: true });
  assert.deepStrictEqual(P.start([users[0]], false, null), { screen: 'enter', userId: 'u-c' });
  assert.strictEqual(P.start(users, false, 'u-m').focus, 1);
  assert.strictEqual(P.start(users, false, 'gone').focus, 0);
});

test('pick: move and choose, or add new', () => {
  let r = act(P.start(users, false, 'u-c'), 'RIGHT');
  assert.strictEqual(r.state.focus, 1);
  r = act(r.state, 'OK');
  assert.deepStrictEqual(r.effects, [{ type: 'enter', userId: 'u-m' }]);
  r = act(P.start(users, false, 'u-c'), 'PICK', 'new');
  assert.deepStrictEqual([r.state.screen, r.state.mode], ['name', 'new']);
  r = act(r.state, 'BACK');
  assert.strictEqual(r.state.screen, 'pick');
});

test('name: empty shows error, valid emits addUser', () => {
  let p = { screen: 'name', mode: 'new', value: '', error: null };
  let r = act(p, 'SUBMIT');
  assert.strictEqual(r.state.error, 'Scrie un nume.');
  assert.deepStrictEqual(r.effects, []);
  r = act(act(r.state, 'TEXT', '  Ana  ').state, 'SUBMIT');
  assert.deepStrictEqual(r.effects, [{ type: 'addUser', name: 'Ana', adoptLegacy: false }]);
  assert.strictEqual(r.state.screen, 'busy');
  const none = ctx({ users: [], current: null });
  const first = act(act(P.start([], true, null), 'TEXT', 'Cristian', none).state, 'SUBMIT', undefined, none);
  assert.deepStrictEqual(first.effects, [{ type: 'addUser', name: 'Cristian', adoptLegacy: true }]);
  assert.strictEqual(act(P.start([], true, null), 'BACK', undefined, none).state.screen, 'name', 'no way back on first start');
});

test('settings: rename prefilled, BACK returns to settings', () => {
  let r = act({ screen: 'enter', userId: 'u-c' }, 'SETTINGS');
  assert.deepStrictEqual([r.state.screen, r.state.focus], ['settings', 0]);
  r = act(r.state, 'OK');
  assert.deepStrictEqual([r.state.screen, r.state.mode, r.state.value], ['name', 'rename', 'Cristian']);
  r = act(r.state, 'BACK');
  assert.strictEqual(r.state.screen, 'settings');
  r = act(act(r.state, 'PICK', 0).state, 'SUBMIT');
  assert.deepStrictEqual(r.effects, [{ type: 'renameUser', id: 'u-c', name: 'Cristian' }]);
});

test('confirm reset: default focus does not reset; RIGHT then OK does', () => {
  let r = act({ screen: 'settings', focus: 1 }, 'OK');
  assert.deepStrictEqual([r.state.screen, r.state.focus], ['confirmReset', 0]);
  const cancel = act(r.state, 'OK');
  assert.deepStrictEqual([cancel.state.screen, cancel.effects], ['settings', []]);
  r = act(act(r.state, 'RIGHT').state, 'OK');
  assert.deepStrictEqual(r.effects, [{ type: 'resetUser', id: 'u-c' }]);
  assert.strictEqual(r.state.screen, 'busy');
  const viaClick = act({ screen: 'confirmDelete', focus: 0 }, 'PICK', 1);
  assert.deepStrictEqual(viaClick.effects, [{ type: 'deleteUser', id: 'u-c' }]);
});

test('switch from home goes to the picker', () => {
  assert.strictEqual(act({ screen: 'enter', userId: 'u-c' }, 'SWITCH').state.screen, 'pick');
});

test('done: offline, name taken, success, delete of the only user', () => {
  const busy = act(act({ screen: 'settings', focus: 1 }, 'OK').state, 'RIGHT').state;
  const r1 = act(busy, 'OK');
  let d = P.done(r1.state, { ok: false, code: 'offline' }, ctx());
  assert.strictEqual(d.state.screen, 'offline');
  assert.strictEqual(d.state.message, 'Fără conexiune la server. Încearcă din nou.');
  assert.strictEqual(act(d.state, 'OK').state.screen, 'settings');
  const add = act(act({ screen: 'name', mode: 'new', value: '' }, 'TEXT', 'Ana').state, 'SUBMIT').state;
  d = P.done(add, { ok: false, code: 'name_taken' }, ctx());
  assert.deepStrictEqual([d.state.screen, d.state.error], ['name', 'Există deja un utilizator cu numele ăsta.']);
  d = P.done(add, { ok: true, user: { id: 'u-a', name: 'Ana' } }, ctx());
  assert.deepStrictEqual(d.effects, [{ type: 'enter', userId: 'u-a' }]);
  const del = act({ screen: 'confirmDelete', focus: 1 }, 'OK').state;
  d = P.done(del, { ok: true }, ctx({ users: [] }));
  assert.deepStrictEqual([d.state.screen, d.state.mode], ['name', 'first']);
  d = P.done(del, { ok: true }, ctx({ users: [users[1]] }));
  assert.deepStrictEqual(d.effects, [{ type: 'enter', userId: 'u-m' }]);
  const reset = act(act({ screen: 'confirmReset', focus: 0 }, 'RIGHT').state, 'OK').state;
  d = P.done(reset, { ok: true }, ctx());
  assert.deepStrictEqual(d.effects, [{ type: 'enter', userId: 'u-c' }]);
});
