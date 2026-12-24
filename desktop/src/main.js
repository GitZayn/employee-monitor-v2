'use strict';

/**
 * Employee Monitor v2 — Electron main process.
 *
 * Responsibilities:
 *  - Main window (renderer in src/renderer/index.html) + system tray.
 *  - Tracker engine: 10s heartbeat, active-window / idle sampling,
 *    activity accumulation + flush, periodic screenshots.
 *  - Display-media handler so the renderer can use getDisplayMedia()
 *    for screen sharing without a picker.
 *
 * The renderer only talks to this process through src/preload.js.
 */

const path = require('path');
const { execFile } = require('child_process');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  desktopCapturer,
  ipcMain,
  nativeImage,
  powerMonitor,
  session,
} = require('electron');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const HEARTBEAT_MS = 10_000;
const ACTIVITY_FLUSH_MS = 60_000;
const MIN_ACTIVITY_SEC = 5;
const FIRST_SCREENSHOT_MS = 15_000;
const DEFAULT_SCREENSHOT_INTERVAL_MIN = 5;
const MAX_LOG_LINES = 100;

// 16x16 indigo square with a white centre, generated as a PNG and embedded
// so the tray works without shipping a separate icon file.
const TRAY_ICON_DATA_URL =
  'data:image/png;base64,' +
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAH0lEQVR4nGPwd3v6nxLMMAwNIARGDRgZBgx8SqS7AQCnN9nfnEAAygAAAABJRU5ErkJggg==';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let mainWindow = null;
let tray = null;
let isQuitting = false;
let quitFlushDone = false;

const tracker = {
  running: false,
  since: null, // ISO string of when tracking started
  serverUrl: null,
  token: null,
  lastCfg: null, // remembered so the tray can restart tracking
  logs: [],
  heartbeatTimer: null,
  screenshotTimer: null,
  heartbeatInFlight: false,
  screenshotInFlight: false,
  firstScreenshotDone: false,
  settings: {
    screenshotIntervalMinutes: DEFAULT_SCREENSHOT_INTERVAL_MIN,
    activityTracking: true,
  },
  // Current activity segment: { app, title, startedAtMs, idleSec }
  segment: null,
};

// ---------------------------------------------------------------------------
// Logging / status
// ---------------------------------------------------------------------------

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  tracker.logs.push(line);
  if (tracker.logs.length > MAX_LOG_LINES) {
    tracker.logs.splice(0, tracker.logs.length - MAX_LOG_LINES);
  }
  console.log(line);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('tracker:log', line);
  }
}

function trackerStatus() {
  return {
    running: tracker.running,
    since: tracker.since,
    serverUrl: tracker.serverUrl,
    logs: [...tracker.logs],
  };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function normalizeServerUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function execFileText(file, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(String(stdout || ''));
      }
    );
  });
}

/**
 * POST JSON to the tracking server with the bearer token.
 * Returns the parsed JSON body (or null). Never throws: failures are
 * logged and the caller simply retries on the next cycle.
 */
async function postJson(pathname, body, timeoutMs = 15_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${tracker.serverUrl}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tracker.token}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      log(`POST ${pathname} failed: HTTP ${res.status} ${text.slice(0, 200)}`.trim());
      return null;
    }
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  } catch (err) {
    const reason = err && err.name === 'AbortError' ? 'timed out' : err.message;
    log(`POST ${pathname} error: ${reason}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Active window detection
// ---------------------------------------------------------------------------

const POWERSHELL_ACTIVE_WINDOW_SCRIPT = [
  'Add-Type @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'public class ForegroundWindow {',
  '  [DllImport("user32.dll")]',
  '  public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)]',
  '  public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);',
  '  [DllImport("user32.dll")]',
  '  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);',
  '}',
  '"@;',
  '$handle = [ForegroundWindow]::GetForegroundWindow();',
  '$builder = New-Object System.Text.StringBuilder 1024;',
  '[void][ForegroundWindow]::GetWindowText($handle, $builder, $builder.Capacity);',
  '$procId = 0;',
  '[void][ForegroundWindow]::GetWindowThreadProcessId($handle, [ref]$procId);',
  "$processName = 'Unknown';",
  'try { $processName = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}',
  "Write-Output ($processName + '|' + $builder.ToString())",
].join('\n');

async function getActiveWindowWindows() {
  const out = await execFileText(
    'powershell',
    ['-NoProfile', '-Command', POWERSHELL_ACTIVE_WINDOW_SCRIPT],
    4_000
  );
  const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || '';
  const sep = line.indexOf('|');
  if (sep === -1) return { app: line || 'Unknown', title: '' };
  return {
    app: line.slice(0, sep).trim() || 'Unknown',
    title: line.slice(sep + 1).trim(),
  };
}

async function getActiveWindowLinux() {
  // xdotool may not be installed; any failure falls back to Unknown.
  const out = await execFileText(
    'xdotool',
    ['getactivewindow', 'getwindowclassname', 'getwindowname'],
    4_000
  );
  const lines = out.split(/\r?\n/);
  return {
    app: (lines[0] || '').trim() || 'Unknown',
    title: lines.slice(1).join(' ').trim(),
  };
}

async function getActiveWindow() {
  try {
    if (process.platform === 'win32') return await getActiveWindowWindows();
    if (process.platform === 'linux') return await getActiveWindowLinux();
  } catch {
    // Detection is best-effort; heartbeat still reports idle time.
  }
  return { app: 'Unknown', title: '' };
}

function getIdleSeconds() {
  try {
    return Math.max(0, Math.floor(powerMonitor.getSystemIdleTime()));
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Activity accumulation
// ---------------------------------------------------------------------------

function startSegment(appName, title, nowMs) {
  tracker.segment = { app: appName, title, startedAtMs: nowMs, idleSec: 0 };
}

/**
 * Flush the current segment to /api/activity and clear it.
 * Segments shorter than MIN_ACTIVITY_SEC are dropped. When activity
 * tracking is disabled in server settings the segment is discarded
 * (not queued), so re-enabling does not produce a stale backlog.
 */
async function flushActivity(reason) {
  const segment = tracker.segment;
  tracker.segment = null;
  if (!segment) return;

  const durationSec = Math.floor((Date.now() - segment.startedAtMs) / 1000);
  if (durationSec < MIN_ACTIVITY_SEC) return;
  if (!tracker.settings.activityTracking) return;

  const idleSec = Math.min(durationSec, Math.floor(segment.idleSec));
  const result = await postJson('/api/activity', {
    app: segment.app,
    title: segment.title,
    start_time: new Date(segment.startedAtMs).toISOString(),
    duration_sec: durationSec,
    idle_sec: idleSec,
  });
  if (result !== null) {
    log(
      `Activity sent (${reason}): ${segment.app} — ${durationSec}s ` +
        `(idle ${idleSec}s)${segment.title ? ` — ${segment.title}` : ''}`
    );
  }
}

/**
 * Feed one heartbeat sample into the current segment. A change of app
 * or title flushes the previous segment; a segment reaching 60s is
 * flushed and restarted for the same app/title.
 */
async function sampleActivity(appName, title, idleSec) {
  const nowMs = Date.now();
  const segment = tracker.segment;

  if (!segment) {
    startSegment(appName, title, nowMs);
    return;
  }

  // Idle estimate: while the system has been idle for 60s+, each 10s
  // heartbeat sample counts as idle time inside this segment. The
  // reported value is capped at the segment duration when flushing.
  if (idleSec >= 60) {
    segment.idleSec += HEARTBEAT_MS / 1000;
  }

  if (segment.app !== appName || segment.title !== title) {
    await flushActivity('app changed');
    startSegment(appName, title, Date.now());
  } else if (nowMs - segment.startedAtMs >= ACTIVITY_FLUSH_MS) {
    await flushActivity('60s interval');
    startSegment(appName, title, Date.now());
  }
}

// ---------------------------------------------------------------------------
// Server settings (from heartbeat responses)
// ---------------------------------------------------------------------------

function toBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    if (['true', '1', 'yes', 'on'].includes(value.toLowerCase())) return true;
    if (['false', '0', 'no', 'off'].includes(value.toLowerCase())) return false;
  }
  return fallback;
}

function applySettings(raw) {
  if (!raw || typeof raw !== 'object') return;
  // Accept { settings: {...} }, { data: { settings: {...} } }, or flat.
  const container =
    raw.data && typeof raw.data === 'object' ? raw.data : raw;
  const settings =
    container.settings && typeof container.settings === 'object'
      ? container.settings
      : container;

  let screenshotChanged = false;
  if (settings.screenshot_interval_minutes !== undefined) {
    const minutes = Number(settings.screenshot_interval_minutes);
    if (Number.isFinite(minutes) && minutes >= 0) {
      const next = Math.floor(minutes);
      if (next !== tracker.settings.screenshotIntervalMinutes) {
        tracker.settings.screenshotIntervalMinutes = next;
        screenshotChanged = true;
        log(
          next === 0
            ? 'Screenshots disabled by server settings.'
            : `Screenshot interval set to ${next} minute(s) by server.`
        );
      }
    }
  }

  if (settings.activity_tracking !== undefined) {
    const next = toBoolean(
      settings.activity_tracking,
      tracker.settings.activityTracking
    );
    if (next !== tracker.settings.activityTracking) {
      tracker.settings.activityTracking = next;
      log(`Activity tracking ${next ? 'enabled' : 'disabled'} by server settings.`);
      if (!next) tracker.segment = null; // drop anything accumulated
    }
  }

  if (screenshotChanged && tracker.running) {
    if (tracker.settings.screenshotIntervalMinutes === 0) {
      clearScreenshotTimer();
    } else if (tracker.firstScreenshotDone) {
      scheduleScreenshot(
        tracker.settings.screenshotIntervalMinutes * 60_000
      );
    }
    // If the first shot is still pending and screenshots stay enabled,
    // keep the original 15s timer.
  }
}

// ---------------------------------------------------------------------------
// Heartbeat
// ---------------------------------------------------------------------------

async function heartbeatTick() {
  if (!tracker.running || tracker.heartbeatInFlight) return;
  tracker.heartbeatInFlight = true;
  try {
    const [{ app: appName, title }, idleSec] = await Promise.all([
      getActiveWindow(),
      Promise.resolve(getIdleSeconds()),
    ]);
    if (!tracker.running) return; // stopped while sampling

    await sampleActivity(appName, title, idleSec);
    if (!tracker.running) return;

    const response = await postJson('/api/heartbeat', {
      app: appName,
      title,
      idle_sec: idleSec,
    });
    if (response !== null) applySettings(response);
  } catch (err) {
    log(`Heartbeat error: ${err.message}`);
  } finally {
    tracker.heartbeatInFlight = false;
  }
}

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------

function clearScreenshotTimer() {
  if (tracker.screenshotTimer) {
    clearTimeout(tracker.screenshotTimer);
    tracker.screenshotTimer = null;
  }
}

function scheduleScreenshot(delayMs) {
  clearScreenshotTimer();
  if (!tracker.running) return;
  if (tracker.settings.screenshotIntervalMinutes === 0) return;
  tracker.screenshotTimer = setTimeout(() => {
    tracker.screenshotTimer = null;
    void captureScreenshot();
  }, delayMs);
}

async function captureScreenshot() {
  if (!tracker.running || tracker.screenshotInFlight) return;
  tracker.screenshotInFlight = true;
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1600, height: 900 },
    });
    const source = sources && sources[0];
    if (!source || !source.thumbnail || source.thumbnail.isEmpty()) {
      log('Screenshot skipped: no screen source available.');
      return;
    }
    const jpeg = source.thumbnail.toJPEG(70);
    const result = await postJson(
      '/api/screenshots',
      {
        image_base64: jpeg.toString('base64'),
        captured_at: new Date().toISOString(),
      },
      30_000
    );
    if (result !== null) {
      log(`Screenshot sent (${Math.max(1, Math.round(jpeg.length / 1024))} KB).`);
    }
  } catch (err) {
    log(`Screenshot error: ${err.message}`);
  } finally {
    tracker.screenshotInFlight = false;
    tracker.firstScreenshotDone = true;
    // Always re-arm from the latest settings, even after a failure,
    // so one bad capture does not stop future screenshots.
    if (tracker.running && tracker.settings.screenshotIntervalMinutes > 0) {
      scheduleScreenshot(tracker.settings.screenshotIntervalMinutes * 60_000);
    }
  }
}

// ---------------------------------------------------------------------------
// Tracker start / stop
// ---------------------------------------------------------------------------

async function startTracker(cfg) {
  const serverUrl = normalizeServerUrl(cfg && cfg.serverUrl);
  const token = cfg && cfg.token ? String(cfg.token) : '';
  if (!serverUrl || !token) {
    log('Cannot start tracking: serverUrl and token are required.');
    return { ...trackerStatus(), ok: false, error: 'serverUrl and token are required' };
  }

  if (tracker.running) {
    // Restart cleanly with the new configuration, flushing first.
    await stopTracker('restarting with new configuration');
  }

  tracker.serverUrl = serverUrl;
  tracker.token = token;
  tracker.lastCfg = { serverUrl, token };
  tracker.running = true;
  tracker.since = new Date().toISOString();
  tracker.segment = null;
  tracker.firstScreenshotDone = false;
  tracker.settings = {
    screenshotIntervalMinutes: DEFAULT_SCREENSHOT_INTERVAL_MIN,
    activityTracking: true,
  };

  log(`Tracking started (server: ${serverUrl}).`);
  updateTrayMenu();

  // Immediate first heartbeat, then every 10 seconds.
  void heartbeatTick();
  tracker.heartbeatTimer = setInterval(() => {
    void heartbeatTick();
  }, HEARTBEAT_MS);

  scheduleScreenshot(FIRST_SCREENSHOT_MS);
  return { ...trackerStatus(), ok: true };
}

async function stopTracker(reason = 'stopped by user') {
  if (!tracker.running) return { ...trackerStatus(), ok: true };

  // Mark stopped first so in-flight ticks do not start new work,
  // then flush whatever activity was accumulated.
  tracker.running = false;
  if (tracker.heartbeatTimer) {
    clearInterval(tracker.heartbeatTimer);
    tracker.heartbeatTimer = null;
  }
  clearScreenshotTimer();

  try {
    await flushActivity('tracker stopping');
  } catch (err) {
    log(`Final activity flush error: ${err.message}`);
  }

  tracker.since = null;
  tracker.token = null;
  // Keep serverUrl + lastCfg so status stays informative and the tray
  // can restart tracking without the renderer re-entering settings.
  log(`Tracking stopped (${reason}).`);
  updateTrayMenu();
  return { ...trackerStatus(), ok: true };
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    title: 'Employee Monitor',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('close', (event) => {
    if (tracker.running && !isQuitting) {
      // Keep tracking in the background instead of quitting.
      event.preventDefault();
      mainWindow.hide();
      log('Window hidden to tray; tracking continues.');
    }
    // Not tracking: allow the close, which quits via window-all-closed.
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------

function updateTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    {
      label: 'Open',
      click: () => showMainWindow(),
    },
    {
      label: tracker.running ? 'Stop tracking' : 'Start tracking',
      // Starting from the tray needs a previous configuration; without
      // one the user must start from the window first.
      enabled: tracker.running || Boolean(tracker.lastCfg),
      click: () => {
        if (tracker.running) {
          void stopTracker('stopped from tray');
        } else if (tracker.lastCfg) {
          void startTracker(tracker.lastCfg);
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(
    tracker.running ? 'Employee Monitor — tracking' : 'Employee Monitor'
  );
}

function createTray() {
  try {
    const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
    tray = new Tray(icon);
    tray.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        mainWindow.hide();
      } else {
        showMainWindow();
      }
    });
    updateTrayMenu();
  } catch (err) {
    // Some Linux desktops have no tray; the app must still run.
    tray = null;
    log(`Tray unavailable: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Screen sharing (renderer getDisplayMedia)
// ---------------------------------------------------------------------------

async function firstScreenSource() {
  const sources = await desktopCapturer.getSources({ types: ['screen'] });
  return sources && sources[0] ? sources[0] : null;
}

function registerDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler(
    async (_request, callback) => {
      try {
        const source = await firstScreenSource();
        if (source) {
          callback({ video: source });
        } else {
          log('Screen share requested but no screen source was found.');
          callback({});
        }
      } catch (err) {
        log(`Screen share source error: ${err.message}`);
        callback({});
      }
    },
    { useSystemPicker: false }
  );
}

// ---------------------------------------------------------------------------
// IPC (surface exposed by preload.js)
// ---------------------------------------------------------------------------

function registerIpc() {
  ipcMain.handle('tracker:start', (_event, cfg) => startTracker(cfg));
  ipcMain.handle('tracker:stop', () => stopTracker());
  ipcMain.handle('tracker:status', () => trackerStatus());

  ipcMain.handle('app:hide-to-tray', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
    return true;
  });

  ipcMain.handle('screen:source-id', async () => {
    try {
      const source = await firstScreenSource();
      return source ? source.id : null;
    } catch (err) {
      log(`screen:source-id error: ${err.message}`);
      return null;
    }
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    registerIpc();
    registerDisplayMediaHandler();
    createWindow();
    createTray();

    app.on('activate', () => {
      // macOS: re-open a window when the dock icon is clicked.
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    // The window only really closes when tracking is off (otherwise it
    // hides to the tray), so closing it means quitting.
    app.quit();
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (tracker.running && !quitFlushDone) {
      // Hold the quit open long enough to flush the final activity.
      event.preventDefault();
      quitFlushDone = true;
      stopTracker('app quitting')
        .catch((err) => log(`Quit flush error: ${err.message}`))
        .finally(() => app.quit());
    }
  });
}
