// Cross-path store for Mekari OAuth2 access tokens, keyed by email.
//
// A Chromium login is expensive and triggers a Mekari "new sign-in" email, so:
//   - a token is reused until it is near expiry or actually rejected (401),
//   - only one login runs per email at a time (single-flight lock), and
//   - a failed login backs off briefly before being retried.
//
// The refresh_token grant is disabled for the mobile client, so "refresh" here
// means performing a fresh Chromium login.

const { getDb } = require('./db');
const { getLogger } = require('./logger');
const mekariLogin = require('../api/mekari-login');

const logger = getLogger('token-store');

const LOCK_STALE_AFTER_MS = 120_000;     // a lock older than this is abandoned
const LOCK_POLL_INTERVAL_MS = 500;
const LOCK_WAIT_TIMEOUT_MS = 120_000;    // Chromium login can take a while
const LOGIN_BACKOFF_MS = 30_000;
// Re-login this long before the token actually expires, so a scheduled clock
// never fires with a token that dies mid-request.
const EXPIRY_SKEW_MS = 60 * 60 * 1000;   // 1 hour

function nowIso() {
  return new Date().toISOString().slice(0, 19);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function get(email) {
  if (!email) return null;
  return getDb().prepare('SELECT * FROM mekari_tokens WHERE email = ?').get(email) || null;
}

function save(email, token) {
  if (!email) return;
  const now = nowIso();
  const expiresAt = token.expires_in
    ? new Date(Date.now() + Number(token.expires_in) * 1000).toISOString().slice(0, 19)
    : null;
  getDb()
    .prepare(
      `INSERT INTO mekari_tokens (email, access_token, refresh_token, id_token, token_type, expires_at, created_at, updated_at)
       VALUES (@email, @access_token, @refresh_token, @id_token, @token_type, @expires_at, @now, @now)
       ON CONFLICT(email) DO UPDATE SET
         access_token = excluded.access_token,
         refresh_token = excluded.refresh_token,
         id_token = excluded.id_token,
         token_type = excluded.token_type,
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at`
    )
    .run({
      email,
      access_token: token.access_token || null,
      refresh_token: token.refresh_token || null,
      id_token: token.id_token || null,
      token_type: token.token_type || 'bearer',
      expires_at: expiresAt,
      now,
    });
}

function invalidate(email) {
  if (!email) return;
  getDb().prepare('DELETE FROM mekari_tokens WHERE email = ?').run(email);
}

function isExpired(entry) {
  if (!entry || !entry.access_token) return true;
  if (!entry.expires_at) return false; // unknown expiry: trust until a 401
  const expMs = new Date(`${entry.expires_at}Z`).getTime();
  return Date.now() + EXPIRY_SKEW_MS >= expMs;
}

function isBackingOff(email) {
  const row = getDb().prepare('SELECT failed_at FROM mekari_login_failures WHERE email = ?').get(email);
  if (!row) return false;
  const failedMs = new Date(`${row.failed_at}Z`).getTime();
  return Number.isFinite(failedMs) && Date.now() - failedMs < LOGIN_BACKOFF_MS;
}

function recordFailure(email) {
  if (!email) return;
  getDb()
    .prepare(
      `INSERT INTO mekari_login_failures (email, failed_at) VALUES (?, ?)
       ON CONFLICT(email) DO UPDATE SET failed_at = excluded.failed_at`
    )
    .run(email, nowIso());
}

function clearFailure(email) {
  if (!email) return;
  getDb().prepare('DELETE FROM mekari_login_failures WHERE email = ?').run(email);
}

// Try to acquire the per-email login lock. Returns true if held by us.
function tryAcquireLock(email) {
  const db = getDb();
  const row = db.prepare('SELECT locked_at FROM mekari_login_locks WHERE email = ?').get(email);
  let stale = false;
  if (row) {
    const lockedMs = new Date(`${row.locked_at}Z`).getTime();
    stale = !Number.isFinite(lockedMs) || Date.now() - lockedMs > LOCK_STALE_AFTER_MS;
  }
  if (!row || stale) {
    db.prepare(
      `INSERT INTO mekari_login_locks (email, locked_at) VALUES (?, ?)
       ON CONFLICT(email) DO UPDATE SET locked_at = excluded.locked_at`
    ).run(email, nowIso());
    return true;
  }
  return false;
}

function releaseLock(email) {
  getDb().prepare('DELETE FROM mekari_login_locks WHERE email = ?').run(email);
}

// In-process single-flight: concurrent callers for the same email share one
// login promise, so a slow Chromium login never spawns a second browser. The
// web panel and the scheduler run in the same process, so this map is the
// authoritative guard; the DB lock below is extra defense across processes.
const inFlightLogins = new Map(); // email -> Promise<accessToken>

// Return a usable access token for an account, logging in via Chromium only
// when needed. forceRefresh skips the cached token (used after a 401).
async function ensureToken(account, forceRefresh = false) {
  const email = account.email;
  const password = account.password;
  if (!email || !password) {
    throw new Error(`account '${account.label}' has no email/password for login`);
  }

  // Fast path: a still-valid cached token needs no login at all.
  if (!forceRefresh) {
    const entry = get(email);
    if (entry && !isExpired(entry)) return entry.access_token;
  }

  // Join an in-progress login for this email instead of starting another one.
  // A forceRefresh caller still joins: the in-flight login yields a fresh token.
  const existing = inFlightLogins.get(email);
  if (existing) return existing;

  const promise = performLogin(email, password, forceRefresh).finally(() => {
    inFlightLogins.delete(email);
  });
  inFlightLogins.set(email, promise);
  return promise;
}

// Actually perform the login (one at a time per email, guaranteed by the
// in-flight map in ensureToken). Keeps the DB lock + backoff for cross-process
// safety and so a crash mid-login doesn't wedge future runs.
async function performLogin(email, password, forceRefresh) {
  if (forceRefresh) invalidate(email);

  if (isBackingOff(email)) {
    throw new Error(`skipping login: backing off after a recent failure (retry in ~${LOGIN_BACKOFF_MS / 1000}s)`);
  }

  // Wait for any in-progress login in another process, then reuse its result.
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  let acquired = false;
  while (true) {
    acquired = tryAcquireLock(email);
    if (acquired) break;
    const entry = get(email);
    if (entry && !isExpired(entry)) return entry.access_token;
    if (Date.now() >= deadline) break;
    await sleep(LOCK_POLL_INTERVAL_MS);
  }

  try {
    // Re-check: someone may have logged in while we waited for the lock.
    if (!forceRefresh) {
      const entry = get(email);
      if (entry && !isExpired(entry)) return entry.access_token;
    }
    if (!acquired) logger.warn(`login lock busy for ${email}; proceeding without it`);

    let token;
    try {
      token = await mekariLogin.login(email, password);
    } catch (error) {
      recordFailure(email);
      throw error;
    }
    save(email, token);
    clearFailure(email);
    return token.access_token;
  } finally {
    if (acquired) releaseLock(email);
  }
}

module.exports = { get, save, invalidate, ensureToken };
