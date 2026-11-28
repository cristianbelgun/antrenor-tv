<?php
// Antrenor TV: salvează istoricul antrenamentelor (PHP 7.4+).
//
// Utilizatori (după migrare există data/users.json; fiecare are data/users/<id>.json):
// GET  ?action=users&secret=                     -> {ok, users:[{id,name,createdAt,last}], legacy}
// GET  ?action=all&user=<id>&secret=             -> {ok, workouts, sets, state, gen}
// GET  ?action=music&secret=                     -> {ok, files}  (MP3s în muzica/)
// POST {secret, user, gen, ops:[{kind,data}]}    -> {ok, applied} | 409 {error:'stale', gen}
// POST {secret, action:'addUser'|'renameUser'|'resetUser'|'deleteUser', user:{id,name?}, adoptLegacy?}
//
// Înainte de migrare (doar data/history.json): GET ?action=all și POST {secret, ops} merg ca înainte.

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const MAX_USERS = 8;
const MAX_NAME = 20;
const KEEP_BACKUPS = 10;

function respond($code, $payload)
{
    http_response_code($code);
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
function fail($code, $error, $extra = [])
{
    respond($code, array_merge(['ok' => false, 'error' => $error], $extra));
}

$configFile = __DIR__ . '/config.php';
if (!is_file($configFile)) {
    fail(500, 'missing_config');
}
$config = require $configFile;
$secret = isset($config['secret']) ? (string) $config['secret'] : '';

$dataDir = __DIR__ . '/data';
$legacyFile = $dataDir . '/history.json';
$usersFile = $dataDir . '/users.json';
$usersDir = $dataDir . '/users';
$backupDir = $dataDir . '/backup';

function authorized($given, $secret)
{
    return $secret !== '' && is_string($given) && hash_equals($secret, $given);
}

function emptyHistory()
{
    return ['workouts' => [], 'sets' => [], 'state' => null];
}

// A file that exists but cannot be read or decoded is an error, never "empty":
// treating it as empty would let the next write wipe the data.
function readJsonFile($file, $default)
{
    if (!is_file($file)) {
        return $default;
    }
    $raw = file_get_contents($file);
    $data = json_decode($raw === false ? '' : $raw, true);
    if (!is_array($data)) {
        fail(500, 'corrupt_data');
    }
    return $data;
}
function readHistory($file)
{
    return array_merge(emptyHistory(), readJsonFile($file, emptyHistory()));
}

// Atomic write: full-length temp file, then rename. Optionally keeps a .bak of the previous version.
function writeJsonFile($file, $data, $keepBak)
{
    $dir = dirname($file);
    if (!is_dir($dir) && !mkdir($dir, 0755, true) && !is_dir($dir)) {
        fail(500, 'storage');
    }
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $tmp = $file . '.tmp';
    $written = $json === false ? false : file_put_contents($tmp, $json);
    if ($written !== strlen($json)) {
        @unlink($tmp);
        fail(500, 'storage');
    }
    if ($keepBak && is_file($file)) {
        @copy($file, $file . '.bak');
    }
    if (!rename($tmp, $file)) {
        fail(500, 'storage');
    }
}

function lockData($dataDir)
{
    if (!is_dir($dataDir) && !mkdir($dataDir, 0755, true) && !is_dir($dataDir)) {
        fail(500, 'storage');
    }
    $lock = fopen($dataDir . '/.lock', 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        fail(500, 'storage');
    }
    return $lock;
}

function validOp($op)
{
    if (!is_array($op) || !isset($op['kind'], $op['data']) || !is_array($op['data'])) {
        return false;
    }
    if (!in_array($op['kind'], ['set', 'workout', 'state'], true)) {
        return false;
    }
    if ($op['kind'] === 'state') {
        return true;
    }
    $id = isset($op['data']['id']) ? $op['data']['id'] : null;
    return is_string($id) && $id !== '' && strlen($id) <= 64;
}

// Applies ops to a history; returns how many changed something.
function applyOps(&$h, $ops)
{
    $setIds = [];
    foreach ($h['sets'] as $s) {
        $setIds[$s['id']] = true;
    }
    $applied = 0;
    foreach ($ops as $op) {
        $data = $op['data'];
        if ($op['kind'] === 'set') {
            if (!isset($setIds[$data['id']])) {
                $h['sets'][] = $data;
                $setIds[$data['id']] = true;
                $applied++;
            }
        } elseif ($op['kind'] === 'workout') {
            $found = false;
            foreach ($h['workouts'] as $i => $w) {
                if ($w['id'] === $data['id']) {
                    $found = true;
                    if ($w != $data) {
                        $h['workouts'][$i] = $data;
                        $applied++;
                    }
                    break;
                }
            }
            if (!$found) {
                $h['workouts'][] = $data;
                $applied++;
            }
        } elseif ($h['state'] != $data) {
            $h['state'] = $data;
            $applied++;
        }
    }
    return $applied;
}

function lastFinished($h)
{
    $best = null;
    foreach ($h['workouts'] as $w) {
        if (!empty($w['finishedAt']) && ($best === null || strcmp($w['startedAt'], $best['startedAt']) > 0)) {
            $best = $w;
        }
    }
    return $best === null ? null : ['type' => $best['type'], 'startedAt' => $best['startedAt']];
}

// ---------- users ----------
function validId($id)
{
    return is_string($id) && preg_match('/^[a-z0-9-]{3,40}$/', $id) === 1;
}
function cleanName($name)
{
    $name = is_string($name) ? trim(preg_replace('/\s+/u', ' ', $name)) : '';
    return function_exists('mb_substr') ? mb_substr($name, 0, MAX_NAME, 'UTF-8') : substr($name, 0, MAX_NAME);
}
function nameKey($name)
{
    return function_exists('mb_strtolower') ? mb_strtolower($name, 'UTF-8') : strtolower($name);
}
function nameTaken($users, $name, $exceptId)
{
    foreach ($users as $u) {
        if ($u['id'] !== $exceptId && nameKey($u['name']) === nameKey($name)) {
            return true;
        }
    }
    return false;
}
function findUser($users, $id)
{
    foreach ($users as $i => $u) {
        if ($u['id'] === $id) {
            return $i;
        }
    }
    return -1;
}
function userFile($usersDir, $id)
{
    return $usersDir . '/' . $id . '.json';
}
function backup($backupDir, $id, $h, $label)
{
    $name = $id . '-' . ($label ? $label . '-' : '') . gmdate('Ymd-His') . '-' . substr(uniqid(), -5) . '.json';
    writeJsonFile($backupDir . '/' . $name, $h, false);
    // keep the newest KEEP_BACKUPS for this user
    $mine = [];
    foreach (scandir($backupDir) as $f) {
        if (strpos($f, $id . '-') === 0) {
            $mine[$f] = filemtime($backupDir . '/' . $f) . '-' . $f;
        }
    }
    asort($mine);
    $extra = count($mine) - KEEP_BACKUPS;
    foreach (array_keys($mine) as $f) {
        if ($extra-- <= 0) {
            break;
        }
        @unlink($backupDir . '/' . $f);
    }
}

$migrated = is_file($usersFile);
$method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';

// ---------- GET ----------
if ($method === 'GET') {
    if (!authorized(isset($_GET['secret']) ? $_GET['secret'] : null, $secret)) {
        fail(403, 'unauthorized');
    }
    $action = isset($_GET['action']) ? $_GET['action'] : 'all';
    if ($action === 'music') {
        // Optional MP3s in muzica/ next to the app (top level only, no hidden files).
        $files = [];
        $musicDir = __DIR__ . '/muzica';
        if (is_dir($musicDir)) {
            foreach (scandir($musicDir) as $f) {
                if ($f[0] !== '.' && is_file($musicDir . '/' . $f) && strtolower(substr($f, -4)) === '.mp3') {
                    $files[] = $f;
                }
            }
        }
        sort($files, SORT_STRING);
        respond(200, ['ok' => true, 'files' => $files]);
    }
    if ($action === 'users') {
        $list = readJsonFile($usersFile, ['users' => []]);
        $users = [];
        foreach ($list['users'] as $u) {
            $u['last'] = lastFinished(readHistory(userFile($usersDir, $u['id'])));
            $users[] = $u;
        }
        respond(200, ['ok' => true, 'users' => $users, 'legacy' => !$migrated && is_file($legacyFile)]);
    }
    if (!$migrated) {
        $h = readHistory($legacyFile);
        respond(200, ['ok' => true, 'workouts' => $h['workouts'], 'sets' => $h['sets'], 'state' => $h['state']]);
    }
    $id = isset($_GET['user']) ? $_GET['user'] : null;
    if ($id === null) {
        fail(400, 'user_required');
    }
    $list = readJsonFile($usersFile, ['users' => []]);
    if (!validId($id) || findUser($list['users'], $id) < 0) {
        fail(404, 'unknown_user');
    }
    $h = readHistory(userFile($usersDir, $id));
    respond(200, ['ok' => true, 'workouts' => $h['workouts'], 'sets' => $h['sets'], 'state' => $h['state'],
        'gen' => isset($h['gen']) ? $h['gen'] : 1]);
}

if ($method !== 'POST') {
    fail(405, 'method_not_allowed');
}

// ---------- POST ----------
$raw = file_get_contents('php://input', false, null, 0, 262145);
if ($raw === false || strlen($raw) > 262144) {
    fail(400, 'bad_request');
}
$body = json_decode($raw, true);
if (!is_array($body)) {
    fail(400, 'bad_request');
}
if (!authorized(isset($body['secret']) ? $body['secret'] : null, $secret)) {
    fail(403, 'unauthorized');
}

if (isset($body['action'])) {
    $action = $body['action'];
    $user = isset($body['user']) && is_array($body['user']) ? $body['user'] : [];
    $id = isset($user['id']) ? $user['id'] : null;
    if (!in_array($action, ['addUser', 'renameUser', 'resetUser', 'deleteUser'], true)) {
        fail(400, 'bad_request');
    }
    if (!validId($id)) {
        fail(400, 'bad_id');
    }
    $lock = lockData($dataDir);
    $migrated = is_file($usersFile); // re-check under the lock: another request may have migrated meanwhile
    $list = readJsonFile($usersFile, ['users' => []]);
    $users = $list['users'];
    $at = findUser($users, $id);

    if ($action === 'addUser' || $action === 'renameUser') {
        $name = cleanName(isset($user['name']) ? $user['name'] : '');
        if ($name === '') {
            fail(400, 'name_empty');
        }
        if (nameTaken($users, $name, $action === 'renameUser' ? $id : null)) {
            fail(400, 'name_taken');
        }
        if ($action === 'renameUser') {
            if ($at < 0) {
                fail(404, 'unknown_user');
            }
            $users[$at]['name'] = $name;
            writeJsonFile($usersFile, ['users' => $users], true);
            respond(200, ['ok' => true, 'user' => $users[$at]]);
        }
        if ($at >= 0) {
            fail(400, 'bad_id');
        }
        if (count($users) >= MAX_USERS) {
            fail(400, 'too_many');
        }
        $h = emptyHistory();
        $adopted = !empty($body['adoptLegacy']) && !$migrated && is_file($legacyFile);
        if ($adopted) {
            $h = readHistory($legacyFile);
        }
        $h['gen'] = 1;
        writeJsonFile(userFile($usersDir, $id), $h, false);
        $new = ['id' => $id, 'name' => $name, 'createdAt' => gmdate('Y-m-d\TH:i:s\Z')];
        $users[] = $new;
        writeJsonFile($usersFile, ['users' => $users], true);
        if ($adopted) {
            backup($backupDir, $id, readHistory($legacyFile), 'legacy');
            @unlink($legacyFile);
        }
        respond(200, ['ok' => true, 'user' => $new, 'adopted' => $adopted]);
    }

    if ($at < 0) {
        fail(404, 'unknown_user');
    }
    $file = userFile($usersDir, $id);
    $h = readHistory($file);
    $gen = isset($h['gen']) ? $h['gen'] : 1;
    if ($action === 'resetUser') {
        backup($backupDir, $id, $h, '');
        $empty = emptyHistory();
        $empty['gen'] = $gen + 1;
        writeJsonFile($file, $empty, false);
        respond(200, ['ok' => true, 'gen' => $gen + 1]);
    }
    // deleteUser
    backup($backupDir, $id, $h, 'deleted');
    array_splice($users, $at, 1);
    writeJsonFile($usersFile, ['users' => $users], true);
    @unlink($file);
    respond(200, ['ok' => true]);
}

if (!isset($body['ops']) || !is_array($body['ops'])) {
    fail(400, 'bad_request');
}
foreach ($body['ops'] as $op) {
    if (!validOp($op)) {
        fail(400, 'bad_request');
    }
}

$lock = lockData($dataDir);
$migrated = is_file($usersFile); // re-check under the lock (a migration may have finished while we waited)
if (!$migrated) {
    // Before migration: the single shared history, exactly as before.
    if (isset($body['user'])) {
        fail(404, 'unknown_user');
    }
    $h = readHistory($legacyFile);
    $applied = applyOps($h, $body['ops']);
    if ($applied > 0) {
        writeJsonFile($legacyFile, $h, true);
    }
    respond(200, ['ok' => true, 'applied' => $applied]);
}

$id = isset($body['user']) ? $body['user'] : null;
if ($id === null) {
    fail(400, 'user_required');
}
$list = readJsonFile($usersFile, ['users' => []]);
if (!validId($id) || findUser($list['users'], $id) < 0) {
    fail(404, 'unknown_user');
}
$file = userFile($usersDir, $id);
$h = readHistory($file);
$gen = isset($h['gen']) ? $h['gen'] : 1;
if (!isset($body['gen']) || (int) $body['gen'] !== $gen) {
    fail(409, 'stale', ['gen' => $gen]);
}
$applied = applyOps($h, $body['ops']);
if ($applied > 0) {
    writeJsonFile($file, $h, true);
}
respond(200, ['ok' => true, 'applied' => $applied]);
