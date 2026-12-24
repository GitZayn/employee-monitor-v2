'use strict';
/* Automated API test: starts server on a temp data dir, exercises the full flow. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3217;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-test-'));
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra); }
};
async function req(method, p, token, body) {
  const r = await fetch(BASE + p, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'index.js')],
    { env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  try {
    for (let i = 0; i < 50; i++) { try { const r = await fetch(BASE + '/api/health'); if (r.ok) break; } catch {} await sleep(200); }
    console.log('Employee Monitor API test');
    let r = await req('GET', '/api/health'); check('health', r.json && r.json.ok);
    r = await req('POST', '/api/auth/register', null, { name: 'Zain Ali', email: 'admin@test.com', password: 'adminpass1' });
    check('register admin (first user)', r.status === 201 && r.json.user.role === 'admin', r.text);
    const admin = r.json.token;
    r = await req('POST', '/api/auth/register', null, { name: 'Ahmed Khan', email: 'ahmed@test.com', password: 'ahmedpass1', department: 'Development' });
    check('register employee', r.status === 201 && r.json.user.role === 'employee', r.text);
    const emp = r.json.token, empId = r.json.user.id;
    r = await req('POST', '/api/auth/register', null, { name: 'Dup', email: 'ahmed@test.com', password: 'ahmedpass1' });
    check('duplicate email rejected', r.status === 409);
    r = await req('POST', '/api/auth/login', null, { email: 'admin@test.com', password: 'wrongpass' });
    check('wrong password rejected', r.status === 401);
    r = await req('POST', '/api/auth/login', null, { email: 'admin@test.com', password: 'adminpass1' });
    check('login admin', r.status === 200 && !!r.json.token);
    r = await req('GET', '/api/employees', emp); check('employee blocked from employees list', r.status === 403);
    r = await req('GET', '/api/employees', null); check('unauthenticated blocked', r.status === 401);

    r = await req('POST', '/api/heartbeat', emp, { app: 'VS Code', title: 'api.php', idle_sec: 5 });
    check('heartbeat', r.status === 200 && r.json.settings.screenshot_interval_minutes === '5');
    r = await req('POST', '/api/activity', emp, { app: 'VS Code', title: 'api.php', duration_sec: 3600, idle_sec: 300, start_time: new Date().toISOString() });
    check('activity ingest', r.status === 201);
    r = await req('POST', '/api/activity', emp, { app: '', duration_sec: -5 });
    check('invalid activity rejected', r.status === 400);

    // 1x1 jpeg-ish payload (valid base64, >100 bytes)
    const img = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7), Buffer.from([0xff, 0xd9])]).toString('base64');
    r = await req('POST', '/api/screenshots', emp, { image_base64: img });
    check('screenshot upload', r.status === 201 && r.json.id > 0, r.text);
    const shotId = r.json.id;
    const fileRes = await fetch(`${BASE}/api/screenshots/${shotId}/file`, { headers: { Authorization: 'Bearer ' + admin } });
    check('screenshot fetch by admin', fileRes.status === 200 && (await fileRes.arrayBuffer()).byteLength > 100);
    r = await req('GET', '/api/screenshots', admin); check('screenshot list', r.json.screenshots.length === 1);

    r = await req('GET', '/api/dashboard', admin);
    check('dashboard stats', r.status === 200 && r.json.total_employees === 2 && r.json.active_now >= 1 && r.json.chart.length === 7, r.text.slice(0, 200));
    check('dashboard productivity computed', r.json.employees.find(e => e.id === empId).productivity === 92);
    r = await req('GET', `/api/employees/${empId}/detail`, admin);
    check('employee detail timeline', r.status === 200 && r.json.timeline.length === 1 && r.json.screenshots.length === 1);
    r = await req('GET', '/api/reports?range=today', admin);
    check('reports', r.status === 200 && r.json.rows.length === 2);
    const csv = await fetch(BASE + '/api/reports.csv', { headers: { Authorization: 'Bearer ' + admin } });
    check('reports CSV', csv.status === 200 && (await csv.text()).includes('Ahmed Khan'));

    r = await req('POST', '/api/leave', emp, { type: 'Annual', from_date: '2026-12-29', to_date: '2026-12-31', reason: 'Family trip' });
    check('leave apply', r.status === 201); const leaveId = r.json.id;
    r = await req('GET', '/api/leave/pending', admin);
    check('leave pending list', r.json.leaves.length === 1 && r.json.leaves[0].name === 'Ahmed Khan');
    r = await req('POST', `/api/leave/${leaveId}/approve`, admin, {});
    check('leave approve', r.status === 200 && r.json.status === 'approved');
    r = await req('GET', '/api/leave/mine', emp);
    check('leave balance deducted (20-3=17)', r.json.leave_balance === 17, JSON.stringify(r.json.leave_balance));
    r = await req('POST', `/api/leave/${leaveId}/approve`, admin, {});
    check('double approve rejected', r.status === 409);

    r = await req('PUT', '/api/settings', admin, { screenshot_interval_minutes: '10', share_minutes: '30' });
    check('settings update', r.status === 200 && r.json.settings.screenshot_interval_minutes === '10');
    r = await req('PUT', '/api/settings', emp, { screenshot_interval_minutes: '1' });
    check('employee cannot change settings', r.status === 403);

    r = await req('POST', '/api/meetings', admin, { title: 'Daily standup' });
    check('meeting create', r.status === 201 && /^TEAM-\d{4}$/.test(r.json.meeting.code));
    const meeting = r.json.meeting;
    r = await req('POST', '/api/meetings/join', emp, { code: meeting.code });
    check('meeting join -> pending', r.json.status === 'pending');
    r = await req('GET', `/api/meetings/${meeting.id}`, admin);
    check('host sees join request', r.json.requests.length === 1);
    r = await req('POST', `/api/meetings/${meeting.id}/admit`, admin, { user_id: empId });
    check('host admits', r.status === 200);
    r = await req('GET', `/api/meetings/${meeting.id}`, emp);
    check('employee admitted + participants', r.json.admitted === true && r.json.participants.length === 2);
    r = await req('POST', `/api/meetings/${meeting.id}/chat`, emp, { message: 'Assalamualaikum' });
    check('meeting chat send', r.status === 201);
    r = await req('GET', `/api/meetings/${meeting.id}`, admin);
    check('meeting chat read', r.json.chat.length === 1 && r.json.chat[0].message === 'Assalamualaikum');

    r = await req('POST', '/api/screen-share/request', admin, { employee_id: empId });
    check('screen-share request', r.status === 201); const shareId = r.json.id;
    r = await req('GET', '/api/screen-share', emp);
    check('employee sees share request', r.json.shares.length === 1 && r.json.shares[0].status === 'pending');
    r = await req('POST', `/api/screen-share/${shareId}/accept`, emp, {});
    check('screen-share accept -> live + expiry', r.json.share.status === 'live' && !!r.json.share.expires_at);

    r = await req('POST', '/api/signals', admin, { kind: 'share', ref_id: shareId, to_user_id: empId, type: 'offer', payload: { sdp: 'x' } });
    check('signal send', r.status === 201);
    r = await req('GET', '/api/signals', emp);
    check('signal receive once', r.json.signals.length === 1 && r.json.signals[0].payload.sdp === 'x');
    r = await req('GET', '/api/signals', emp);
    check('signal not redelivered', r.json.signals.length === 0);
    r = await req('POST', `/api/screen-share/${shareId}/end`, admin, {});
    check('screen-share end', r.json.share.status === 'ended');

    r = await req('POST', '/api/auth/change-password', emp, { current_password: 'wrong', new_password: 'newpass123' });
    check('change password wrong current rejected', r.status === 401);
    r = await req('POST', '/api/auth/change-password', emp, { current_password: 'ahmedpass1', new_password: 'newpass123' });
    check('change password', r.status === 200);
    r = await req('POST', '/api/auth/login', null, { email: 'ahmed@test.com', password: 'newpass123' });
    check('login with new password', r.status === 200);
    r = await req('POST', '/api/clock-out', emp, {});
    check('clock out', r.status === 200);
    r = await req('GET', '/api/employees', admin);
    check('offline after clock out', r.json.employees.find(e => e.id === empId).status === 'offline');
  } finally {
    srv.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`\nResult: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
