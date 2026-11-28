(function (root) {
  var AT = root.AT, doc = root.document;
  var app = doc.getElementById('app'), stage = doc.querySelector('.tv');
  var s = null, store = null, lastKey = '', lastKeyAt = 0, loadedDay = '', audioReady = false;
  // People flow (who trains, names, settings, reset): `people` is set while one of those screens shows.
  var people = null, users = [], current = null;

  function fit() {
    var w = Math.min(root.innerWidth, root.innerHeight * 16 / 9);
    stage.style.width = w + 'px';
    stage.style.height = (w * 9 / 16) + 'px';
    doc.documentElement.style.fontSize = (w / 100) + 'px';
  }
  fit();
  root.addEventListener('resize', fit);

  var storage = null;
  try { storage = root.localStorage; } catch (e) { storage = null; }
  var secret = (AT.config && AT.config.secret) || '';
  var fetchFn = root.fetch ? root.fetch.bind(root) : function () { return Promise.reject(new Error('no fetch')); };
  var api = AT.store.usersApi({ fetchFn: fetchFn, url: 'api.php', secret: secret });

  function readLocal(k, fallback) { try { var v = storage && storage.getItem(k); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }
  function writeLocal(k, v) { try { if (storage) storage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  function removeLocal(k) { try { if (storage) storage.removeItem(k); } catch (e) { /* ignore */ } }

  function ctx() { return { history: store.history, newId: AT.store.newId }; }
  function pctx() { return { users: users, current: current, counts: store ? store.counts() : { workouts: 0, sets: 0 } }; }
  function currentName() {
    for (var i = 0; i < users.length; i++) if (users[i].id === current) return users[i].name;
    return '';
  }

  // Re-render only when something visible changed (screen, state object, or the shown second).
  function draw(force) {
    if (people) {
      if (force) AT.ui.renderPeople(app, people, users, current, pctx().counts);
      return;
    }
    if (!s) return;
    var now = new Date();
    var k = s.screen + '|' + Math.floor(now.getTime() / 1000) + '|' + store.online;
    if (!force && k === lastKey) return;
    lastKey = k;
    AT.ui.setUser(currentName());
    AT.ui.render(app, s, store.history, store.online, now, fig);
  }

  // Sound follows the screen; the tempo (ticks + figure) restarts each time an exercise screen is entered.
  var fig = null, figKey = '';
  function syncSound(prev) {
    AT.audio.setScene(s ? s.screen : 'home');
    var key = s && s.screen === 'exercise' ? s.exIds[s.exIndex] : '';
    var entered = key && (!prev || prev.screen !== 'exercise' || figKey !== key);
    if (!key && figKey) { AT.audio.stopTempo(); fig = null; }
    if (entered) {
      var t = AT.tempo.forExercise(key, AT.progression.level(key, store.history.state));
      AT.audio.stopTempo();
      fig = t ? { tempo: t, startAt: AT.audio.startTempo(t) } : null;
    }
    figKey = key;
  }

  // ---------- people flow ----------
  function showPeople(p) {
    if (p.screen === 'enter') { enterUser(p.userId); return; }
    people = p;
    AT.audio.setScene('home');
    draw(true);
  }

  function peopleAction(action) {
    var r = AT.people.next(people, action, pctx());
    if (action.type === 'TEXT') { people = r.state; return; } // keep typing focus: no re-render
    runPeopleEffects(r);
  }

  function finish(result) { runPeopleEffects(AT.people.done(people, result, pctx())); }

  function runPeopleEffects(r) {
    var effects = r.effects;
    if (r.state.screen === 'enter' && !effects.length) { enterUser(r.state.userId); return; }
    people = r.state;
    draw(true);
    effects.forEach(function (e) {
      if (e.type === 'enter') enterUser(e.userId);
      else if (e.type === 'addUser') {
        var id = 'u-' + AT.store.newId();
        // Remember the id first: if the answer is lost, the next start can still finish the migration.
        if (e.adoptLegacy) writeLocal('at.migratingTo', id);
        api.add({ id: id, name: e.name }, e.adoptLegacy).then(function (res) {
          users.push(res.user);
          writeLocal('at.users', users);
          if (e.adoptLegacy) {
            // Old local data goes to this user only if the server really gave them the old history.
            if (res.adopted) AT.store.migrateLegacy(storage, res.user.id); else AT.store.dropLegacy(storage);
            removeLocal('at.migratingTo');
          }
          finish({ ok: true, user: res.user });
        }, function (err) {
          if (e.adoptLegacy) { startPeople(); return; } // ask the server what really happened
          finish({ ok: false, code: err && err.code });
        });
      } else if (e.type === 'renameUser') {
        api.rename({ id: e.id, name: e.name }).then(function () {
          users.forEach(function (u) { if (u.id === e.id) u.name = e.name; });
          writeLocal('at.users', users);
          finish({ ok: true });
        }, function (err) { finish({ ok: false, code: err && err.code }); });
      } else if (e.type === 'resetUser') {
        store.reset(api).then(function (ok) {
          if (ok) users.forEach(function (u) { if (u.id === e.id) u.last = null; });
          finish(ok ? { ok: true } : { ok: false, code: 'offline' });
        });
      } else if (e.type === 'deleteUser') {
        api.remove(e.id).then(function () {
          users = users.filter(function (u) { return u.id !== e.id; });
          writeLocal('at.users', users);
          ['history', 'outbox', 'gen'].forEach(function (k) { removeLocal('at.u.' + e.id + '.' + k); });
          if (readLocal('at.lastUser', null) === e.id) removeLocal('at.lastUser');
          current = null;
          store = null;
          finish({ ok: true });
        }, function (err) { finish({ ok: false, code: err && err.code }); });
      }
    });
  }

  function enterUser(id) {
    people = null;
    current = id;
    writeLocal('at.lastUser', id);
    store = AT.store.create({ storage: storage, fetchFn: fetchFn, url: 'api.php', secret: secret, userId: id });
    s = null;
    return boot();
  }

  // Who trains: from the server, or the TV's copy of the list when offline.
  function startPeople() {
    if (!secret) { // local-only mode (no server key): one implicit user
      users = [{ id: 'u-local', name: 'Eu' }];
      return enterUser('u-local');
    }
    return api.list().then(function (res) {
      users = res.users || [];
      writeLocal('at.users', users);
      var pending = readLocal('at.migratingTo', null);
      if (pending) {
        var mine = users.some(function (u) { return u.id === pending; });
        if (mine) { AT.store.migrateLegacy(storage, pending); writeLocal('at.lastUser', pending); }
        if (mine || !res.legacy) removeLocal('at.migratingTo');
      }
      if (!res.legacy && users.length && AT.store.hasLegacy(storage)) AT.store.dropLegacy(storage);
      showPeople(AT.people.start(users, !!res.legacy, readLocal('at.lastUser', null)));
    }, function () {
      users = readLocal('at.users', []);
      if (!users.length) {
        showPeople({ screen: 'offline', message: 'Fără conexiune la server. Încearcă din nou.', back: { screen: 'retry' } });
        return;
      }
      showPeople(AT.people.start(users, false, readLocal('at.lastUser', null)));
    });
  }

  // ---------- input ----------
  function dispatch(type, value) {
    if (people) {
      if (people.screen === 'offline' && people.back && people.back.screen === 'retry') { if (type === 'OK') startPeople(); return; }
      if (type === 'TICK') return;
      peopleAction({ type: type, value: value });
      return;
    }
    if (!s) return;
    if (type === 'SWITCH' || type === 'SETTINGS') {
      showPeople(AT.people.next({ screen: 'enter', userId: current }, { type: type }, pctx()).state);
      return;
    }
    var r = AT.session.next(s, { type: type, now: new Date() }, ctx());
    AT.ui.runEffects(r.effects, store);
    var changed = r.state !== s, prev = s;
    s = r.state;
    if (changed) syncSound(prev);
    if (changed || type !== 'TICK') draw(true); else draw(false);
  }

  var wakeLock = null;
  function keepAwake() {
    try {
      if (root.navigator.wakeLock && !wakeLock) {
        root.navigator.wakeLock.request('screen').then(function (l) {
          wakeLock = l;
          l.addEventListener('release', function () { wakeLock = null; });
        }, function () {});
      }
    } catch (e) { /* optional */ }
  }
  doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'visible') keepAwake(); });

  doc.addEventListener('keydown', function (e) {
    lastKeyAt = Date.now();
    var typing = e.target && e.target.id === 'name';
    if (typing) { // the name field keeps its keys; Enter submits it
      if ((e.keyCode || e.which) === 13) { e.preventDefault(); dispatch('TEXT', e.target.value); dispatch('SUBMIT'); }
      return;
    }
    var a = AT.ui.keyToAction(e);
    if (!a) return;
    wakeAudio();
    keepAwake();
    dispatch(a.type);
  });
  // Any gesture may start the sound: the LG web browser sends clicks, not keys.
  function wakeAudio() {
    AT.audio.init(); // also resumes audio the TV may have suspended
    if (!audioReady) {
      audioReady = true;
      AT.audio.loadPlaylist(root.fetch ? root.fetch.bind(root) : null, secret);
    }
  }
  doc.addEventListener('mousedown', wakeAudio, true);
  doc.addEventListener('touchstart', wakeAudio, true);

  app.addEventListener('input', function (e) {
    if (people && e.target && e.target.id === 'name') dispatch('TEXT', e.target.value);
  });

  app.addEventListener('click', function (e) {
    if (Date.now() - lastKeyAt < 300) return; // the remote's OK can also fire a click
    wakeAudio();
    var pick = e.target.closest ? e.target.closest('[data-pick]') : null;
    var act = e.target.closest ? e.target.closest('[data-act]') : null;
    if (people) {
      // People screens react only to their buttons: a stray click must never confirm a reset.
      if (pick) {
        var v = pick.getAttribute('data-pick');
        dispatch('PICK', /^\d+$/.test(v) ? Number(v) : v);
      } else if (act) {
        if (act.getAttribute('data-act') === 'SUBMIT') { var inp = doc.getElementById('name'); if (inp) dispatch('TEXT', inp.value); }
        dispatch(act.getAttribute('data-act'));
      }
      return;
    }
    if (act && s) { dispatch(act.getAttribute('data-act')); return; }
    var b = e.target.closest ? e.target.closest('[data-focus]') : null;
    if (b && s && s.screen === 'home') {
      s.focus = Number(b.getAttribute('data-focus'));
      dispatch('OK');
    } else if (s && s.screen !== 'home') {
      dispatch('OK');
    }
  });

  // (Re)loads the current user's history, closes workouts left open on earlier days and shows home.
  function boot() {
    var mine = store;
    return store.load().then(function () {
      if (store !== mine || people) return; // the user changed meanwhile
      loadedDay = new Date().toDateString();
      s = AT.session.home(store.history, new Date());
      syncSound(null);
      draw(true);
      store.flush(); // send anything saved while offline
    });
  }

  Promise.resolve(startPeople()).then(function () {
    setInterval(function () {
      if (!s || people) return;
      if (new Date().toDateString() !== loadedDay && (s.screen === 'home' || s.screen === 'summary')) {
        loadedDay = new Date().toDateString();
        boot();
        return;
      }
      dispatch('TICK');
    }, 250);
    setInterval(function () { if (store) store.flush(); }, 60000);
  });
})(window);
