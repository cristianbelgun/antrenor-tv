// End-to-end smoke test: drives a whole Workout A with the keyboard (like the TV remote).
// Run: node test/e2e.spec.js
const { chromium } = require('playwright');
const assert = require('assert');
const http = require('http'), fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'test-results');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function serve() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

// Fake server speaking the users protocol (see api.php). By default there is one user, "Cristian" (u-me).
function fakeApi(page, state) {
  state.ops = state.ops || []; state.sets = state.sets || []; state.calls = state.calls || [];
  if (!state.users) state.users = state.legacy ? [] : [{ id: 'u-me', name: 'Cristian', createdAt: '2026-11-01T10:00:00Z' }];
  state.files = state.files || {};
  if (state.remote && !state.legacy) state.files['u-me'] = Object.assign({ workouts: [], sets: [], state: null, gen: 1 }, state.remote);
  const file = id => (state.files[id] = state.files[id] || { workouts: [], sets: [], state: null, gen: 1 });
  const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const lastOf = f => { const w = f.workouts.filter(x => x.finishedAt).sort((a, b) => a.startedAt < b.startedAt ? 1 : -1)[0]; return w ? { type: w.type, startedAt: w.startedAt } : null; };
  return page.route('**/api.php*', async route => {
    const req = route.request();
    if (state.offline) return route.abort();
    if (req.method() === 'POST') {
      const body = JSON.parse(req.postData());
      state.calls.push(body.action || 'ops');
      if (body.secret !== 'k') return json(route, 403, { ok: false, error: 'unauthorized' });
      if (body.action) {
        const u = body.user || {};
        if (body.action === 'addUser') {
          if (state.users.some(x => x.name.toLowerCase() === String(u.name).trim().toLowerCase())) return json(route, 400, { ok: false, error: 'name_taken' });
          const nu = { id: u.id, name: u.name.trim(), createdAt: new Date().toISOString() };
          state.users.push(nu);
          const adopted = !!(body.adoptLegacy && state.legacyHistory && !state.adoptRace);
          state.files[u.id] = adopted ? Object.assign({ gen: 1 }, state.legacyHistory) : { workouts: [], sets: [], state: null, gen: 1 };
          state.legacy = false;
          if (state.dropAddResponse) { state.dropAddResponse = false; return route.abort(); }
          return json(route, 200, { ok: true, user: nu, adopted });
        }
        if (body.action === 'renameUser') { state.users.find(x => x.id === u.id).name = u.name; return json(route, 200, { ok: true }); }
        if (body.action === 'resetUser') { const g = file(u.id).gen + 1; state.files[u.id] = { workouts: [], sets: [], state: null, gen: g }; return json(route, 200, { ok: true, gen: g }); }
        if (body.action === 'deleteUser') { state.users = state.users.filter(x => x.id !== u.id); delete state.files[u.id]; return json(route, 200, { ok: true }); }
      }
      const f = file(body.user);
      if (body.gen !== f.gen) return json(route, 409, { ok: false, error: 'stale', gen: f.gen });
      body.ops.forEach(o => {
        state.ops.push(o);
        if (o.kind === 'set' && !state.sets.some(s => s.id === o.data.id)) { state.sets.push(o.data); f.sets.push(o.data); }
        if (o.kind === 'workout') { f.workouts = f.workouts.filter(w => w.id !== o.data.id).concat([o.data]); }
        if (o.kind === 'state') f.state = o.data;
      });
      return json(route, 200, { ok: true, applied: body.ops.length });
    }
    if (state.forbidGet) return json(route, 403, { ok: false, error: 'unauthorized' });
    const q = new URL(req.url()).searchParams;
    if (q.get('action') === 'music') return json(route, 200, { ok: true, files: [] });
    if (q.get('action') === 'users') return json(route, 200, { ok: true, legacy: !!state.legacy, users: state.users.map(u => Object.assign({}, u, { last: lastOf(file(u.id)) })) });
    const f = file(q.get('user'));
    return json(route, 200, Object.assign({ ok: true }, f));
  });
}

async function press(page, key) { await page.keyboard.press(key); await page.clock.runFor(600); }
async function text(page) { return page.locator('#app').innerText(); }
async function screen(page) { return page.locator('#app').getAttribute('data-screen'); }
async function shot(page, name) { await page.screenshot({ path: path.join(OUT, name + '.png') }); }

async function workoutA(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const api = { ops: [], sets: [] };
  await fakeApi(page, api);
  await page.clock.install({ time: new Date('2026-11-25T18:00:00') });
  await page.addInitScript(() => { window.AT = window.AT || {}; window.AT.config = { secret: 'k' }; });
  await page.goto(base + '/index.html');
  await page.waitForSelector('#app[data-screen="home"]');
  assert.match(await text(page), /Antrenamentul A/);
  await shot(page, 'e2e-1-home');

  await press(page, 'Enter');
  assert.strictEqual(await screen(page), 'warmup');
  assert.match(await text(page), /6:00|5:59/);
  await shot(page, 'e2e-2-warmup');
  await press(page, 'Enter');
  assert.strictEqual(await screen(page), 'exercise');
  let t = await text(page);
  assert.match(t, /Genuflexiuni cu gantera/);
  assert.match(t, /Seria 1 din 2/);
  assert.match(t, /Ultima dată: —/);
  await shot(page, 'e2e-3-exercise');

  await press(page, 'Enter');
  assert.strictEqual(await screen(page), 'log');
  await press(page, 'ArrowUp');
  assert.match(await text(page), /13/);
  await shot(page, 'e2e-4-log');
  await press(page, 'Enter');
  assert.strictEqual(await screen(page), 'rest');
  assert.match(await text(page), /Pauză/i);
  await shot(page, 'e2e-5-rest');
  await page.clock.runFor(91000);
  assert.strictEqual(await screen(page), 'exercise');
  assert.match(await text(page), /Seria 2 din 2/);

  let guard = 0;
  while ((await screen(page)) !== 'summary' && guard++ < 60) {
    const s = await screen(page);
    if (s === 'exercise') {
      await press(page, 'Enter');
      if ((await screen(page)) === 'plank') {
        await shot(page, 'e2e-6-plank');
        await page.clock.runFor(39400);
        await press(page, 'Enter');
        assert.strictEqual(await screen(page), 'log');
        assert.match(await text(page), /40/);
      }
    } else if (s === 'log' || s === 'rest') {
      await press(page, 'Enter');
    } else throw new Error('unexpected screen ' + s);
  }
  await page.clock.runFor(1000);
  assert.strictEqual(await screen(page), 'summary');
  assert.match(await text(page), /Primul antrenament A/);
  assert.strictEqual(await page.evaluate(() => AT.audio.state().mode), 'off', 'music stops on summary');
  await shot(page, 'e2e-7-summary');

  await page.waitForFunction(() => { try { return JSON.parse(localStorage.getItem('at.u.u-me.outbox')).length === 0; } catch (e) { return false; } });
  assert.strictEqual(api.sets.length, 12, 'server received 12 sets');
  assert.strictEqual(new Set(api.sets.map(s => s.id)).size, 12);
  assert.deepStrictEqual(errors, []);
  await page.close();
}

async function offlineBanner(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.route('**/api.php*', route => route.abort());
  // A TV that has been used before keeps the list of users, so it can train offline.
  await page.addInitScript(() => {
    window.AT = window.AT || {}; window.AT.config = { secret: 'k' };
    localStorage.setItem('at.users', JSON.stringify([{ id: 'u-me', name: 'Cristian' }]));
    localStorage.setItem('at.lastUser', JSON.stringify('u-me'));
  });
  await page.goto(base + '/index.html');
  await page.waitForSelector('#app[data-screen="home"]', { timeout: 15000 });
  assert.match(await page.locator('body').innerText(), /Fără conexiune, salvez pe televizor/);
  await page.close();
}

async function firstStartOffline(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.route('**/api.php*', route => route.abort());
  await page.addInitScript(() => { window.AT = window.AT || {}; window.AT.config = { secret: 'k' }; });
  await page.goto(base + '/index.html');
  await page.waitForSelector('#app[data-screen="offline"]', { timeout: 15000 });
  assert.match(await page.locator('body').innerText(), /Fără conexiune la server\. Încearcă din nou\./);
  await page.close();
}

async function historyPage(browser, base) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const api = { ops: [], sets: [], remote: {
    workouts: [{ id: 'w1', type: 'A', startedAt: '2026-11-25T18:00:00.000Z', finishedAt: '2026-11-25T18:44:00.000Z' }],
    sets: [
      { id: 's1', workoutId: 'w1', type: 'A', exerciseId: 'pushup', exerciseName: 'Flotări', setIndex: 1, value: 12, unit: 'reps', method: 0, at: '2026-11-25T18:10:00.000Z' },
      { id: 's2', workoutId: 'w1', type: 'A', exerciseId: 'pushup', exerciseName: 'Flotări', setIndex: 2, value: 11, unit: 'reps', method: 0, at: '2026-11-25T18:13:00.000Z' },
      { id: 's3', workoutId: 'w1', type: 'A', exerciseId: 'plank', exerciseName: 'Plank', setIndex: 1, value: 40, unit: 'seconds', method: 0, at: '2026-11-25T18:40:00.000Z' }
    ], state: null } };
  api.users = [{ id: 'u-me', name: 'Cristian', createdAt: '2026-11-01T00:00:00Z' }, { id: 'u-m', name: 'Maria', createdAt: '2026-11-02T00:00:00Z' }];
  api.files = { 'u-m': { workouts: [{ id: 'm1', type: 'B', startedAt: '2026-11-24T18:00:00.000Z', finishedAt: '2026-11-24T18:30:00.000Z' }],
    sets: [{ id: 'ms1', workoutId: 'm1', type: 'B', exerciseId: 'reverse-lunge', exerciseName: 'Fandări înapoi', setIndex: 1, value: 10, unit: 'reps', method: 0, at: '2026-11-24T18:05:00.000Z' }], state: null, gen: 1 } };
  await fakeApi(page, api);
  await page.goto(base + '/istoric.html');
  await page.fill('#key', 'k');
  await page.click('#go');
  await page.waitForSelector('.workout');
  const t = await page.locator('body').innerText();
  assert.match(t, /Flotări/);
  assert.match(t, /12 · 11/);
  assert.match(t, /40 s/);
  assert.match(t, /miercuri, 25 noiembrie/);
  // a second user: pick her from the list
  assert.deepStrictEqual(await page.locator('#user option').allInnerTexts(), ['Cristian', 'Maria']);
  await page.selectOption('#user', 'u-m');
  await page.waitForFunction(() => /Fandări înapoi/.test(document.body.innerText));
  assert.doesNotMatch(await page.locator('body').innerText(), /Flotări/);
  assert.strictEqual(await page.evaluate(() => localStorage.getItem('at.phoneUser')), 'u-m');
  await page.selectOption('#user', 'u-me');
  await page.waitForFunction(() => /Flotări/.test(document.body.innerText));
  await page.screenshot({ path: path.join(OUT, 'e2e-8-istoric.png') });
  // a wrong key shows an error and asks again
  api.forbidGet = true;
  await page.evaluate(() => { localStorage.setItem('at.secret', 'bad'); });
  await page.reload();
  await page.waitForSelector('#key');
  assert.match(await page.locator('body').innerText(), /Cheie greșită/);
  await page.close();
}

async function historyPageLegacy(browser, base) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await fakeApi(page, { legacy: true });
  await page.goto(base + '/istoric.html');
  await page.fill('#key', 'k');
  await page.click('#go');
  await page.waitForFunction(() => /Deschide aplicația pe televizor o dată ca să termini actualizarea\./.test(document.body.innerText));
  await page.close();
}

async function outboxOnLoad(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const api = { ops: [], sets: [] };
  await fakeApi(page, api);
  await page.addInitScript(() => {
    window.AT = window.AT || {}; window.AT.config = { secret: 'k' };
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('at.u.u-me.outbox', JSON.stringify([{ kind: 'set', data: { id: 'offline-1', workoutId: 'w', exerciseId: 'pushup', setIndex: 1, value: 9, at: '2026-11-25T18:00:00.000Z' } }]));
    }
  });
  await page.goto(base + '/index.html');
  await page.waitForSelector('#app[data-screen="home"]');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('at.u.u-me.outbox') || '[1]').length === 0, null, { timeout: 5000 });
  assert.deepStrictEqual(api.sets.map(x => x.id), ['offline-1']);
  await page.close();
}

async function heldOk(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const api = { ops: [], sets: [] };
  await fakeApi(page, api);
  await page.clock.install({ time: new Date('2026-11-25T18:00:00') });
  await page.addInitScript(() => { window.AT = window.AT || {}; window.AT.config = { secret: 'k' }; });
  await page.goto(base + '/index.html');
  await page.waitForSelector('#app[data-screen="home"]');
  await press(page, 'Enter'); await press(page, 'Enter'); await press(page, 'Enter');
  assert.strictEqual(await screen(page), 'log');
  await page.keyboard.down('Enter');           // first press: saves, goes to rest
  for (let i = 0; i < 30; i++) {               // auto-repeat while held
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, which: 13, repeat: true, bubbles: true })));
    await page.clock.runFor(50);
  }
  await page.keyboard.up('Enter');
  assert.strictEqual(await screen(page), 'rest');
  await page.clock.runFor(1000);
  const sets = await page.evaluate(() => JSON.parse(localStorage.getItem('at.u.u-me.history')).sets.length);
  assert.strictEqual(sets, 1);
  await page.close();
}

async function midnight(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await fakeApi(page, { ops: [], sets: [] });
  await page.clock.install({ time: new Date('2026-11-25T23:59:50') });
  await page.addInitScript(() => {
    window.AT = window.AT || {}; window.AT.config = { secret: 'k' };
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('at.u.u-me.history', JSON.stringify({
        workouts: [{ id: 'w', type: 'A', startedAt: new Date(2026, 10, 25, 23, 30).toISOString(), finishedAt: null }],
        sets: [{ id: 's', workoutId: 'w', type: 'A', exerciseId: 'goblet-squat', setIndex: 1, value: 12, unit: 'reps', method: 0, at: new Date(2026, 10, 25, 23, 40).toISOString() }],
        state: { firstWorkoutAt: null, progression: {} } }));
    }
  });
  await page.goto(base + '/index.html');
  await page.waitForSelector('#app[data-screen="home"]');
  assert.match(await text(page), /Continuă antrenamentul A/);
  await page.clock.runFor(20000);
  await page.waitForFunction(() => /Joi, 26 noiembrie/.test(document.getElementById('app').innerText), null, { timeout: 5000 });
  const t = await text(page);
  assert.doesNotMatch(t, /Continuă/);
  assert.match(t, /Antrenamentul B|Azi: recuperare/);
  await page.close();
}

async function soundScenario(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await fakeApi(page, { ops: [], sets: [] });
  await page.clock.install({ time: new Date('2026-11-25T18:00:00') });
  await page.addInitScript(() => {
    window.AT = window.AT || {}; window.AT.config = { secret: 'k' };
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('at.u.u-me.history', JSON.stringify({ workouts: [], sets: [],
        state: { firstWorkoutAt: '2026-11-05T18:00:00.000Z', progression: { 'goblet-squat': { level: 1, extraSets: 0 } } } }));
    }
  });
  await page.goto(base + '/index.html');
  await page.waitForSelector('#app[data-screen="home"]');
  assert.match(await text(page), /Muzică: 60% · schimbi din ▲▼ în timpul seriei/);
  assert.strictEqual(await page.evaluate(() => AT.audio.state().mode), 'off', 'no music on home');

  await press(page, 'Enter');
  assert.strictEqual(await page.evaluate(() => AT.audio.state().mode), 'play', 'music on warm-up');
  await press(page, 'Enter');
  assert.strictEqual(await screen(page), 'exercise');
  assert.match(await text(page), /Ritm: jos 3 s · sus 1 s/);
  // Audio time is real time (the page clock is faked), so let both run together for ~4 s.
  for (let i = 0; i < 40; i++) { await page.clock.runFor(100); await page.waitForTimeout(100); }
  const ticks = await page.evaluate(() => AT.audio.events.filter(e => e.type === 'tick'));
  assert.ok(ticks.length >= 3, 'ticks: ' + ticks.length);
  assert.strictEqual(ticks[0].accent, true);
  await page.screenshot({ path: path.join(OUT, 'e2e-9-ritm.png') });

  // If the TV suspends audio, the next key press brings it back.
  await page.evaluate(() => AT.audio._ctx().suspend());
  await page.waitForFunction(() => AT.audio._ctx().state === 'suspended');
  await press(page, 'ArrowUp');
  await page.waitForFunction(() => AT.audio._ctx().state === 'running', null, { timeout: 3000 });
  assert.strictEqual(await page.locator('#vol').innerText(), '♪ 70%');
  assert.strictEqual(await page.evaluate(() => localStorage.getItem('at.music')), '70');

  await press(page, 'Enter');                       // to the log screen
  assert.strictEqual(await screen(page), 'log');
  assert.strictEqual(await page.evaluate(() => AT.audio.state().tempo), false, 'tempo stops when leaving exercise');
  await press(page, 'Enter');                       // rest
  assert.strictEqual(await page.evaluate(() => AT.audio.state().mode), 'rest');
  await page.clock.runFor(91000);
  const cues = await page.evaluate(() => AT.audio.events.filter(e => e.type === 'cue').map(e => e.kind));
  assert.deepStrictEqual(cues.slice(-4), ['short', 'short', 'short', 'long']);
  assert.deepStrictEqual(errors, []);
  await page.close();
}

// The LG web browser turns the remote's arrows into a moving cursor and OK into a click:
// the page gets no key events at all. Everything must work by clicking.
async function cursorOnly(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await fakeApi(page, { ops: [], sets: [] });
  await page.clock.install({ time: new Date('2026-11-25T18:00:00') });
  await page.addInitScript(() => { window.AT = window.AT || {}; window.AT.config = { secret: 'k' }; });
  await page.goto(base + '/index.html');
  await page.waitForSelector('#app[data-screen="home"]');
  const tap = async (sel) => { await page.click(sel); await page.clock.runFor(600); };

  await tap('.btn.on');
  assert.strictEqual(await screen(page), 'warmup');
  assert.strictEqual(await page.evaluate(() => AT.audio.state().ctx), true, 'a click starts the sound');
  assert.strictEqual(await page.evaluate(() => AT.audio.state().mode), 'play');

  await tap('[data-act="OK"]');
  assert.strictEqual(await screen(page), 'exercise');
  await tap('[data-act="UP"]');
  assert.strictEqual(await page.locator('#vol').innerText(), '♪ 70%');
  await tap('[data-act="RIGHT"]');
  assert.match(await text(page), /Exercițiul 2 din 6/);
  await tap('[data-act="LEFT"]');
  await tap('[data-act="OK"]');
  assert.strictEqual(await screen(page), 'log');
  await tap('[data-act="UP"]');
  assert.match(await page.locator('.stepper .n').innerText(), /^13$/);
  await tap('[data-act="OK"]');
  assert.strictEqual(await screen(page), 'rest');
  await tap('[data-act="UP"]');
  assert.match(await text(page), /1:4[0-5]/);
  await tap('[data-act="OK"]');
  assert.strictEqual(await screen(page), 'exercise');
  await tap('[data-act="BACK"]');
  assert.strictEqual(await screen(page), 'confirmExit');
  await tap('[data-act="BACK"]');
  assert.strictEqual(await screen(page), 'exercise');
  await page.screenshot({ path: path.join(OUT, 'e2e-10-cursor.png') });
  assert.deepStrictEqual(errors, []);
  await page.close();
}

async function tvPage(browser, base, api, init) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page._errors = [];
  page.on('pageerror', e => page._errors.push(e.message));
  await fakeApi(page, api);
  await page.clock.install({ time: new Date('2026-11-28T18:00:00') });
  await page.addInitScript(init || (() => { window.AT = window.AT || {}; window.AT.config = { secret: 'k' }; }));
  await page.goto(base + '/index.html');
  return page;
}
async function tap(page, sel) { await page.click(sel); await page.clock.runFor(600); }

async function firstStartMigrates(browser, base) {
  const api = { legacy: true, legacyHistory: {
    workouts: [{ id: 'w1', type: 'A', startedAt: '2026-11-25T18:00:00.000Z', finishedAt: '2026-11-25T18:40:00.000Z' }],
    sets: [{ id: 's1', workoutId: 'w1', type: 'A', exerciseId: 'rdl', exerciseName: 'Îndreptări românești', setIndex: 1, value: 13, unit: 'reps', method: 0, at: '2026-11-25T18:05:00.000Z' }],
    state: { firstWorkoutAt: '2026-11-25T18:05:00.000Z', progression: {} } } };
  const page = await tvPage(browser, base, api, () => {
    window.AT = window.AT || {}; window.AT.config = { secret: 'k' };
    if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('at.history', '{"workouts":[],"sets":[],"state":null}'); }
  });
  await page.waitForSelector('#app[data-screen="name"]');
  assert.match(await text(page), /Cum te cheamă\?/);
  await page.fill('#name', 'Cristian');
  await tap(page, '[data-act="SUBMIT"]');
  await page.waitForSelector('#app[data-screen="home"]');
  const t = await text(page);
  assert.match(t, /Cristian · schimbă/);
  assert.match(t, /Antrenamentul B/);
  assert.match(t, /13/);
  const keys = await page.evaluate(() => Object.keys(localStorage));
  assert.ok(keys.some(k => /^at\.u\.u-.+\.history$/.test(k)), keys.join(','));
  assert.ok(!keys.includes('at.history'));
  assert.deepStrictEqual(page._errors, []);
  await page.close();
}

async function adoptRaceDropsOldData(browser, base) {
  // The list said "legacy", but another device migrated first: our old local data must not go to the new user.
  const api = { legacy: true, legacyHistory: { workouts: [], sets: [], state: null }, adoptRace: true };
  const page = await tvPage(browser, base, api, () => {
    window.AT = window.AT || {}; window.AT.config = { secret: 'k' };
    if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1');
      localStorage.setItem('at.history', JSON.stringify({ workouts: [], sets: [{ id: 'ghost', workoutId: 'g', exerciseId: 'rdl', setIndex: 1, value: 9, at: 'x' }], state: null }));
      localStorage.setItem('at.outbox', JSON.stringify([{ kind: 'set', data: { id: 'ghost', workoutId: 'g', exerciseId: 'rdl', setIndex: 1, value: 9, at: 'x' } }])); }
  });
  await page.waitForSelector('#app[data-screen="name"]');
  await page.fill('#name', 'Ana');
  await tap(page, '[data-act="SUBMIT"]');
  await page.waitForSelector('#app[data-screen="home"]');
  await page.clock.runFor(2000);
  const keys = await page.evaluate(() => Object.keys(localStorage));
  assert.ok(!keys.includes('at.history') && !keys.includes('at.outbox'));
  assert.ok(!api.sets.some(x => x.id === 'ghost'), 'old data never posted');
  const hist = await page.evaluate(() => Object.keys(localStorage).filter(k => /\.history$/.test(k)).map(k => localStorage.getItem(k)).join(''));
  assert.ok(hist.indexOf('ghost') < 0);
  await page.close();
}

async function adoptResponseLost(browser, base) {
  // The server migrates, but its answer never reaches the TV: on retry the TV finds itself in the list and finishes.
  const api = { legacy: true, dropAddResponse: true, legacyHistory: { workouts: [], sets: [], state: null } };
  const page = await tvPage(browser, base, api, () => {
    window.AT = window.AT || {}; window.AT.config = { secret: 'k' };
    if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1');
      localStorage.setItem('at.history', JSON.stringify({ workouts: [], sets: [{ id: 'mine', workoutId: 'w', exerciseId: 'rdl', setIndex: 1, value: 11, at: 'x' }], state: null }));
      localStorage.setItem('at.outbox', JSON.stringify([{ kind: 'set', data: { id: 'mine', workoutId: 'w', exerciseId: 'rdl', setIndex: 1, value: 11, at: 'x' } }])); }
  });
  await page.waitForSelector('#app[data-screen="name"]');
  await page.fill('#name', 'Cristian');
  await tap(page, '[data-act="SUBMIT"]');
  await page.waitForSelector('#app[data-screen="home"]', { timeout: 15000 });
  assert.match(await text(page), /Cristian · schimbă/);
  await page.clock.runFor(2000);
  await page.waitForFunction(() => !localStorage.getItem('at.outbox'));
  assert.ok(api.sets.some(x => x.id === 'mine'), 'unsent set reached the server under the new user');
  await page.close();
}

async function resetWithQueueThenReload(browser, base) {
  // Sets queued while offline, reset done from another device, then this TV reloads: nothing comes back.
  const api = { files: { 'u-me': { workouts: [], sets: [], state: null, gen: 2 } } };
  const page = await tvPage(browser, base, api, () => {
    window.AT = window.AT || {}; window.AT.config = { secret: 'k' };
    localStorage.setItem('at.u.u-me.gen', '1');
    localStorage.setItem('at.u.u-me.history', JSON.stringify({ workouts: [{ id: 'w0', type: 'A', startedAt: '2026-11-27T18:00:00.000Z', finishedAt: '2026-11-27T18:40:00.000Z' }], sets: [{ id: 'old', workoutId: 'w0', exerciseId: 'rdl', setIndex: 1, value: 12, at: 'x' }], state: null }));
    localStorage.setItem('at.u.u-me.outbox', JSON.stringify([{ kind: 'set', data: { id: 'old', workoutId: 'w0', exerciseId: 'rdl', setIndex: 1, value: 12, at: 'x' } }]));
  });
  await page.waitForSelector('#app[data-screen="home"]');
  await page.clock.runFor(2000);
  assert.match(await text(page), /Antrenamentul A/);
  assert.strictEqual(api.sets.length, 0, 'nothing re-posted');
  assert.strictEqual(api.files['u-me'].sets.length, 0);
  await page.close();
}

async function pickerTwoUsers(browser, base) {
  const api = { users: [{ id: 'u-c', name: 'Cristian', createdAt: '2026-11-01T00:00:00Z' }, { id: 'u-m', name: 'Maria', createdAt: '2026-11-02T00:00:00Z' }],
    files: { 'u-c': { workouts: [{ id: 'w1', type: 'A', startedAt: new Date(2026, 10, 25, 18).toISOString(), finishedAt: new Date(2026, 10, 25, 18, 40).toISOString() }],
      sets: [{ id: 's1', workoutId: 'w1', exerciseId: 'rdl', setIndex: 1, value: 12, at: 'x' }], state: null, gen: 1 } } };
  const page = await tvPage(browser, base, api);
  await page.waitForSelector('#app[data-screen="pick"]');
  const t = await text(page);
  assert.match(t, /Cine se antrenează azi\?/);
  assert.match(t, /ultimul: miercuri, A/);
  assert.match(t, /încă niciun antrenament/);
  await page.screenshot({ path: path.join(OUT, 'e2e-11-pick.png') });
  await tap(page, '[data-pick="u-m"]');
  await page.waitForSelector('#app[data-screen="home"]');
  assert.match(await text(page), /Maria · schimbă/);
  assert.match(await text(page), /Antrenamentul A/);
  await tap(page, '[data-act="SWITCH"]');
  assert.strictEqual(await screen(page), 'pick');
  assert.deepStrictEqual(page._errors, []);
  await page.close();
}

async function resetFlow(browser, base) {
  const api = { files: { 'u-me': { workouts: [{ id: 'w1', type: 'A', startedAt: '2026-11-25T18:00:00.000Z', finishedAt: '2026-11-25T18:40:00.000Z' }],
    sets: [{ id: 's1', workoutId: 'w1', exerciseId: 'rdl', setIndex: 1, value: 12, at: 'x' }], state: { firstWorkoutAt: '2026-11-01T18:00:00.000Z', progression: {} }, gen: 1 } } };
  const page = await tvPage(browser, base, api);
  await page.waitForSelector('#app[data-screen="home"]');
  assert.match(await text(page), /Antrenamentul B/);
  await tap(page, '[data-act="SETTINGS"]');
  assert.strictEqual(await screen(page), 'settings');
  await tap(page, '[data-pick="1"]');
  assert.strictEqual(await screen(page), 'confirmReset');
  assert.match(await text(page), /Se șterg toate cele 1 antrenamente și 1 serii ale lui Cristian\. Nu se poate anula\./);
  await page.screenshot({ path: path.join(OUT, 'e2e-12-confirm.png') });
  await page.mouse.click(960, 200); await page.clock.runFor(600);         // a click beside the buttons does nothing
  assert.strictEqual(await screen(page), 'confirmReset');
  await page.keyboard.press('Enter'); await page.clock.runFor(600);        // default focus is "Renunță"
  assert.strictEqual(await screen(page), 'settings');
  assert.ok(!api.calls.includes('resetUser'));
  await tap(page, '[data-pick="1"]');
  await tap(page, '[data-pick="1"]');                                       // "Da, șterge tot"
  await page.waitForSelector('#app[data-screen="home"]');
  assert.ok(api.calls.includes('resetUser'));
  const t = await text(page);
  assert.match(t, /Antrenamentul A/);
  assert.match(t, /Săptămâna 1/);
  assert.strictEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('at.u.u-me.history')).sets.length), 0);
  assert.deepStrictEqual(page._errors, []);
  await page.close();
}

async function resetOffline(browser, base) {
  const api = { files: { 'u-me': { workouts: [], sets: [{ id: 's1', workoutId: 'w1', exerciseId: 'rdl', setIndex: 1, value: 12, at: 'x' }], state: null, gen: 1 } } };
  const page = await tvPage(browser, base, api);
  await page.waitForSelector('#app[data-screen="home"]');
  await tap(page, '[data-act="SETTINGS"]');
  await tap(page, '[data-pick="1"]');
  api.offline = true;
  await tap(page, '[data-pick="1"]');
  await page.waitForSelector('#app[data-screen="offline"]', { timeout: 8000 });
  assert.match(await text(page), /Fără conexiune la server\. Încearcă din nou\./);
  assert.strictEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('at.u.u-me.history')).sets.length), 1);
  await page.close();
}

async function addUserCursor(browser, base) {
  const api = {};
  const page = await tvPage(browser, base, api);
  await page.waitForSelector('#app[data-screen="home"]');
  await tap(page, '[data-act="SWITCH"]');
  await tap(page, '[data-pick="new"]');
  assert.strictEqual(await screen(page), 'name');
  assert.match(await text(page), /Utilizator nou/);
  await page.fill('#name', 'cristian');
  await tap(page, '[data-act="SUBMIT"]');
  assert.match(await text(page), /Există deja un utilizator cu numele ăsta\./);
  await page.fill('#name', 'Ana');
  await tap(page, '[data-act="SUBMIT"]');
  await page.waitForSelector('#app[data-screen="home"]');
  assert.match(await text(page), /Ana · schimbă/);
  assert.strictEqual(api.users.length, 2);
  assert.deepStrictEqual(page._errors, []);
  await page.close();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const srv = await serve();
  const base = 'http://127.0.0.1:' + srv.address().port;
  const browser = await chromium.launch();
  let failed = false;
  for (const [name, fn] of [['workout A end to end', workoutA], ['offline banner', offlineBanner], ['first start offline asks to retry', firstStartOffline], ['phone history page', historyPage], ['phone history before migration', historyPageLegacy], ['outbox flushed on load', outboxOnLoad], ['held OK saves one set', heldOk], ['home rolls over at midnight', midnight], ['sound: music, tempo, volume, cues', soundScenario], ['cursor only (LG browser)', cursorOnly], ['first start migrates', firstStartMigrates], ['picker with two users', pickerTwoUsers], ['reset needs confirmation and clears', resetFlow], ['reset offline changes nothing', resetOffline], ['add user cursor only', addUserCursor], ['adopt race drops old data', adoptRaceDropsOldData], ['adopt response lost is recovered', adoptResponseLost], ['reset elsewhere, queue, reload', resetWithQueueThenReload]]) {
    try { await fn(browser, base); console.log('ok -', name); }
    catch (e) { failed = true; console.log('not ok -', name, '\n', e && e.stack || e); }
  }
  await browser.close(); srv.close();
  process.exit(failed ? 1 : 0);
})();
