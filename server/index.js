'use strict';
/* Employee Monitor v2 — server. Zero npm dependencies.
   Node >= 22.5 (uses built-in node:sqlite). */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = parseInt(process.env.PORT || '3000', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(path.join(DATA_DIR, 'screenshots'), { recursive: true });

let TOKEN_SECRET = process.env.TOKEN_SECRET || '';
if (!TOKEN_SECRET) {
  const secretFile = path.join(DATA_DIR, '.token-secret');
  if (fs.existsSync(secretFile)) TOKEN_SECRET = fs.readFileSync(secretFile, 'utf8').trim();
  else { TOKEN_SECRET = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(secretFile, TOKEN_SECRET, { mode: 0o600 }); }
}

const db = new DatabaseSync(path.join(DATA_DIR, 'monitor.db'));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'employee',
  department TEXT DEFAULT '', api_key TEXT UNIQUE NOT NULL,
  expected_hours REAL DEFAULT 8, leave_balance REAL DEFAULT 20,
  last_seen TEXT, current_app TEXT DEFAULT '', current_title TEXT DEFAULT '',
  idle_sec INTEGER DEFAULT 0, session_start TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS activity_logs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, app TEXT NOT NULL,
  title TEXT DEFAULT '', start_time TEXT NOT NULL, duration_sec INTEGER NOT NULL,
  idle_sec INTEGER DEFAULT 0, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_act_user_time ON activity_logs(user_id, start_time);
CREATE TABLE IF NOT EXISTS screenshots(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, file_name TEXT NOT NULL,
  captured_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS leaves(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, type TEXT NOT NULL,
  from_date TEXT NOT NULL, to_date TEXT NOT NULL, reason TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', decided_by INTEGER, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS screen_shares(
  id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', expires_at TEXT, created_at TEXT NOT NULL, ended_at TEXT);
CREATE TABLE IF NOT EXISTS meetings(
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
  host_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'live', created_at TEXT NOT NULL, ended_at TEXT);
CREATE TABLE IF NOT EXISTS meeting_participants(
  meeting_id INTEGER NOT NULL, user_id INTEGER NOT NULL, joined_at TEXT NOT NULL,
  left_at TEXT, PRIMARY KEY(meeting_id, user_id));
CREATE TABLE IF NOT EXISTS meeting_requests(
  id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL,
  UNIQUE(meeting_id, user_id));
CREATE TABLE IF NOT EXISTS chat_messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  message TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS signals(
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref_id INTEGER NOT NULL,
  from_user INTEGER NOT NULL, to_user INTEGER NOT NULL, type TEXT NOT NULL,
  payload TEXT NOT NULL, delivered INTEGER DEFAULT 0, created_at TEXT NOT NULL);
`);
const DEFAULT_SETTINGS = {
  screenshot_interval_minutes: '5', activity_tracking: '1', idle_minutes: '5',
  retention_days: '30', expected_hours_per_day: '8', share_minutes: '15', working_days: 'Mon-Fri'
};
for (const [k, v] of Object.entries(DEFAULT_SETTINGS))
  db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').run(k, v);

const now = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);
function getSettings() {
  const out = {};
  for (const r of db.prepare('SELECT key,value FROM settings').all()) out[r.key] = r.value;
  return out;
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const calc = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
}
function makeToken(user) {
  const payload = Buffer.from(JSON.stringify({ uid: user.id, role: user.role, exp: Date.now() + 30 * 864e5 })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function authUser(req, url) {
  let token = '';
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) token = h.slice(7);
  if (!token && url.searchParams.get('token')) token = url.searchParams.get('token');
  if (token) {
    const [payload, sig] = token.split('.');
    if (payload && sig) {
      const expect = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
      if (sig.length === expect.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) {
        try {
          const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
          if (data.exp > Date.now()) return db.prepare('SELECT * FROM users WHERE id=?').get(data.uid) || null;
        } catch { /* fall through */ }
      }
    }
  }
  const apiKey = req.headers['x-api-key'];
  if (apiKey) return db.prepare('SELECT * FROM users WHERE api_key=?').get(String(apiKey)) || null;
  return null;
}
const publicUser = u => u && ({ id: u.id, name: u.name, email: u.email, role: u.role, department: u.department, api_key: u.api_key, expected_hours: u.expected_hours, leave_balance: u.leave_balance, created_at: u.created_at });

function dayStats(userId, dateStr) {
  const r = db.prepare(`SELECT COALESCE(SUM(duration_sec),0) dur, COALESCE(SUM(idle_sec),0) idle
    FROM activity_logs WHERE user_id=? AND substr(start_time,1,10)=?`).get(userId, dateStr);
  const worked = Math.max(0, r.dur - r.idle);
  return { tracked_sec: r.dur, idle_sec: r.idle, worked_sec: worked, productivity: r.dur ? Math.round(worked / r.dur * 100) : 0 };
}
function rangeStats(userId, fromDate, toDate) {
  const r = db.prepare(`SELECT COALESCE(SUM(duration_sec),0) dur, COALESCE(SUM(idle_sec),0) idle
    FROM activity_logs WHERE user_id=? AND substr(start_time,1,10) BETWEEN ? AND ?`).get(userId, fromDate, toDate);
  const worked = Math.max(0, r.dur - r.idle);
  return { tracked_sec: r.dur, idle_sec: r.idle, worked_sec: worked, productivity: r.dur ? Math.round(worked / r.dur * 100) : 0 };
}
function userStatus(u) {
  const s = getSettings();
  const leave = db.prepare(`SELECT id FROM leaves WHERE user_id=? AND status='approved' AND ? BETWEEN from_date AND to_date`).get(u.id, today());
  const seenAgo = u.last_seen ? (Date.now() - new Date(u.last_seen).getTime()) / 1000 : Infinity;
  if (seenAgo <= 45) return (u.idle_sec || 0) >= parseInt(s.idle_minutes, 10) * 60 ? 'idle' : 'active';
  if (leave) return 'on_leave';
  return 'offline';
}
function employeeRow(u) {
  const st = dayStats(u.id, today());
  return { id: u.id, name: u.name, email: u.email, role: u.role, department: u.department,
    status: userStatus(u), current_app: u.current_app || '', current_title: u.current_title || '',
    last_seen: u.last_seen, session_start: u.session_start, idle_sec: u.idle_sec || 0,
    worked_sec: st.worked_sec, tracked_sec: st.tracked_sec, productivity: st.productivity,
    expected_hours: u.expected_hours };
}
function cleanupOldScreenshots() {
  const days = parseInt(getSettings().retention_days || '30', 10);
  const cutoff = new Date(Date.now() - days * 864e5).toISOString();
  const old = db.prepare('SELECT id,file_name FROM screenshots WHERE captured_at<?').all(cutoff);
  for (const s of old) { try { fs.unlinkSync(path.join(DATA_DIR, 'screenshots', s.file_name)); } catch {} }
  if (old.length) db.prepare('DELETE FROM screenshots WHERE captured_at<?').run(cutoff);
}
setInterval(cleanupOldScreenshots, 6 * 3600e3).unref();

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
const err = (res, code, message) => send(res, code, { error: message });
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 12 * 1024 * 1024) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
const isEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Api-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const m = req.method;
  try {
    if (p === '/api/health' && m === 'GET')
      return send(res, 200, { ok: true, service: 'employee-monitor', version: '2.0.0', time: now() });
    if (p === '/' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<h1>Employee Monitor server</h1><p>API is running. Use the desktop app to connect.</p>');
    }

    let body = {};
    if (m === 'POST' || m === 'PUT') body = await readBody(req);

    // ---- Auth ----
    if (p === '/api/auth/register' && m === 'POST') {
      const name = String(body.name || '').trim(), email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (name.length < 2) return err(res, 400, 'Name is required');
      if (!isEmail(email)) return err(res, 400, 'Valid email is required');
      if (password.length < 8) return err(res, 400, 'Password must be at least 8 characters');
      if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) return err(res, 409, 'Email already registered');
      const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
      // First account = admin. If SETUP_KEY env is set (Docker generates one),
      // it is required for that first registration only.
      if (count === 0 && process.env.SETUP_KEY && String(body.setup_key || '') !== process.env.SETUP_KEY)
        return err(res, 403, 'Setup key required to create the first admin account.');
      const role = count === 0 ? 'admin' : 'employee';
      const info = db.prepare(`INSERT INTO users(name,email,password_hash,role,department,api_key,expected_hours,created_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(name, email, hashPassword(password), role,
        String(body.department || ''), crypto.randomBytes(24).toString('hex'),
        parseFloat(getSettings().expected_hours_per_day) || 8, now());
      const user = db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid);
      return send(res, 201, { token: makeToken(user), user: publicUser(user) });
    }
    if (p === '/api/auth/login' && m === 'POST') {
      const email = String(body.email || '').trim().toLowerCase();
      const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      if (!user || !verifyPassword(String(body.password || ''), user.password_hash))
        return err(res, 401, 'Invalid email or password');
      return send(res, 200, { token: makeToken(user), user: publicUser(user) });
    }

    const user = authUser(req, url);
    if (!user) return err(res, 401, 'Unauthorized');
    const admin = user.role === 'admin';
    const needAdmin = () => { if (!admin) { err(res, 403, 'Admin only'); return true; } return false; };

    if (p === '/api/me' && m === 'GET') return send(res, 200, { user: publicUser(user), settings: getSettings() });
    if (p === '/api/auth/change-password' && m === 'POST') {
      if (!verifyPassword(String(body.current_password || ''), user.password_hash))
        return err(res, 401, 'Current password is incorrect');
      const next = String(body.new_password || '');
      if (next.length < 8) return err(res, 400, 'New password must be at least 8 characters');
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(next), user.id);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/clock-out' && m === 'POST') {
      db.prepare("UPDATE users SET last_seen=NULL, current_app='', current_title='', idle_sec=0, session_start=NULL WHERE id=?").run(user.id);
      return send(res, 200, { ok: true });
    }

    // ---- Tracker ingest ----
    if (p === '/api/heartbeat' && m === 'POST') {
      const idle = Math.max(0, parseInt(body.idle_sec || 0, 10) || 0);
      const stale = !user.last_seen || (Date.now() - new Date(user.last_seen).getTime()) > 5 * 60e3;
      db.prepare(`UPDATE users SET last_seen=?, current_app=?, current_title=?, idle_sec=?,
        session_start=CASE WHEN ? THEN ? ELSE session_start END WHERE id=?`)
        .run(now(), String(body.app || '').slice(0, 200), String(body.title || '').slice(0, 300), idle, stale ? 1 : 0, now(), user.id);
      return send(res, 200, { ok: true, settings: getSettings() });
    }
    if (p === '/api/activity' && m === 'POST') {
      if (getSettings().activity_tracking !== '1') return send(res, 200, { ok: true, skipped: 'tracking off' });
      const duration = parseInt(body.duration_sec, 10);
      if (!body.app || !(duration > 0) || duration > 86400) return err(res, 400, 'app and valid duration_sec required');
      const idle = Math.min(duration, Math.max(0, parseInt(body.idle_sec || 0, 10) || 0));
      const start = body.start_time && !isNaN(Date.parse(body.start_time)) ? new Date(body.start_time).toISOString() : now();
      db.prepare('INSERT INTO activity_logs(user_id,app,title,start_time,duration_sec,idle_sec,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(user.id, String(body.app).slice(0, 200), String(body.title || '').slice(0, 300), start, duration, idle, now());
      db.prepare('UPDATE users SET last_seen=?, current_app=?, current_title=? WHERE id=?')
        .run(now(), String(body.app).slice(0, 200), String(body.title || '').slice(0, 300), user.id);
      return send(res, 201, { ok: true });
    }
    if (p === '/api/screenshots' && m === 'POST') {
      const b64 = String(body.image_base64 || '').replace(/^data:image\/\w+;base64,/, '');
      if (!b64 || b64.length > 8 * 1024 * 1024) return err(res, 400, 'image_base64 required (max ~6MB)');
      const buf = Buffer.from(b64, 'base64');
      if (buf.length < 100) return err(res, 400, 'Invalid image');
      const fname = `u${user.id}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.jpg`;
      fs.writeFileSync(path.join(DATA_DIR, 'screenshots', fname), buf);
      const captured = body.captured_at && !isNaN(Date.parse(body.captured_at)) ? new Date(body.captured_at).toISOString() : now();
      const info = db.prepare('INSERT INTO screenshots(user_id,file_name,captured_at,created_at) VALUES(?,?,?,?)')
        .run(user.id, fname, captured, now());
      db.prepare('UPDATE users SET last_seen=? WHERE id=?').run(now(), user.id);
      return send(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
    }
    if (p === '/api/screenshots' && m === 'GET') {
      const uid = admin && url.searchParams.get('user_id') ? parseInt(url.searchParams.get('user_id'), 10) : (admin ? null : user.id);
      const limit = Math.min(200, parseInt(url.searchParams.get('limit') || '40', 10) || 40);
      const rows = uid
        ? db.prepare(`SELECT s.id,s.user_id,s.captured_at,u.name FROM screenshots s JOIN users u ON u.id=s.user_id
            WHERE s.user_id=? ORDER BY s.captured_at DESC LIMIT ?`).all(uid, limit)
        : db.prepare(`SELECT s.id,s.user_id,s.captured_at,u.name FROM screenshots s JOIN users u ON u.id=s.user_id
            ORDER BY s.captured_at DESC LIMIT ?`).all(limit);
      return send(res, 200, { screenshots: rows });
    }
    const shotFile = p.match(/^\/api\/screenshots\/(\d+)\/file$/);
    if (shotFile && m === 'GET') {
      const s = db.prepare('SELECT * FROM screenshots WHERE id=?').get(parseInt(shotFile[1], 10));
      if (!s) return err(res, 404, 'Screenshot not found');
      if (!admin && s.user_id !== user.id) return err(res, 403, 'Forbidden');
      const file = path.join(DATA_DIR, 'screenshots', path.basename(s.file_name));
      if (!fs.existsSync(file)) return err(res, 404, 'File missing');
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
      return fs.createReadStream(file).pipe(res);
    }

    // ---- Dashboard / employees ----
    if (p === '/api/employees' && m === 'GET') {
      if (needAdmin()) return;
      const users = db.prepare('SELECT * FROM users ORDER BY name').all();
      return send(res, 200, { employees: users.map(employeeRow) });
    }
    if (p === '/api/dashboard' && m === 'GET') {
      if (needAdmin()) return;
      const users = db.prepare('SELECT * FROM users ORDER BY name').all();
      const rows = users.map(employeeRow);
      const active = rows.filter(r => r.status === 'active' || r.status === 'idle');
      const withData = rows.filter(r => r.tracked_sec > 0);
      const pendingLeave = db.prepare("SELECT COUNT(*) c FROM leaves WHERE status='pending'").get().c;
      const pendingShare = db.prepare("SELECT COUNT(*) c FROM screen_shares WHERE status='pending'").get().c;
      // last 7 days team chart
      const chart = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
        const r = db.prepare(`SELECT COALESCE(SUM(duration_sec),0) dur, COALESCE(SUM(idle_sec),0) idle
          FROM activity_logs WHERE substr(start_time,1,10)=?`).get(d);
        chart.push({ date: d, tracked_sec: r.dur, worked_sec: Math.max(0, r.dur - r.idle) });
      }
      const topApps = db.prepare(`SELECT app, SUM(duration_sec) sec FROM activity_logs
        WHERE substr(start_time,1,10)=? GROUP BY app ORDER BY sec DESC LIMIT 5`).all(today());
      return send(res, 200, {
        total_employees: rows.length, active_now: active.length,
        on_leave: rows.filter(r => r.status === 'on_leave').length,
        avg_productivity: withData.length ? Math.round(withData.reduce((a, r) => a + r.productivity, 0) / withData.length) : 0,
        hours_today_sec: rows.reduce((a, r) => a + r.worked_sec, 0),
        expected_today_sec: rows.reduce((a, r) => a + (r.expected_hours || 8) * 3600, 0),
        pending_leave: pendingLeave, pending_share: pendingShare,
        employees: rows, chart, top_apps: topApps
      });
    }
    const empDetail = p.match(/^\/api\/employees\/(\d+)\/detail$/);
    if (empDetail && m === 'GET') {
      const targetId = parseInt(empDetail[1], 10);
      if (!admin && targetId !== user.id) return err(res, 403, 'Forbidden');
      const target = db.prepare('SELECT * FROM users WHERE id=?').get(targetId);
      if (!target) return err(res, 404, 'Employee not found');
      const date = isDate(url.searchParams.get('date')) ? url.searchParams.get('date') : today();
      const timeline = db.prepare(`SELECT app,title,start_time,duration_sec,idle_sec FROM activity_logs
        WHERE user_id=? AND substr(start_time,1,10)=? ORDER BY start_time`).all(targetId, date);
      const shots = db.prepare('SELECT id,captured_at FROM screenshots WHERE user_id=? ORDER BY captured_at DESC LIMIT 24').all(targetId);
      const weekStart = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
      return send(res, 200, {
        employee: { ...employeeRow(target), leave_balance: target.leave_balance },
        date, day: dayStats(targetId, date), week: rangeStats(targetId, weekStart, today()),
        timeline, screenshots: shots,
        leaves: db.prepare('SELECT * FROM leaves WHERE user_id=? ORDER BY created_at DESC LIMIT 10').all(targetId)
      });
    }

    // ---- Reports ----
    if ((p === '/api/reports' || p === '/api/reports.csv') && m === 'GET') {
      if (needAdmin()) return;
      const range = url.searchParams.get('range') || 'today';
      const end = isDate(url.searchParams.get('date')) ? url.searchParams.get('date') : today();
      const days = range === 'month' ? 29 : range === 'week' ? 6 : 0;
      const start = new Date(new Date(end + 'T00:00:00Z').getTime() - days * 864e5).toISOString().slice(0, 10);
      const users = db.prepare('SELECT * FROM users ORDER BY name').all();
      const rows = users.map(u => {
        const st = rangeStats(u.id, start, end);
        const expected = (u.expected_hours || 8) * 3600 * (days + 1);
        const top = db.prepare(`SELECT app, SUM(duration_sec) sec FROM activity_logs WHERE user_id=?
          AND substr(start_time,1,10) BETWEEN ? AND ? GROUP BY app ORDER BY sec DESC LIMIT 1`).get(u.id, start, end);
        return { id: u.id, name: u.name, email: u.email, department: u.department, worked_sec: st.worked_sec,
          tracked_sec: st.tracked_sec, idle_sec: st.idle_sec, expected_sec: expected,
          diff_sec: st.worked_sec - expected, productivity: st.productivity, top_app: top ? top.app : '' };
      });
      if (p.endsWith('.csv')) {
        const esc = v => '"' + String(v).replace(/"/g, '""') + '"';
        const csv = ['Name,Email,Department,Worked (h),Expected (h),Difference (h),Productivity %,Top app']
          .concat(rows.map(r => [r.name, r.email, r.department, (r.worked_sec / 3600).toFixed(2),
            (r.expected_sec / 3600).toFixed(2), (r.diff_sec / 3600).toFixed(2), r.productivity, r.top_app].map(esc).join(','))).join('\n');
        res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="report.csv"' });
        return res.end(csv);
      }
      return send(res, 200, { from: start, to: end, range, rows });
    }

    // ---- Leave ----
    if (p === '/api/leave' && m === 'POST') {
      const type = String(body.type || 'Annual').slice(0, 40);
      if (!isDate(body.from_date) || !isDate(body.to_date) || body.to_date < body.from_date)
        return err(res, 400, 'Valid from_date and to_date required');
      const info = db.prepare('INSERT INTO leaves(user_id,type,from_date,to_date,reason,created_at) VALUES(?,?,?,?,?,?)')
        .run(user.id, type, body.from_date, body.to_date, String(body.reason || '').slice(0, 500), now());
      return send(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
    }
    if (p === '/api/leave/mine' && m === 'GET')
      return send(res, 200, { leaves: db.prepare('SELECT * FROM leaves WHERE user_id=? ORDER BY created_at DESC').all(user.id), leave_balance: user.leave_balance });
    if (p === '/api/leave/pending' && m === 'GET') {
      if (needAdmin()) return;
      return send(res, 200, { leaves: db.prepare(`SELECT l.*,u.name,u.email,u.department FROM leaves l
        JOIN users u ON u.id=l.user_id WHERE l.status='pending' ORDER BY l.created_at`).all() });
    }
    const leaveAction = p.match(/^\/api\/leave\/(\d+)\/(approve|reject)$/);
    if (leaveAction && m === 'POST') {
      if (needAdmin()) return;
      const leave = db.prepare('SELECT * FROM leaves WHERE id=?').get(parseInt(leaveAction[1], 10));
      if (!leave) return err(res, 404, 'Leave not found');
      if (leave.status !== 'pending') return err(res, 409, 'Already decided');
      const status = leaveAction[2] === 'approve' ? 'approved' : 'rejected';
      db.prepare('UPDATE leaves SET status=?, decided_by=? WHERE id=?').run(status, user.id, leave.id);
      if (status === 'approved') {
        const days = Math.round((new Date(leave.to_date) - new Date(leave.from_date)) / 864e5) + 1;
        db.prepare('UPDATE users SET leave_balance=MAX(0,leave_balance-?) WHERE id=?').run(days, leave.user_id);
      }
      return send(res, 200, { ok: true, status });
    }

    // ---- Settings ----
    if (p === '/api/settings' && m === 'GET') return send(res, 200, { settings: getSettings() });
    if (p === '/api/settings' && m === 'PUT') {
      if (needAdmin()) return;
      const allowed = Object.keys(DEFAULT_SETTINGS);
      for (const k of allowed) if (body[k] !== undefined)
        db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
          .run(k, String(body[k]).slice(0, 50));
      return send(res, 200, { ok: true, settings: getSettings() });
    }

    // ---- Screen share ----
    if (p === '/api/screen-share/request' && m === 'POST') {
      if (needAdmin()) return;
      const empId = parseInt(body.employee_id, 10);
      const emp = db.prepare('SELECT id FROM users WHERE id=?').get(empId);
      if (!emp) return err(res, 404, 'Employee not found');
      db.prepare("UPDATE screen_shares SET status='ended',ended_at=? WHERE employee_id=? AND status IN ('pending','live')").run(now(), empId);
      const info = db.prepare('INSERT INTO screen_shares(admin_id,employee_id,created_at) VALUES(?,?,?)').run(user.id, empId, now());
      return send(res, 201, { ok: true, id: Number(info.lastInsertRowid), status: 'pending' });
    }
    if (p === '/api/screen-share' && m === 'GET') {
      const rows = admin
        ? db.prepare(`SELECT s.*,u.name employee_name FROM screen_shares s JOIN users u ON u.id=s.employee_id
            WHERE s.status IN ('pending','live') ORDER BY s.created_at DESC`).all()
        : db.prepare(`SELECT s.*,u.name admin_name FROM screen_shares s JOIN users u ON u.id=s.admin_id
            WHERE s.employee_id=? AND s.status IN ('pending','live') ORDER BY s.created_at DESC`).all(user.id);
      return send(res, 200, { shares: rows });
    }
    const shareAction = p.match(/^\/api\/screen-share\/(\d+)\/(accept|decline|end)$/);
    if (shareAction && m === 'POST') {
      const share = db.prepare('SELECT * FROM screen_shares WHERE id=?').get(parseInt(shareAction[1], 10));
      if (!share) return err(res, 404, 'Share not found');
      const act = shareAction[2];
      if (act === 'accept' || act === 'decline') {
        if (share.employee_id !== user.id) return err(res, 403, 'Only the employee can respond');
        if (share.status !== 'pending') return err(res, 409, 'Not pending');
        if (act === 'accept') {
          const mins = parseInt(getSettings().share_minutes || '15', 10);
          db.prepare("UPDATE screen_shares SET status='live',expires_at=? WHERE id=?")
            .run(new Date(Date.now() + mins * 60e3).toISOString(), share.id);
        } else db.prepare("UPDATE screen_shares SET status='declined',ended_at=? WHERE id=?").run(now(), share.id);
      } else {
        if (share.admin_id !== user.id && share.employee_id !== user.id) return err(res, 403, 'Forbidden');
        db.prepare("UPDATE screen_shares SET status='ended',ended_at=? WHERE id=?").run(now(), share.id);
      }
      return send(res, 200, { ok: true, share: db.prepare('SELECT * FROM screen_shares WHERE id=?').get(share.id) });
    }

    // ---- Meetings ----
    if (p === '/api/meetings' && m === 'POST') {
      const title = String(body.title || 'Meeting').slice(0, 120);
      let code = '';
      for (let i = 0; i < 10 && !code; i++) {
        const c = 'TEAM-' + Math.floor(1000 + Math.random() * 9000);
        if (!db.prepare('SELECT id FROM meetings WHERE code=? AND status=?').get(c, 'live')) code = c;
      }
      const info = db.prepare('INSERT INTO meetings(code,title,host_id,created_at) VALUES(?,?,?,?)').run(code, title, user.id, now());
      const id = Number(info.lastInsertRowid);
      db.prepare('INSERT INTO meeting_participants(meeting_id,user_id,joined_at) VALUES(?,?,?)').run(id, user.id, now());
      return send(res, 201, { ok: true, meeting: db.prepare('SELECT * FROM meetings WHERE id=?').get(id) });
    }
    if (p === '/api/meetings' && m === 'GET') {
      const rows = db.prepare(`SELECT mt.*,u.name host_name,
        (SELECT COUNT(*) FROM meeting_participants mp WHERE mp.meeting_id=mt.id AND mp.left_at IS NULL) people
        FROM meetings mt JOIN users u ON u.id=mt.host_id ORDER BY mt.created_at DESC LIMIT 20`).all();
      return send(res, 200, { meetings: rows });
    }
    if (p === '/api/meetings/join' && m === 'POST') {
      const code = String(body.code || '').trim().toUpperCase();
      const meeting = db.prepare("SELECT * FROM meetings WHERE code=? AND status='live'").get(code);
      if (!meeting) return err(res, 404, 'Meeting not found or ended');
      if (meeting.host_id === user.id) {
        db.prepare(`INSERT INTO meeting_participants(meeting_id,user_id,joined_at,left_at) VALUES(?,?,?,NULL)
          ON CONFLICT(meeting_id,user_id) DO UPDATE SET left_at=NULL`).run(meeting.id, user.id, now());
        return send(res, 200, { ok: true, status: 'admitted', meeting });
      }
      const existing = db.prepare('SELECT * FROM meeting_requests WHERE meeting_id=? AND user_id=?').get(meeting.id, user.id);
      if (existing && existing.status === 'approved') {
        db.prepare(`INSERT INTO meeting_participants(meeting_id,user_id,joined_at,left_at) VALUES(?,?,?,NULL)
          ON CONFLICT(meeting_id,user_id) DO UPDATE SET left_at=NULL`).run(meeting.id, user.id, now());
        return send(res, 200, { ok: true, status: 'admitted', meeting });
      }
      db.prepare(`INSERT INTO meeting_requests(meeting_id,user_id,status,created_at) VALUES(?,?,'pending',?)
        ON CONFLICT(meeting_id,user_id) DO UPDATE SET status='pending',created_at=excluded.created_at`).run(meeting.id, user.id, now());
      return send(res, 200, { ok: true, status: 'pending', meeting });
    }
    const meetingDetail = p.match(/^\/api\/meetings\/(\d+)$/);
    if (meetingDetail && m === 'GET') {
      const meeting = db.prepare('SELECT * FROM meetings WHERE id=?').get(parseInt(meetingDetail[1], 10));
      if (!meeting) return err(res, 404, 'Meeting not found');
      const participants = db.prepare(`SELECT u.id,u.name,u.role FROM meeting_participants mp
        JOIN users u ON u.id=mp.user_id WHERE mp.meeting_id=? AND mp.left_at IS NULL`).all(meeting.id);
      const isIn = participants.some(x => x.id === user.id) || meeting.host_id === user.id;
      const myRequest = db.prepare('SELECT status FROM meeting_requests WHERE meeting_id=? AND user_id=?').get(meeting.id, user.id);
      return send(res, 200, {
        meeting, participants, admitted: isIn, my_request: myRequest ? myRequest.status : null,
        requests: meeting.host_id === user.id ? db.prepare(`SELECT r.user_id,u.name,r.created_at FROM meeting_requests r
          JOIN users u ON u.id=r.user_id WHERE r.meeting_id=? AND r.status='pending'`).all(meeting.id) : [],
        chat: isIn ? db.prepare(`SELECT c.id,c.message,c.created_at,u.name,u.id user_id FROM chat_messages c
          JOIN users u ON u.id=c.user_id WHERE c.meeting_id=? ORDER BY c.id DESC LIMIT 100`).all(meeting.id).reverse() : []
      });
    }
    const meetingAction = p.match(/^\/api\/meetings\/(\d+)\/(admit|decline|leave|end|chat)$/);
    if (meetingAction && m === 'POST') {
      const meeting = db.prepare('SELECT * FROM meetings WHERE id=?').get(parseInt(meetingAction[1], 10));
      if (!meeting) return err(res, 404, 'Meeting not found');
      const act = meetingAction[2];
      if (act === 'admit' || act === 'decline') {
        if (meeting.host_id !== user.id) return err(res, 403, 'Host only');
        const targetId = parseInt(body.user_id, 10);
        db.prepare('UPDATE meeting_requests SET status=? WHERE meeting_id=? AND user_id=?')
          .run(act === 'admit' ? 'approved' : 'declined', meeting.id, targetId);
        if (act === 'admit')
          db.prepare(`INSERT INTO meeting_participants(meeting_id,user_id,joined_at,left_at) VALUES(?,?,?,NULL)
            ON CONFLICT(meeting_id,user_id) DO UPDATE SET left_at=NULL`).run(meeting.id, targetId, now());
        return send(res, 200, { ok: true });
      }
      if (act === 'leave') {
        db.prepare('UPDATE meeting_participants SET left_at=? WHERE meeting_id=? AND user_id=?').run(now(), meeting.id, user.id);
        return send(res, 200, { ok: true });
      }
      if (act === 'end') {
        if (meeting.host_id !== user.id) return err(res, 403, 'Host only');
        db.prepare("UPDATE meetings SET status='ended',ended_at=? WHERE id=?").run(now(), meeting.id);
        db.prepare('UPDATE meeting_participants SET left_at=? WHERE meeting_id=? AND left_at IS NULL').run(now(), meeting.id);
        return send(res, 200, { ok: true });
      }
      if (act === 'chat') {
        const isIn = db.prepare('SELECT 1 x FROM meeting_participants WHERE meeting_id=? AND user_id=? AND left_at IS NULL').get(meeting.id, user.id);
        if (!isIn && meeting.host_id !== user.id) return err(res, 403, 'Not in meeting');
        const message = String(body.message || '').trim().slice(0, 1000);
        if (!message) return err(res, 400, 'Message required');
        const info = db.prepare('INSERT INTO chat_messages(meeting_id,user_id,message,created_at) VALUES(?,?,?,?)')
          .run(meeting.id, user.id, message, now());
        return send(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
      }
    }

    // ---- WebRTC signaling relay (polling) ----
    if (p === '/api/signals' && m === 'POST') {
      const kind = body.kind === 'share' ? 'share' : 'meeting';
      const refId = parseInt(body.ref_id, 10), toUser = parseInt(body.to_user_id, 10);
      if (!refId || !toUser || !body.type) return err(res, 400, 'ref_id, to_user_id, type required');
      const info = db.prepare('INSERT INTO signals(kind,ref_id,from_user,to_user,type,payload,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(kind, refId, user.id, toUser, String(body.type).slice(0, 40), JSON.stringify(body.payload ?? null), now());
      return send(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
    }
    if (p === '/api/signals' && m === 'GET') {
      const rows = db.prepare('SELECT * FROM signals WHERE to_user=? AND delivered=0 ORDER BY id LIMIT 100').all(user.id);
      if (rows.length)
        db.prepare(`UPDATE signals SET delivered=1 WHERE id IN (${rows.map(() => '?').join(',')})`).run(...rows.map(r => r.id));
      return send(res, 200, { signals: rows.map(r => ({ ...r, payload: JSON.parse(r.payload) })) });
    }

    return err(res, 404, 'Not found');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) err(res, 500, e.message || 'Server error');
  }
});
server.listen(PORT, () => console.log(`Employee Monitor server on http://0.0.0.0:${PORT} (data: ${DATA_DIR})`));
