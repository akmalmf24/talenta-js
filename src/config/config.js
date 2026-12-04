// Central configuration, loaded from the environment (.env).
//
// Unlike the legacy Flask app, per-account settings live in SQLite and are
// managed from the admin panel. The values here are process-level: the admin
// password, the DB location, the timezone, mobile-API defaults, and an optional
// single account used only to seed the database on first run.

require('dotenv').config();

const BASE_DIR = require('path').resolve(__dirname, '..', '..');

function env(name, fallback = '') {
  const v = process.env[name];
  return v === undefined || v === null ? fallback : v;
}

module.exports = {
  BASE_DIR,

  PORT: parseInt(env('PORT', '8000'), 10),
  TIMEZONE: env('TZ', 'Asia/Jakarta'),

  // Admin panel
  ADMIN_PASSWORD: env('ADMIN_PASSWORD', 'admin'),
  SECRET_KEY: env('SECRET_KEY', ''),

  // SQLite file (mount a volume at this path in production to persist it).
  DB_PATH: env('DB_PATH', require('path').join(BASE_DIR, 'data', 'talenta.db')),

  // Mekari OAuth2 (mobile client).
  CLIENT_ID: env('CLIENT_ID', 'QOA8dzKDsDAO3a08'),
  REDIRECT_URI: env('REDIRECT_URI', 'https://api.mekari.com/mobile-platform-oauth2-redirection'),
  SCOPE: env('SCOPE', 'sso:profile'),
  API_BASE_URL: env('API_BASE_URL', 'https://api.mekari.com'),

  // Run the Chromium login with a visible window. account.mekari.com's WAF
  // blocks true headless Chromium, so this must stay true; on a headless VPS,
  // run under Xvfb (see scripts/run-headed-vps.sh) rather than disabling it.
  LOGIN_HEADED: !/^false$/i.test(env('LOGIN_HEADED', 'true')),

  // Reminder: if an account still hasn't clocked in/out this many minutes after
  // its scheduled time, send a Telegram nudge (once per day per action). Set
  // REMINDER_ENABLED=false to turn it off.
  REMINDER_ENABLED: !/^false$/i.test(env('REMINDER_ENABLED', 'true')),
  REMINDER_DELAY_MINUTES: Math.max(1, parseInt(env('REMINDER_DELAY_MINUTES', '30'), 10) || 30),

  // Default mobile-device headers, used when an account leaves them blank.
  DEVICE_DEFAULTS: {
    device_id: env('DEFAULT_DEVICE_ID', '306ec412e1785171'),
    app_version: env('DEFAULT_APP_VERSION', '2.127.0'),
    device_model: env('DEFAULT_DEVICE_MODEL', 'Xiaomi M2004J19C'),
    os_version: env('DEFAULT_OS_VERSION', 'Android 11'),
  },

  // Optional single account seeded into the DB on first run (legacy .env flow).
  SEED: {
    label: env('LABEL', ''),
    email: env('EMAIL', ''),
    password: env('PASSWORD', ''),
    company_id: env('COMPANY_ID', ''),
    latitude: env('LATITUDE', '-6.000'),
    longitude: env('LONGITUDE', '107.000'),
    clock_in_time: env('TIME_CLOCK_IN', '08:50'),
    clock_out_time: env('TIME_CLOCK_OUT', '18:15'),
    telegram_bot_token: env('TELEGRAM_BOT_TOKEN', ''),
    telegram_chat_id: env('TELEGRAM_CHAT_ID', ''),
  },

  // Fallback selfie uploaded with every clock event (face-recog is off for the
  // target company, so a blank black frame is accepted). Overridable per env.
  SELFIE_PHOTO_PATH: env('SELFIE_PHOTO_PATH', require('path').join(BASE_DIR, 'src', 'assets', 'blank.jpg')),
};
