// SQLite persistence (better-sqlite3, synchronous). A single file shared by the
// scheduler loop and the web server inside one process. Schema is created on
// first open and is safe to re-run.

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config/config');
const { getLogger } = require('./logger');

const logger = getLogger('db');

let _db = null;

// Columns a caller may set on an account. id/created_at/updated_at are internal.
const ACCOUNT_COLUMNS = [
  'label', 'email', 'password',
  'company_id',
  'latitude', 'longitude',
  'clock_in_time', 'clock_out_time', 'jitter_minutes',
  'wfa_only', 'enabled',
  'device_id', 'app_version', 'device_model', 'os_version',
  'telegram_bot_token', 'telegram_chat_id',
  // Optional per-account Cloudinary source for the selfie photo. When set, a
  // random image is pulled from the single folder; otherwise the blank photo.
  'cloudinary_cloud_name', 'cloudinary_api_key', 'cloudinary_api_secret', 'cloudinary_folder',
];

function getDb() {
  if (_db) return _db;

  const dir = path.dirname(config.DB_PATH);
  if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  _db = new DatabaseSync(config.DB_PATH);
  _db.exec('PRAGMA journal_mode = WAL;');
  _db.exec('PRAGMA foreign_keys = ON;');
  init(_db);
  logger.info(`database ready at ${config.DB_PATH}`);
  return _db;
}

function init(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      label              TEXT    NOT NULL,
      email              TEXT    NOT NULL DEFAULT '',
      password           TEXT    NOT NULL DEFAULT '',
      company_id         TEXT    NOT NULL DEFAULT '',
      latitude           TEXT    NOT NULL DEFAULT '-6.000',
      longitude          TEXT    NOT NULL DEFAULT '107.000',
      clock_in_time      TEXT    NOT NULL DEFAULT '08:50',
      clock_out_time     TEXT    NOT NULL DEFAULT '18:15',
      jitter_minutes     INTEGER NOT NULL DEFAULT 10,
      wfa_only           INTEGER NOT NULL DEFAULT 1,
      enabled            INTEGER NOT NULL DEFAULT 1,
      device_id          TEXT    NOT NULL DEFAULT '',
      app_version        TEXT    NOT NULL DEFAULT '',
      device_model       TEXT    NOT NULL DEFAULT '',
      os_version         TEXT    NOT NULL DEFAULT '',
      telegram_bot_token TEXT    NOT NULL DEFAULT '',
      telegram_chat_id   TEXT    NOT NULL DEFAULT '',
      cloudinary_cloud_name  TEXT NOT NULL DEFAULT '',
      cloudinary_api_key     TEXT NOT NULL DEFAULT '',
      cloudinary_api_secret  TEXT NOT NULL DEFAULT '',
      cloudinary_folder      TEXT NOT NULL DEFAULT '',
      created_at         TEXT    NOT NULL DEFAULT '',
      updated_at         TEXT    NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS action_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id    INTEGER,
      account_label TEXT    NOT NULL DEFAULT '',
      action        TEXT    NOT NULL DEFAULT '',
      status        TEXT    NOT NULL DEFAULT '',
      message       TEXT    NOT NULL DEFAULT '',
      trigger       TEXT    NOT NULL DEFAULT 'auto',
      created_at    TEXT    NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_action_log_created ON action_log (created_at DESC);

    -- Our own authoritative record of clock events we performed. The mobile
    -- summary API can lag a few minutes, so we trust this immediately and merge
    -- the API on top for events done elsewhere (e.g. the Talenta app).
    CREATE TABLE IF NOT EXISTS attendance_state (
      account_id   INTEGER NOT NULL,
      date         TEXT    NOT NULL,
      clock_in_at  TEXT,
      clock_out_at TEXT,
      updated_at   TEXT    NOT NULL DEFAULT '',
      PRIMARY KEY (account_id, date)
    );

    -- OAuth2 access tokens per Mekari email, shared across the scheduler and web
    -- paths so a single Chromium login serves both. The refresh_token grant is
    -- disabled for the mobile client, so "refresh" means a fresh Chromium login;
    -- expires_at lets us re-login proactively before the ~16-day token expires.
    CREATE TABLE IF NOT EXISTS mekari_tokens (
      email         TEXT PRIMARY KEY,
      access_token  TEXT,
      refresh_token TEXT,
      id_token      TEXT,
      token_type    TEXT,
      expires_at    TEXT,
      created_at    TEXT NOT NULL DEFAULT '',
      updated_at    TEXT NOT NULL DEFAULT ''
    );

    -- Cross-call single-flight: only one login runs per email at a time; a
    -- Chromium login is expensive and triggers a Mekari "new sign-in" email.
    CREATE TABLE IF NOT EXISTS mekari_login_locks (
      email     TEXT PRIMARY KEY,
      locked_at TEXT NOT NULL
    );

    -- Backoff after a failed login so a WAF challenge isn't hammered.
    CREATE TABLE IF NOT EXISTS mekari_login_failures (
      email     TEXT PRIMARY KEY,
      failed_at TEXT NOT NULL
    );
  `);

  migrate(db);
}

// Add columns introduced after a DB was first created. CREATE TABLE IF NOT
// EXISTS won't alter an existing table, so bring older databases up to date.
function migrate(db) {
  const existing = new Set(
    db.prepare("PRAGMA table_info(accounts)").all().map((c) => c.name)
  );
  const wanted = [
    ['cloudinary_cloud_name', "TEXT NOT NULL DEFAULT ''"],
    ['cloudinary_api_key', "TEXT NOT NULL DEFAULT ''"],
    ['cloudinary_api_secret', "TEXT NOT NULL DEFAULT ''"],
    ['cloudinary_folder', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [name, def] of wanted) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE accounts ADD COLUMN ${name} ${def};`);
      logger.info(`migrated: added accounts.${name}`);
    }
  }
}

module.exports = { getDb, ACCOUNT_COLUMNS };
