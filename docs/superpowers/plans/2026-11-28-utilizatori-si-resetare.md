# Utilizatori și resetare Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Several people share the TV. Each picks a name (no password) and keeps their own workout history. Each user can reset their workouts, with a confirmation; a backup stays on the server.

**Architecture:**
- **Server:** `data/users.json` lists the users, and there is one history file per user (`data/users/<id>.json`, with a `gen` counter bumped on every reset).
- **Storage on the TV:** `js/store.js` becomes per-user (localStorage keys `at.u.<id>.*`, posts carrying `user` + `gen`). A small `usersApi` handles the list operations.
- **Pure logic:** a new `js/users.js` holds name validation, ordering, the default choice and labels.
- **Screens:** a new `js/people.js` holds the "people" screens (picker, name entry, settings, confirmations) as a pure state machine like `session.js`.
- **Wiring:** `app.js` routes between the people flow and the workout session.

**Tech Stack:** Vanilla JS (ES2017 classic scripts), PHP 7.4+, node:test, Playwright (pre-installed).

**Spec:** `docs/superpowers/specs/2026-11-28-utilizatori-si-resetare-design.md`. Earlier specs: `2026-11-25-antrenor-tv-design.md`, `2026-11-25-sunet-si-muzica-design.md`.

## Global Constraints

- Chromium 79+ syntax only, module pattern of existing `js/*.js`. All UI copy in Romanian with diacritics.
- Everything must work by **cursor clicks** (LG web browser), and keys must keep working too. Every action button has `data-act` or `data-pick`.
- Names are 1–20 chars after trimming, unique case-insensitively, at most **8** users. Error copy:
  - `Scrie un nume.`
  - `Există deja un utilizator cu numele ăsta.`
  - `Poți avea cel mult 8 utilizatori.`
- User id: `'u-' + AT.store.newId()`. The server validates it with `^[a-z0-9-]{3,40}$`.
- Offline copy: `Fără conexiune la server. Încearcă din nou.`
- Reset confirm copy: `Se șterg toate cele N antrenamente și M serii ale lui <Nume>. Nu se poate anula.`
- Delete confirm copy: `Se șterge utilizatorul <Nume> și tot istoricul lui. Nu se poate anula.`
- On both confirmations, `Renunță` is focused by default and clicks outside the buttons do nothing.
- Reset order: wait for any flush in progress → server `resetUser` → **only on OK**, clear the local copy and outbox and adopt the new `gen`.
- Backups go to `data/backup/<id>-<YYYYmmdd-HHMMSS>.json` (reset) and `<id>-deleted-<…>.json` (delete). Keep the newest 10 per user.
- Tests: `node --test "test/*.test.js"` and `node test/e2e.spec.js`.

## Review Focus

1. **Reset while sets are still queued** (offline earlier): after reset nothing reappears on the TV or the server. Test: Task 3 `reset clears outbox only after server OK`.
2. **A second device holds old data after a reset:** its posts are refused (409), and it drops its queue and reloads. Test: Task 1 `stale gen is refused`, Task 3 `409 stale drops outbox and reloads`.
3. **Names with diacritics, spaces, or the same name in another case** (`ștefan` vs `Ștefan `). Test: Task 2 `validateName`.
4. **Deleting the user who was last chosen:** the picker falls back to the most recent remaining user. Test: Task 2 `defaultUserId falls back`.
5. **Old local data on a device after migration happened elsewhere:** it is dropped and never posted. Test: Task 3 `dropLegacy`.

---

## File Structure

```
api.php                 MOD  users list/add/rename/reset/delete, per-user all/POST with gen, legacy adoption, backups
js/users.js             NEW  pure: validateName, order, defaultUserId, lastLabel, counts
js/store.js             MOD  per-user keys, user+gen in requests, 409 handling, resetLocal, migrateLegacy, dropLegacy, usersApi
js/people.js            NEW  pure state machine for: pick, name (new/rename/first), settings, confirmReset, confirmDelete
js/ui.js                MOD  render people screens; home shows "<Nume> · schimbă" and "Setări"
js/app.js               MOD  boot: users → (migration | picker | home); routes keys/clicks to people or session
index.html              MOD  script tags users.js, people.js
istoric.html            MOD  user list, at.phoneUser, migration message
test/api-users.test.js  NEW
test/users.test.js      NEW
test/people.test.js     NEW
test/store.test.js      MOD
test/e2e.spec.js        MOD
```

---

### Task 1: Server: users and per-user history

**Files:** Modify `api.php`. Test: create `test/api-users.test.js` (copy the `php -S` harness from `test/api.test.js`). Update `test/api.test.js` so it keeps passing (it exercises the pre-migration/legacy mode).

**Interfaces:**
- Produces:

| Request | Response |
|---|---|
| `GET ?action=users&secret=` | `{ok, users:[{id,name,createdAt,last:{type,startedAt}\|null}], legacy}` |
| `GET ?action=all&user=<id>&secret=` | `{ok, workouts, sets, state, gen}` (404 `unknown_user`) |
| `POST {secret,user,gen,ops}` | `{ok, applied}`; 409 `{ok:false,error:'stale',gen}` if `gen` ≠ the server's; 404 `unknown_user` |
| `POST {secret,action:'addUser',user:{id,name},adoptLegacy?}` | `{ok, user}`; 400 `name_empty` / `name_taken` / `too_many` / `bad_id`. With `adoptLegacy` and `data/history.json` present, that file becomes `data/users/<id>.json` with `gen:1` |
| `POST {secret,action:'renameUser',user:{id,name}}` | `{ok}` / errors as above |
| `POST {secret,action:'resetUser',user:{id}}` | backup, then `{workouts:[],sets:[],state:null,gen:gen+1}` → `{ok, gen}` |
| `POST {secret,action:'deleteUser',user:{id}}` | backup, removes from the list, deletes the file → `{ok}` |

- `last` = the newest workout with `finishedAt` in that user's file.
- `legacy` = `data/history.json` exists and `data/users.json` doesn't.
- Before migration (no `users.json`), the old `action=all` and POST without `user` behave exactly as today. After it, they give 400 `user_required`.
- Name checks: `mb_strlen` after `trim`, compared with `mb_strtolower`.
- All list/file writes happen under the existing `flock`, using a tmp file + `rename`.
- Backups: keep the newest 10 per user id (delete older ones by filename sort).

- [ ] **Step 1: Write failing tests:**
  - `legacy flag`: `GET users` gives `legacy:true, users:[]` when only `history.json` exists.
  - `addUser adopts legacy`: the old history is readable via `action=all&user=` with `gen:1`, `history.json` is gone, and `GET users` gives `legacy:false`.
  - `name rules`: `'  '` → `name_empty`; `'cristian'` after `'Cristian'` → `name_taken`; a 9th user → `too_many`; id `'../x'` → `bad_id`; `'Ștefan'` with diacritics is accepted.
  - `per-user posts`: a set posted for A is not visible for B.
  - `stale gen is refused`: post with `gen:1` after a reset gives 409 `{error:'stale', gen:2}`, and nothing is written.
  - `reset makes a backup and empties`: one backup file appears in `data/backup/`, and the user's history is empty with `gen` 2.
  - `delete removes user and file`.
  - `backups keep 10`: 12 resets leave 10 files.
  - `last workout in list`.
  - `user_required after migration`.
- [ ] **Step 2: Run** `node --test test/api-users.test.js` and expect FAIL.
- [ ] **Step 3: Implement** in `api.php`.
- [ ] **Step 4: Run** `node --test test/api-users.test.js test/api.test.js` and `php -l api.php`. Expect PASS and no syntax errors.
- [ ] **Step 5: Commit** `feat: server-side users and per-user history`

### Task 2: Pure user helpers

**Files:** Create `js/users.js`. Test: `test/users.test.js`.

**Interfaces:**
- Produces `AT.users`:
  - `validateName(name, users, exceptId?) -> null | 'Scrie un nume.' | 'Există deja un utilizator cu numele ăsta.' | 'Poți avea cel mult 8 utilizatori.'`. The limit applies only when `exceptId` is absent (a new user).
  - `cleanName(name) -> string`: trims and collapses inner whitespace.
  - `order(users) -> users`: sorted by `last.startedAt` desc; users without `last` go after them, by `createdAt` asc.
  - `defaultUserId(users, lastId) -> id|null`: `lastId` if present in `users`, else `order(users)[0].id`, else null.
  - `lastLabel(last) -> string`: `'ultimul: miercuri, A'` (weekday from `startedAt`, local time) or `'încă niciun antrenament'`.
  - `counts(history) -> {workouts, sets}`: counts workouts that have at least one set, and all sets.

- [ ] **Step 1: Write failing tests:**
  - `validateName`: empty/space → empty error; `'ștefan'` vs an existing `'Ștefan '` → taken; rename to its own name with `exceptId` → null; 8 existing + new → too many; 21 chars → treated as 20 (cleanName cuts to 20)? No: **`validateName` returns `'Scrie un nume.'` for empty only, and the input field has `maxlength=20`**. So assert that a 21-char name is accepted by `validateName` after `cleanName(...).slice(0,20)` in the caller; the test only checks that `cleanName('  a   b ') === 'a b'`.
  - `order` / `defaultUserId falls back` when `lastId` was deleted.
  - `lastLabel` for 2026-11-25 (Wednesday) type A → `'ultimul: miercuri, A'`.
  - `counts`.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** and expect PASS.
- [ ] **Step 5: Commit** `feat: user helpers`

### Task 3: Per-user store and users API client

**Files:** Modify `js/store.js`. Test: `test/store.test.js` (update existing tests to pass `userId:'u-1'`; add new ones).

**Interfaces:**
- Consumes: Task 1 API.
- Produces:
  - `AT.store.create({storage, fetchFn, url, secret, userId, timeoutMs?, now?})`:
    - keys `at.u.<userId>.history` and `at.u.<userId>.outbox`;
    - `load()` GETs `action=all&user=`, keeps `store.gen`;
    - `flush()` posts `{secret,user,gen,ops}`. On 409 `stale` it clears the outbox, sets `gen` from the response and calls `load()` again (the server wins). On 404 `unknown_user` it clears the outbox.
  - `store.reset(api) -> Promise<boolean>`: awaits any in-flight flush, calls `api.reset(userId)`, and only on `{ok}` empties history and outbox (also in storage) and sets `gen`. Resolves false on failure without touching anything.
  - `store.counts()`: via `AT.users.counts`.
  - `AT.store.migrateLegacy(storage, userId)`: moves `at.history` / `at.outbox` into the user's keys and removes the old ones.
  - `AT.store.dropLegacy(storage)`: removes `at.history` / `at.outbox`.
  - `AT.store.usersApi({fetchFn, url, secret, timeoutMs})` returns `{ list(), add(user, adoptLegacy), rename(user), reset(id), remove(id) }`. Each returns a Promise of the parsed JSON. It rejects with `{code:'offline'}` on network error or timeout, and with `{code: body.error}` on `ok:false`.

- [ ] **Step 1: Write failing tests:**
  - `per-user keys`: two stores with different `userId` on one storage don't see each other's sets.
  - `posts carry user and gen`.
  - `409 stale drops outbox and reloads`: the store's history after a reload equals the server's.
  - `reset clears outbox only after server OK`: with a rejecting api, the outbox and history are unchanged and the result is `false`. With OK, both are empty, `gen` is updated, and a later `flush` posts nothing.
  - `migrateLegacy` moves keys.
  - `dropLegacy` removes them, and a following `create(...).load()` + `flush()` never posts the dropped sets.
  - `usersApi offline` rejects `{code:'offline'}`.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `node --test "test/*.test.js"` and expect PASS.
- [ ] **Step 5: Commit** `feat: per-user store, reset and users api client`

### Task 4: People screens state machine

**Files:** Create `js/people.js`. Test: `test/people.test.js`.

**Interfaces:**
- Consumes: `AT.users`
- Produces `AT.people`:
  - `start(users, legacy, lastId) -> PState`:
    - `{screen:'name', mode:'first'}` when there are no users;
    - `{screen:'enter', userId}` for exactly 1 user;
    - otherwise `{screen:'pick', focus:<index of defaultUserId in order(users)>}`.
  - `next(p: PState, action, ctx) -> {state, effects}` with `action` = `{type:'OK'|'UP'|'DOWN'|'LEFT'|'RIGHT'|'BACK'|'PICK'|'TEXT'|'SUBMIT'|'SETTINGS'|'SWITCH', value?}` and `ctx = {users, current, counts}`.
    - Screens: `pick`, `name` (`mode: 'first'|'new'|'rename'`, `value`, `error`), `settings` (focus over 4 items), `confirmReset`, `confirmDelete` (focus 0 = `Renunță`), `busy`, `offline` (message + back to the previous screen on OK).
    - Effects:
      - `{type:'enter', userId}`
      - `{type:'addUser', name, adoptLegacy}`
      - `{type:'renameUser', id, name}`
      - `{type:'resetUser', id}`
      - `{type:'deleteUser', id}`
  - Transitions:
    - `pick`:
      - LEFT/RIGHT move focus over users + the trailing "+ Utilizator nou";
      - OK or `PICK value` → `enter`, or `name/new`.
    - `name`:
      - `TEXT` sets `value`;
      - `SUBMIT` validates (`validateName`) and either shows `error` or emits add/rename (→ `busy`);
      - BACK → `pick` (or `settings` for rename; no BACK on `first`).
    - `SETTINGS` (from home) → `settings`. Its items are `Redenumește`, `Resetează antrenamentele`, `Șterge utilizatorul`, `Înapoi`; OK on each goes to `name/rename`, `confirmReset`, `confirmDelete`, `enter`.
    - `confirmReset` / `confirmDelete`:
      - LEFT/RIGHT toggle focus;
      - OK on focus 1 emits reset/delete (→ `busy`);
      - OK on focus 0 or BACK → `settings`;
      - a generic click (OK from an outside click) is **not** delivered here: `app.js` sends OK only from buttons on these screens.
    - `SWITCH` (from home) → `pick`.
  - `done(p, result)`: applies a server result to `busy`:
    - `{ok:true, kind:'add', user}` → `enter` the new user;
    - `{ok:true, kind:'rename'|'reset'}` → `enter` current;
    - `{ok:true, kind:'delete'}` → `pick` or `name/first`;
    - `{ok:false, code:'offline'}` → `offline`;
    - `{ok:false, code:'name_taken'|...}` → back to `name` with the matching error copy.

- [ ] **Step 1: Write failing tests:**
  - `start` cases.
  - Focus defaults to the last user.
  - Typing + submitting an empty name shows `Scrie un nume.`
  - Rename BACK returns to settings.
  - `confirmReset` OK with the default focus does **not** emit a reset.
  - RIGHT then OK emits `{type:'resetUser', id}`.
  - `done` offline → `offline`, and OK → back to `settings`.
  - `done` `name_taken` → `name` with the error.
  - Delete of the only user → `name/first`.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** and expect PASS.
- [ ] **Step 5: Commit** `feat: people screens state machine`

### Task 5: UI and app wiring

**Files:** Modify `js/ui.js`, `js/app.js`, `index.html`, `css/app.css`. Test: `test/e2e.spec.js`. Update the fake api in e2e to the new protocol: the users list, per-user `all`, the POST with `user`/`gen`, and the actions.

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces:
  - **`AT.ui.renderPeople(root, p, users, current)`**: renders the people screens.
    - Pick buttons have `data-pick="<id>"` and `data-pick="new"`, with name + `lastLabel`.
    - The name screen has `<input id="name" maxlength="20" autocomplete="off">` plus buttons `Salvează` (`data-act="SUBMIT"`) and `Înapoi`. Titles:
      - first: `Cum te cheamă?`
      - new: `Utilizator nou`
      - rename: `Nume nou`
    - The settings list has `data-act` buttons.
    - Confirmations: the spec copy plus `Renunță` / `Da, șterge tot` (danger color).
    - The offline message.
  - **Home:** top line `<Nume> · schimbă` (`data-act="SWITCH"`) and a `Setări` button (`data-act="SETTINGS"`).
  - **`app.js` boot:**
    1. `usersApi.list()`; offline → `at.users`.
    2. If `legacy` and no users → the first-name flow with `adoptLegacy:true`. After OK, `AT.store.migrateLegacy(storage, id)`.
    3. If not legacy and users exist and `at.history` exists → `AT.store.dropLegacy`.
    4. Then `people.start`. `enter` creates the store for that user, saves `at.lastUser`, `boot()`s the session home as today.
  - **Routing:** while `p.screen` is set, keys and clicks go to `people.next`. While in the session, `SETTINGS`/`SWITCH` from home leave the session. On confirm screens a click outside a button is ignored.
  - **The midnight reboot** keeps the current user.

- [ ] **Step 1: Write failing e2e scenarios:**
  - `first start migrates`:
    - fake server in legacy mode with 1 finished A workout;
    - the page shows `Cum te cheamă?`;
    - type `Cristian`, click Salvează;
    - home shows `Cristian · schimbă`, `Antrenamentul B` and the old workout's values under "Ultima dată";
    - `localStorage` has `at.u.<id>.history` and no `at.history`.
  - `picker with two users`:
    - users Cristian (last Wed A) and Maria (none);
    - the buttons show `ultimul: miercuri, A` and `încă niciun antrenament`;
    - click Maria → home `Maria · schimbă`, `Antrenamentul A`.
  - `reset needs confirmation and clears`:
    - Setări → Resetează antrenamentele → the text includes `Se șterg toate cele 1 antrenamente`;
    - press Enter (default focus) → back in settings, nothing reset;
    - again → click `Da, șterge tot` → home shows `Antrenamentul A`, `Săptămâna 1`;
    - the fake server got `resetUser`.
  - `reset offline changes nothing`: the fake server aborts → `Fără conexiune la server. Încearcă din nou.`, and the history is unchanged.
  - `add user cursor only`: + Utilizator nou → type Ana → Salvează → home `Ana · schimbă`. A duplicate `ana` shows `Există deja un utilizator cu numele ăsta.`
  - Keep all existing scenarios passing; seed them with one existing user in the fake server.
- [ ] **Step 2: Run** `node test/e2e.spec.js` and expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `node --test "test/*.test.js"` and `node test/e2e.spec.js` and expect PASS. Look at the picker and confirm screenshots.
- [ ] **Step 5: Commit** `feat: user picker, settings and reset on the TV`

### Task 6: Phone history page, docs, release

**Files:** Modify `istoric.html`, `docs/configurare.md`. Test: `test/e2e.spec.js` (phone scenario).

- [ ] **Step 1: Update the failing e2e phone scenario:**
  - after the key, a `<select id="user">` lists the users and the page shows the chosen user's history;
  - switching shows the other user's;
  - in legacy mode it shows `Deschide aplicația pe televizor o dată ca să termini actualizarea.`
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement**, plus a docs section „7. Utilizatori și resetare” (how to switch, reset, and where backups are: `data/backup/`).
- [ ] **Step 4: Run** both test commands and expect PASS.
- [ ] **Step 5: Release:**
  - `bash scripts/build-zip.sh <key>`;
  - `php -S` smoke: `action=users` gives `legacy:true` on a copy holding a `history.json`;
  - commit `feat: per-user phone history; docs` and push `main`.
