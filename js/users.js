(function (root) {
  var AT = root.AT = root.AT || {};
  var MAX_USERS = 8;
  var DAYS = ['duminică', 'luni', 'marți', 'miercuri', 'joi', 'vineri', 'sâmbătă'];
  var ERR = {
    empty: 'Scrie un nume.',
    taken: 'Există deja un utilizator cu numele ăsta.',
    many: 'Poți avea cel mult 8 utilizatori.'
  };

  function cleanName(name) { return String(name || '').replace(/\s+/g, ' ').trim(); }
  function key(name) { return cleanName(name).toLocaleLowerCase('ro'); }

  // exceptId: the user being renamed (their own name is allowed; no count limit).
  function validateName(name, users, exceptId) {
    var n = cleanName(name);
    if (!n) return ERR.empty;
    var k = key(n);
    for (var i = 0; i < users.length; i++) {
      if (users[i].id !== exceptId && key(users[i].name) === k) return ERR.taken;
    }
    if (!exceptId && users.length >= MAX_USERS) return ERR.many;
    return null;
  }

  function order(users) {
    return users.slice().sort(function (a, b) {
      var la = a.last && a.last.startedAt, lb = b.last && b.last.startedAt;
      if (la && lb) return la < lb ? 1 : la > lb ? -1 : 0;
      if (la) return -1;
      if (lb) return 1;
      return (a.createdAt || '') < (b.createdAt || '') ? -1 : 1;
    });
  }

  function defaultUserId(users, lastId) {
    for (var i = 0; i < users.length; i++) if (users[i].id === lastId) return lastId;
    var o = order(users);
    return o.length ? o[0].id : null;
  }

  function lastLabel(last) {
    if (!last) return 'încă niciun antrenament';
    return 'ultimul: ' + DAYS[new Date(last.startedAt).getDay()] + ', ' + last.type;
  }

  function counts(history) {
    var withSets = {}, sets = (history && history.sets) || [];
    sets.forEach(function (s) { withSets[s.workoutId] = true; });
    var w = ((history && history.workouts) || []).filter(function (x) { return withSets[x.id]; }).length;
    return { workouts: w, sets: sets.length };
  }

  AT.users = { MAX_USERS: MAX_USERS, ERR: ERR, cleanName: cleanName, validateName: validateName, order: order,
    defaultUserId: defaultUserId, lastLabel: lastLabel, counts: counts };
  if (typeof module === 'object' && module.exports) module.exports = AT.users;
})(typeof window !== 'undefined' ? window : globalThis);
