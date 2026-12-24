# Employee Monitor

**Open source (MIT License)** — remote-employee tracking you host yourself.
One Windows desktop app (Dashboard for the admin, Tracker for employees)
backed by **your own online server**. Every user installs their own server;
there is no central service and no subscription.

![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)

## Screenshots

*Demo data shown.*

![Admin dashboard](docs/screenshots/dashboard.png)
*Admin dashboard — live team status, productivity, top apps*

![Employee detail](docs/screenshots/employee-detail.png)
*Employee detail — timeline and screenshots*

![Meetings](docs/screenshots/meeting.png)
*Meetings — create or join with a room code*

![Employee My day](docs/screenshots/employee-my-day.png)
*Employee view — My day (employees see exactly what the manager sees)*

![Tracker](docs/screenshots/tracker.png)
*Tracker mode on the employee's PC*

## Features

- Login / register with roles (admin / employee); first account = admin,
  protected by a one-time **setup key**
- Live dashboard: active now, productivity, hours today, pending approvals,
  7-day team activity chart, top apps, latest screenshots
- Employee detail: today's timeline (app + window title), screenshots, week hours
- Reports: worked vs expected, difference, productivity, top app, CSV export
- Leave: apply, my requests, admin approve/reject, balance deducted on approval
- Meetings: room code, join with host approval, video (WebRTC), chat
- Screen share: admin requests, employee accepts/declines, live viewer,
  session auto-expires (default 15 minutes)
- Settings: screenshot interval, activity tracking on/off, idle minutes,
  screenshot retention, expected hours/day, share session length
- Tracker: active-window tracking (Windows), idle detection, periodic
  screenshots, system tray, hide-to-tray, activity log
- Employee view: My day, Tracker, My leave, Meetings, Screen share, Profile —
  employees never see other employees or the admin dashboard

## Requirements

### Server — pick ONE route

**Route A: PHP (shared hosting — most common, e.g. cPanel / IONOS / Plesk)**
- PHP **8.0 or newer** with PDO MySQL (standard on shared hosting)
- MySQL or MariaDB database (create one empty database in your hosting panel)
- HTTPS strongly recommended (free Let's Encrypt on most hosts)
- No Node.js, no command line needed

**Route B: Node / Docker (VPS)**
- Docker (easiest), **or** Node.js **22.5 or newer**
- Nothing else — zero npm dependencies, database is built in

### Desktop app (admin + every employee)
- Windows 10 or 11
- Nothing else to install — unzip and run `Employee Monitor.exe`

## Install the server

### Route A — PHP shared hosting (setup wizard)

1. Download `employee-monitor-server.zip` and unzip it.
2. In your hosting panel, create an **empty MySQL/MariaDB database** and note
   its name, username and password.
3. Upload the contents of the `php/` folder to a folder on your hosting,
   e.g. `public_html/monitor/`.
4. Open `https://your-domain.com/monitor/install.php` in your browser.
5. Enter the database details and click **Install server**. Tables are
   created automatically (only `monitor_*` tables — your other site data
   is untouched).
6. The wizard shows your **setup key** once — save it.
7. **Delete `install.php`** from your hosting.
8. Your server address is `https://your-domain.com/monitor`.

### Route B — Docker (VPS, one command)

```bash
git clone https://github.com/GitZayn/employee-monitor-system.git
cd employee-monitor-system
# edit docker-compose.yml: change SETUP_KEY to your own secret
docker compose up -d
```

Server address: `http://YOUR-SERVER-IP:3000`. For production put HTTPS in
front (Caddy / nginx / Cloudflare Tunnel) and use the `https://` address.

### Route B alternative — Node directly

```bash
cd server
SETUP_KEY=your-own-secret PORT=3000 DATA_DIR=/var/lib/employee-monitor node index.js
```

Keep it running with pm2 or systemd. Check: open
`https://your-server/api/health` — should return `{"ok":true,...}`.

## First run (admin)

1. Open the desktop app, enter **your server address**.
2. Click **Create account**, enter your name/email/password **and the setup
   key** from install. You become the admin. Do this before giving the app
   to employees — the setup key only works for the first account.
3. Give employees the app + server address. They click **Create account**
   (no setup key), then open **Tracker** and click **Start tracking**.
   They can hide the app to the system tray.
4. You see everyone live on the Dashboard.

## Updating

- **PHP route:** replace `api.php` with the new version (keep `config.php`
  and `data/`). Tables upgrade themselves.
- **Docker route:** `git pull && docker compose up -d --build`.
- **Desktop app:** download the new zip and replace the old folder.

## Backup

- **PHP route:** back up your MySQL database + the `data/screenshots/` folder.
- **Node/Docker route:** back up the data volume / `DATA_DIR`
  (database + screenshots + token secret).
- Screenshots older than the retention setting are deleted automatically.

## Build from source

```bash
cd desktop
npm install
npm start            # run in dev
npm run dist:win     # Windows portable zip (electron-builder)
```

A GitHub Actions workflow (`.github/workflows/build-windows.yml`) builds the
Windows zip + NSIS installer on `windows-latest` on every push to `main`.

## Tests

```bash
cd server && npm test    # Node API tests (45 checks)
```

## Contributing

Issues and pull requests are welcome. Please run the tests before submitting:
`cd server && npm test`. Keep the server zero-dependency (Node route) and
single-file (PHP route) if you can.

## Honest limits

- **WebRTC / TURN:** meetings and screen share use public STUN only. On strict
  NATs / corporate firewalls a peer connection may fail; add a TURN server
  (e.g. coturn) for guaranteed connectivity.
- **Unsigned installer:** Windows SmartScreen may warn (**More info → Run
  anyway**) until a code-signing certificate is bought.
- **Tracker honesty:** tracking only runs while the employee keeps the app
  running; stopping shows them as offline. This is a management tool, not
  spyware — employees see exactly what is tracked, and screen share always
  needs their accept.
- One workspace per server (no multi-company tenancy). Each company runs
  its own server — that's the point.

## Security notes

- Passwords hashed (scrypt on Node, `password_hash` on PHP); API tokens are
  HMAC-signed with 30-day expiry.
- First-admin creation requires the setup key; after that it is useless.
- Screenshot files are only served to the owning employee or an admin;
  the `data/` folder denies direct web access.
- Always serve the API over HTTPS in production.

## License

[MIT](LICENSE) © 2026 Zain Ali. Free to use, modify and distribute.

> The old PHP/Python code (`admin/`, `api/`, `employee_tracker.py`, `gui.py`)
> in this repository is the original v1, kept for reference. v2 lives in
> `server/` (Node), `server-php/` (PHP) and `desktop/`, and does not depend
> on v1.
