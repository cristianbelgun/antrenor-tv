(function (root) {
  var AT = root.AT = root.AT || {};
  var LEGACY_H = 'at.history', LEGACY_O = 'at.outbox';
  function keys(userId) { var p = 'at.u.' + userId + '.'; return { h: p + 'history', o: p + 'outbox', g: p + 'gen' }; }

  function newId() {
    var r = '';
    for (var i = 0; i < 8; i++) r += Math.floor(Math.random() * 36).toString(36);
    return Date.now().toString(36) + '-' + r;
  }

  function emptyHistory() { return { workouts: [], sets: [], state: { firstWorkoutAt: null, progression: {} } }; }

  function readJson(storage, key, fallback) {
    try {
      var v = storage && storage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) { return fallback; }
  }
  function writeJson(storage, key, value) {
    try { if (storage) storage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable */ }
  }

  function upsert(list, item, prefer) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === item.id) {
        list[i] = prefer ? prefer(list[i], item) : item;
        return;
      }
    }
    list.push(item);
  }
  function finishedWins(a, b) { return (a.finishedAt && !b.finishedAt) ? a : b; }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('timeout')); }, ms);
      promise.then(function (v) { clearTimeout(timer); resolve(v); }, function (e) { clearTimeout(timer); reject(e); });
    });
  }

  function create(opts) {
    var storage = opts.storage, fetchFn = opts.fetchFn, url = opts.url, secret = opts.secret || '';
    var userId = opts.userId, K = keys(userId), KEY_H = K.h, KEY_O = K.o;
    var timeoutMs = opts.timeoutMs || 5000;
    var now = opts.now || function () { return new Date(); };
    var flushing = null, again = false;

    var store = {
      online: false,
      userId: userId,
      gen: readJson(storage, K.g, 1) || 1,
      history: emptyHistory(),

      load: function () {
        var local = readJson(storage, KEY_H, null) || emptyHistory();
        local.workouts = local.workouts || []; local.sets = local.sets || [];
        local.state = local.state || { firstWorkoutAt: null, progression: {} };
        var outbox = readJson(storage, KEY_O, []);
        var localStateDirty = outbox.some(function (o) { return o.kind === 'state'; });

        function finish(remote) {
          var h = local;
          if (remote) {
            (remote.workouts || []).forEach(function (w) { upsert(h.workouts, w, function (mine, theirs) { return finishedWins(mine, theirs); }); });
            (remote.sets || []).forEach(function (s) { upsert(h.sets, s, function (mine) { return mine; }); });
            if (remote.state && !localStateDirty) h.state = remote.state;
          }
          var closed = AT.schedule.closeStale(h.workouts, h.sets, now());
          store.history = h;
          closed.forEach(function (w) { store.saveWorkout(w, true); });
          writeJson(storage, KEY_H, h);
          return { history: h, online: store.online };
        }

        if (!secret) { store.online = false; return Promise.resolve(finish(null)); }
        var localGen = readJson(storage, K.g, null);
        return withTimeout(fetchAll(), timeoutMs).then(function (data) {
          if (!data || !data.ok) throw new Error('bad response');
          store.online = true;
          if (localGen !== null && data.gen && data.gen !== localGen) {
            // This user was reset since this device last synced: the server's (empty) history wins,
            // and nothing kept here may be merged back or re-sent.
            local = emptyHistory();
            outbox = [];
            localStateDirty = false;
            clearOutbox();
          }
          setGen(data.gen || 1);
          return finish(data);
        }, function () {
          store.online = false;
          return finish(null);
        });
      },

      saveWorkout: function (w, noFlush) {
        upsert(store.history.workouts, w);
        queue({ kind: 'workout', data: w }, noFlush);
      },
      saveSet: function (s) {
        upsert(store.history.sets, s);
        queue({ kind: 'set', data: s });
      },
      saveState: function (st) {
        store.history.state = st;
        queue({ kind: 'state', data: st });
      },

      flush: function () {
        if (flushing) { again = true; return flushing; }
        var ops = readJson(storage, KEY_O, null);
        if (ops === null) ops = memoryOutbox;
        if (!secret || !ops.length) return Promise.resolve(true);
        var sent = ops.length;
        flushing = fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ secret: secret, user: userId, gen: store.gen, ops: ops })
        }).then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); }).then(function (r) {
          var res = r.body;
          if (r.status === 409 && res && res.error === 'stale') {
            // The user was reset elsewhere: the server wins, our queued data is dropped.
            clearOutbox();
            setGen(res.gen || store.gen);
            return replaceFromServer().then(function () { return true; });
          }
          if (r.status === 404 && res && res.error === 'unknown_user') { clearOutbox(); return false; }
          if (!res || !res.ok) throw new Error('rejected');
          var current = readJson(storage, KEY_O, null);
          if (current === null) current = memoryOutbox;
          var rest = current.slice(sent);
          memoryOutbox = rest;
          writeJson(storage, KEY_O, rest);
          store.online = true;
          return true;
        }).catch(function () {
          store.online = false;
          return false;
        }).then(function (okFlag) {
          flushing = null;
          if (again) { again = false; return store.flush(); }
          return okFlag;
        });
        return flushing;
      }
    };

    function fetchAll() {
      return fetchFn(url + '?action=all&user=' + encodeURIComponent(userId) + '&secret=' + encodeURIComponent(secret), { cache: 'no-store' })
        .then(function (r) { return r.json(); });
    }
    function setGen(g) { store.gen = g; writeJson(storage, K.g, g); }
    function clearOutbox() { memoryOutbox = []; writeJson(storage, KEY_O, []); }
    function replaceFromServer() {
      return withTimeout(fetchAll(), timeoutMs).then(function (data) {
        if (!data || !data.ok) return;
        setGen(data.gen || store.gen);
        store.history = { workouts: data.workouts || [], sets: data.sets || [], state: data.state || { firstWorkoutAt: null, progression: {} } };
        writeJson(storage, KEY_H, store.history);
      }, function () {});
    }

    // Reset this user's workouts: the server first; only when it confirms is the TV copy cleared.
    store.reset = function (api) {
      var wait = flushing ? flushing.then(function () {}, function () {}) : Promise.resolve();
      return wait.then(function () { return api.reset(userId); }).then(function (r) {
        if (!r || !r.ok) return false;
        clearOutbox();
        setGen(r.gen || store.gen + 1);
        store.history = emptyHistory();
        writeJson(storage, KEY_H, store.history);
        return true;
      }, function () { return false; });
    };
    store.counts = function () { return AT.users ? AT.users.counts(store.history) : { workouts: 0, sets: 0 }; };

    var memoryOutbox = [];
    function queue(op, noFlush) {
      var ops = readJson(storage, KEY_O, null);
      if (ops === null) ops = memoryOutbox;
      ops.push(op);
      memoryOutbox = ops;
      writeJson(storage, KEY_O, ops);
      writeJson(storage, KEY_H, store.history);
      if (!noFlush) store.flush();
    }

    return store;
  }

  // Old single-user data (before users existed) moves to the first user.
  function migrateLegacy(storage, userId) {
    var K = keys(userId);
    var h = readJson(storage, LEGACY_H, null), o = readJson(storage, LEGACY_O, null);
    if (h) writeJson(storage, K.h, h);
    if (o) writeJson(storage, K.o, o);
    dropLegacy(storage);
  }
  function dropLegacy(storage) {
    try { if (storage) { storage.removeItem(LEGACY_H); storage.removeItem(LEGACY_O); } } catch (e) { /* ignore */ }
  }
  function hasLegacy(storage) { return !!readJson(storage, LEGACY_H, null) || !!readJson(storage, LEGACY_O, null); }

  // Users list operations. Each resolves with the server JSON or rejects with {code}.
  function usersApi(o) {
    var t = o.timeoutMs || 5000;
    function send(req) {
      return withTimeout(req, t).then(function (r) {
        return r.json().then(function (j) { return j; }, function () { return { ok: false, error: 'bad_response' }; });
      }, function () { throw { code: 'offline' }; }).then(function (j) {
        if (!j || !j.ok) throw { code: (j && j.error) || 'error' };
        return j;
      });
    }
    function post(payload) {
      var body = { secret: o.secret };
      for (var k in payload) body[k] = payload[k];
      return send(Promise.resolve().then(function () {
        return o.fetchFn(o.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) });
      }));
    }
    return {
      list: function () { return send(Promise.resolve().then(function () { return o.fetchFn(o.url + '?action=users&secret=' + encodeURIComponent(o.secret), { cache: 'no-store' }); })); },
      add: function (user, adoptLegacy) { return post({ action: 'addUser', user: user, adoptLegacy: !!adoptLegacy }); },
      rename: function (user) { return post({ action: 'renameUser', user: user }); },
      reset: function (id) { return post({ action: 'resetUser', user: { id: id } }); },
      remove: function (id) { return post({ action: 'deleteUser', user: { id: id } }); }
    };
  }

  AT.store = { newId: newId, create: create, migrateLegacy: migrateLegacy, dropLegacy: dropLegacy, hasLegacy: hasLegacy, usersApi: usersApi };
  if (typeof module === 'object' && module.exports) module.exports = AT.store;
})(typeof window !== 'undefined' ? window : globalThis);
