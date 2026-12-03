// Multi-account automated scheduler. A minute-resolution tick loop fires each
// enabled account's clock in/out when its configured target time is reached
// (with an optional per-account deterministic daily jitter). Accounts are read
// fresh from the DB every tick, so admin-panel edits take effect immediately.

const crypto = require('crypto');
const accounts = require('./accounts');
const jobs = require('./jobs');
const time = require('./time');
const { getLogger } = require('./logger');

const logger = getLogger('scheduler');

const GRACE_MINUTES = 10;   // still fire up to this long after the target
const TICK_MS = 30_000;

// Deterministic jitter (0..jitterMinutes) for a day/account/action, stable
// across every tick of the same day yet varied between days and accounts.
function dailyJitter(dateStr, accountId, action, jitterMinutes) {
  if (jitterMinutes <= 0) return 0;
  const digest = crypto.createHash('md5').update(`${dateStr}:${accountId}:${action}`).digest('hex');
  const n = parseInt(digest.slice(0, 12), 16); // enough bits, avoids BigInt
  return n % (jitterMinutes + 1);
}

function targetTime(now, dateStr, account, action) {
  const field = action === 'clockout' ? 'clock_out_time' : 'clock_in_time';
  const fallback = action === 'clockout' ? '18:15' : '08:50';
  const parsed = time.parseHhmm(account[field]) || time.parseHhmm(fallback);
  const base = now.set({ hour: parsed.hour, minute: parsed.minute, second: 0, millisecond: 0 });
  const offset = dailyJitter(dateStr, account.id, action, parseInt(account.jitter_minutes || 0, 10) || 0);
  return base.plus({ minutes: offset });
}

async function tick(now, dateStr, fired) {
  let all;
  try {
    all = accounts.listAccounts();
  } catch (error) {
    logger.error(`could not load accounts: ${error.message}`);
    return;
  }

  for (const account of all) {
    if (!account.enabled) continue;
    const accFired = fired[account.id] || (fired[account.id] = { clockin: false, clockout: false });

    for (const [action, runner] of [
      ['clockin', jobs.clockInForAccount],
      ['clockout', jobs.clockOutForAccount],
    ]) {
      if (accFired[action]) continue;
      const target = targetTime(now, dateStr, account, action);
      const graceEnd = target.plus({ minutes: GRACE_MINUTES });
      if (target <= now && now <= graceEnd) {
        accFired[action] = true;
        logger.info(`[${account.label}] ${action} due (target ${target.toFormat('HH:mm')}, now ${now.toFormat('HH:mm')})`);
        try {
          await runner(account, 'auto');
        } catch (error) {
          logger.error(`job error for account #${account.id} ${action}: ${error.message}`);
        }
      }
    }
  }
}

async function start() {
  accounts.seedFromEnv();

  logger.info('starting multi-account Talenta scheduler...');
  logger.info(`timezone: ${time.ZONE}`);
  try {
    const list = accounts.listAccounts();
    logger.info(`accounts loaded: ${list.length} (${list.filter((a) => a.enabled).length} enabled)`);
  } catch (error) {
    logger.error(`could not load accounts at startup: ${error.message}`);
  }
  logger.info('clock in/out fire per-account at their configured times (Mon-Fri).');

  let currentDay = null;
  let fired = {};

  // Run forever; each iteration is one tick.
  for (;;) {
    const now = time.now();
    const dateStr = now.toFormat('yyyy-MM-dd');

    if (dateStr !== currentDay) {
      currentDay = dateStr;
      fired = {};
      logger.info(`new day: ${dateStr} - targets reset`);
    }

    if (now.weekday <= 5) { // luxon: Monday=1 .. Sunday=7
      await tick(now, dateStr, fired);
    }

    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

module.exports = { start };
