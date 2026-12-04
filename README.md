# Talenta Attendance Bot — Node.js (Mobile API)

Multi-account automation for clocking in and out of Mekari Talenta, built on the
**Talenta mobile API**. It runs a background scheduler that auto clocks in/out
per account at their configured times, plus a password-protected web panel to
manage everything — so you never have to open the Talenta app manually.

This is a rewrite of the original Python/Flask tool by
[@rahmadiyann](https://github.com/rahmadiyann) —
[rahmadiyann/talenta_flask](https://github.com/rahmadiyann/talenta_flask). It
keeps the same features and behaviour, but talks to the mobile API instead of the
web one, logs in with a real browser (Playwright/Chromium), and stores state in
SQLite.

## What changed from the old (web API) version

| Aspect | Old (web) | This (mobile) |
| --- | --- | --- |
| API | `hr.talenta.co` web endpoints | `api.mekari.com` mobile endpoints |
| Login | Raw HTTP form + SSO cookies | Real Chromium (OAuth2 **PKCE**) → access token |
| Token refresh | Re-login, extract cookie | Re-login via Chromium (refresh grant is disabled) |
| Clock in/out | Form POST, encoded coords | Multipart POST **with a selfie photo** |
| Language / DB | Python / `sqlite3` | Node.js / built-in `node:sqlite` |

## Features

- **Multi-account admin panel** — add/edit/delete independent Talenta identities, each with its own email/password, company, location and schedule.
- **Per-account auto clock in/out** — set clock in and clock out times, plus an optional per-day random jitter (minutes) so attendance isn't posted at the exact same time daily.
- **Shift rule per account** — *WFA only* (skip WFO/holidays) or *WFA + WFO* (clock on any work day).
- **Enable/disable** automation per account with one click.
- **Manual clock in/out** — trigger immediately from the card (bypasses the shift gate).
- **Schedule viewer** — monthly calendar of each account's Talenta shifts.
- **Activity log** — recent clock attempts with success / skipped / failed status.
- **Telegram notifications** — optional per-account bot token/chat id (falls back to a global one).
- **Missed-clock reminders** — if an account still hasn't clocked in/out a configurable number of minutes after its scheduled time, it sends a Telegram nudge (once per day per action), using the real Talenta status so a manual clock in the app counts.
- **Dynamic selfie photo (Cloudinary, optional)** — per account, pull a random image from a single Cloudinary folder as the uploaded selfie; falls back to a blank photo if unset or if Cloudinary fails for any reason.
- **Duplicate prevention** — checks today's status (and our own record) before posting, so manual + auto never double-clock.
- **Browser login, cached** — one Chromium login produces a ~16-day access token, reused across restarts; it re-logs in automatically only when the token expires or is rejected.

## Requirements

- **Node.js 24+** (uses the built-in `node:sqlite`, which runs without a flag from Node 24). Or Docker.
- A Talenta/Mekari account, and its **Company ID** (e.g. `2767`).
- For a headless server: a virtual display (**Xvfb**) — the Docker image already bundles it; see the VPS section otherwise.

> **Why a real browser?** `account.mekari.com` blocks plain HTTP clients and true
> headless Chromium (WAF). The login therefore drives a real, non-headless
> browser; on a server with no monitor it runs under Xvfb.

## Quick start (Docker — recommended)

The Docker image bundles Node, Chromium, all its system libraries, and Xvfb — so
there's nothing else to install.

```bash
# 1. Configure
cp .env.example .env
nano .env            # set ADMIN_PASSWORD, SECRET_KEY, TZ

# 2. Build & run (scheduler + admin panel, one container)
docker compose up -d --build

# 3. Follow logs
docker compose logs -f
```

Open `http://localhost:8000`, log in with `ADMIN_PASSWORD`, and add your accounts.

> The compose file mounts `./data` into the container, so `data/talenta.db`
> (accounts + tokens + activity log) survives rebuilds and restarts.

## Installation

### Option 1 — Docker (local or VPS)

See **Quick start** above. On a VPS, copy the project up first (exclude
`node_modules`, `data`, `.env`), then run the same `docker compose up -d --build`.

### Option 2 — VPS without Docker (Xvfb)

```bash
# Node 24+ (nvm)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc && nvm install 24

# Dependencies + Chromium + its OS libraries
npm install
npx playwright install-deps chromium      # needs sudo

# Configure and run under a virtual display
cp .env.example .env && nano .env
./scripts/run-headed-vps.sh
```

Keep it alive with **systemd** or **pm2**:

```bash
# systemd: create /etc/systemd/system/talenta.service pointing ExecStart at
#   /path/to/talenta/scripts/run-headed-vps.sh  (set User + the nvm node PATH)
sudo systemctl enable --now talenta
journalctl -u talenta -f

# or pm2
npm i -g pm2
pm2 start scripts/run-headed-vps.sh --name talenta
pm2 save && pm2 startup
```

### Option 3 — Local development (macOS / Linux with a display)

No Xvfb needed — the login window just appears.

```bash
npm install
cp .env.example .env     # set ADMIN_PASSWORD at least
npm start
```

### Option 4 — Railway

The repo ships a `railway.json` (Dockerfile builder). Create a Railway project
from this repo, set the environment variables from `.env.example` in the
dashboard, and deploy. `PORT` is provided by Railway automatically.

## Configuration

Process-level settings come from the environment (`.env`); per-account settings
are managed in the panel.

| Variable | Purpose |
| --- | --- |
| `ADMIN_PASSWORD` | Password to log in to the panel (**set this!**) |
| `SECRET_KEY` | Signs login session cookies; set a long random value for stable sessions |
| `DB_PATH` | SQLite file location (default `data/talenta.db`; mount a volume to persist) |
| `PORT` | Web server port (default `8000`) |
| `TZ` | Timezone for schedules & clock targets (default `Asia/Jakarta`) |
| `LOGIN_HEADED` | Keep `true`; headless Chromium is blocked by the WAF |
| `REMINDER_ENABLED` | Send a Telegram reminder when a clock is missed (default `true`) |
| `REMINDER_DELAY_MINUTES` | Minutes after the scheduled time before reminding (default `30`) |
| `DEFAULT_DEVICE_ID` / `DEFAULT_APP_VERSION` / `DEFAULT_DEVICE_MODEL` / `DEFAULT_OS_VERSION` | Mobile-device header defaults, used when an account leaves them blank |
| `SELFIE_PHOTO_PATH` | Photo uploaded with each clock (default `src/assets/blank.jpg`, a blank frame) |
| `EMAIL` / `PASSWORD` / `COMPANY_ID` / … | Optional: seed **one** account on first run (then manage the rest in the panel) |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | Optional global Telegram fallback |

### Per-account fields (panel)

- **Label**, **Email**, **Password** — the email/password are used for the Chromium login.
- **Company ID** — your Talenta company/organisation id (e.g. `2767`), used in every API call.
- **Clock in / out times**, **Random jitter (minutes)**, **WFA only**, **Automation enabled**.
- **Latitude / Longitude** — the coordinates submitted with the clock.
- **Device (optional)** — Device ID / App version / Device model / OS version; blank falls back to the `DEFAULT_*` values.
- **Telegram** — per-account bot token / chat id (optional).
- **Selfie photo (Cloudinary, optional)** — Cloud name / API key / API secret / Folder; blank uses the default blank photo (see below).

> **Note on the selfie photo:** the mobile clock in/out endpoint requires a
> `selfie_photo` file. Face recognition is off for the target company, so a blank
> black image (`src/assets/blank.jpg`) is accepted and used by default.

#### Dynamic selfie via Cloudinary (optional)

Fill the **Cloudinary** fields on an account to upload a real, varying selfie
instead of the blank image:

- **Cloud name / API key / API secret** — from your Cloudinary dashboard.
- **Folder** — one flat folder holding all the selfies for that account. Each
  clock picks a **random** image from it (not per-day). Leave blank to use any
  image in the account.

The three credentials are all required to enable it; the **API secret** is a
protected field (write-only in the panel, shown as `Saved` once set). If any
field is missing, or the Cloudinary call fails for **any** reason (wrong
credentials, rate limit, network error, empty folder), it **silently falls back**
to the blank photo — a clock in/out never fails because of the selfie source.

### Telegram notifications (optional)

1. Message `@BotFather` on Telegram, send `/newbot`, and copy the bot token.
2. Message your new bot once, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy the `"chat":{"id":...}` value.
3. Put them in `.env` (global) or on an account (per-account override).

## Usage

- **Panel** — `http://localhost:8000`: add accounts, toggle automation, click Clock in/out, view the schedule calendar and activity log.
- **Scheduler** — runs automatically with `npm start` / the container: fires each enabled account's clock in/out at its configured time (± jitter), Monday–Friday, gated by the shift rule.
- **CLI** (one-off, no panel):

  ```bash
  npm run clockin                 # first account
  npm run clockout
  node src/cli.js clockin "Budi"  # by account id or label
  ```

## Project structure

```
talenta/
├── src/
│   ├── index.js               # entrypoint: scheduler + web server
│   ├── cli.js                 # one-off clock in/out CLI
│   ├── config/config.js       # environment configuration
│   ├── api/
│   │   ├── talenta.js         # mobile API client (shift, clock, calendar)
│   │   ├── mekari-login.js    # Chromium OAuth2 PKCE login
│   │   └── cloudinary-image.js # optional random selfie from a Cloudinary folder
│   ├── core/
│   │   ├── db.js              # SQLite schema (node:sqlite)
│   │   ├── accounts.js        # account CRUD, logs, clock state
│   │   ├── token-store.js     # access tokens + single-flight login + re-login
│   │   ├── jobs.js            # clock in/out logic (gating, retry, alerts, reminders)
│   │   ├── scheduler.js       # tick loop + deterministic jitter
│   │   ├── telegram.js        # notifications
│   │   ├── logger.js          # logging
│   │   └── time.js            # timezone helpers (luxon)
│   ├── server/app.js          # Express admin panel + REST API
│   ├── web/                   # login.html, admin.html, base.css
│   └── assets/blank.jpg       # blank selfie used for clock in/out
├── scripts/
│   ├── entrypoint.sh          # Docker entrypoint (runs under Xvfb)
│   └── run-headed-vps.sh      # bare-metal VPS launcher (Xvfb)
├── Dockerfile                 # Playwright base image (Chromium + Xvfb)
├── docker-compose.yml
├── railway.json
├── .env.example
└── README.md
```

## How it works

### Login (OAuth2 PKCE)

1. Generate a PKCE `code_verifier` / `code_challenge`.
2. Open `account.mekari.com/auth` in a real Chromium, fill email/password.
3. Follow the redirect to grab the one-time `code`.
4. Exchange `code` + `code_verifier` at `POST /oauth2/token` for an `access_token` (~16 days), `refresh_token` and `id_token`.

### Token lifecycle

- Tokens are stored per email in SQLite and reused until near expiry or a `401`.
- A **single-flight lock** ensures only one login runs per email at a time (a Chromium login triggers a Mekari "new sign-in" email), with a short backoff after a failure.
- The `refresh_token` grant is disabled for the mobile client, so "refresh" means a fresh Chromium login, done automatically.

### Clock in/out

1. `GET .../attendance_schedules/active` → today's shift, the `office_hour_id`, and whether you've already clocked.
2. (auto only) Shift gate: WFA-only skips WFO/holidays.
3. Skip if already clocked today (our own record first, then the API).
4. `POST .../attendance_clocks` as multipart: event type, office hour id, schedule date, coordinates, and the selfie photo.
5. Record the clock locally so the panel reflects it immediately (the API lags a few minutes).

The **selfie photo** is a random image from the account's Cloudinary folder when
configured, otherwise the bundled blank frame; any Cloudinary error falls back to
the blank photo so the clock still goes through.

### Scheduler

A 30-second tick loop reads accounts fresh each time (panel edits apply live),
computes each account's target time plus a deterministic daily jitter, and fires
once per action per day within a 10-minute grace window, weekdays only.

### Reminders

For each account/action, `REMINDER_DELAY_MINUTES` after the (jittered) scheduled
time, the bot checks the real Talenta status. If you still haven't clocked, it
sends a Telegram nudge — once per day per action, only on days with a shift. The
clock-out reminder fires only when you clocked in but haven't clocked out yet.

## REST API

All under `/api`, protected by the panel session.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/accounts` | List accounts |
| `POST` | `/api/accounts` | Create account |
| `GET/PUT/DELETE` | `/api/accounts/:id` | Get / update / delete |
| `POST` | `/api/accounts/:id/enabled` | Toggle automation (`{enabled}`) |
| `POST` | `/api/accounts/:id/clockin` | Manual clock in (`{force}`) |
| `POST` | `/api/accounts/:id/clockout` | Manual clock out (`{force}`) |
| `GET` | `/api/accounts/:id/today` | Today's shift + clock status |
| `GET` | `/api/accounts/:id/schedule?start_date=&end_date=` | Schedule range |
| `GET` | `/api/logs?limit=` | Recent activity |
| `GET` | `/health` | Health check (unauthenticated) |

## Security

- **Never commit** `.env` or `data/` — both are in `.gitignore`.
- Account passwords and tokens are stored in the SQLite DB in plain text (the app must re-login, so they can't be hashed). Keep `data/` and the panel behind authentication / a private network.
- The panel has no HTTPS by itself — don't expose the port publicly. Use an **SSH tunnel** (`ssh -L 8000:localhost:8000 user@vps`) or put it behind **nginx + TLS**.
- Always set a strong `ADMIN_PASSWORD`.

## Troubleshooting

- **`Cannot find module 'node:sqlite'` / experimental error** — you're on Node < 24. Upgrade to Node 24+.
- **Login times out / stuck** — the WAF blocks headless Chromium. Keep `LOGIN_HEADED=true`; on a server, run under Xvfb (the Docker image or `run-headed-vps.sh`). An OTP/captcha step also can't be solved automatically.
- **`no company_id set`** — set the account's Company ID in the panel.
- **Clock fails with a non-200** — check the account's shift for today (there may be no active shift / office hour), and that the selfie photo exists.
- **Cloudinary selfie not used** — all three credentials must be set, and the folder must contain images. On any Cloudinary error the log shows a `using default photo` warning and the clock proceeds with the blank image.
- **Schedule viewer empty** — verify the Company ID; a transient upstream hiccup can return empty for a moment.
- **Activity log time looks off** — timestamps use `TZ` (default `Asia/Jakarta`); set `TZ` to your timezone.

---

**Note**: For personal use to automate legitimate attendance tracking. Use
responsibly and in accordance with your company's policies.
