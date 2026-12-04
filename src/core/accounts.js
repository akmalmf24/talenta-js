// Account management. Each account is an independent Talenta identity with its
// own credentials, company, location, schedule, and notification settings. The
// scheduler and the web API both operate on these records.

const { getDb, ACCOUNT_COLUMNS } = require('./db');
const { getLogger } = require('./logger');
const config = require('../config/config');
const time = require('./time');

const logger = getLogger('accounts');

const WRITABLE = new Set(ACCOUNT_COLUMNS);
const BOOL_FIELDS = new Set(['wfa_only', 'enabled']);
// Secrets are never sent to the browser; exposed as has_<field> booleans.
const SECRET_FIELDS = new Set(['password', 'telegram_bot_token', 'cloudinary_api_secret']);

function nowIso() {
  // Local (configured timezone) time, so action-log and created/updated stamps
  // read in the user's own clock rather than UTC.
  return time.now().toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

function rowToAccount(row) {
  if (!row) return null;
  const account = { ...row };
  for (const f of BOOL_FIELDS) account[f] = !!account[f];
  return account;
}

function coerceWritable(data) {
  const clean = {};
  for (const [key, value] of Object.entries(data || {})) {
    if (!WRITABLE.has(key)) continue;
    if (BOOL_FIELDS.has(key)) {
      clean[key] = [true, 1, '1', 'true', 'True', 'on'].includes(value) ? 1 : 0;
    } else if (key === 'jitter_minutes') {
      const n = parseInt(value, 10);
      clean[key] = Number.isFinite(n) && n > 0 ? n : 0;
    } else {
      clean[key] = value == null ? '' : String(value);
    }
  }
  return clean;
}

// A copy safe to send to the browser: secrets replaced with has_<field>.
function publicAccount(account) {
  const safe = {};
  for (const [k, v] of Object.entries(account)) {
    if (!SECRET_FIELDS.has(k)) safe[k] = v;
  }
  for (const f of SECRET_FIELDS) safe[`has_${f}`] = !!account[f];
  return safe;
}

function listAccounts() {
  const rows = getDb().prepare('SELECT * FROM accounts ORDER BY id ASC').all();
  return rows.map(rowToAccount);
}

function getAccount(id) {
  const row = getDb().prepare('SELECT * FROM accounts WHERE id = ?').get(id);
  return rowToAccount(row);
}

function createAccount(data) {
  const fields = coerceWritable(data);
  if (!fields.label) throw new ValueError('Account label is required');
  if (!fields.email) throw new ValueError('Email is required (used for the Chromium login)');

  const now = nowIso();
  const columns = [...Object.keys(fields), 'created_at', 'updated_at'];
  const placeholders = columns.map(() => '?').join(', ');
  const values = [...Object.values(fields), now, now];

  const info = getDb()
    .prepare(`INSERT INTO accounts (${columns.join(', ')}) VALUES (${placeholders})`)
    .run(...values);
  const newId = Number(info.lastInsertRowid);
  logger.info(`created account #${newId} (${fields.label})`);
  return getAccount(newId);
}

function updateAccount(id, data) {
  const existing = getAccount(id);
  if (!existing) return null;

  const fields = coerceWritable(data);
  // Blank secret fields mean "leave unchanged" so the UI can omit them on edit.
  for (const f of SECRET_FIELDS) {
    if (f in fields && fields[f] === '') delete fields[f];
  }
  if (Object.keys(fields).length === 0) return existing;

  fields.updated_at = nowIso();
  const assignments = Object.keys(fields).map((k) => `${k} = ?`).join(', ');
  getDb().prepare(`UPDATE accounts SET ${assignments} WHERE id = ?`).run(...Object.values(fields), id);
  logger.info(`updated account #${id}`);
  return getAccount(id);
}

function setEnabled(id, enabled) {
  return updateAccount(id, { enabled });
}

function deleteAccount(id) {
  const info = getDb().prepare('DELETE FROM accounts WHERE id = ?').run(id);
  if (info.changes > 0) logger.info(`deleted account #${id}`);
  return info.changes > 0;
}

function logAction(account, action, status, message = '', trigger = 'auto') {
  try {
    getDb()
      .prepare(
        `INSERT INTO action_log (account_id, account_label, action, status, message, trigger, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        account ? account.id : null,
        account ? account.label || '' : '',
        action, status, message, trigger, nowIso()
      );
  } catch (error) {
    logger.warn(`failed to write action log: ${error.message}`);
  }
}

function recordClock(accountId, action, clockAt, date) {
  const column = action === 'clockout' ? 'clock_out_at' : 'clock_in_at';
  try {
    getDb()
      .prepare(
        `INSERT INTO attendance_state (account_id, date, ${column}, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(account_id, date)
         DO UPDATE SET ${column} = excluded.${column}, updated_at = excluded.updated_at`
      )
      .run(accountId, date, clockAt, nowIso());
  } catch (error) {
    logger.warn(`failed to record clock state: ${error.message}`);
  }
}

function getClockState(accountId, date) {
  try {
    const row = getDb()
      .prepare('SELECT clock_in_at, clock_out_at FROM attendance_state WHERE account_id = ? AND date = ?')
      .get(accountId, date);
    return row || {};
  } catch (error) {
    logger.warn(`failed to read clock state: ${error.message}`);
    return {};
  }
}

function recentLogs(limit = 50) {
  const rows = getDb().prepare('SELECT * FROM action_log ORDER BY id DESC LIMIT ?').all(limit);
  return rows;
}

// Seed a single account from the environment on first run (legacy .env flow).
function seedFromEnv() {
  getDb();
  if (listAccounts().length) return;
  const s = config.SEED;
  if (!s.email) {
    logger.info('no .env account to seed; add one in the panel.');
    return;
  }
  createAccount({
    label: s.label || (s.email ? s.email.split('@')[0] : 'Default'),
    email: s.email,
    password: s.password,
    company_id: s.company_id,
    latitude: s.latitude,
    longitude: s.longitude,
    clock_in_time: s.clock_in_time,
    clock_out_time: s.clock_out_time,
    wfa_only: true,
    enabled: true,
    telegram_bot_token: s.telegram_bot_token,
    telegram_chat_id: s.telegram_chat_id,
  });
  logger.info('seeded initial account from environment configuration');
}

// A ValueError-like class so callers can distinguish validation errors (400)
// from unexpected failures (500), mirroring the Flask version.
class ValueError extends Error {}

module.exports = {
  ValueError,
  publicAccount,
  listAccounts,
  getAccount,
  createAccount,
  updateAccount,
  setEnabled,
  deleteAccount,
  logAction,
  recordClock,
  getClockState,
  recentLogs,
  seedFromEnv,
};
