const test = require('node:test');
const assert = require('node:assert');
const U = require('../js/users.js');

const u = (id, name, last, createdAt) => ({ id, name, last: last || null, createdAt: createdAt || '2026-11-01T10:00:00Z' });

test('validateName', () => {
  const users = [u('a', 'Ștefan '), u('b', 'Maria')];
  assert.strictEqual(U.validateName('   ', users), 'Scrie un nume.');
  assert.strictEqual(U.validateName('ștefan', users), 'Există deja un utilizator cu numele ăsta.');
  assert.strictEqual(U.validateName('ȘTEFAN', users, 'a'), null);
  assert.strictEqual(U.validateName('Ana', users), null);
  const eight = []; for (let i = 0; i < 8; i++) eight.push(u('u' + i, 'N' + i));
  assert.strictEqual(U.validateName('Nouă', eight), 'Poți avea cel mult 8 utilizatori.');
  assert.strictEqual(U.validateName('N9', eight, 'u1'), null);
});

test('cleanName', () => {
  assert.strictEqual(U.cleanName('  a   b '), 'a b');
});

test('order and defaultUserId falls back', () => {
  const list = [
    u('old', 'Old', { type: 'A', startedAt: '2026-11-20T18:00:00Z' }),
    u('none2', 'N2', null, '2026-11-05T00:00:00Z'),
    u('new', 'New', { type: 'B', startedAt: '2026-11-27T18:00:00Z' }),
    u('none1', 'N1', null, '2026-11-02T00:00:00Z')
  ];
  assert.deepStrictEqual(U.order(list).map(x => x.id), ['new', 'old', 'none1', 'none2']);
  assert.strictEqual(U.defaultUserId(list, 'old'), 'old');
  assert.strictEqual(U.defaultUserId(list, 'deleted'), 'new');
  assert.strictEqual(U.defaultUserId([], 'x'), null);
});

test('lastLabel', () => {
  assert.strictEqual(U.lastLabel({ type: 'A', startedAt: new Date(2026, 10, 25, 18).toISOString() }), 'ultimul: miercuri, A');
  assert.strictEqual(U.lastLabel(null), 'încă niciun antrenament');
});

test('counts', () => {
  const h = { workouts: [{ id: 'w1' }, { id: 'w2' }, { id: 'empty' }], sets: [{ workoutId: 'w1' }, { workoutId: 'w1' }, { workoutId: 'w2' }] };
  assert.deepStrictEqual(U.counts(h), { workouts: 2, sets: 3 });
});
