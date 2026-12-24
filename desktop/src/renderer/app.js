'use strict';
/* Employee Monitor v2 — renderer */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

const state = {
  server: (localStorage.getItem('em_server') || 'http://localhost:3000').replace(/\/+$/, ''),
  token: localStorage.getItem('em_token') || '',
  user: null,
  settings: null,
  page: null,
  pageTimers: [],
  sharePollTimer: null,
  signalTimer: null,
  seenSignals: new Set(),
  promptedShares: new Set(),
  trackerLog: [],
  trackerLogBound: false,
  onBreak: false,
  clockedOut: false,
};
try { state.user = JSON.parse(localStorage.getItem('em_user') || 'null'); } catch (e) { state.user = null; }

const isAdmin = () => !!(state.user && state.user.role === 'admin');
const myId = () => (state.user ? Number(state.user.id) : 0);

/* ---------------- helpers ---------------- */
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function initials(name) {
  const p = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (!p.length) return '?';
  return (p[0][0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}
function fmtDur(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h && m) return h + 'h ' + m + 'm';
  if (h) return h + 'h';
  if (m) return m + 'm';
  return sec + 's';
}
function fmtSigned(sec) {
  sec = Math.round(Number(sec) || 0);
  return (sec > 0 ? '+' : sec < 0 ? '−' : '') + fmtDur(Math.abs(sec));
}
function parseDate(v) {
  if (!v) return null;
  const d = new Date(String(v).replace(' ', 'T'));
  return isNaN(d) ? null : d;
}
function fmtTime(v) {
  const d = parseDate(v); if (!d) return '—';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function fmtDate(v) {
  const d = parseDate(v); if (!d) return '—';
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}
function fmtDateTime(v) {
  const d = parseDate(v); if (!d) return '—';
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ', ' +
    d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function fmtDayLabel(v) {
  const d = parseDate(v); if (!d) return String(v || '');
  return d.toLocaleDateString([], { weekday: 'short' });
}
const STATUS_LABEL = { active: 'Active', idle: 'Idle', offline: 'Offline', on_leave: 'On leave' };
function statusHtml(s) {
  s = STATUS_LABEL[s] ? s : 'offline';
  return '<span class="status"><span class="dot ' + s + '"></span>' + STATUS_LABEL[s] + '</span>';
}
function prodHtml(p) {
  if (p == null || isNaN(Number(p))) return '<span class="cell-muted">—</span>';
  const v = Math.max(0, Math.min(100, Math.round(Number(p))));
  const cls = v < 40 ? 'bad' : v < 65 ? 'low' : '';
  return '<div class="prod"><div class="prod-track"><div class="prod-fill ' + cls +
    '" style="width:' + v + '%"></div></div><b>' + v + '%</b></div>';
}
function pillHtml(s) {
  const v = String(s || '').toLowerCase();
  return '<span class="pill ' + esc(v) + '">' + esc(v.replace(/_/g, ' ') || '—') + '</span>';
}
const ICON = {
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
  image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>',
  video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>',
  monitor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
  inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  coffee: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"/><line x1="6" y1="1" x2="6" y2="4"/><line x1="10" y1="1" x2="10" y2="4"/><line x1="14" y1="1" x2="14" y2="4"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
};
function emptyHtml(icon, title, sub) {
  return '<div class="empty">' + (ICON[icon] || ICON.inbox) + '<strong>' + esc(title) + '</strong>' +
    (sub ? '<span>' + esc(sub) + '</span>' : '') + '</div>';
}
function loadingHtml() { return '<div class="loading"><span class="spinner"></span>Loading…</div>'; }
function errorHtml(msg) {
  return '<div class="error-box"><span>' + esc(msg) + '</span>' +
    '<button class="btn btn-sm" data-retry>Try again</button></div>';
}
function toast(msg, kind) {
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' ' + kind : '');
  el.textContent = msg;
  $('#toast-root').appendChild(el);
  setTimeout(() => { el.remove(); }, 4200);
}
function closeModal() { $('#modal-root').innerHTML = ''; }
function showModal(html) {
  $('#modal-root').innerHTML = '<div class="modal-backdrop" data-backdrop><div class="modal">' + html + '</div></div>';
  $('[data-backdrop]').addEventListener('click', (e) => { if (e.target.hasAttribute('data-backdrop')) closeModal(); });
}

/* ---------------- API ---------------- */
async function api(path, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  let res;
  try {
    res = await fetch(state.server + path, {
      method: opts.method || 'GET', headers,
      body: opts.body != null ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    throw new Error('Cannot reach the server at ' + state.server + '. Check the server URL and that it is running.');
  }
  let data = null;
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || ('Request failed (' + res.status + ')');
    const err = new Error(msg); err.status = res.status;
    if (res.status === 401 && state.token && !opts.noAuthRedirect) logout(false);
    throw err;
  }
  return data || {};
}
function shotUrl(id) {
  return state.server + '/api/screenshots/' + encodeURIComponent(id) + '/file?token=' + encodeURIComponent(state.token);
}
function normalizeServer(v) {
  v = String(v || '').trim().replace(/\/+$/, '');
  if (v && !/^https?:\/\//i.test(v)) v = 'http://' + v;
  return v || 'http://localhost:3000';
}

/* ---------------- auth ---------------- */
let authMode = 'login';
function setAuthMode(mode) {
  authMode = mode;
  $('#tab-login').classList.toggle('active', mode === 'login');
  $('#tab-register').classList.toggle('active', mode === 'register');
  $('#field-name').hidden = mode !== 'register';
  $('#field-dept').hidden = mode !== 'register';
  $('#field-setup').hidden = mode !== 'register';
  $('#auth-submit').textContent = mode === 'register' ? 'Create account' : 'Sign in';
  $('#auth-password').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  $('#auth-error').hidden = true;
}
function authError(msg) {
  const el = $('#auth-error'); el.textContent = msg; el.hidden = !msg;
}
async function handleAuth(e) {
  e.preventDefault();
  authError('');
  state.server = normalizeServer($('#auth-server').value);
  $('#auth-server').value = state.server;
  localStorage.setItem('em_server', state.server);
  const email = $('#auth-email').value.trim();
  const password = $('#auth-password').value;
  if (!email || !password) return authError('Enter your email and password.');
  const btn = $('#auth-submit'); btn.disabled = true;
  btn.textContent = authMode === 'register' ? 'Creating account…' : 'Signing in…';
  try {
    let data;
    if (authMode === 'register') {
      const name = $('#auth-name').value.trim();
      if (!name) { authError('Enter your full name.'); return; }
      data = await api('/api/auth/register', { method: 'POST', noAuthRedirect: true, body: {
        name, email, password, department: $('#auth-dept').value.trim(),
        setup_key: $('#auth-setup').value.trim() } });
    } else {
      data = await api('/api/auth/login', { method: 'POST', noAuthRedirect: true, body: { email, password } });
    }
    if (!data.token || !data.user) throw new Error('The server did not return a session. Try again.');
    state.token = data.token; state.user = data.user;
    localStorage.setItem('em_token', state.token);
    localStorage.setItem('em_user', JSON.stringify(state.user));
    enterApp();
    toast('Welcome, ' + (state.user.name || ''), 'success');
  } catch (err) {
    authError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === 'register' ? 'Create account' : 'Sign in';
  }
}
function logout(notify) {
  cleanupMeeting(false);
  cleanupShare(false);
  stopSignalPoll();
  if (state.sharePollTimer) { clearInterval(state.sharePollTimer); state.sharePollTimer = null; }
  clearPageTimers();
  if (window.desktop && window.desktop.stopTracker) {
    try { window.desktop.stopTracker(); } catch (e) { /* ignore */ }
  }
  state.token = ''; state.user = null; state.settings = null; state.page = null;
  state.onBreak = false; state.clockedOut = false;
  state.seenSignals.clear(); state.promptedShares.clear();
  localStorage.removeItem('em_token'); localStorage.removeItem('em_user');
  $('#app-shell').hidden = true;
  $('#auth-screen').hidden = false;
  $('#auth-server').value = state.server;
  if (notify !== false) toast('Signed out');
}

/* ---------------- shell / router ---------------- */
const PAGES = {
  myday: ['My day', 'Your hours, activity and requests today'],
  dashboard: ['Dashboard', 'Team activity at a glance'],
  employees: ['Employees', 'Everyone on your team'],
  'employee-detail': ['Employee', ''],
  screenshots: ['Screenshots', 'Latest captures from team computers'],
  reports: ['Reports', 'Worked time against expected hours'],
  leave: ['Apply leave', 'Request time off and track your balance'],
  approvals: ['Approvals', 'Pending leave requests'],
  meetings: ['Meetings', 'Start or join a video meeting'],
  'meeting-room': ['Meeting', ''],
  share: ['Screen share', 'View a team member\u2019s screen live'],
  tracker: ['Tracker', 'Activity tracking on this computer'],
  settings: ['Settings', 'Monitoring and workspace options'],
  profile: ['Profile', 'Your details and password'],
};
const ADMIN_PAGES = ['dashboard', 'employees', 'employee-detail', 'screenshots', 'reports', 'approvals', 'settings'];
function clearPageTimers() {
  state.pageTimers.forEach(clearInterval); state.pageTimers = [];
}
function pageTimer(fn, ms) { state.pageTimers.push(setInterval(fn, ms)); }
function setBadge(id, n) {
  const el = $(id); if (!el) return;
  el.hidden = !n; el.textContent = n > 99 ? '99+' : String(n || '');
}
function enterApp() {
  $('#auth-screen').hidden = true;
  $('#app-shell').hidden = false;
  $('#user-name').textContent = state.user.name || '—';
  $('#user-role').textContent = (state.user.role || 'employee') +
    (state.user.department ? ' · ' + state.user.department : '');
  $('#user-avatar').textContent = initials(state.user.name);
  $('#server-line').textContent = state.server;
  $('#server-line').title = state.server;
  const nav = $('#main-nav');
  const navOrder = isAdmin()
    ? ['dashboard', 'employees', 'screenshots', 'reports', 'approvals', 'leave', 'meetings', 'share', 'tracker', 'settings', 'profile']
    : ['myday', 'tracker', 'leave', 'meetings', 'share', 'profile'];
  navOrder.forEach((p) => {
    const b = nav.querySelector('[data-page="' + p + '"]');
    if (b) nav.appendChild(b);
  });
  $$('#main-nav .nav-item').forEach((b) => {
    b.hidden = (b.hasAttribute('data-admin') && !isAdmin()) ||
      (b.hasAttribute('data-employee') && isAdmin());
  });
  const leaveLabel = $('#nav-leave-label');
  if (leaveLabel) leaveLabel.textContent = isAdmin() ? 'Apply leave' : 'My leave';
  startSharePromptPoll();
  navigate(isAdmin() ? 'dashboard' : 'myday');
  api('/api/me').then((d) => {
    if (d.user) {
      state.user = d.user;
      localStorage.setItem('em_user', JSON.stringify(d.user));
      $('#user-name').textContent = d.user.name || '—';
      $('#user-avatar').textContent = initials(d.user.name);
    }
    if (d.settings) state.settings = d.settings;
  }).catch(() => { /* pages surface their own errors */ });
}
function navigate(page, param) {
  if (!state.user) return;
  if (ADMIN_PAGES.includes(page) && !isAdmin()) page = 'myday';
  if (page === 'myday' && isAdmin()) page = 'dashboard';
  if (state.page === 'meeting-room' && page !== 'meeting-room' && meeting.id) {
    const id = meeting.id; cleanupMeeting(false);
    api('/api/meetings/' + id + '/leave', { method: 'POST', body: {} }).catch(() => {});
  }
  clearPageTimers();
  state.page = page;
  const meta = PAGES[page] || [page, ''];
  $('#page-title').textContent = (page === 'leave' && !isAdmin()) ? 'My leave' : meta[0];
  $('#page-subtitle').textContent = meta[1];
  $('#topbar-actions').innerHTML = '';
  $$('#main-nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  const root = $('#page-root');
  root.innerHTML = loadingHtml();
  const renderers = {
    myday: renderMyDay, profile: renderProfile,
    dashboard: renderDashboard, employees: renderEmployees,
    'employee-detail': () => renderEmployeeDetail(param),
    screenshots: renderScreenshots, reports: renderReports,
    leave: renderLeave, approvals: renderApprovals,
    meetings: renderMeetings, 'meeting-room': () => renderMeetingRoom(param),
    share: renderShare, tracker: renderTracker, settings: renderSettings,
  };
  (renderers[page] || renderDashboard)().catch((err) => {
    if (state.page !== page) return;
    root.innerHTML = errorHtml(err.message);
    const retry = $('[data-retry]', root);
    if (retry) retry.onclick = () => navigate(page, param);
  });
  $('#main').scrollTop = 0; window.scrollTo(0, 0);
}
function employeeRowHtml(e) {
  return '<tr class="clickable" data-emp="' + esc(e.id) + '">' +
    '<td><div class="cell-person"><span class="avatar sm">' + esc(initials(e.name)) + '</span>' +
    '<div><strong>' + esc(e.name) + '</strong><span>' + esc(e.department || e.email || '') + '</span></div></div></td>' +
    '<td>' + statusHtml(e.status) + '</td>' +
    '<td class="cell-app">' + (e.current_app
      ? '<strong>' + esc(e.current_app) + '</strong>' + (e.current_title ? '<span>' + esc(e.current_title) + '</span>' : '')
      : '<span class="cell-muted">—</span>') + '</td>' +
    '<td class="num">' + (e.session_start ? fmtTime(e.session_start) : '—') + '</td>' +
    '<td class="num">' + fmtDur(e.worked_sec) + '</td>' +
    '<td>' + prodHtml(e.productivity) + '</td></tr>';
}
function bindEmployeeRows(root) {
  $$('[data-emp]', root).forEach((tr) =>
    tr.addEventListener('click', () => navigate('employee-detail', tr.dataset.emp)));
}
const EMP_TABLE_HEAD = '<thead><tr><th>Employee</th><th>Status</th><th>Current app</th>' +
  '<th>Started</th><th>Worked today</th><th>Productivity</th></tr></thead>';

/* ---------------- dashboard ---------------- */
async function renderDashboard(silent) {
  const root = $('#page-root');
  const d = await api('/api/dashboard');
  if (state.page !== 'dashboard') return;
  setBadge('#badge-approvals', Number(d.pending_leave) || 0);
  setBadge('#badge-share', Number(d.pending_share) || 0);
  const emps = d.employees || [];
  const chart = d.chart || [];
  const maxSec = Math.max(1, ...chart.map((c) => Math.max(Number(c.tracked_sec) || 0, Number(c.worked_sec) || 0)));
  const chartHtml = chart.length
    ? '<div class="chart">' + chart.map((c) => {
        const t = Math.round(((Number(c.tracked_sec) || 0) / maxSec) * 100);
        const w = Math.round(((Number(c.worked_sec) || 0) / maxSec) * 100);
        return '<div class="chart-col"><div class="chart-bars">' +
          '<div class="chart-bar" style="height:' + t + '%" title="Tracked ' + esc(fmtDur(c.tracked_sec)) + '"></div>' +
          '<div class="chart-bar worked" style="height:' + w + '%" title="Worked ' + esc(fmtDur(c.worked_sec)) + '"></div>' +
          '</div><span class="chart-day">' + esc(fmtDayLabel(c.date)) + '</span></div>';
      }).join('') + '</div>' +
      '<div class="chart-legend"><span><i style="background:#c7d2fe"></i>Tracked</span>' +
      '<span><i style="background:#4f46e5"></i>Worked</span></div>'
    : emptyHtml('chart', 'No activity yet', 'Tracked time will appear here once the tracker runs.');
  const topApps = d.top_apps || [];
  const appsHtml = topApps.length
    ? topApps.map((a) => '<div class="app-row"><span class="app-name">' + esc(a.app) +
        '</span><span class="app-time">' + fmtDur(a.sec) + '</span></div>').join('')
    : emptyHtml('monitor', 'No apps recorded', 'App usage for today will show here.');
  root.innerHTML =
    '<div class="kpi-grid">' +
      kpi('users', 'Total employees', d.total_employees != null ? d.total_employees : emps.length, 'On your team') +
      kpi('clock', 'Active now', d.active_now || 0, (d.on_leave || 0) + ' on leave today') +
      kpi('chart', 'Avg productivity', (d.avg_productivity != null ? Math.round(d.avg_productivity) + '%' : '—'), 'Across the team today') +
      kpi('clock', 'Hours today', fmtDur(d.hours_today_sec), 'of ' + fmtDur(d.expected_today_sec) + ' expected') +
      kpi('calendar', 'Pending requests', (Number(d.pending_leave) || 0) + (Number(d.pending_share) || 0),
        (d.pending_leave || 0) + ' leave · ' + (d.pending_share || 0) + ' screen share') +
    '</div>' +
    '<div class="grid-2">' +
      '<div class="card"><h3>Team activity</h3><p class="card-sub">Tracked vs worked time, last ' + chart.length + ' days</p>' + chartHtml + '</div>' +
      '<div class="card"><h3>Top apps today</h3><p class="card-sub">Where time went</p>' + appsHtml + '</div>' +
    '</div>' +
    '<div class="card"><h3>Employees</h3><p class="card-sub">Live status — click a row for detail</p>' +
    (emps.length
      ? '<div class="table-wrap"><table>' + EMP_TABLE_HEAD + '<tbody>' + emps.map(employeeRowHtml).join('') + '</tbody></table></div>'
      : emptyHtml('users', 'No employees yet', 'Ask your team to create an account on this server.')) +
    '</div>';
  bindEmployeeRows(root);
  if (!silent) {
    pageTimer(() => {
      if (state.page === 'dashboard' && document.visibilityState === 'visible') {
        renderDashboard(true).catch(() => {});
      }
    }, 15000);
  }
}
function kpi(icon, label, value, note) {
  return '<div class="kpi"><div class="kpi-label">' + (ICON[icon] || '') + esc(label) + '</div>' +
    '<div class="kpi-value">' + esc(value) + '</div><div class="kpi-note">' + esc(note) + '</div></div>';
}

/* ---------------- employee: my day ---------------- */
function shareMinutes(detailSettings) {
  const v = Number(detailSettings && detailSettings.share_minutes != null
    ? detailSettings.share_minutes
    : (state.settings && state.settings.share_minutes));
  return v > 0 ? v : 15;
}
function pendingSharesForMe(shares) {
  return (shares || []).filter((s) =>
    Number(s.employee_id) === myId() && String(s.status).toLowerCase() === 'pending');
}
function shareAlertHtml(pending, minutes) {
  if (!pending.length) return '';
  const s = pending[0];
  return '<div class="share-alert">' + ICON.monitor +
    '<div class="share-alert-body"><h3>Screen share request' +
    (pending.length > 1 ? ' (' + pending.length + ' pending)' : '') + '</h3>' +
    '<p>' + esc(s.admin_name || 'Your admin') + ' would like to view your screen. ' +
    'Nothing is shared until you accept and pick a screen, and the session ends ' +
    'automatically after ' + esc(minutes) + ' minutes. You can stop it at any time.</p></div>' +
    '<div class="share-alert-actions">' +
    '<button class="btn" data-alert-decline="' + esc(s.id) + '">Decline</button>' +
    '<button class="btn btn-primary" data-alert-accept="' + esc(s.id) +
    '" data-admin="' + esc(s.admin_id) + '">Accept</button></div></div>';
}
function bindShareAlert(root) {
  $$('[data-alert-accept]', root).forEach((b) =>
    b.onclick = () => acceptShare(Number(b.dataset.alertAccept), b.dataset.admin));
  $$('[data-alert-decline]', root).forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try {
      await api('/api/screen-share/' + b.dataset.alertDecline + '/decline', { method: 'POST', body: {} });
      toast('Request declined');
    } catch (err) { toast(err.message, 'error'); }
    if (state.page === 'myday') renderMyDay(true).catch(() => {});
    else if (state.page === 'share') navigate('share');
  });
}
async function myDayClockOut(btn) {
  btn.disabled = true;
  if (window.desktop && typeof window.desktop.stopTracker === 'function') {
    try { await window.desktop.stopTracker(); } catch (e) { /* still clock out on server */ }
  }
  try {
    await api('/api/clock-out', { method: 'POST', body: {} });
    state.clockedOut = true; state.onBreak = false;
    toast('Clocked out. See you next time.', 'success');
  } catch (err) { toast(err.message, 'error'); }
  if (state.page === 'myday') renderMyDay(true).catch(() => {});
}
async function myDayBreak(btn) {
  btn.disabled = true;
  if (window.desktop && typeof window.desktop.stopTracker === 'function') {
    try { await window.desktop.stopTracker(); }
    catch (err) { toast('Could not pause tracking: ' + err.message, 'error'); btn.disabled = false; return; }
  }
  state.onBreak = true;
  toast('On a break — tracking paused');
  if (state.page === 'myday') renderMyDay(true).catch(() => {});
}
async function myDayResume(btn) {
  btn.disabled = true;
  if (!window.desktop || typeof window.desktop.startTracker !== 'function') {
    toast('Desktop bridge unavailable — tracking only works inside the desktop app.', 'error');
    btn.disabled = false; return;
  }
  try {
    await window.desktop.startTracker({ serverUrl: state.server, token: state.token });
    state.onBreak = false; state.clockedOut = false;
    toast('Welcome back — tracking resumed', 'success');
  } catch (err) {
    toast('Could not restart tracker: ' + err.message, 'error');
    btn.disabled = false; return;
  }
  if (state.page === 'myday') renderMyDay(true).catch(() => {});
}
async function renderMyDay(silent) {
  const root = $('#page-root');
  const [d, meetingData, shareData] = await Promise.all([
    api('/api/employees/' + encodeURIComponent(myId()) + '/detail'),
    api('/api/meetings').catch(() => ({ meetings: [] })),
    api('/api/screen-share').catch(() => ({ shares: [] })),
  ]);
  if (state.page !== 'myday') return;
  const e = d.employee || {};
  const day = (d.day && typeof d.day === 'object') ? d.day : {};
  const week = d.week || {};
  const timeline = d.timeline || [];
  const shots = d.screenshots || [];
  const leaves = d.leaves || [];
  const pending = pendingSharesForMe(shareData.shares);
  setBadge('#badge-share', pending.length);
  const workedSec = Number(day.worked_sec) || 0;
  const expectedHours = Number(e.expected_hours) > 0 ? Number(e.expected_hours)
    : (Number(state.settings && state.settings.expected_hours_per_day) > 0
      ? Number(state.settings.expected_hours_per_day) : 8);
  const pct = Math.max(0, Math.min(1, workedSec / (expectedHours * 3600)));
  const circ = 2 * Math.PI * 52;
  const meetings = (meetingData.meetings || []).slice().sort((a, b) =>
    ((parseDate(b.created_at) || 0) - (parseDate(a.created_at) || 0)));
  const meetingPick = meetings.find((m) => String(m.status).toLowerCase() === 'live') || meetings[0] || null;
  const meetingLive = !!(meetingPick && String(meetingPick.status).toLowerCase() === 'live');
  const todayStr = new Date().toDateString();
  const datedShots = shots.filter((s) => parseDate(s.captured_at));
  const shotsToday = datedShots.filter((s) =>
    parseDate(s.captured_at).toDateString() === todayStr).length;
  const shotsValue = datedShots.length ? shotsToday : shots.length;
  const shotsNote = datedShots.length ? 'Captured today' : 'Captured';
  const pendingLeave = leaves.filter((l) => String(l.status).toLowerCase() === 'pending').length;
  const meetingCard = '<div class="kpi"><div class="kpi-label">' + ICON.video +
    esc(meetingLive ? 'Live meeting' : 'Next meeting') + '</div>' +
    (meetingPick
      ? '<div class="kpi-value" style="font-size:19px">' + esc(meetingPick.title || 'Untitled meeting') + '</div>' +
        '<div class="kpi-note">' + (meetingLive ? 'Live now' : esc(fmtDateTime(meetingPick.created_at))) +
        (meetingPick.host_name ? ' · Host ' + esc(meetingPick.host_name) : '') +
        (meetingPick.code ? ' · Code ' + esc(meetingPick.code) : '') + '</div>' +
        '<button class="btn btn-primary btn-sm" id="myday-join">Join</button>'
      : '<div class="kpi-value" style="font-size:19px">No meetings</div>' +
        '<div class="kpi-note">Nothing scheduled right now</div>' +
        '<button class="btn btn-sm" id="myday-join">Open meetings</button>') + '</div>';
  root.innerHTML =
    shareAlertHtml(pending, shareMinutes(d.settings)) +
    '<div class="myday-grid">' +
    '<div class="card clock-card"><h3>Worked today</h3>' +
      '<p class="card-sub">' + esc(fmtDate(new Date().toISOString())) + '</p>' +
      '<div class="clock-ring-wrap">' +
        '<svg viewBox="0 0 120 120"><circle class="clock-ring-track" cx="60" cy="60" r="52"/>' +
        '<circle class="clock-ring-fill" cx="60" cy="60" r="52" stroke-dasharray="' + circ.toFixed(1) +
        '" stroke-dashoffset="' + (circ * (1 - pct)).toFixed(1) + '"/></svg>' +
        '<div class="clock-ring-centre"><strong>' + esc(fmtDur(workedSec)) + '</strong>' +
        '<span>of ' + esc(expectedHours) + 'h expected</span></div></div>' +
      '<div class="kv"><span>Started</span><b>' +
        esc(e.session_start ? fmtTime(e.session_start) : 'Not started yet') + '</b></div>' +
      '<div class="kv"><span>Current app</span><b>' + esc(e.current_app || 'No app yet') + '</b></div>' +
      '<div class="kv"><span>Idle today</span><b>' + esc(fmtDur(day.idle_sec)) + '</b></div>' +
      (state.onBreak
        ? '<div class="break-banner">On a break — tracking is paused.</div>' : '') +
      (state.clockedOut
        ? '<div class="clockedout-banner">Clocked out. Start the tracker to clock back in.</div>' : '') +
      '<div class="clock-actions">' +
        (state.onBreak
          ? '<button class="btn btn-primary" id="myday-resume">' + ICON.play + 'Resume work</button>'
          : '<button class="btn" id="myday-break"' + (state.clockedOut ? ' disabled' : '') + '>' +
            ICON.coffee + 'Take a break</button>') +
        '<button class="btn btn-danger" id="myday-clockout"' +
          (state.clockedOut ? ' disabled' : '') + '>Clock out</button>' +
      '</div></div>' +
    '<div class="myday-kpis">' +
      kpi('chart', 'Productivity', day.productivity != null ? Math.round(Number(day.productivity)) + '%' : '—',
        'Tracked ' + fmtDur(day.tracked_sec) + ' · Idle ' + fmtDur(day.idle_sec)) +
      kpi('clock', 'Hours this week', fmtDur(week.worked_sec), 'Monday to today') +
      kpi('calendar', 'Leave balance',
        e.leave_balance != null ? e.leave_balance + ' days' : '—',
        pendingLeave ? pendingLeave + ' request' + (pendingLeave === 1 ? '' : 's') + ' pending' : 'No pending requests') +
      kpi('image', 'Screenshots', shotsValue, shotsNote) +
      meetingCard +
    '</div></div>' +
    '<div class="card"><h3>My activity — today</h3>' +
    '<p class="card-sub">The same activity your manager sees</p>' +
    (timeline.length
      ? '<div class="table-wrap"><table><thead><tr><th>App</th><th>Window title</th>' +
        '<th>Start</th><th>Duration</th><th>Idle</th></tr></thead><tbody>' +
        timeline.map((t) => '<tr><td><strong>' + esc(t.app || '—') + '</strong></td>' +
          '<td class="cell-app"><span>' + esc(t.title || '—') + '</span></td>' +
          '<td class="num">' + fmtTime(t.start_time) + '</td>' +
          '<td class="num">' + fmtDur(t.duration_sec) + '</td>' +
          '<td class="num cell-muted">' + fmtDur(t.idle_sec) + '</td></tr>').join('') +
        '</tbody></table></div>'
      : emptyHtml('clock', 'No activity yet today',
          'Start the tracker and your apps will appear here.')) + '</div>';
  bindShareAlert(root);
  const breakBtn = $('#myday-break'); if (breakBtn) breakBtn.onclick = () => myDayBreak(breakBtn);
  const resumeBtn = $('#myday-resume'); if (resumeBtn) resumeBtn.onclick = () => myDayResume(resumeBtn);
  const clockBtn = $('#myday-clockout'); if (clockBtn) clockBtn.onclick = () => myDayClockOut(clockBtn);
  const joinBtn = $('#myday-join'); if (joinBtn) joinBtn.onclick = () => navigate('meetings');
  if (!silent) {
    pageTimer(() => {
      if (state.page === 'myday' && document.visibilityState === 'visible') {
        renderMyDay(true).catch(() => {});
      }
    }, 15000);
  }
}
/* ---------------- profile ---------------- */
async function renderProfile() {
  const root = $('#page-root');
  let u = state.user || {};
  try {
    const d = await api('/api/me');
    if (d.user) { u = d.user; state.user = d.user; localStorage.setItem('em_user', JSON.stringify(d.user)); }
    if (d.settings) state.settings = d.settings;
  } catch (e) { /* fall back to the signed-in user we already have */ }
  if (state.page !== 'profile') return;
  root.innerHTML =
    '<div class="grid-half">' +
    '<div class="card"><div class="detail-head" style="margin-bottom:8px">' +
      '<span class="avatar">' + esc(initials(u.name)) + '</span>' +
      '<div><h3>' + esc(u.name || '—') + '</h3><p>' + esc(u.email || '') + '</p></div></div>' +
      '<div class="kv"><span>Name</span><b>' + esc(u.name || '—') + '</b></div>' +
      '<div class="kv"><span>Email</span><b>' + esc(u.email || '—') + '</b></div>' +
      '<div class="kv"><span>Department</span><b>' + esc(u.department || '—') + '</b></div>' +
      '<div class="kv"><span>Role</span><b style="text-transform:capitalize">' +
        esc(u.role || 'employee') + '</b></div>' +
      '<div class="kv"><span>Expected hours</span><b>' +
        esc(u.expected_hours != null ? u.expected_hours + 'h / day' : '—') + '</b></div>' +
      '<p class="profile-note">Expected hours are set by your admin.</p>' +
      '<div style="margin-top:18px"><button class="btn" id="profile-logout">' +
        ICON.logout + 'Logout</button></div></div>' +
    '<div class="card"><h3>Change password</h3>' +
      '<p class="card-sub">Use a password you do not use elsewhere.</p>' +
      '<form id="password-form">' +
      '<label class="field"><span>Current password</span>' +
        '<input id="pw-current" type="password" autocomplete="current-password" required></label>' +
      '<label class="field"><span>New password</span>' +
        '<input id="pw-new" type="password" autocomplete="new-password" required></label>' +
      '<label class="field"><span>Confirm new password</span>' +
        '<input id="pw-confirm" type="password" autocomplete="new-password" required></label>' +
      '<p class="form-error" id="pw-error" hidden></p>' +
      '<button class="btn btn-primary" type="submit" id="pw-submit">Change password</button>' +
      '</form></div></div>';
  $('#profile-logout').onclick = () => logout(true);
  $('#password-form').onsubmit = async (ev) => {
    ev.preventDefault();
    const err = $('#pw-error'); err.hidden = true;
    const current = $('#pw-current').value;
    const next = $('#pw-new').value;
    if (!current || !next) { err.textContent = 'Enter your current and new password.'; err.hidden = false; return; }
    if (next !== $('#pw-confirm').value) {
      err.textContent = 'The new passwords do not match.'; err.hidden = false; return;
    }
    const btn = $('#pw-submit'); btn.disabled = true; btn.textContent = 'Changing…';
    try {
      await api('/api/auth/change-password', { method: 'POST',
        body: { current_password: current, new_password: next } });
      $('#password-form').reset();
      toast('Password changed', 'success');
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false;
      toast(ex.message, 'error');
    }
    btn.disabled = false; btn.textContent = 'Change password';
  };
}
/* ---------------- employees / detail / screenshots ---------------- */
async function renderEmployees() {
  const root = $('#page-root');
  const d = await api('/api/employees');
  if (state.page !== 'employees') return;
  const emps = d.employees || [];
  root.innerHTML = '<div class="card"><h3>All employees</h3><p class="card-sub">' +
    emps.length + (emps.length === 1 ? ' person' : ' people') + ' — click a row for detail</p>' +
    (emps.length
      ? '<div class="table-wrap"><table>' + EMP_TABLE_HEAD + '<tbody>' + emps.map(employeeRowHtml).join('') + '</tbody></table></div>'
      : emptyHtml('users', 'No employees yet', 'Ask your team to create an account on this server.')) + '</div>';
  bindEmployeeRows(root);
}
function shotGridHtml(shots, showName) {
  if (!shots.length) return emptyHtml('image', 'No screenshots yet', 'Captures appear here while the tracker is running.');
  return '<div class="shot-grid">' + shots.map((s) =>
    '<div class="shot" data-shot="' + esc(s.id) + '"><img loading="lazy" src="' + esc(shotUrl(s.id)) +
    '" alt="Screenshot"><div class="shot-meta">' +
    (showName && s.name ? '<strong>' + esc(s.name) + '</strong>' : '<strong>' + esc(fmtDate(s.captured_at)) + '</strong>') +
    '<span>' + esc(fmtTime(s.captured_at)) + '</span></div></div>').join('') + '</div>';
}
function bindShots(root) {
  $$('[data-shot]', root).forEach((el) => el.addEventListener('click', () => {
    $('#modal-root').innerHTML = '<div class="modal-backdrop" data-backdrop>' +
      '<img class="modal-img" src="' + esc(shotUrl(el.dataset.shot)) + '" alt="Screenshot"></div>';
    $('[data-backdrop]').addEventListener('click', closeModal);
  }));
}
async function renderEmployeeDetail(id) {
  const root = $('#page-root');
  const d = await api('/api/employees/' + encodeURIComponent(id) + '/detail');
  if (state.page !== 'employee-detail') return;
  const e = d.employee || {};
  $('#page-subtitle').textContent = e.email || '';
  const daySec = d.day == null ? null : (typeof d.day === 'object' ? d.day.worked_sec : d.day);
  const weekSec = d.week ? d.week.worked_sec : null;
  const timeline = d.timeline || [];
  const shots = d.screenshots || [];
  const leaves = d.leaves || [];
  root.innerHTML =
    '<button class="back-link" id="back-employees"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>All employees</button>' +
    '<div class="detail-head"><span class="avatar">' + esc(initials(e.name)) + '</span>' +
      '<div><h3>' + esc(e.name || 'Employee') + '</h3><p>' + esc(e.email || '') +
      (e.department ? ' · ' + esc(e.department) : '') + ' · ' + esc(e.role || 'employee') + '</p></div>' +
      '<span class="spacer"></span>' + statusHtml(e.status) +
      '<button class="btn" id="detail-share">Request screen share</button></div>' +
    '<div class="kpi-grid">' +
      kpi('clock', 'Worked ' + (d.date ? fmtDate(d.date) : 'today'), daySec != null ? fmtDur(daySec) : '—',
        'Expected ' + (e.expected_hours != null ? e.expected_hours + 'h' : '—')) +
      kpi('chart', 'Worked this week', weekSec != null ? fmtDur(weekSec) : '—', 'Monday to today') +
      kpi('users', 'Leave balance', e.leave_balance != null ? e.leave_balance + ' days' : '—', 'Remaining this year') +
      kpi('clock', 'Last seen', e.last_seen ? fmtDateTime(e.last_seen) : 'Never', e.current_app ? 'In ' + e.current_app : 'No current app') +
    '</div>' +
    '<div class="card" style="margin-bottom:16px"><h3>Activity timeline</h3>' +
    '<p class="card-sub">Apps used ' + (d.date ? 'on ' + esc(fmtDate(d.date)) : 'today') + '</p>' +
    (timeline.length
      ? '<div class="table-wrap"><table><thead><tr><th>App</th><th>Window</th><th>Started</th><th>Duration</th><th>Idle</th></tr></thead><tbody>' +
        timeline.map((t) => '<tr><td><strong>' + esc(t.app || '—') + '</strong></td>' +
          '<td class="cell-app"><span>' + esc(t.title || '—') + '</span></td>' +
          '<td class="num">' + fmtTime(t.start_time) + '</td>' +
          '<td class="num">' + fmtDur(t.duration_sec) + '</td>' +
          '<td class="num cell-muted">' + fmtDur(t.idle_sec) + '</td></tr>').join('') +
        '</tbody></table></div>'
      : emptyHtml('clock', 'No activity recorded', 'Nothing tracked for this day yet.')) + '</div>' +
    '<div class="card" style="margin-bottom:16px"><h3>Screenshots</h3><p class="card-sub">Click to enlarge</p>' +
      shotGridHtml(shots, false) + '</div>' +
    '<div class="card"><h3>Leave history</h3><p class="card-sub">Recent requests</p>' +
      leavesTableHtml(leaves, false) + '</div>';
  $('#back-employees').onclick = () => navigate('employees');
  $('#detail-share').onclick = async (ev) => {
    ev.target.disabled = true;
    try {
      await api('/api/screen-share/request', { method: 'POST', body: { employee_id: Number(id) } });
      toast('Screen share requested from ' + (e.name || 'employee'), 'success');
      navigate('share');
    } catch (err) { toast(err.message, 'error'); ev.target.disabled = false; }
  };
  bindShots(root);
}
async function renderScreenshots() {
  const root = $('#page-root');
  $('#topbar-actions').innerHTML =
    '<select id="shot-limit" class="btn" style="padding-right:28px">' +
    '<option value="24">Latest 24</option><option value="48">Latest 48</option><option value="96">Latest 96</option></select>' +
    '<button class="btn" id="shot-refresh">Refresh</button>';
  const load = async () => {
    root.innerHTML = loadingHtml();
    try {
      const d = await api('/api/screenshots?limit=' + encodeURIComponent($('#shot-limit').value));
      if (state.page !== 'screenshots') return;
      root.innerHTML = '<div class="card">' + shotGridHtml(d.screenshots || [], true) + '</div>';
      bindShots(root);
    } catch (err) {
      root.innerHTML = errorHtml(err.message);
      const r = $('[data-retry]', root); if (r) r.onclick = load;
    }
  };
  $('#shot-limit').onchange = load;
  $('#shot-refresh').onclick = load;
  await load();
}

/* ---------------- reports ---------------- */
let reportRange = 'week';
async function renderReports() {
  const root = $('#page-root');
  $('#topbar-actions').innerHTML =
    '<div class="segmented" id="report-range">' +
    ['today', 'week', 'month'].map((r) =>
      '<button data-range="' + r + '"' + (r === reportRange ? ' class="active"' : '') + '>' +
      r[0].toUpperCase() + r.slice(1) + '</button>').join('') + '</div>' +
    '<button class="btn btn-primary" id="report-csv">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>' +
    'Download CSV</button>';
  $$('#report-range button').forEach((b) => b.onclick = () => { reportRange = b.dataset.range; navigate('reports'); });
  $('#report-csv').onclick = downloadCsv;
  const d = await api('/api/reports?range=' + encodeURIComponent(reportRange));
  if (state.page !== 'reports') return;
  const rows = d.rows || [];
  root.innerHTML = '<div class="card"><h3>' + esc(reportRange[0].toUpperCase() + reportRange.slice(1)) + ' report</h3>' +
    '<p class="card-sub">' + esc(fmtDate(d.from)) + ' – ' + esc(fmtDate(d.to)) + '</p>' +
    (rows.length
      ? '<div class="table-wrap"><table><thead><tr><th>Employee</th><th>Worked</th><th>Expected</th>' +
        '<th>Difference</th><th>Productivity</th><th>Top app</th></tr></thead><tbody>' +
        rows.map((r) => '<tr><td><div class="cell-person"><span class="avatar sm">' + esc(initials(r.name)) +
          '</span><div><strong>' + esc(r.name) + '</strong><span>' + esc(r.department || '') + '</span></div></div></td>' +
          '<td class="num">' + fmtDur(r.worked_sec) + '</td>' +
          '<td class="num cell-muted">' + fmtDur(r.expected_sec) + '</td>' +
          '<td class="num ' + (Number(r.diff_sec) >= 0 ? 'diff-pos' : 'diff-neg') + '">' + fmtSigned(r.diff_sec) + '</td>' +
          '<td>' + prodHtml(r.productivity) + '</td>' +
          '<td>' + esc(r.top_app || '—') + '</td></tr>').join('') +
        '</tbody></table></div>'
      : emptyHtml('chart', 'No report data', 'No tracked time in this period yet.')) + '</div>';
}
async function downloadCsv() {
  const btn = $('#report-csv'); btn.disabled = true;
  try {
    const res = await fetch(state.server + '/api/reports.csv?range=' + encodeURIComponent(reportRange), {
      headers: { Authorization: 'Bearer ' + state.token },
    });
    if (!res.ok) throw new Error('CSV download failed (' + res.status + ')');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'employee-report-' + reportRange + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('CSV downloaded', 'success');
  } catch (err) { toast(err.message, 'error'); }
  btn.disabled = false;
}

/* ---------------- leave / approvals ---------------- */
function leavesTableHtml(leaves, showPerson) {
  if (!leaves || !leaves.length) return emptyHtml('calendar', 'No leave requests', 'Requests will appear here.');
  return '<div class="table-wrap"><table><thead><tr>' +
    (showPerson ? '<th>Employee</th>' : '') +
    '<th>Type</th><th>From</th><th>To</th><th>Reason</th><th>Status</th>' +
    (showPerson ? '<th></th>' : '') + '</tr></thead><tbody>' +
    leaves.map((l) => '<tr>' +
      (showPerson ? '<td><div class="cell-person"><span class="avatar sm">' + esc(initials(l.name)) +
        '</span><div><strong>' + esc(l.name || '') + '</strong><span>' + esc(l.department || l.email || '') +
        '</span></div></div></td>' : '') +
      '<td style="text-transform:capitalize">' + esc(String(l.type || '').replace(/_/g, ' ')) + '</td>' +
      '<td class="num">' + fmtDate(l.from_date) + '</td>' +
      '<td class="num">' + fmtDate(l.to_date) + '</td>' +
      '<td class="cell-app"><span>' + esc(l.reason || '—') + '</span></td>' +
      '<td>' + pillHtml(l.status) + '</td>' +
      (showPerson ? '<td class="num"><button class="btn btn-sm btn-primary" data-approve="' + esc(l.id) +
        '">Approve</button> <button class="btn btn-sm" data-reject="' + esc(l.id) + '">Reject</button></td>' : '') +
      '</tr>').join('') + '</tbody></table></div>';
}
async function renderLeave() {
  const root = $('#page-root');
  const d = await api('/api/leave/mine');
  if (state.page !== 'leave') return;
  const today = new Date().toISOString().slice(0, 10);
  root.innerHTML =
    '<div class="grid-half">' +
    '<div class="card"><h3>Request leave</h3><p class="card-sub">Your manager will be notified to approve it.</p>' +
    '<form id="leave-form"><div class="form-grid">' +
      '<label class="field span2"><span>Type</span><select id="leave-type">' +
        '<option value="annual">Annual leave</option><option value="sick">Sick leave</option>' +
        '<option value="casual">Casual leave</option><option value="unpaid">Unpaid leave</option>' +
        '<option value="other">Other</option></select></label>' +
      '<label class="field"><span>From</span><input id="leave-from" type="date" value="' + today + '" required></label>' +
      '<label class="field"><span>To</span><input id="leave-to" type="date" value="' + today + '" required></label>' +
      '<label class="field span2"><span>Reason</span><textarea id="leave-reason" placeholder="Brief reason (optional)"></textarea></label>' +
    '</div><p class="form-error" id="leave-error" hidden></p>' +
    '<button class="btn btn-primary" type="submit" id="leave-submit">Submit request</button></form></div>' +
    '<div class="card"><h3>Leave balance</h3><p class="card-sub">Days remaining</p>' +
      '<div class="balance-hero"><span class="big">' +
      esc(d.leave_balance != null ? d.leave_balance : '—') + '</span><span class="cell-muted">days available</span></div>' +
      '<div style="margin-top:16px">' +
      '<div class="kv"><span>Pending requests</span><b>' +
        (d.leaves || []).filter((l) => l.status === 'pending').length + '</b></div>' +
      '<div class="kv"><span>Approved</span><b>' +
        (d.leaves || []).filter((l) => l.status === 'approved').length + '</b></div></div></div>' +
    '</div>' +
    '<div class="card"><h3>My requests</h3><p class="card-sub">Your leave history</p>' +
      leavesTableHtml(d.leaves || [], false) + '</div>';
  $('#leave-form').onsubmit = async (e) => {
    e.preventDefault();
    const err = $('#leave-error'); err.hidden = true;
    const from = $('#leave-from').value, to = $('#leave-to').value;
    if (!from || !to) { err.textContent = 'Pick both dates.'; err.hidden = false; return; }
    if (to < from) { err.textContent = 'The end date is before the start date.'; err.hidden = false; return; }
    const btn = $('#leave-submit'); btn.disabled = true; btn.textContent = 'Submitting…';
    try {
      await api('/api/leave', { method: 'POST', body: {
        type: $('#leave-type').value, from_date: from, to_date: to,
        reason: $('#leave-reason').value.trim() } });
      toast('Leave request submitted', 'success');
      navigate('leave');
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false;
      btn.disabled = false; btn.textContent = 'Submit request';
    }
  };
}
async function renderApprovals() {
  const root = $('#page-root');
  const d = await api('/api/leave/pending');
  if (state.page !== 'approvals') return;
  const leaves = d.leaves || [];
  setBadge('#badge-approvals', leaves.length);
  root.innerHTML = '<div class="card"><h3>Pending leave requests</h3><p class="card-sub">' +
    (leaves.length ? leaves.length + ' waiting for your decision' : 'All caught up') + '</p>' +
    (leaves.length ? leavesTableHtml(leaves, true)
      : emptyHtml('calendar', 'No pending requests', 'New leave requests will appear here for approval.')) + '</div>';
  const act = async (id, verb, btn) => {
    btn.disabled = true;
    try {
      await api('/api/leave/' + encodeURIComponent(id) + '/' + verb, { method: 'POST', body: {} });
      toast('Request ' + (verb === 'approve' ? 'approved' : 'rejected'), 'success');
      navigate('approvals');
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
  };
  $$('[data-approve]', root).forEach((b) => b.onclick = () => act(b.dataset.approve, 'approve', b));
  $$('[data-reject]', root).forEach((b) => b.onclick = () => act(b.dataset.reject, 'reject', b));
}

/* ---------------- settings ---------------- */
async function renderSettings() {
  const root = $('#page-root');
  const d = await api('/api/settings');
  if (state.page !== 'settings') return;
  const s = d.settings || {};
  state.settings = s;
  const numField = (id, label, val, min, step) =>
    '<label class="field"><span>' + label + '</span><input id="' + id + '" type="number" min="' + min +
    '" step="' + step + '" value="' + esc(val != null ? val : '') + '"></label>';
  root.innerHTML =
    '<div class="card" style="max-width:720px"><h3>Workspace settings</h3>' +
    '<p class="card-sub">These apply to every tracker connected to this server.</p>' +
    '<form id="settings-form"><div class="form-grid">' +
      numField('set-shot', 'Screenshot interval (minutes)', s.screenshot_interval_minutes, 1, 1) +
      numField('set-idle', 'Idle after (minutes)', s.idle_minutes, 1, 1) +
      numField('set-retention', 'Keep data for (days)', s.retention_days, 1, 1) +
      numField('set-hours', 'Expected hours per day', s.expected_hours_per_day, 0, 0.5) +
      numField('set-share', 'Screen share length (minutes)', s.share_minutes, 1, 1) +
      '<label class="field"><span>Working days</span><input id="set-days" type="text" value="' +
        esc(s.working_days || '') + '" placeholder="e.g. Mon,Tue,Wed,Thu,Fri"></label>' +
    '</div>' +
    '<div class="switch-row"><div><strong>Activity tracking</strong>' +
      '<p>Record which apps and windows are used.</p></div>' +
      '<label class="switch"><input type="checkbox" id="set-tracking"' +
      (String(s.activity_tracking) === '1' ? ' checked' : '') + '><i></i></label></div>' +
    '<p class="form-error" id="settings-error" hidden></p>' +
    '<div style="margin-top:18px"><button class="btn btn-primary" type="submit" id="settings-submit">Save settings</button></div>' +
    '</form></div>';
  $('#settings-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#settings-submit'); btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const body = {
        screenshot_interval_minutes: Number($('#set-shot').value),
        idle_minutes: Number($('#set-idle').value),
        retention_days: Number($('#set-retention').value),
        expected_hours_per_day: Number($('#set-hours').value),
        share_minutes: Number($('#set-share').value),
        working_days: $('#set-days').value.trim(),
        activity_tracking: $('#set-tracking').checked ? '1' : '0',
      };
      const r = await api('/api/settings', { method: 'PUT', body });
      state.settings = r.settings || body;
      toast('Settings saved', 'success');
    } catch (err) {
      const el = $('#settings-error'); el.textContent = err.message; el.hidden = false;
    }
    btn.disabled = false; btn.textContent = 'Save settings';
  };
}

/* ---------------- WebRTC signalling ---------------- */
const RTC_CONFIG = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
function sendSignal(kind, refId, toUserId, type, payload) {
  return api('/api/signals', { method: 'POST', body: {
    kind, ref_id: refId, to_user_id: toUserId, type, payload } }).catch(() => {});
}
function signalPayload(sig) {
  let p = sig.payload;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = {}; } }
  return p || {};
}
function ensureSignalPoll() {
  if (state.signalTimer) return;
  const tick = async () => {
    if (!meeting.id && !share.id) { stopSignalPoll(); return; }
    try {
      const d = await api('/api/signals');
      for (const sig of d.signals || []) {
        if (sig.id != null) {
          if (state.seenSignals.has(sig.id)) continue;
          state.seenSignals.add(sig.id);
        }
        if (sig.kind === 'meeting' && meeting.id && Number(sig.ref_id) === Number(meeting.id)) {
          await handleMeetingSignal(sig);
        } else if (sig.kind === 'share' && share.id && Number(sig.ref_id) === Number(share.id)) {
          await handleShareSignal(sig);
        }
      }
    } catch (e) { /* transient; next tick retries */ }
  };
  state.signalTimer = setInterval(tick, 2000);
  tick();
}
function stopSignalPoll() {
  if (state.signalTimer) { clearInterval(state.signalTimer); state.signalTimer = null; }
}
async function flushIce(entry) {
  const queued = entry.pendingIce.splice(0);
  for (const c of queued) {
    try { await entry.pc.addIceCandidate(c); } catch (e) { /* stale candidate */ }
  }
}

/* ---------------- meetings: lobby ---------------- */
const meeting = {
  id: null, code: '', title: '', hostId: null, admitted: false,
  localStream: null, screenStream: null, sharing: false,
  micOn: true, camOn: true, pcs: new Map(), participants: [],
  chatCount: -1, detail: null,
};
async function renderMeetings() {
  const root = $('#page-root');
  const d = await api('/api/meetings');
  if (state.page !== 'meetings') return;
  const list = d.meetings || [];
  root.innerHTML =
    '<div class="meeting-actions">' +
    '<div class="card"><h3>Start a meeting</h3><p class="card-sub">Create a room and share the code with your team.</p>' +
      '<form id="meeting-create"><label class="field"><span>Title</span>' +
      '<input id="meeting-title" type="text" placeholder="e.g. Daily standup"></label>' +
      '<button class="btn btn-primary" type="submit" id="meeting-create-btn">' + ICON.video + 'Create meeting</button></form></div>' +
    '<div class="card"><h3>Join with a code</h3><p class="card-sub">Enter the code the host shared with you.</p>' +
      '<form id="meeting-join"><label class="field"><span>Meeting code</span>' +
      '<div class="join-row"><input id="meeting-code" type="text" placeholder="ABC123" autocomplete="off">' +
      '<button class="btn btn-primary" type="submit" id="meeting-join-btn">Join</button></div></label>' +
      '<p class="form-error" id="meeting-error" hidden></p></form></div>' +
    '</div>' +
    '<div class="card"><h3>Recent meetings</h3><p class="card-sub">Meetings on this server</p>' +
    (list.length
      ? '<div class="table-wrap"><table><thead><tr><th>Meeting</th><th>Code</th><th>Host</th><th>People</th><th>Status</th><th>Created</th><th></th></tr></thead><tbody>' +
        list.map((m) => '<tr><td><strong>' + esc(m.title || 'Untitled meeting') + '</strong></td>' +
          '<td><span class="code-chip">' + esc(m.code) + '</span></td>' +
          '<td>' + esc(m.host_name || '—') + '</td>' +
          '<td class="num">' + esc(m.people != null ? m.people : '—') + '</td>' +
          '<td>' + pillHtml(m.status || 'live') + '</td>' +
          '<td class="num cell-muted">' + fmtDateTime(m.created_at) + '</td>' +
          '<td class="num">' + (String(m.status).toLowerCase() !== 'ended'
            ? '<button class="btn btn-sm btn-primary" data-join-code="' + esc(m.code) + '">Join</button>' : '') +
          '</td></tr>').join('') + '</tbody></table></div>'
      : emptyHtml('video', 'No meetings yet', 'Create the first meeting above.')) + '</div>';
  $('#meeting-create').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#meeting-create-btn'); btn.disabled = true;
    try {
      const r = await api('/api/meetings', { method: 'POST',
        body: { title: $('#meeting-title').value.trim() || 'Meeting' } });
      enterMeeting(r.meeting, true);
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
  };
  const join = async (code) => {
    code = String(code || '').trim().toUpperCase();
    if (!code) return;
    const errEl = $('#meeting-error'); if (errEl) errEl.hidden = true;
    try {
      const r = await api('/api/meetings/join', { method: 'POST', body: { code } });
      enterMeeting(r.meeting, r.status === 'admitted');
    } catch (err) {
      if (errEl) { errEl.textContent = err.message; errEl.hidden = false; }
      else toast(err.message, 'error');
    }
  };
  $('#meeting-join').onsubmit = (e) => { e.preventDefault(); join($('#meeting-code').value); };
  $$('[data-join-code]', root).forEach((b) => b.onclick = () => join(b.dataset.joinCode));
}
function enterMeeting(m, admitted) {
  if (!m || m.id == null) { toast('The server did not return a meeting.', 'error'); return; }
  cleanupMeeting(false);
  meeting.id = m.id; meeting.code = m.code || ''; meeting.title = m.title || 'Meeting';
  meeting.hostId = m.host_id != null ? Number(m.host_id) : null;
  meeting.admitted = !!admitted || meeting.hostId === myId();
  meeting.chatCount = -1;
  navigate('meeting-room');
}

/* ---------------- meetings: room ---------------- */
const CTRL_ICON = {
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>',
  micOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>',
  cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>',
  camOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.66 0H14a2 2 0 0 1 2 2v3.34l1 1L23 7v10"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/><polyline points="9 10 12 7 15 10"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>',
};
async function renderMeetingRoom() {
  const root = $('#page-root');
  if (!meeting.id) { navigate('meetings'); return; }
  $('#page-title').textContent = meeting.title || 'Meeting';
  $('#page-subtitle').innerHTML = 'Code <span class="code-chip">' + esc(meeting.code) + '</span>';
  if (!meeting.admitted) {
    root.innerHTML = '<div class="card waiting-screen"><div class="spinner"></div>' +
      '<h3>Waiting to be let in</h3><p class="card-sub" style="margin-top:6px">' +
      'The host has been asked to admit you. Keep this window open.</p>' +
      '<button class="btn" id="waiting-cancel">Cancel</button></div>';
    $('#waiting-cancel').onclick = () => leaveMeeting(false);
    pageTimer(pollMeetingDetail, 3000);
    await pollMeetingDetail();
    return;
  }
  root.innerHTML =
    '<div id="waiting-requests"></div>' +
    '<div class="room-layout"><div>' +
      '<div class="video-grid" id="video-grid"></div>' +
      '<div class="room-controls">' +
        '<button class="ctrl" id="ctrl-mic" title="Mute / unmute">' + CTRL_ICON.mic + '</button>' +
        '<button class="ctrl" id="ctrl-cam" title="Camera on / off">' + CTRL_ICON.cam + '</button>' +
        '<button class="ctrl" id="ctrl-share" title="Share your screen">' + CTRL_ICON.share + '</button>' +
        '<button class="ctrl leave" id="ctrl-leave">' + CTRL_ICON.phone + 'Leave</button>' +
        (meeting.hostId === myId()
          ? '<button class="btn btn-danger" id="ctrl-end" style="border-radius:99px;padding:0 20px;height:50px">End for all</button>' : '') +
      '</div>' +
      '<p class="cell-muted" id="room-note" style="text-align:center;margin-top:12px;font-size:12.5px"></p>' +
    '</div>' +
    '<div class="card chat-card"><div class="chat-head"><h3>Chat</h3></div>' +
      '<div class="chat-list" id="chat-list"></div>' +
      '<form class="chat-form" id="chat-form"><input id="chat-input" type="text" placeholder="Message everyone" autocomplete="off">' +
      '<button class="btn btn-primary btn-sm" type="submit">Send</button></form></div></div>';
  $('#ctrl-mic').onclick = toggleMic;
  $('#ctrl-cam').onclick = toggleCam;
  $('#ctrl-share').onclick = toggleMeetingShare;
  $('#ctrl-leave').onclick = () => leaveMeeting(false);
  const endBtn = $('#ctrl-end');
  if (endBtn) endBtn.onclick = () => leaveMeeting(true);
  $('#chat-form').onsubmit = async (e) => {
    e.preventDefault();
    const input = $('#chat-input');
    const msg = input.value.trim(); if (!msg) return;
    input.value = '';
    try {
      await api('/api/meetings/' + meeting.id + '/chat', { method: 'POST', body: { message: msg } });
      pollMeetingDetail();
    } catch (err) { toast(err.message, 'error'); input.value = msg; }
  };
  await startLocalMedia();
  renderTiles();
  ensureSignalPoll();
  pageTimer(pollMeetingDetail, 3000);
  await pollMeetingDetail();
}
async function startLocalMedia() {
  if (meeting.localStream) return;
  try {
    meeting.localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  } catch (e1) {
    try {
      meeting.localStream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
      meeting.camOn = false;
      toast('No camera available — joined with audio only.');
    } catch (e2) {
      meeting.localStream = null; meeting.micOn = false; meeting.camOn = false;
      toast('Camera and microphone unavailable. You can still see and hear others.', 'error');
    }
  }
  syncControlButtons();
}
function syncControlButtons() {
  const mic = $('#ctrl-mic'), cam = $('#ctrl-cam'), shr = $('#ctrl-share');
  if (mic) { mic.innerHTML = meeting.micOn ? CTRL_ICON.mic : CTRL_ICON.micOff; mic.classList.toggle('off', !meeting.micOn); }
  if (cam) { cam.innerHTML = meeting.camOn ? CTRL_ICON.cam : CTRL_ICON.camOff; cam.classList.toggle('off', !meeting.camOn); }
  if (shr) shr.classList.toggle('off', meeting.sharing);
}
function toggleMic() {
  if (!meeting.localStream) return;
  meeting.micOn = !meeting.micOn;
  meeting.localStream.getAudioTracks().forEach((t) => { t.enabled = meeting.micOn; });
  syncControlButtons();
}
function toggleCam() {
  if (!meeting.localStream || !meeting.localStream.getVideoTracks().length) {
    toast('No camera available on this device.', 'error'); return;
  }
  meeting.camOn = !meeting.camOn;
  if (!meeting.sharing) meeting.localStream.getVideoTracks().forEach((t) => { t.enabled = meeting.camOn; });
  syncControlButtons(); renderTiles();
}
async function toggleMeetingShare() {
  if (meeting.sharing) { stopMeetingShare(); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); }
  catch (e) { return; } // user cancelled the picker
  const track = stream.getVideoTracks()[0];
  if (!track) { stream.getTracks().forEach((t) => t.stop()); return; }
  meeting.screenStream = stream; meeting.sharing = true;
  meeting.pcs.forEach((entry) => {
    const sender = entry.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (sender) sender.replaceTrack(track).catch(() => {});
    else if (meeting.localStream) entry.pc.addTrack(track, stream);
  });
  track.onended = () => stopMeetingShare();
  syncControlButtons(); renderTiles();
  toast('You are sharing your screen', 'success');
}
function stopMeetingShare() {
  if (!meeting.sharing) return;
  meeting.sharing = false;
  const camTrack = meeting.localStream ? meeting.localStream.getVideoTracks()[0] : null;
  meeting.pcs.forEach((entry) => {
    const sender = entry.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (sender && camTrack) sender.replaceTrack(camTrack).catch(() => {});
  });
  if (meeting.screenStream) meeting.screenStream.getTracks().forEach((t) => t.stop());
  meeting.screenStream = null;
  syncControlButtons(); renderTiles();
}

function tileHtml(id, name, isLocal) {
  return '<div class="tile' + (isLocal ? ' local' : '') + '" data-tile="' + esc(id) + '">' +
    '<div class="tile-placeholder"><span class="avatar">' + esc(initials(name)) + '</span>' +
    '<span>' + esc(isLocal ? 'Camera off' : 'Connecting…') + '</span></div>' +
    '<video autoplay playsinline' + (isLocal ? ' muted' : '') + ' hidden></video>' +
    '<span class="tile-name">' + esc(name) + (isLocal ? ' (you)' : '') +
    (Number(id) === meeting.hostId ? ' · Host' : '') + '</span></div>';
}
function renderTiles() {
  const grid = $('#video-grid'); if (!grid) return;
  const others = meeting.participants.filter((p) => Number(p.id) !== myId());
  const wanted = new Set([String(myId()), ...others.map((p) => String(p.id))]);
  $$('.tile', grid).forEach((t) => { if (!wanted.has(t.dataset.tile)) t.remove(); });
  if (!grid.querySelector('[data-tile="' + myId() + '"]')) {
    grid.insertAdjacentHTML('afterbegin', tileHtml(myId(), state.user.name || 'You', true));
  }
  others.forEach((p) => {
    if (!grid.querySelector('[data-tile="' + p.id + '"]')) {
      grid.insertAdjacentHTML('beforeend', tileHtml(p.id, p.name || 'Participant', false));
    }
  });
  const localVideo = grid.querySelector('[data-tile="' + myId() + '"] video');
  const localPh = grid.querySelector('[data-tile="' + myId() + '"] .tile-placeholder');
  const localStream = meeting.sharing && meeting.screenStream ? meeting.screenStream : meeting.localStream;
  if (localVideo && localStream && (meeting.camOn || meeting.sharing)) {
    if (localVideo.srcObject !== localStream) localVideo.srcObject = localStream;
    localVideo.hidden = false; if (localPh) localPh.hidden = true;
  } else if (localVideo) {
    localVideo.hidden = true; if (localPh) localPh.hidden = false;
  }
  meeting.pcs.forEach((entry, uid) => {
    if (!entry.remoteStream) return;
    const v = grid.querySelector('[data-tile="' + uid + '"] video');
    const ph = grid.querySelector('[data-tile="' + uid + '"] .tile-placeholder');
    if (v && v.srcObject !== entry.remoteStream) v.srcObject = entry.remoteStream;
    if (v) v.hidden = false;
    if (ph) ph.hidden = true;
  });
  const note = $('#room-note');
  if (note) note.textContent = others.length
    ? others.length + (others.length === 1 ? ' other person' : ' other people') + ' in this meeting'
    : 'You are the only one here. Share code ' + meeting.code + ' to invite your team.';
}
function createPeer(userId) {
  const pc = new RTCPeerConnection(RTC_CONFIG);
  const entry = { pc, pendingIce: [], remoteStream: null };
  meeting.pcs.set(Number(userId), entry);
  const outStream = meeting.sharing && meeting.screenStream ? meeting.screenStream : meeting.localStream;
  if (meeting.localStream) {
    meeting.localStream.getAudioTracks().forEach((t) => pc.addTrack(t, meeting.localStream));
  }
  const videoTrack = outStream ? outStream.getVideoTracks()[0] : null;
  if (videoTrack) pc.addTrack(videoTrack, outStream);
  if (!meeting.localStream || !meeting.localStream.getAudioTracks().length) {
    pc.addTransceiver('audio', { direction: 'recvonly' });
  }
  if (!videoTrack) pc.addTransceiver('video', { direction: 'recvonly' });
  pc.onicecandidate = (e) => {
    if (e.candidate) sendSignal('meeting', meeting.id, Number(userId), 'ice', { candidate: e.candidate.toJSON() });
  };
  pc.ontrack = (e) => {
    entry.remoteStream = e.streams[0] || new MediaStream([e.track]);
    renderTiles();
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(pc.connectionState)) renderTiles();
  };
  return entry;
}
async function maybeOffer(userId) {
  const entry = meeting.pcs.get(Number(userId)) || createPeer(userId);
  if (myId() >= Number(userId)) return; // lower id initiates
  if (entry.pc.signalingState !== 'stable' || entry.offerSent) return;
  entry.offerSent = true;
  try {
    const offer = await entry.pc.createOffer();
    await entry.pc.setLocalDescription(offer);
    await sendSignal('meeting', meeting.id, Number(userId), 'offer', { sdp: entry.pc.localDescription });
  } catch (e) { entry.offerSent = false; }
}
async function handleMeetingSignal(sig) {
  const from = Number(sig.from_user);
  if (!from || from === myId()) return;
  const payload = signalPayload(sig);
  const entry = meeting.pcs.get(from) || createPeer(from);
  try {
    if (sig.type === 'offer' && payload.sdp) {
      await entry.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
      await flushIce(entry);
      const answer = await entry.pc.createAnswer();
      await entry.pc.setLocalDescription(answer);
      await sendSignal('meeting', meeting.id, from, 'answer', { sdp: entry.pc.localDescription });
    } else if (sig.type === 'answer' && payload.sdp) {
      if (entry.pc.signalingState === 'have-local-offer') {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
        await flushIce(entry);
      }
    } else if (sig.type === 'ice' && payload.candidate) {
      const cand = new RTCIceCandidate(payload.candidate);
      if (entry.pc.remoteDescription) await entry.pc.addIceCandidate(cand);
      else entry.pendingIce.push(cand);
    }
  } catch (e) { /* renegotiation race; next offer settles it */ }
}
async function pollMeetingDetail() {
  if (!meeting.id || state.page !== 'meeting-room') return;
  let d;
  try { d = await api('/api/meetings/' + meeting.id); }
  catch (e) { return; }
  if (state.page !== 'meeting-room' || !meeting.id) return;
  meeting.detail = d;
  const m = d.meeting || {};
  if (m.title) { meeting.title = m.title; $('#page-title').textContent = m.title; }
  if (m.code) meeting.code = m.code;
  if (m.host_id != null) meeting.hostId = Number(m.host_id);
  if (String(m.status).toLowerCase() === 'ended') {
    cleanupMeeting(false);
    toast('This meeting has ended.');
    navigate('meetings');
    return;
  }
  const wasAdmitted = meeting.admitted;
  meeting.admitted = !!d.admitted || meeting.hostId === myId();
  if (!wasAdmitted && meeting.admitted) { renderMeetingRoom(); return; }
  if (!meeting.admitted) {
    const req = d.my_request;
    const reqStatus = req && typeof req === 'object' ? String(req.status || '') : String(req || '');
    if (reqStatus.toLowerCase() === 'declined') {
      cleanupMeeting(false);
      toast('The host declined your request to join.', 'error');
      navigate('meetings');
    }
    return;
  }
  meeting.participants = d.participants || [];
  const present = new Set(meeting.participants.map((p) => Number(p.id)));
  meeting.pcs.forEach((entry, uid) => {
    if (!present.has(uid)) { try { entry.pc.close(); } catch (e) {} meeting.pcs.delete(uid); }
  });
  meeting.participants.forEach((p) => {
    if (Number(p.id) !== myId()) maybeOffer(p.id);
  });
  renderTiles();
  renderWaitingRequests(d.requests || []);
  renderChat(d.chat || []);
}
function renderWaitingRequests(requests) {
  const box = $('#waiting-requests'); if (!box) return;
  if (meeting.hostId !== myId() || !requests.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<div class="waiting-box"><h4>Waiting to join (' + requests.length + ')</h4>' +
    requests.map((r) => '<div class="waiting-row"><span class="avatar sm">' + esc(initials(r.name)) +
      '</span><span>' + esc(r.name || 'Someone') + '</span>' +
      '<button class="btn btn-sm btn-primary" data-admit="' + esc(r.user_id) + '">Admit</button>' +
      '<button class="btn btn-sm" data-decline="' + esc(r.user_id) + '">Decline</button></div>').join('') + '</div>';
  const act = async (uid, verb) => {
    try {
      await api('/api/meetings/' + meeting.id + '/' + verb, { method: 'POST', body: { user_id: Number(uid) } });
      pollMeetingDetail();
    } catch (err) { toast(err.message, 'error'); }
  };
  $$('[data-admit]', box).forEach((b) => b.onclick = () => act(b.dataset.admit, 'admit'));
  $$('[data-decline]', box).forEach((b) => b.onclick = () => act(b.dataset.decline, 'decline'));
}
function renderChat(chat) {
  const list = $('#chat-list'); if (!list) return;
  if (chat.length === meeting.chatCount) return;
  meeting.chatCount = chat.length;
  list.innerHTML = chat.length
    ? chat.map((c) => '<div class="chat-msg"><span class="chat-who">' + esc(c.name || 'Someone') +
        '</span><span class="chat-when">' + fmtTime(c.created_at) + '</span><p>' + esc(c.message) + '</p></div>').join('')
    : '<p class="cell-muted" style="font-size:13px">No messages yet. Say hello.</p>';
  list.scrollTop = list.scrollHeight;
}
function cleanupMeeting(stopTracks) {
  meeting.pcs.forEach((entry) => { try { entry.pc.close(); } catch (e) {} });
  meeting.pcs.clear();
  if (meeting.screenStream) meeting.screenStream.getTracks().forEach((t) => t.stop());
  if (meeting.localStream) meeting.localStream.getTracks().forEach((t) => t.stop());
  meeting.id = null; meeting.code = ''; meeting.title = ''; meeting.hostId = null;
  meeting.admitted = false; meeting.localStream = null; meeting.screenStream = null;
  meeting.sharing = false; meeting.micOn = true; meeting.camOn = true;
  meeting.participants = []; meeting.chatCount = -1; meeting.detail = null;
  if (!share.id) stopSignalPoll();
}
async function leaveMeeting(endForAll) {
  const id = meeting.id;
  cleanupMeeting(false);
  clearPageTimers();
  if (id) {
    try {
      await api('/api/meetings/' + id + (endForAll ? '/end' : '/leave'), { method: 'POST', body: {} });
    } catch (e) { /* already gone */ }
  }
  toast(endForAll ? 'Meeting ended for everyone' : 'You left the meeting');
  navigate('meetings');
}

/* ---------------- screen share ---------------- */
const share = {
  id: null, role: null, pc: null, stream: null, remoteStream: null,
  pendingIce: [], peerId: null, offered: false, readySent: false,
};
function cleanupShare(notifyServer) {
  const id = share.id;
  if (share.pc) { try { share.pc.close(); } catch (e) {} }
  if (share.stream) share.stream.getTracks().forEach((t) => t.stop());
  share.id = null; share.role = null; share.pc = null; share.stream = null;
  share.remoteStream = null; share.pendingIce = []; share.peerId = null;
  share.offered = false; share.readySent = false;
  if (!meeting.id) stopSignalPoll();
  if (notifyServer && id) {
    api('/api/screen-share/' + id + '/end', { method: 'POST', body: {} }).catch(() => {});
  }
}
function newSharePeer() {
  const pc = new RTCPeerConnection(RTC_CONFIG);
  share.pc = pc; share.pendingIce = [];
  pc.onicecandidate = (e) => {
    if (e.candidate && share.peerId) {
      sendSignal('share', share.id, share.peerId, 'ice', { candidate: e.candidate.toJSON() });
    }
  };
  pc.ontrack = (e) => {
    share.remoteStream = e.streams[0] || new MediaStream([e.track]);
    attachShareViewer();
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'disconnected'].includes(pc.connectionState) && share.role === 'admin') {
      const note = $('#share-note');
      if (note) note.textContent = 'Connection interrupted — the employee may have stopped sharing.';
    }
  };
  return pc;
}
function attachShareViewer() {
  const v = $('#share-video'); if (!v || !share.remoteStream) return;
  if (v.srcObject !== share.remoteStream) v.srcObject = share.remoteStream;
  v.hidden = false;
  const ph = $('#share-placeholder'); if (ph) ph.hidden = true;
}
async function handleShareSignal(sig) {
  const payload = signalPayload(sig);
  const from = Number(sig.from_user);
  if (from) share.peerId = from;
  try {
    if (sig.type === 'ready' && share.role === 'employee' && share.pc && !share.offered) {
      share.offered = true;
      const offer = await share.pc.createOffer();
      await share.pc.setLocalDescription(offer);
      await sendSignal('share', share.id, share.peerId, 'offer', { sdp: share.pc.localDescription });
    } else if (sig.type === 'offer' && share.role === 'admin' && share.pc && payload.sdp) {
      await share.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
      for (const c of share.pendingIce.splice(0)) {
        try { await share.pc.addIceCandidate(c); } catch (e) {}
      }
      const answer = await share.pc.createAnswer();
      await share.pc.setLocalDescription(answer);
      await sendSignal('share', share.id, share.peerId, 'answer', { sdp: share.pc.localDescription });
    } else if (sig.type === 'answer' && share.role === 'employee' && share.pc && payload.sdp) {
      if (share.pc.signalingState === 'have-local-offer') {
        await share.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
        for (const c of share.pendingIce.splice(0)) {
          try { await share.pc.addIceCandidate(c); } catch (e) {}
        }
      }
    } else if (sig.type === 'ice' && share.pc && payload.candidate) {
      const cand = new RTCIceCandidate(payload.candidate);
      if (share.pc.remoteDescription) await share.pc.addIceCandidate(cand);
      else share.pendingIce.push(cand);
    }
  } catch (e) { /* stale signal */ }
}
async function acceptShare(id, adminId) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch (e) {
    toast('Screen sharing was cancelled.', 'error');
    return;
  }
  try {
    await api('/api/screen-share/' + id + '/accept', { method: 'POST', body: {} });
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    toast(err.message, 'error');
    return;
  }
  cleanupShare(false);
  share.id = id; share.role = 'employee'; share.stream = stream;
  share.peerId = adminId ? Number(adminId) : null;
  const pc = newSharePeer();
  stream.getTracks().forEach((t) => pc.addTrack(t, stream));
  const track = stream.getVideoTracks()[0];
  if (track) track.onended = () => {
    cleanupShare(true);
    toast('Screen sharing stopped');
    if (state.page === 'share') navigate('share');
    else if (state.page === 'myday') renderMyDay(true).catch(() => {});
  };
  ensureSignalPoll();
  toast('Sharing your screen — the admin can now view it.', 'success');
  if (state.page === 'share' || state.page === 'myday') navigate('share');
}
async function watchShare(id, employeeId) {
  cleanupShare(false);
  share.id = id; share.role = 'admin'; share.peerId = Number(employeeId);
  newSharePeer();
  ensureSignalPoll();
  await sendSignal('share', id, share.peerId, 'ready', {});
  share.readySent = true;
  const note = $('#share-note');
  if (note) note.textContent = 'Connecting to the employee\u2019s screen…';
  attachShareViewer();
}
function startSharePromptPoll() {
  if (state.sharePollTimer) clearInterval(state.sharePollTimer);
  const tick = async () => {
    if (!state.token) return;
    try {
      const d = await api('/api/screen-share', { noAuthRedirect: true });
      const shares = d.shares || [];
      const incoming = shares.filter((s) =>
        Number(s.employee_id) === myId() && String(s.status).toLowerCase() === 'pending');
      if (!isAdmin()) setBadge('#badge-share', incoming.length);
      if (isAdmin() || share.id) return;
      if (state.page === 'myday') return; // the My day banner covers it there
      const next = incoming.find((s) => !state.promptedShares.has(s.id));
      if (!next) return;
      state.promptedShares.add(next.id);
      showModal(
        '<h3>Screen share request</h3><p>' + esc(next.admin_name || 'Your admin') +
        ' would like to view your screen' +
        (next.expires_at ? ' (request expires ' + esc(fmtTime(next.expires_at)) + ')' : '') +
        '. Nothing is shared unless you accept and pick a screen.</p>' +
        '<div class="modal-actions"><button class="btn" id="share-prompt-decline">Decline</button>' +
        '<button class="btn btn-primary" id="share-prompt-accept">Accept &amp; share</button></div>');
      $('#share-prompt-accept').onclick = () => { closeModal(); acceptShare(next.id, next.admin_id); };
      $('#share-prompt-decline').onclick = async () => {
        closeModal();
        try {
          await api('/api/screen-share/' + next.id + '/decline', { method: 'POST', body: {} });
          toast('Request declined');
        } catch (err) { toast(err.message, 'error'); }
        if (state.page === 'share') navigate('share');
        else if (state.page === 'myday') renderMyDay(true).catch(() => {});
      };
    } catch (e) { /* offline; retry next tick */ }
  };
  state.sharePollTimer = setInterval(tick, 5000);
  tick();
}

async function renderShare() {
  const root = $('#page-root');
  $('#page-subtitle').textContent = isAdmin()
    ? 'Request and view a team member\u2019s screen live'
    : 'Requests from your admin to view your screen';
  const [shareData, empData] = await Promise.all([
    api('/api/screen-share'),
    isAdmin() ? api('/api/employees').catch(() => ({ employees: [] })) : Promise.resolve({ employees: [] }),
  ]);
  if (state.page !== 'share') return;
  const shares = shareData.shares || [];
  const emps = (empData.employees || []).filter((e) => Number(e.id) !== myId());
  const active = shares.find((s) => String(s.status).toLowerCase() === 'live' &&
    (Number(s.employee_id) === myId() || Number(s.admin_id) === myId()));
  let html = '';
  if (isAdmin()) {
    html += '<div class="card" style="margin-bottom:16px"><h3>Request a screen</h3>' +
      '<p class="card-sub">The employee must accept before anything is shared.</p>' +
      (emps.length
        ? '<form id="share-request" class="join-row" style="max-width:520px">' +
          '<select id="share-employee" style="flex:1;padding:9px 12px;border:1px solid var(--border);border-radius:8px">' +
          emps.map((e) => '<option value="' + esc(e.id) + '">' + esc(e.name) +
            (e.department ? ' · ' + esc(e.department) : '') + ' (' + esc(STATUS_LABEL[e.status] || e.status || '') + ')</option>').join('') +
          '</select><button class="btn btn-primary" type="submit">Request</button></form>'
        : emptyHtml('users', 'No employees yet', 'Team members will appear here once they join.')) + '</div>';
    html += '<div class="card" style="margin-bottom:16px"><h3>Live viewer</h3>' +
      '<p class="card-sub" id="share-note">' +
      (share.id && share.role === 'admin' ? 'Connected — live screen below.' : 'Accept a live session below to watch it here.') +
      '</p><div class="share-viewer">' +
      '<video id="share-video" autoplay playsinline hidden></video>' +
      '<div class="empty" id="share-placeholder">' + ICON.monitor +
      '<strong>No live screen</strong><span>When an employee accepts, their screen appears here.</span></div>' +
      '</div>' +
      (share.id && share.role === 'admin'
        ? '<div style="margin-top:14px"><button class="btn btn-danger" id="share-end">End session</button></div>' : '') +
      '</div>';
  } else if (share.id && share.role === 'employee') {
    html += '<div class="card" style="margin-bottom:16px"><div class="status-line">' +
      '<span class="dot active"></span>You are sharing your screen</div>' +
      '<p class="card-sub" style="margin-top:6px">Your admin can see the screen you picked. Stop any time.</p>' +
      '<button class="btn btn-danger" id="share-end">Stop sharing</button></div>';
  }
  const shareRow = (s) => {
    const st = String(s.status || '').toLowerCase();
    const mine = Number(s.employee_id) === myId();
    let actions = '';
    if (mine && st === 'pending') {
      actions = '<button class="btn btn-sm btn-primary" data-share-accept="' + esc(s.id) +
        '" data-admin="' + esc(s.admin_id) + '">Accept</button> ' +
        '<button class="btn btn-sm" data-share-decline="' + esc(s.id) + '">Decline</button>';
    } else if (isAdmin() && st === 'live') {
      actions = '<button class="btn btn-sm btn-primary" data-share-watch="' + esc(s.id) +
        '" data-emp="' + esc(s.employee_id) + '">Watch</button> ' +
        '<button class="btn btn-sm" data-share-end="' + esc(s.id) + '">End</button>';
    } else if (st === 'pending' || st === 'live') {
      actions = '<button class="btn btn-sm" data-share-end="' + esc(s.id) + '">End</button>';
    }
    return '<tr><td><strong>' + esc(isAdmin()
        ? (s.employee_name || 'Employee #' + s.employee_id)
        : (s.admin_name || 'Admin')) + '</strong></td>' +
      '<td>' + pillHtml(st) + '</td>' +
      '<td class="num cell-muted">' + (s.expires_at ? fmtDateTime(s.expires_at) : '—') + '</td>' +
      '<td class="num">' + actions + '</td></tr>';
  };
  const shareTable = (list) =>
    '<div class="table-wrap"><table><thead><tr><th>' + (isAdmin() ? 'Employee' : 'Requested by') +
    '</th><th>Status</th><th>Expires</th><th></th></tr></thead><tbody>' +
    list.map(shareRow).join('') + '</tbody></table></div>';
  if (isAdmin()) {
    html += '<div class="card"><h3>Sessions</h3>' +
      '<p class="card-sub">Recent screen share activity</p>' +
      (shares.length ? shareTable(shares)
        : emptyHtml('monitor', 'No sessions yet', 'Request a screen above to get started.')) + '</div>';
  } else {
    const pending = pendingSharesForMe(shares);
    const rest = shares.filter((s) => pending.indexOf(s) === -1);
    setBadge('#badge-share', pending.length);
    html += '<div class="card" style="margin-bottom:16px"><h3>Requests</h3>' +
      '<p class="card-sub">Nothing is shared until you accept. Sessions end automatically after ' +
      esc(shareMinutes(null)) + ' minutes.</p>' +
      (pending.length ? shareTable(pending)
        : emptyHtml('monitor', 'No pending requests',
            'When your admin requests your screen, it appears here.')) + '</div>';
    html += '<div class="card"><h3>Live &amp; past sessions</h3>' +
      '<p class="card-sub">Your screen share history</p>' +
      (rest.length ? shareTable(rest)
        : emptyHtml('monitor', 'No sessions yet', 'Accepted sessions will appear here.')) + '</div>';
  }
  root.innerHTML = html;
  attachShareViewer();
  const reqForm = $('#share-request');
  if (reqForm) reqForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/screen-share/request', { method: 'POST',
        body: { employee_id: Number($('#share-employee').value) } });
      toast('Request sent — waiting for the employee to accept.', 'success');
      navigate('share');
    } catch (err) { toast(err.message, 'error'); }
  };
  $$('[data-share-accept]', root).forEach((b) =>
    b.onclick = () => acceptShare(Number(b.dataset.shareAccept), b.dataset.admin));
  $$('[data-share-decline]', root).forEach((b) => b.onclick = async () => {
    try {
      await api('/api/screen-share/' + b.dataset.shareDecline + '/decline', { method: 'POST', body: {} });
      toast('Request declined'); navigate('share');
    } catch (err) { toast(err.message, 'error'); }
  });
  $$('[data-share-watch]', root).forEach((b) =>
    b.onclick = () => watchShare(Number(b.dataset.shareWatch), b.dataset.emp));
  const endShare = async (id) => {
    if (Number(id) === Number(share.id)) cleanupShare(false);
    try { await api('/api/screen-share/' + id + '/end', { method: 'POST', body: {} }); }
    catch (err) { toast(err.message, 'error'); }
    navigate('share');
  };
  $$('[data-share-end]', root).forEach((b) => b.onclick = () => endShare(b.dataset.shareEnd));
  const endBtn = $('#share-end');
  if (endBtn) endBtn.onclick = () => endShare(share.id);
  if (active && !share.id && isAdmin()) {
    const note = $('#share-note');
    if (note) note.textContent = 'A session is live — press Watch below to view it.';
  }
  if (state.sharePageTimer) clearInterval(state.sharePageTimer);
  state.sharePageTimer = setInterval(() => {
    if (state.page === 'share' && document.visibilityState === 'visible' && !share.remoteStream) {
      renderShare().catch(() => {});
    }
  }, 5000);
  state.pageTimers.push(state.sharePageTimer);
}

/* ---------------- tracker ---------------- */
function bindTrackerLog() {
  if (state.trackerLogBound) return;
  if (!window.desktop || typeof window.desktop.onTrackerLog !== 'function') return;
  state.trackerLogBound = true;
  window.desktop.onTrackerLog((line) => {
    const text = typeof line === 'string' ? line : JSON.stringify(line);
    state.trackerLog.push('[' + new Date().toLocaleTimeString() + '] ' + text);
    if (state.trackerLog.length > 300) state.trackerLog.splice(0, state.trackerLog.length - 300);
    const box = $('#tracker-log');
    if (box) { box.textContent = state.trackerLog.join('\n'); box.scrollTop = box.scrollHeight; }
  });
}
async function trackerStatusText() {
  if (!window.desktop || typeof window.desktop.trackerStatus !== 'function') return null;
  try {
    const s = await window.desktop.trackerStatus();
    if (s == null) return { running: false, detail: 'Not running' };
    if (typeof s === 'boolean') return { running: s, detail: s ? 'Running' : 'Not running' };
    if (typeof s === 'string') return { running: /run|active|on/i.test(s), detail: s };
    const running = !!(s.running || s.active || s.tracking);
    const parts = Object.keys(s)
      .filter((k) => ['running', 'active', 'tracking'].indexOf(k) === -1 && s[k] != null && s[k] !== '')
      .map((k) => k.replace(/_/g, ' ') + ': ' + s[k]);
    return { running, detail: parts.join(' · ') || (running ? 'Running' : 'Not running') };
  } catch (e) {
    return { running: false, detail: 'Status unavailable: ' + e.message };
  }
}
async function renderTracker() {
  const root = $('#page-root');
  const hasBridge = !!(window.desktop && typeof window.desktop.startTracker === 'function');
  bindTrackerLog();
  const status = hasBridge ? await trackerStatusText() : null;
  let mine = null;
  if (!isAdmin()) {
    mine = await api('/api/employees/' + encodeURIComponent(myId()) + '/detail')
      .catch(() => null);
  }
  if (state.page !== 'tracker') return;
  const u = state.user || {};
  const myDay = mine && mine.day && typeof mine.day === 'object' ? mine.day : {};
  const myEmp = mine ? (mine.employee || {}) : {};
  root.innerHTML =
    '<div class="grid-half">' +
    '<div class="card"><h3>Tracker on this computer</h3>' +
    '<p class="card-sub">Reports your activity, app usage and screenshots to the server while it runs.</p>' +
    (!isAdmin()
      ? '<div class="kv"><span>Worked today</span><b>' + esc(fmtDur(myDay.worked_sec)) + '</b></div>' +
        '<div class="kv" style="margin-bottom:14px"><span>Current app</span><b>' +
        esc(myEmp.current_app || 'No app yet') + '</b></div>' +
        (state.onBreak ? '<div class="break-banner" style="margin:0 0 14px">On a break — tracking is paused. Start tracking to resume work.</div>' : '')
      : '') +
    (hasBridge
      ? '<div class="status-line"><span class="dot ' + (status && status.running ? 'active' : 'offline') +
        '"></span>' + esc(status && status.running ? 'Tracking is on' : 'Tracking is off') + '</div>' +
        '<p class="cell-muted" style="margin:7px 0 18px;font-size:13px">' + esc(status ? status.detail : '') + '</p>' +
        '<div style="display:flex;gap:9px;flex-wrap:wrap">' +
        '<button class="btn btn-primary" id="tracker-start"' + (status && status.running ? ' disabled' : '') + '>Start tracking</button>' +
        '<button class="btn" id="tracker-stop"' + (status && status.running ? '' : ' disabled') + '>' +
        (isAdmin() ? 'Stop' : 'Stop tracking') + '</button>' +
        '<button class="btn btn-ghost" id="tracker-hide">Hide to tray</button></div>'
      : '<div class="error-box" style="margin-bottom:4px"><span>Desktop bridge unavailable — ' +
        'tracking only works inside the Employee Monitor desktop app, not in a browser preview. ' +
        'Meetings, leave and screen share still work here.</span></div>') +
    '</div>' +
    (!isAdmin()
      ? '<div class="card"><h3>What the tracker does</h3>' +
        '<p class="card-sub">In plain terms</p><ul class="honest-note">' +
        '<li>While it runs, it records your active window and app, and takes periodic screenshots.</li>' +
        '<li>Stopping it shows you as offline to your admin.</li>' +
        '<li>Your screen is only shared live after you accept a screen share request — never before.</li>' +
        '</ul></div></div>'
      : '<div class="card"><h3>Connection</h3><p class="card-sub">Where this computer reports to</p>') +
    (isAdmin()
      ? '<div class="kv"><span>Server</span><b>' + esc(state.server) + '</b></div>' +
      '<div class="kv"><span>Signed in as</span><b>' + esc(u.name || '—') + '</b></div>' +
      '<div class="kv"><span>Email</span><b>' + esc(u.email || '—') + '</b></div>' +
      '<div class="kv"><span>Role</span><b style="text-transform:capitalize">' + esc(u.role || 'employee') + '</b></div>' +
      '<div class="kv"><span>Department</span><b>' + esc(u.department || '—') + '</b></div>' +
      '<div class="kv"><span>Expected hours</span><b>' +
        esc(u.expected_hours != null ? u.expected_hours + 'h / day' : '—') + '</b></div>' +
      '<div class="kv"><span>Leave balance</span><b>' +
        esc(u.leave_balance != null ? u.leave_balance + ' days' : '—') + '</b></div>' +
        '</div></div>'
      : '') +
    '<div class="card"><h3>Tracker log</h3><p class="card-sub">Live messages from the tracker on this computer</p>' +
    '<div class="log-box" id="tracker-log">' +
    esc(state.trackerLog.length ? state.trackerLog.join('\n')
      : (hasBridge ? 'No log messages yet. Start tracking to see activity here.'
                   : 'No desktop bridge, so there is no tracker log in this preview.')) +
    '</div></div>';
  const logBox = $('#tracker-log');
  if (logBox) logBox.scrollTop = logBox.scrollHeight;
  if (!hasBridge) return;
  $('#tracker-start').onclick = async (e) => {
    e.target.disabled = true;
    try {
      await window.desktop.startTracker({ serverUrl: state.server, token: state.token });
      state.onBreak = false; state.clockedOut = false;
      toast('Tracking started', 'success');
    } catch (err) { toast('Could not start tracker: ' + err.message, 'error'); }
    setTimeout(() => { if (state.page === 'tracker') renderTracker().catch(() => {}); }, 600);
  };
  $('#tracker-stop').onclick = async (e) => {
    e.target.disabled = true;
    try {
      await window.desktop.stopTracker();
      toast('Tracking stopped');
    } catch (err) { toast('Could not stop tracker: ' + err.message, 'error'); }
    setTimeout(() => { if (state.page === 'tracker') renderTracker().catch(() => {}); }, 600);
  };
  $('#tracker-hide').onclick = () => {
    if (typeof window.desktop.hideToTray === 'function') window.desktop.hideToTray();
    else toast('Hide to tray is not available in this build.', 'error');
  };
}

/* ---------------- init ---------------- */
document.addEventListener('DOMContentLoaded', () => {
  $('#auth-server').value = state.server;
  $('#tab-login').onclick = () => setAuthMode('login');
  $('#tab-register').onclick = () => setAuthMode('register');
  $('#auth-form').onsubmit = handleAuth;
  $('#logout-btn').onclick = () => logout(true);
  $$('#main-nav .nav-item').forEach((b) =>
    b.addEventListener('click', () => navigate(b.dataset.page)));
  bindTrackerLog();
  if (state.token && state.user) enterApp();
  else { $('#auth-screen').hidden = false; $('#app-shell').hidden = true; }
});
