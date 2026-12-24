<?php
/* Employee Monitor v2 — PHP server (shared hosting route).
   Same API as server/index.js (Node). Open source, MIT License.
   Requirements: PHP 8.0+, PDO MySQL/MariaDB. Run install.php once. */
declare(strict_types=1);
error_reporting(E_ALL & ~E_DEPRECATED);
ini_set('display_errors', '0');
date_default_timezone_set('UTC');

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Api-Key');
header('Access-Control-Allow-Methods: GET,POST,PUT,DELETE,OPTIONS');
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') { http_response_code(204); exit; }

/* ---------- request path: /api/... via .htaccess, PATH_INFO, or ?__path= ---------- */
$path = $_GET['__path'] ?? ($_SERVER['PATH_INFO'] ?? '');
if (!$path) {
    $uri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
    $pos = strpos($uri, '/api/');
    $path = $pos !== false ? substr($uri, $pos) : $uri;
    if (preg_match('#/api\.php$#', $path)) $path = '/';
}
$path = '/' . trim($path, '/');
if ($path !== '/') $path = rtrim($path, '/');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function send_json(int $code, $obj): void {
    http_response_code($code);
    header('Content-Type: application/json');
    echo json_encode($obj);
    exit;
}
function err(int $code, string $msg): void { send_json($code, ['error' => $msg]); }
function now_iso(): string { return gmdate('Y-m-d\TH:i:s.000\Z'); }
function today_str(): string { return gmdate('Y-m-d'); }
function is_email($e): bool { return (bool)preg_match('/^[^\s@]+@[^\s@]+\.[^\s@]+$/', (string)$e); }
function is_date($d): bool { return (bool)preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$d); }
function b64url(string $s): string { return rtrim(strtr(base64_encode($s), '+/', '-_'), '='); }
function b64url_dec(string $s): string { return base64_decode(strtr($s, '-_', '+/')) ?: ''; }

/* ---------- config + database ---------- */
$configFile = __DIR__ . '/config.php';
if (!file_exists($configFile)) {
    if ($path === '/api/health') send_json(503, ['ok' => false, 'error' => 'Not installed. Open install.php first.']);
    err(503, 'Not installed. Open install.php first.');
}
$CFG = require $configFile;
try {
    if (!empty($CFG['db_dsn'])) { // sqlite, used by automated tests
        $db = new PDO($CFG['db_dsn']);
        $driver = 'sqlite';
    } else {
        $dsn = 'mysql:host=' . $CFG['db_host'] . ';dbname=' . $CFG['db_name'] . ';charset=utf8mb4';
        if (!empty($CFG['db_port'])) $dsn = 'mysql:host=' . $CFG['db_host'] . ';port=' . $CFG['db_port'] . ';dbname=' . $CFG['db_name'] . ';charset=utf8mb4';
        $db = new PDO($dsn, $CFG['db_user'], $CFG['db_pass']);
        $driver = 'mysql';
    }
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $db->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
} catch (Throwable $e) { err(500, 'Database connection failed'); }

function q(string $sql, array $args = []): PDOStatement {
    global $db; $st = $db->prepare($sql); $st->execute($args); return $st;
}
function one(string $sql, array $args = []) { $r = q($sql, $args)->fetch(); return $r === false ? null : $r; }
function all_rows(string $sql, array $args = []): array { return q($sql, $args)->fetchAll(); }
function last_id(): int { global $db; return (int)$db->lastInsertId(); }
function num($v) { // PDO returns strings; JSON needs numbers
    if ($v === null) return null;
    if (is_string($v) && preg_match('/^-?\d+$/', $v)) return (int)$v;
    if (is_string($v) && is_numeric($v)) return (float)$v;
    return $v;
}
function cast_row(array $r): array { foreach ($r as $k => $v) $r[$k] = num($v); return $r; }
function cast_rows(array $rows): array { return array_map('cast_row', $rows); }

function create_tables(PDO $db, string $driver): void {
    $ai = $driver === 'sqlite' ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'INT AUTO_INCREMENT PRIMARY KEY';
    $eng = $driver === 'sqlite' ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    $stmts = [
    "CREATE TABLE IF NOT EXISTS monitor_users(
      id $ai, name VARCHAR(190) NOT NULL, email VARCHAR(190) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL, role VARCHAR(20) NOT NULL DEFAULT 'employee',
      department VARCHAR(190) DEFAULT '', api_key VARCHAR(64) UNIQUE NOT NULL,
      expected_hours DOUBLE DEFAULT 8, leave_balance DOUBLE DEFAULT 20,
      last_seen VARCHAR(40) NULL, current_app VARCHAR(200) DEFAULT '', current_title VARCHAR(300) DEFAULT '',
      idle_sec INT DEFAULT 0, session_start VARCHAR(40) NULL, created_at VARCHAR(40) NOT NULL)$eng",
    "CREATE TABLE IF NOT EXISTS monitor_activity_logs(
      id $ai, user_id INT NOT NULL, app VARCHAR(200) NOT NULL, title VARCHAR(300) DEFAULT '',
      start_time VARCHAR(40) NOT NULL, duration_sec INT NOT NULL, idle_sec INT DEFAULT 0,
      created_at VARCHAR(40) NOT NULL)$eng",
    "CREATE TABLE IF NOT EXISTS monitor_screenshots(
      id $ai, user_id INT NOT NULL, file_name VARCHAR(190) NOT NULL,
      captured_at VARCHAR(40) NOT NULL, created_at VARCHAR(40) NOT NULL)$eng",
    "CREATE TABLE IF NOT EXISTS monitor_leaves(
      id $ai, user_id INT NOT NULL, type VARCHAR(40) NOT NULL, from_date VARCHAR(10) NOT NULL,
      to_date VARCHAR(10) NOT NULL, reason VARCHAR(500) DEFAULT '', status VARCHAR(20) NOT NULL DEFAULT 'pending',
      decided_by INT NULL, created_at VARCHAR(40) NOT NULL)$eng",
    "CREATE TABLE IF NOT EXISTS monitor_settings(setting_key VARCHAR(80) PRIMARY KEY, setting_value VARCHAR(190) NOT NULL)$eng",
    "CREATE TABLE IF NOT EXISTS monitor_screen_shares(
      id $ai, admin_id INT NOT NULL, employee_id INT NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'pending',
      expires_at VARCHAR(40) NULL, created_at VARCHAR(40) NOT NULL, ended_at VARCHAR(40) NULL)$eng",
    "CREATE TABLE IF NOT EXISTS monitor_meetings(
      id $ai, code VARCHAR(20) NOT NULL, title VARCHAR(190) NOT NULL, host_id INT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'live', created_at VARCHAR(40) NOT NULL, ended_at VARCHAR(40) NULL)$eng",
    "CREATE TABLE IF NOT EXISTS monitor_meeting_participants(
      meeting_id INT NOT NULL, user_id INT NOT NULL, joined_at VARCHAR(40) NOT NULL,
      left_at VARCHAR(40) NULL, PRIMARY KEY(meeting_id, user_id))$eng",
    "CREATE TABLE IF NOT EXISTS monitor_meeting_requests(
      id $ai, meeting_id INT NOT NULL, user_id INT NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at VARCHAR(40) NOT NULL, UNIQUE(meeting_id, user_id))$eng",
    "CREATE TABLE IF NOT EXISTS monitor_chat_messages(
      id $ai, meeting_id INT NOT NULL, user_id INT NOT NULL, message VARCHAR(1000) NOT NULL,
      created_at VARCHAR(40) NOT NULL)$eng",
    "CREATE TABLE IF NOT EXISTS monitor_signals(
      id $ai, kind VARCHAR(20) NOT NULL, ref_id INT NOT NULL, from_user INT NOT NULL,
      to_user INT NOT NULL, type VARCHAR(40) NOT NULL, payload TEXT NOT NULL,
      delivered INT DEFAULT 0, created_at VARCHAR(40) NOT NULL)$eng",
    ];
    foreach ($stmts as $s) $db->exec($s);
    $defaults = ['screenshot_interval_minutes'=>'5','activity_tracking'=>'1','idle_minutes'=>'5',
      'retention_days'=>'30','expected_hours_per_day'=>'8','share_minutes'=>'15','working_days'=>'Mon-Fri'];
    foreach ($defaults as $k => $v) {
        if ($driver === 'sqlite')
            $db->prepare('INSERT OR IGNORE INTO monitor_settings(setting_key,setting_value) VALUES(?,?)')->execute([$k,$v]);
        else
            $db->prepare('INSERT IGNORE INTO monitor_settings(setting_key,setting_value) VALUES(?,?)')->execute([$k,$v]);
    }
}
create_tables($db, $driver);

$DEFAULT_SETTINGS = ['screenshot_interval_minutes','activity_tracking','idle_minutes','retention_days',
  'expected_hours_per_day','share_minutes','working_days'];
function get_settings(): array {
    $out = [];
    foreach (all_rows('SELECT setting_key,setting_value FROM monitor_settings') as $r) $out[$r['setting_key']] = $r['setting_value'];
    return $out;
}
function make_token(array $user): string {
    global $CFG;
    $payload = b64url(json_encode(['uid' => (int)$user['id'], 'role' => $user['role'],
        'exp' => (int)(microtime(true) * 1000) + 30 * 86400000]));
    $sig = b64url(hash_hmac('sha256', $payload, $CFG['token_secret'], true));
    return $payload . '.' . $sig;
}
function auth_user() {
    global $CFG;
    $token = '';
    $h = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (stripos($h, 'Bearer ') === 0) $token = substr($h, 7);
    if (!$token && !empty($_GET['token'])) $token = (string)$_GET['token'];
    if ($token && strpos($token, '.') !== false) {
        [$payload, $sig] = explode('.', $token, 2);
        $expect = b64url(hash_hmac('sha256', $payload, $CFG['token_secret'], true));
        if (hash_equals($expect, $sig)) {
            $data = json_decode(b64url_dec($payload), true);
            if ($data && ($data['exp'] ?? 0) > microtime(true) * 1000)
                return one('SELECT * FROM monitor_users WHERE id=?', [(int)$data['uid']]);
        }
    }
    $apiKey = $_SERVER['HTTP_X_API_KEY'] ?? '';
    if ($apiKey) return one('SELECT * FROM monitor_users WHERE api_key=?', [(string)$apiKey]);
    return null;
}
function public_user($u) {
    if (!$u) return null;
    return ['id'=>(int)$u['id'],'name'=>$u['name'],'email'=>$u['email'],'role'=>$u['role'],
      'department'=>$u['department'],'api_key'=>$u['api_key'],'expected_hours'=>num($u['expected_hours']),
      'leave_balance'=>num($u['leave_balance']),'created_at'=>$u['created_at']];
}
function day_stats(int $uid, string $date): array {
    $r = one('SELECT COALESCE(SUM(duration_sec),0) dur, COALESCE(SUM(idle_sec),0) idle
      FROM monitor_activity_logs WHERE user_id=? AND substr(start_time,1,10)=?', [$uid, $date]);
    $dur = (int)$r['dur']; $idle = (int)$r['idle']; $worked = max(0, $dur - $idle);
    return ['tracked_sec'=>$dur,'idle_sec'=>$idle,'worked_sec'=>$worked,
      'productivity'=> $dur ? (int)round($worked / $dur * 100) : 0];
}
function range_stats(int $uid, string $from, string $to): array {
    $r = one('SELECT COALESCE(SUM(duration_sec),0) dur, COALESCE(SUM(idle_sec),0) idle
      FROM monitor_activity_logs WHERE user_id=? AND substr(start_time,1,10) BETWEEN ? AND ?', [$uid, $from, $to]);
    $dur = (int)$r['dur']; $idle = (int)$r['idle']; $worked = max(0, $dur - $idle);
    return ['tracked_sec'=>$dur,'idle_sec'=>$idle,'worked_sec'=>$worked,
      'productivity'=> $dur ? (int)round($worked / $dur * 100) : 0];
}
function user_status(array $u): string {
    $s = get_settings();
    $leave = one("SELECT id FROM monitor_leaves WHERE user_id=? AND status='approved' AND ? BETWEEN from_date AND to_date",
      [$u['id'], today_str()]);
    $seenAgo = $u['last_seen'] ? time() - strtotime($u['last_seen']) : PHP_INT_MAX;
    if ($seenAgo <= 45) return ((int)$u['idle_sec'] >= (int)$s['idle_minutes'] * 60) ? 'idle' : 'active';
    if ($leave) return 'on_leave';
    return 'offline';
}
function employee_row(array $u): array {
    $st = day_stats((int)$u['id'], today_str());
    return ['id'=>(int)$u['id'],'name'=>$u['name'],'email'=>$u['email'],'role'=>$u['role'],
      'department'=>$u['department'],'status'=>user_status($u),'current_app'=>$u['current_app'] ?: '',
      'current_title'=>$u['current_title'] ?: '','last_seen'=>$u['last_seen'],
      'session_start'=>$u['session_start'],'idle_sec'=>(int)$u['idle_sec'],
      'worked_sec'=>$st['worked_sec'],'tracked_sec'=>$st['tracked_sec'],
      'productivity'=>$st['productivity'],'expected_hours'=>num($u['expected_hours'])];
}
function cleanup_old_screenshots(): void {
    $days = (int)(get_settings()['retention_days'] ?? 30);
    $cutoff = gmdate('Y-m-d\TH:i:s.000\Z', time() - $days * 86400);
    foreach (all_rows('SELECT id,file_name FROM monitor_screenshots WHERE captured_at<?', [$cutoff]) as $s) {
        @unlink(__DIR__ . '/data/screenshots/' . basename($s['file_name']));
    }
    q('DELETE FROM monitor_screenshots WHERE captured_at<?', [$cutoff]);
}

/* ---------- routing ---------- */
try {
if ($path === '/api/health' && $method === 'GET')
    send_json(200, ['ok'=>true,'service'=>'employee-monitor','version'=>'2.0.0','time'=>now_iso()]);
if ($path === '/' && $method === 'GET') {
    header('Content-Type: text/html');
    echo '<h1>Employee Monitor server</h1><p>API is running. Use the desktop app to connect.</p>';
    exit;
}
$body = [];
if ($method === 'POST' || $method === 'PUT') {
    $raw = file_get_contents('php://input');
    if (strlen($raw) > 12 * 1024 * 1024) err(413, 'Body too large');
    if ($raw !== '') {
        $body = json_decode($raw, true);
        if (!is_array($body)) err(400, 'Invalid JSON');
    }
}

/* ---- Auth ---- */
if ($path === '/api/auth/register' && $method === 'POST') {
    $name = trim((string)($body['name'] ?? ''));
    $email = strtolower(trim((string)($body['email'] ?? '')));
    $password = (string)($body['password'] ?? '');
    if (strlen($name) < 2) err(400, 'Name is required');
    if (!is_email($email)) err(400, 'Valid email is required');
    if (strlen($password) < 8) err(400, 'Password must be at least 8 characters');
    if (one('SELECT id FROM monitor_users WHERE email=?', [$email])) err(409, 'Email already registered');
    $count = (int)one('SELECT COUNT(*) c FROM monitor_users')['c'];
    if ($count === 0) {
        // First account = admin, protected by the one-time setup key from install.php
        $key = (string)($body['setup_key'] ?? '');
        if (empty($CFG['setup_key']) || !hash_equals((string)$CFG['setup_key'], $key))
            err(403, 'Setup key required to create the first admin account. It was shown by install.php.');
    }
    $role = $count === 0 ? 'admin' : 'employee';
    q('INSERT INTO monitor_users(name,email,password_hash,role,department,api_key,expected_hours,created_at)
       VALUES(?,?,?,?,?,?,?,?)',
      [$name, $email, password_hash($password, PASSWORD_DEFAULT), $role,
       (string)($body['department'] ?? ''), bin2hex(random_bytes(24)),
       (float)(get_settings()['expected_hours_per_day'] ?? 8), now_iso()]);
    $user = one('SELECT * FROM monitor_users WHERE id=?', [last_id()]);
    send_json(201, ['token' => make_token($user), 'user' => public_user($user)]);
}
if ($path === '/api/auth/login' && $method === 'POST') {
    $email = strtolower(trim((string)($body['email'] ?? '')));
    $user = one('SELECT * FROM monitor_users WHERE email=?', [$email]);
    if (!$user || !password_verify((string)($body['password'] ?? ''), $user['password_hash']))
        err(401, 'Invalid email or password');
    send_json(200, ['token' => make_token($user), 'user' => public_user($user)]);
}

$user = auth_user();
if (!$user) err(401, 'Unauthorized');
$admin = $user['role'] === 'admin';
function need_admin(bool $admin): void { if (!$admin) err(403, 'Admin only'); }

if ($path === '/api/me' && $method === 'GET')
    send_json(200, ['user' => public_user($user), 'settings' => get_settings()]);
if ($path === '/api/auth/change-password' && $method === 'POST') {
    if (!password_verify((string)($body['current_password'] ?? ''), $user['password_hash']))
        err(401, 'Current password is incorrect');
    $next = (string)($body['new_password'] ?? '');
    if (strlen($next) < 8) err(400, 'New password must be at least 8 characters');
    q('UPDATE monitor_users SET password_hash=? WHERE id=?', [password_hash($next, PASSWORD_DEFAULT), $user['id']]);
    send_json(200, ['ok' => true]);
}
if ($path === '/api/clock-out' && $method === 'POST') {
    q("UPDATE monitor_users SET last_seen=NULL, current_app='', current_title='', idle_sec=0, session_start=NULL WHERE id=?", [$user['id']]);
    send_json(200, ['ok' => true]);
}

/* ---- Tracker ingest ---- */
if ($path === '/api/heartbeat' && $method === 'POST') {
    $idle = max(0, (int)($body['idle_sec'] ?? 0));
    $stale = !$user['last_seen'] || (time() - strtotime($user['last_seen'])) > 300;
    q('UPDATE monitor_users SET last_seen=?, current_app=?, current_title=?, idle_sec=?,
       session_start=CASE WHEN ? THEN ? ELSE session_start END WHERE id=?',
      [now_iso(), substr((string)($body['app'] ?? ''), 0, 200),
       substr((string)($body['title'] ?? ''), 0, 300), $idle, $stale ? 1 : 0, now_iso(), $user['id']]);
    send_json(200, ['ok' => true, 'settings' => get_settings()]);
}
if ($path === '/api/activity' && $method === 'POST') {
    if ((get_settings()['activity_tracking'] ?? '1') !== '1') send_json(200, ['ok'=>true,'skipped'=>'tracking off']);
    $duration = (int)($body['duration_sec'] ?? 0);
    if (empty($body['app']) || $duration <= 0 || $duration > 86400) err(400, 'app and valid duration_sec required');
    $idle = min($duration, max(0, (int)($body['idle_sec'] ?? 0)));
    $start = !empty($body['start_time']) && strtotime($body['start_time'])
        ? gmdate('Y-m-d\TH:i:s.000\Z', strtotime($body['start_time'])) : now_iso();
    q('INSERT INTO monitor_activity_logs(user_id,app,title,start_time,duration_sec,idle_sec,created_at) VALUES(?,?,?,?,?,?,?)',
      [$user['id'], substr((string)$body['app'],0,200), substr((string)($body['title'] ?? ''),0,300),
       $start, $duration, $idle, now_iso()]);
    q('UPDATE monitor_users SET last_seen=?, current_app=?, current_title=? WHERE id=?',
      [now_iso(), substr((string)$body['app'],0,200), substr((string)($body['title'] ?? ''),0,300), $user['id']]);
    send_json(201, ['ok' => true]);
}
if ($path === '/api/screenshots' && $method === 'POST') {
    $b64 = preg_replace('#^data:image/\w+;base64,#', '', (string)($body['image_base64'] ?? ''));
    if (!$b64 || strlen($b64) > 8 * 1024 * 1024) err(400, 'image_base64 required (max ~6MB)');
    $buf = base64_decode($b64, true);
    if ($buf === false || strlen($buf) < 100) err(400, 'Invalid image');
    $dir = __DIR__ . '/data/screenshots';
    if (!is_dir($dir)) mkdir($dir, 0755, true);
    $fname = 'u' . $user['id'] . '_' . (int)(microtime(true) * 1000) . '_' . bin2hex(random_bytes(4)) . '.jpg';
    file_put_contents($dir . '/' . $fname, $buf);
    $captured = !empty($body['captured_at']) && strtotime($body['captured_at'])
        ? gmdate('Y-m-d\TH:i:s.000\Z', strtotime($body['captured_at'])) : now_iso();
    q('INSERT INTO monitor_screenshots(user_id,file_name,captured_at,created_at) VALUES(?,?,?,?)',
      [$user['id'], $fname, $captured, now_iso()]);
    $id = last_id();
    q('UPDATE monitor_users SET last_seen=? WHERE id=?', [now_iso(), $user['id']]);
    if (random_int(1, 50) === 1) cleanup_old_screenshots();
    send_json(201, ['ok' => true, 'id' => $id]);
}
if ($path === '/api/screenshots' && $method === 'GET') {
    $uid = $admin && !empty($_GET['user_id']) ? (int)$_GET['user_id'] : ($admin ? null : (int)$user['id']);
    $limit = min(200, max(1, (int)($_GET['limit'] ?? 40)));
    if ($uid) $rows = all_rows("SELECT s.id,s.user_id,s.captured_at,u.name FROM monitor_screenshots s
        JOIN monitor_users u ON u.id=s.user_id WHERE s.user_id=? ORDER BY s.captured_at DESC LIMIT $limit", [$uid]);
    else $rows = all_rows("SELECT s.id,s.user_id,s.captured_at,u.name FROM monitor_screenshots s
        JOIN monitor_users u ON u.id=s.user_id ORDER BY s.captured_at DESC LIMIT $limit");
    send_json(200, ['screenshots' => cast_rows($rows)]);
}
if (preg_match('#^/api/screenshots/(\d+)/file$#', $path, $mm) && $method === 'GET') {
    $s = one('SELECT * FROM monitor_screenshots WHERE id=?', [(int)$mm[1]]);
    if (!$s) err(404, 'Screenshot not found');
    if (!$admin && (int)$s['user_id'] !== (int)$user['id']) err(403, 'Forbidden');
    $file = __DIR__ . '/data/screenshots/' . basename($s['file_name']);
    if (!file_exists($file)) err(404, 'File missing');
    header('Content-Type: image/jpeg');
    header('Cache-Control: private, max-age=3600');
    readfile($file);
    exit;
}

/* ---- Dashboard / employees ---- */
if ($path === '/api/employees' && $method === 'GET') {
    need_admin($admin);
    $users = all_rows('SELECT * FROM monitor_users ORDER BY name');
    send_json(200, ['employees' => array_map('employee_row', $users)]);
}
if ($path === '/api/dashboard' && $method === 'GET') {
    need_admin($admin);
    $rows = array_map('employee_row', all_rows('SELECT * FROM monitor_users ORDER BY name'));
    $active = array_filter($rows, fn($r) => $r['status'] === 'active' || $r['status'] === 'idle');
    $withData = array_filter($rows, fn($r) => $r['tracked_sec'] > 0);
    $chart = [];
    for ($i = 6; $i >= 0; $i--) {
        $d = gmdate('Y-m-d', time() - $i * 86400);
        $r = one('SELECT COALESCE(SUM(duration_sec),0) dur, COALESCE(SUM(idle_sec),0) idle
          FROM monitor_activity_logs WHERE substr(start_time,1,10)=?', [$d]);
        $chart[] = ['date'=>$d,'tracked_sec'=>(int)$r['dur'],'worked_sec'=>max(0,(int)$r['dur']-(int)$r['idle'])];
    }
    $topApps = cast_rows(all_rows('SELECT app, SUM(duration_sec) sec FROM monitor_activity_logs
      WHERE substr(start_time,1,10)=? GROUP BY app ORDER BY sec DESC LIMIT 5', [today_str()]));
    send_json(200, [
      'total_employees' => count($rows), 'active_now' => count($active),
      'on_leave' => count(array_filter($rows, fn($r) => $r['status'] === 'on_leave')),
      'avg_productivity' => $withData ? (int)round(array_sum(array_column($withData,'productivity')) / count($withData)) : 0,
      'hours_today_sec' => array_sum(array_column($rows,'worked_sec')),
      'expected_today_sec' => array_sum(array_map(fn($r) => ($r['expected_hours'] ?: 8) * 3600, $rows)),
      'pending_leave' => (int)one("SELECT COUNT(*) c FROM monitor_leaves WHERE status='pending'")['c'],
      'pending_share' => (int)one("SELECT COUNT(*) c FROM monitor_screen_shares WHERE status='pending'")['c'],
      'employees' => $rows, 'chart' => $chart, 'top_apps' => $topApps]);
}
if (preg_match('#^/api/employees/(\d+)/detail$#', $path, $mm) && $method === 'GET') {
    $targetId = (int)$mm[1];
    if (!$admin && $targetId !== (int)$user['id']) err(403, 'Forbidden');
    $target = one('SELECT * FROM monitor_users WHERE id=?', [$targetId]);
    if (!$target) err(404, 'Employee not found');
    $date = is_date($_GET['date'] ?? '') ? $_GET['date'] : today_str();
    $emp = employee_row($target); $emp['leave_balance'] = num($target['leave_balance']);
    send_json(200, [
      'employee' => $emp, 'date' => $date,
      'day' => day_stats($targetId, $date),
      'week' => range_stats($targetId, gmdate('Y-m-d', time() - 6 * 86400), today_str()),
      'timeline' => cast_rows(all_rows('SELECT app,title,start_time,duration_sec,idle_sec FROM monitor_activity_logs
        WHERE user_id=? AND substr(start_time,1,10)=? ORDER BY start_time', [$targetId, $date])),
      'screenshots' => cast_rows(all_rows('SELECT id,captured_at FROM monitor_screenshots
        WHERE user_id=? ORDER BY captured_at DESC LIMIT 24', [$targetId])),
      'leaves' => cast_rows(all_rows('SELECT * FROM monitor_leaves WHERE user_id=? ORDER BY created_at DESC LIMIT 10', [$targetId]))]);
}

/* ---- Reports ---- */
if (($path === '/api/reports' || $path === '/api/reports.csv') && $method === 'GET') {
    need_admin($admin);
    $range = $_GET['range'] ?? 'today';
    $end = is_date($_GET['date'] ?? '') ? $_GET['date'] : today_str();
    $days = $range === 'month' ? 29 : ($range === 'week' ? 6 : 0);
    $start = gmdate('Y-m-d', strtotime($end . ' UTC') - $days * 86400);
    $rows = [];
    foreach (all_rows('SELECT * FROM monitor_users ORDER BY name') as $u) {
        $st = range_stats((int)$u['id'], $start, $end);
        $expected = ($u['expected_hours'] ?: 8) * 3600 * ($days + 1);
        $top = one('SELECT app, SUM(duration_sec) sec FROM monitor_activity_logs WHERE user_id=?
          AND substr(start_time,1,10) BETWEEN ? AND ? GROUP BY app ORDER BY sec DESC LIMIT 1',
          [$u['id'], $start, $end]);
        $rows[] = ['id'=>(int)$u['id'],'name'=>$u['name'],'email'=>$u['email'],'department'=>$u['department'],
          'worked_sec'=>$st['worked_sec'],'tracked_sec'=>$st['tracked_sec'],'idle_sec'=>$st['idle_sec'],
          'expected_sec'=>$expected,'diff_sec'=>$st['worked_sec']-$expected,
          'productivity'=>$st['productivity'],'top_app'=>$top ? $top['app'] : ''];
    }
    if (substr($path, -4) === '.csv') {
        header('Content-Type: text/csv');
        header('Content-Disposition: attachment; filename="report.csv"');
        $esc = fn($v) => '"' . str_replace('"', '""', (string)$v) . '"';
        echo "Name,Email,Department,Worked (h),Expected (h),Difference (h),Productivity %,Top app\n";
        foreach ($rows as $r) echo implode(',', array_map($esc, [$r['name'],$r['email'],$r['department'],
          number_format($r['worked_sec']/3600,2,'.',''), number_format($r['expected_sec']/3600,2,'.',''),
          number_format($r['diff_sec']/3600,2,'.',''), $r['productivity'], $r['top_app']])) . "\n";
        exit;
    }
    send_json(200, ['from'=>$start,'to'=>$end,'range'=>$range,'rows'=>$rows]);
}

/* ---- Leave ---- */
if ($path === '/api/leave' && $method === 'POST') {
    $type = substr((string)($body['type'] ?? 'Annual'), 0, 40);
    if (!is_date($body['from_date'] ?? '') || !is_date($body['to_date'] ?? '') || $body['to_date'] < $body['from_date'])
        err(400, 'Valid from_date and to_date required');
    q('INSERT INTO monitor_leaves(user_id,type,from_date,to_date,reason,created_at) VALUES(?,?,?,?,?,?)',
      [$user['id'], $type, $body['from_date'], $body['to_date'],
       substr((string)($body['reason'] ?? ''),0,500), now_iso()]);
    send_json(201, ['ok'=>true,'id'=>last_id()]);
}
if ($path === '/api/leave/mine' && $method === 'GET')
    send_json(200, ['leaves' => cast_rows(all_rows(
      'SELECT * FROM monitor_leaves WHERE user_id=? ORDER BY created_at DESC', [$user['id']])),
      'leave_balance' => num($user['leave_balance'])]);
if ($path === '/api/leave/pending' && $method === 'GET') {
    need_admin($admin);
    send_json(200, ['leaves' => cast_rows(all_rows(
      "SELECT l.*,u.name,u.email,u.department FROM monitor_leaves l
       JOIN monitor_users u ON u.id=l.user_id WHERE l.status='pending' ORDER BY l.created_at"))]);
}
if (preg_match('#^/api/leave/(\d+)/(approve|reject)$#', $path, $mm) && $method === 'POST') {
    need_admin($admin);
    $leave = one('SELECT * FROM monitor_leaves WHERE id=?', [(int)$mm[1]]);
    if (!$leave) err(404, 'Leave not found');
    if ($leave['status'] !== 'pending') err(409, 'Already decided');
    $status = $mm[2] === 'approve' ? 'approved' : 'rejected';
    q('UPDATE monitor_leaves SET status=?, decided_by=? WHERE id=?', [$status, $user['id'], $leave['id']]);
    if ($status === 'approved') {
        $days = (int)round((strtotime($leave['to_date']) - strtotime($leave['from_date'])) / 86400) + 1;
        q('UPDATE monitor_users SET leave_balance=CASE WHEN leave_balance-? < 0 THEN 0 ELSE leave_balance-? END WHERE id=?',
          [$days, $days, $leave['user_id']]);
    }
    send_json(200, ['ok'=>true,'status'=>$status]);
}

/* ---- Settings ---- */
if ($path === '/api/settings' && $method === 'GET') send_json(200, ['settings' => get_settings()]);
if ($path === '/api/settings' && $method === 'PUT') {
    need_admin($admin);
    foreach ($DEFAULT_SETTINGS as $k) {
        if (!isset($body[$k])) continue;
        $v = substr((string)$body[$k], 0, 50);
        if ($driver === 'sqlite')
            q('INSERT INTO monitor_settings(setting_key,setting_value) VALUES(?,?)
               ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value', [$k,$v]);
        else
            q('INSERT INTO monitor_settings(setting_key,setting_value) VALUES(?,?)
               ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)', [$k,$v]);
    }
    send_json(200, ['ok'=>true,'settings'=>get_settings()]);
}

/* ---- Screen share ---- */
if ($path === '/api/screen-share/request' && $method === 'POST') {
    need_admin($admin);
    $empId = (int)($body['employee_id'] ?? 0);
    if (!one('SELECT id FROM monitor_users WHERE id=?', [$empId])) err(404, 'Employee not found');
    q("UPDATE monitor_screen_shares SET status='ended',ended_at=? WHERE employee_id=? AND status IN ('pending','live')",
      [now_iso(), $empId]);
    q('INSERT INTO monitor_screen_shares(admin_id,employee_id,created_at) VALUES(?,?,?)',
      [$user['id'], $empId, now_iso()]);
    send_json(201, ['ok'=>true,'id'=>last_id(),'status'=>'pending']);
}
if ($path === '/api/screen-share' && $method === 'GET') {
    // auto-expire live sessions
    q("UPDATE monitor_screen_shares SET status='ended',ended_at=? WHERE status='live' AND expires_at IS NOT NULL AND expires_at<?",
      [now_iso(), now_iso()]);
    $rows = $admin
      ? all_rows("SELECT s.*,u.name employee_name FROM monitor_screen_shares s
          JOIN monitor_users u ON u.id=s.employee_id
          WHERE s.status IN ('pending','live') ORDER BY s.created_at DESC")
      : all_rows("SELECT s.*,u.name admin_name FROM monitor_screen_shares s
          JOIN monitor_users u ON u.id=s.admin_id
          WHERE s.employee_id=? AND s.status IN ('pending','live') ORDER BY s.created_at DESC", [$user['id']]);
    send_json(200, ['shares' => cast_rows($rows)]);
}
if (preg_match('#^/api/screen-share/(\d+)/(accept|decline|end)$#', $path, $mm) && $method === 'POST') {
    $share = one('SELECT * FROM monitor_screen_shares WHERE id=?', [(int)$mm[1]]);
    if (!$share) err(404, 'Share not found');
    $act = $mm[2];
    if ($act === 'accept' || $act === 'decline') {
        if ((int)$share['employee_id'] !== (int)$user['id']) err(403, 'Only the employee can respond');
        if ($share['status'] !== 'pending') err(409, 'Not pending');
        if ($act === 'accept') {
            $mins = (int)(get_settings()['share_minutes'] ?? 15);
            q("UPDATE monitor_screen_shares SET status='live',expires_at=? WHERE id=?",
              [gmdate('Y-m-d\TH:i:s.000\Z', time() + $mins * 60), $share['id']]);
        } else q("UPDATE monitor_screen_shares SET status='declined',ended_at=? WHERE id=?", [now_iso(), $share['id']]);
    } else {
        if ((int)$share['admin_id'] !== (int)$user['id'] && (int)$share['employee_id'] !== (int)$user['id'])
            err(403, 'Forbidden');
        q("UPDATE monitor_screen_shares SET status='ended',ended_at=? WHERE id=?", [now_iso(), $share['id']]);
    }
    send_json(200, ['ok'=>true,'share'=>cast_row(one('SELECT * FROM monitor_screen_shares WHERE id=?', [$share['id']]))]);
}

/* ---- Meetings ---- */
function join_participant(int $meetingId, int $userId): void {
    global $driver;
    if ($driver === 'sqlite')
        q('INSERT INTO monitor_meeting_participants(meeting_id,user_id,joined_at,left_at) VALUES(?,?,?,NULL)
           ON CONFLICT(meeting_id,user_id) DO UPDATE SET left_at=NULL', [$meetingId,$userId,now_iso()]);
    else
        q('INSERT INTO monitor_meeting_participants(meeting_id,user_id,joined_at,left_at) VALUES(?,?,?,NULL)
           ON DUPLICATE KEY UPDATE left_at=NULL', [$meetingId,$userId,now_iso()]);
}
if ($path === '/api/meetings' && $method === 'POST') {
    $title = substr((string)($body['title'] ?? 'Meeting'), 0, 120);
    $code = '';
    for ($i = 0; $i < 10 && !$code; $i++) {
        $c = 'TEAM-' . random_int(1000, 9999);
        if (!one("SELECT id FROM monitor_meetings WHERE code=? AND status='live'", [$c])) $code = $c;
    }
    q('INSERT INTO monitor_meetings(code,title,host_id,created_at) VALUES(?,?,?,?)',
      [$code, $title, $user['id'], now_iso()]);
    $id = last_id();
    join_participant($id, (int)$user['id']);
    send_json(201, ['ok'=>true,'meeting'=>cast_row(one('SELECT * FROM monitor_meetings WHERE id=?', [$id]))]);
}
if ($path === '/api/meetings' && $method === 'GET') {
    send_json(200, ['meetings' => cast_rows(all_rows(
      "SELECT mt.*,u.name host_name,
       (SELECT COUNT(*) FROM monitor_meeting_participants mp WHERE mp.meeting_id=mt.id AND mp.left_at IS NULL) people
       FROM monitor_meetings mt JOIN monitor_users u ON u.id=mt.host_id
       ORDER BY mt.created_at DESC LIMIT 20"))]);
}
if ($path === '/api/meetings/join' && $method === 'POST') {
    $code = strtoupper(trim((string)($body['code'] ?? '')));
    $meeting = one("SELECT * FROM monitor_meetings WHERE code=? AND status='live'", [$code]);
    if (!$meeting) err(404, 'Meeting not found or ended');
    $meeting = cast_row($meeting);
    if ((int)$meeting['host_id'] === (int)$user['id']) {
        join_participant((int)$meeting['id'], (int)$user['id']);
        send_json(200, ['ok'=>true,'status'=>'admitted','meeting'=>$meeting]);
    }
    $existing = one('SELECT * FROM monitor_meeting_requests WHERE meeting_id=? AND user_id=?',
      [$meeting['id'], $user['id']]);
    if ($existing && $existing['status'] === 'approved') {
        join_participant((int)$meeting['id'], (int)$user['id']);
        send_json(200, ['ok'=>true,'status'=>'admitted','meeting'=>$meeting]);
    }
    if ($driver === 'sqlite')
        q("INSERT INTO monitor_meeting_requests(meeting_id,user_id,status,created_at) VALUES(?,?,'pending',?)
           ON CONFLICT(meeting_id,user_id) DO UPDATE SET status='pending',created_at=excluded.created_at",
          [$meeting['id'], $user['id'], now_iso()]);
    else
        q("INSERT INTO monitor_meeting_requests(meeting_id,user_id,status,created_at) VALUES(?,?,'pending',?)
           ON DUPLICATE KEY UPDATE status='pending',created_at=VALUES(created_at)",
          [$meeting['id'], $user['id'], now_iso()]);
    send_json(200, ['ok'=>true,'status'=>'pending','meeting'=>$meeting]);
}
if (preg_match('#^/api/meetings/(\d+)$#', $path, $mm) && $method === 'GET') {
    $meeting = one('SELECT * FROM monitor_meetings WHERE id=?', [(int)$mm[1]]);
    if (!$meeting) err(404, 'Meeting not found');
    $participants = cast_rows(all_rows('SELECT u.id,u.name,u.role FROM monitor_meeting_participants mp
      JOIN monitor_users u ON u.id=mp.user_id WHERE mp.meeting_id=? AND mp.left_at IS NULL', [$meeting['id']]));
    $isIn = (int)$meeting['host_id'] === (int)$user['id']
      || (bool)array_filter($participants, fn($x) => (int)$x['id'] === (int)$user['id']);
    $myReq = one('SELECT status FROM monitor_meeting_requests WHERE meeting_id=? AND user_id=?',
      [$meeting['id'], $user['id']]);
    $chat = $isIn ? array_reverse(cast_rows(all_rows(
      'SELECT c.id,c.message,c.created_at,u.name,u.id user_id FROM monitor_chat_messages c
       JOIN monitor_users u ON u.id=c.user_id WHERE c.meeting_id=? ORDER BY c.id DESC LIMIT 100',
      [$meeting['id']]))) : [];
    send_json(200, [
      'meeting' => cast_row($meeting), 'participants' => $participants, 'admitted' => $isIn,
      'my_request' => $myReq ? $myReq['status'] : null,
      'requests' => (int)$meeting['host_id'] === (int)$user['id'] ? cast_rows(all_rows(
        "SELECT r.user_id,u.name,r.created_at FROM monitor_meeting_requests r
         JOIN monitor_users u ON u.id=r.user_id WHERE r.meeting_id=? AND r.status='pending'",
        [$meeting['id']])) : [],
      'chat' => $chat]);
}
if (preg_match('#^/api/meetings/(\d+)/(admit|decline|leave|end|chat)$#', $path, $mm) && $method === 'POST') {
    $meeting = one('SELECT * FROM monitor_meetings WHERE id=?', [(int)$mm[1]]);
    if (!$meeting) err(404, 'Meeting not found');
    $act = $mm[2];
    if ($act === 'admit' || $act === 'decline') {
        if ((int)$meeting['host_id'] !== (int)$user['id']) err(403, 'Host only');
        $targetId = (int)($body['user_id'] ?? 0);
        q('UPDATE monitor_meeting_requests SET status=? WHERE meeting_id=? AND user_id=?',
          [$act === 'admit' ? 'approved' : 'declined', $meeting['id'], $targetId]);
        if ($act === 'admit') join_participant((int)$meeting['id'], $targetId);
        send_json(200, ['ok'=>true]);
    }
    if ($act === 'leave') {
        q('UPDATE monitor_meeting_participants SET left_at=? WHERE meeting_id=? AND user_id=?',
          [now_iso(), $meeting['id'], $user['id']]);
        send_json(200, ['ok'=>true]);
    }
    if ($act === 'end') {
        if ((int)$meeting['host_id'] !== (int)$user['id']) err(403, 'Host only');
        q("UPDATE monitor_meetings SET status='ended',ended_at=? WHERE id=?", [now_iso(), $meeting['id']]);
        q('UPDATE monitor_meeting_participants SET left_at=? WHERE meeting_id=? AND left_at IS NULL',
          [now_iso(), $meeting['id']]);
        send_json(200, ['ok'=>true]);
    }
    if ($act === 'chat') {
        $isIn = one('SELECT 1 x FROM monitor_meeting_participants WHERE meeting_id=? AND user_id=? AND left_at IS NULL',
          [$meeting['id'], $user['id']]);
        if (!$isIn && (int)$meeting['host_id'] !== (int)$user['id']) err(403, 'Not in meeting');
        $message = substr(trim((string)($body['message'] ?? '')), 0, 1000);
        if (!$message) err(400, 'Message required');
        q('INSERT INTO monitor_chat_messages(meeting_id,user_id,message,created_at) VALUES(?,?,?,?)',
          [$meeting['id'], $user['id'], $message, now_iso()]);
        send_json(201, ['ok'=>true,'id'=>last_id()]);
    }
}

/* ---- WebRTC signaling relay (polling) ---- */
if ($path === '/api/signals' && $method === 'POST') {
    $kind = ($body['kind'] ?? '') === 'share' ? 'share' : 'meeting';
    $refId = (int)($body['ref_id'] ?? 0); $toUser = (int)($body['to_user_id'] ?? 0);
    if (!$refId || !$toUser || empty($body['type'])) err(400, 'ref_id, to_user_id, type required');
    q('INSERT INTO monitor_signals(kind,ref_id,from_user,to_user,type,payload,created_at) VALUES(?,?,?,?,?,?,?)',
      [$kind, $refId, $user['id'], $toUser, substr((string)$body['type'],0,40),
       json_encode($body['payload'] ?? null), now_iso()]);
    send_json(201, ['ok'=>true,'id'=>last_id()]);
}
if ($path === '/api/signals' && $method === 'GET') {
    $rows = all_rows('SELECT * FROM monitor_signals WHERE to_user=? AND delivered=0 ORDER BY id LIMIT 100', [$user['id']]);
    if ($rows) {
        $ids = array_map(fn($r) => (int)$r['id'], $rows);
        q('UPDATE monitor_signals SET delivered=1 WHERE id IN (' . implode(',', $ids) . ')');
    }
    $out = array_map(function ($r) { $r = cast_row($r); $r['payload'] = json_decode($r['payload'], true); return $r; }, $rows);
    send_json(200, ['signals' => $out]);
}

err(404, 'Not found');
} catch (Throwable $e) {
    error_log('employee-monitor: ' . $e->getMessage());
    err(500, 'Server error');
}
