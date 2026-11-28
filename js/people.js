(function (root) {
  var AT = root.AT = root.AT || {};

  // "People" screens: who trains, names, settings, reset/delete confirmations.
  // Pure like session.js: next(state, action, ctx) -> {state, effects}; the app runs the effects.
  var SETTINGS = ['rename', 'reset', 'delete', 'back'];
  var OFFLINE = 'Fără conexiune la server. Încearcă din nou.';
  var FAILED = 'Nu s-a putut salva. Încearcă din nou.';
  var NAME_ERRORS = { name_empty: 'empty', name_taken: 'taken', too_many: 'many' };

  function U() { return AT.users; }
  function none(p) { return { state: p, effects: [] }; }
  function to(state, effects) { return { state: state, effects: effects || [] }; }
  function enter(id) { return to({ screen: 'enter', userId: id }, [{ type: 'enter', userId: id }]); }
  function firstName(adopt) { return { screen: 'name', mode: 'first', value: '', error: null, adopt: !!adopt }; }

  function pickState(users, lastId) {
    var order = U().order(users), id = U().defaultUserId(users, lastId), f = 0;
    for (var i = 0; i < order.length; i++) if (order[i].id === id) f = i;
    return { screen: 'pick', focus: f };
  }

  function start(users, legacy, lastId) {
    if (!users.length) return firstName(legacy);
    if (users.length === 1) return { screen: 'enter', userId: users[0].id };
    return pickState(users, lastId);
  }

  function nameOf(users, id) {
    for (var i = 0; i < users.length; i++) if (users[i].id === id) return users[i].name;
    return '';
  }
  function move(focus, a, count) {
    if (a === 'LEFT' || a === 'UP') return Math.max(0, focus - 1);
    if (a === 'RIGHT' || a === 'DOWN') return Math.min(count - 1, focus + 1);
    return focus;
  }

  function next(p, action, ctx) {
    var a = action.type, users = ctx.users, cur = ctx.current;
    if (a === 'SWITCH') return to(pickState(users, cur));
    if (a === 'SETTINGS') return to({ screen: 'settings', focus: 0 });

    switch (p.screen) {
      case 'pick': {
        var order = U().order(users), count = order.length + 1;
        var chosen = a === 'PICK' ? action.value : (a === 'OK' ? (p.focus < order.length ? order[p.focus].id : 'new') : null);
        if (chosen === 'new') return to({ screen: 'name', mode: 'new', value: '', error: null });
        if (chosen) return enter(chosen);
        if (a === 'BACK' && cur) return enter(cur);
        return to({ screen: 'pick', focus: move(p.focus, a, count) });
      }

      case 'name': {
        if (a === 'TEXT') return to({ screen: 'name', mode: p.mode, value: String(action.value || ''), error: null, adopt: p.adopt });
        if (a === 'BACK') {
          if (p.mode === 'first') return none(p);
          if (p.mode === 'rename') return to({ screen: 'settings', focus: 0 });
          return to(pickState(users, cur));
        }
        if (a === 'SUBMIT' || a === 'OK') {
          var name = U().cleanName(p.value).slice(0, 20);
          var err = U().validateName(name, users, p.mode === 'rename' ? cur : undefined);
          if (err) return to({ screen: 'name', mode: p.mode, value: p.value, error: err, adopt: p.adopt });
          var eff = p.mode === 'rename'
            ? { type: 'renameUser', id: cur, name: name }
            : { type: 'addUser', name: name, adoptLegacy: p.mode === 'first' && !!p.adopt };
          return to({ screen: 'busy', kind: p.mode === 'rename' ? 'rename' : 'add', back: p }, [eff]);
        }
        return none(p);
      }

      case 'settings': {
        var pick = a === 'PICK' ? action.value : (a === 'OK' ? p.focus : null);
        if (pick === null || pick === undefined) {
          if (a === 'BACK') return enter(cur);
          return to({ screen: 'settings', focus: move(p.focus, a, SETTINGS.length) });
        }
        var item = SETTINGS[pick];
        if (item === 'rename') return to({ screen: 'name', mode: 'rename', value: nameOf(users, cur), error: null });
        if (item === 'reset') return to({ screen: 'confirmReset', focus: 0 });
        if (item === 'delete') return to({ screen: 'confirmDelete', focus: 0 });
        return enter(cur);
      }

      case 'confirmReset':
      case 'confirmDelete': {
        var choice = a === 'PICK' ? action.value : (a === 'OK' ? p.focus : null);
        if (choice === 1) {
          var kind = p.screen === 'confirmReset' ? 'reset' : 'delete';
          return to({ screen: 'busy', kind: kind, back: { screen: 'settings', focus: kind === 'reset' ? 1 : 2 } },
            [{ type: kind === 'reset' ? 'resetUser' : 'deleteUser', id: cur }]);
        }
        if (choice === 0 || a === 'BACK') return to({ screen: 'settings', focus: p.screen === 'confirmReset' ? 1 : 2 });
        if (a === 'LEFT' || a === 'RIGHT' || a === 'UP' || a === 'DOWN') return to({ screen: p.screen, focus: p.focus ? 0 : 1 });
        return none(p);
      }

      case 'offline':
        if (a === 'OK' || a === 'BACK' || a === 'PICK') return to(p.back);
        return none(p);
    }
    return none(p);
  }

  // Applies the server's answer to a "busy" state.
  function done(p, result, ctx) {
    if (!result || !result.ok) {
      var code = result && result.code;
      if (NAME_ERRORS[code] && p.back && p.back.screen === 'name') {
        var b = p.back;
        return to({ screen: 'name', mode: b.mode, value: b.value, error: U().ERR[NAME_ERRORS[code]], adopt: b.adopt });
      }
      return to({ screen: 'offline', message: code === 'offline' ? OFFLINE : FAILED, back: p.back });
    }
    if (p.kind === 'add') return enter(result.user.id);
    if (p.kind === 'delete') {
      var s = start(ctx.users, false, null);
      return s.screen === 'enter' ? enter(s.userId) : to(s);
    }
    return enter(ctx.current);
  }

  AT.people = { start: start, next: next, done: done, SETTINGS: SETTINGS };
  if (typeof module === 'object' && module.exports) module.exports = AT.people;
})(typeof window !== 'undefined' ? window : globalThis);
