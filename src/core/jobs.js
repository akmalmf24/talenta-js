// Account-aware clock in/out jobs, shared by the scheduler (automatic) and the
// web API (manual). Every attempt is written to the action log; every failure
// sends a Telegram alert.

const accounts = require('./accounts');
const tokenStore = require('./token-store');
const telegram = require('./telegram');
const talenta = require('../api/talenta');
const time = require('./time');
const { getLogger } = require('./logger');

const logger = getLogger('jobs');

const MAX_RETRIES = 3;

function nowZoned() {
  return time.now();
}

// Decide whether today's shift permits an automatic clock action. Fail open
// (allow) when the shift can't be determined, so a lookup hiccup never silently
// blocks attendance.
function shiftAllows(account, shiftInfo) {
  const shift = (shiftInfo && shiftInfo.shift ? shiftInfo.shift : '').trim();
  if (!shift) return { allowed: true, reason: 'shift unknown (proceeding)', shift: 'unknown' };
  const allowed = account.wfa_only ? ['wfa'] : ['wfa', 'wfo'];
  if (allowed.includes(shift.toLowerCase())) return { allowed: true, reason: shift, shift };
  return { allowed: false, reason: `${shift} not in [${allowed.join(', ')}]`, shift };
}

async function notifyTomorrowShift(account, token) {
  try {
    const tomorrow = time.dateStr(nowZoned().plus({ days: 1 }));
    const info = await talenta.getShiftForDate(account, token, tomorrow);
    if (!info) return;
    const shift = (info.shift || '').toLowerCase();
    const label = account.label || '';
    if (shift === 'wfo') {
      await telegram.sendTelegramMessage(
        `🏢 WFO Reminder (${label})\n\nTomorrow (${tomorrow}) is a Work From Office day.\nDon't forget to go to the office!`,
        account
      );
    } else if (shift === 'wfa') {
      logger.info(`[${label}] tomorrow is WFA - automation will handle it`);
    } else if (info.holiday || !info.shift) {
      await telegram.sendTelegramMessage(
        `🎉 Day Off Tomorrow (${label})\n\nTomorrow (${tomorrow}) is: ${info.shift || 'day off'}\nNo clock in/out needed. Enjoy!`,
        account
      );
    }
  } catch (error) {
    logger.error(`error checking tomorrow's shift: ${error.message}`);
  }
}

async function alertFailure(account, verb, reason, trigger) {
  try {
    const label = account.label || `#${account.id}`;
    await telegram.sendTelegramMessage(
      `🚨 Talenta ${verb} FAILED\n\nAccount: ${label}\n` +
        `Time: ${nowZoned().toFormat('yyyy-MM-dd HH:mm:ss')}\nTrigger: ${trigger}\nReason: ${reason}`,
      account
    );
  } catch (error) {
    logger.warn(`could not send failure alert: ${error.message}`);
  }
}

async function runClock(account, action, trigger, force = false) {
  const isOut = action === 'clockout';
  const label = account.label || `#${account.id}`;
  const verb = isOut ? 'Clock out' : 'Clock in';

  const done = async (status, message, success) => {
    accounts.logAction(account, action, status, message, trigger);
    if (status === 'failed') await alertFailure(account, verb, message, trigger);
    return { success, status, message };
  };

  try {
    // 1. Authenticate (Chromium login happens here only if no valid token).
    let token;
    try {
      token = await tokenStore.ensureToken(account);
    } catch (error) {
      logger.error(`[${label}] auth failed: ${error.message}`);
      return done('failed', `Authentication failed: ${error.message}`, false);
    }

    // 2. One shift lookup gives the gating info, the office_hour_id for submit,
    //    and today's clock status.
    let shiftInfo = null;
    try {
      shiftInfo = await talenta.getCurrentShift(account, token);
    } catch (error) {
      if (error instanceof talenta.AuthError) {
        token = await tokenStore.ensureToken(account, true);
        shiftInfo = await talenta.getCurrentShift(account, token);
      } else {
        logger.warn(`[${label}] could not fetch current shift: ${error.message}`);
      }
    }

    // 3. Shift gating only applies to automatic runs; a manual press is intent.
    if (trigger === 'auto') {
      const gate = shiftAllows(account, shiftInfo);
      if (!gate.allowed) {
        logger.info(`[${label}] ${verb} skipped - ${gate.reason}`);
        if (isOut) await notifyTomorrowShift(account, token);
        return done('skipped', `Skipped: ${gate.reason}`, true);
      }
    }

    // 4. Skip if already clocked for this action today, unless forced. Trust our
    //    own record first (instant), then the API status.
    if (force) {
      logger.info(`[${label}] ${verb} forced (double clock confirmed)`);
    } else {
      const todayStr = time.todayStr();
      const state = accounts.getClockState(account.id, todayStr);
      let already = !!(isOut ? state.clock_out_at : state.clock_in_at);
      if (!already && shiftInfo) {
        already = isOut ? shiftInfo.has_clocked_out : shiftInfo.has_clocked_in;
      }
      if (already) {
        logger.info(`[${label}] ${verb} skipped - already done today`);
        await telegram.sendTelegramMessage(
          `🔔 Talenta Alert (${label})\n\n${verb} Skipped\n` +
            `Time: ${nowZoned().toFormat('yyyy-MM-dd HH:mm:ss')}\n` +
            `Reason: Already ${isOut ? 'clocked out' : 'clocked in'} today.`,
          account
        );
        if (isOut) await notifyTomorrowShift(account, token);
        return done('skipped', `Already ${isOut ? 'clocked out' : 'clocked in'} today`, true);
      }
    }

    // 5. Make sure we have the office_hour_id needed to submit.
    if (!shiftInfo || !shiftInfo.office_hour_id) {
      try {
        token = await tokenStore.ensureToken(account);
        shiftInfo = await talenta.getCurrentShift(account, token);
      } catch (error) {
        return done('failed', `Could not resolve today's shift: ${error.message}`, false);
      }
      if (!shiftInfo || !shiftInfo.office_hour_id) {
        return done('failed', 'No active shift / office hour id for today', false);
      }
    }

    // 6. Submit with a one-time re-login on 401, then transient retries.
    const eventType = isOut ? 'clock_out' : 'clock_in';
    let attempt = 0;
    let refreshed = false;
    while (attempt < MAX_RETRIES) {
      try {
        logger.info(attempt ? `[${label}] retrying ${verb.toLowerCase()} (${attempt + 1}/${MAX_RETRIES})...`
                             : `[${label}] executing ${verb.toLowerCase()}...`);
        const result = await talenta.submitAttendance(account, token, eventType, shiftInfo);

        logger.info(`[${label}] ${verb} successful!`);
        const now = nowZoned();
        accounts.recordClock(account.id, action, now.toISO(), now.toFormat('yyyy-MM-dd'));
        if (isOut) await notifyTomorrowShift(account, token);
        return done('success', `${verb} successful`, true);
      } catch (error) {
        if (error instanceof talenta.AuthError && !refreshed && attempt < MAX_RETRIES - 1) {
          logger.warn(`[${label}] 401 - re-login (one-time)...`);
          try {
            token = await tokenStore.ensureToken(account, true);
            refreshed = true;
            attempt += 1;
            continue;
          } catch (authError) {
            return done('failed', `Re-login failed: ${authError.message}`, false);
          }
        }
        logger.error(`[${label}] ${verb} failed: ${error.message}`);
        return done('failed', `${error.message} (after ${attempt + 1}/${MAX_RETRIES} attempts)`, false);
      }
    }
    return done('failed', 'Exhausted retries', false);
  } catch (error) {
    logger.error(`[${label}] ${verb} unexpected error: ${error.message}`);
    return done('failed', `Unexpected error: ${error.message}`, false);
  }
}

function clockInForAccount(account, trigger = 'auto', force = false) {
  return runClock(account, 'clockin', trigger, force);
}

function clockOutForAccount(account, trigger = 'auto', force = false) {
  return runClock(account, 'clockout', trigger, force);
}

// Send a Telegram nudge if the account still hasn't clocked in/out, using the
// real Talenta status (so a manual clock in the app counts). Called by the
// scheduler at (scheduled time + REMINDER_DELAY_MINUTES). Never clocks — it
// only reminds. Silent (no action) when nothing needs reminding.
async function remindIfMissing(account, action) {
  const isOut = action === 'clockout';
  const label = account.label || `#${account.id}`;
  const verb = isOut ? 'clock out' : 'clock in';

  // 1. Token (login happens here only if there's no valid cached one).
  let token;
  try {
    token = await tokenStore.ensureToken(account);
  } catch (error) {
    logger.warn(`[${label}] reminder auth failed: ${error.message}`);
    return;
  }

  // 2. Real shift + clock status, with a one-time re-login on 401.
  let shiftInfo = null;
  try {
    shiftInfo = await talenta.getCurrentShift(account, token);
  } catch (error) {
    if (error instanceof talenta.AuthError) {
      try {
        token = await tokenStore.ensureToken(account, true);
        shiftInfo = await talenta.getCurrentShift(account, token);
      } catch (retryError) {
        logger.warn(`[${label}] reminder shift lookup failed: ${retryError.message}`);
        return;
      }
    } else {
      logger.warn(`[${label}] reminder shift lookup failed: ${error.message}`);
      return;
    }
  }

  // 3. No shift today (day off / holiday) → nothing to remind about.
  if (!shiftInfo || (!shiftInfo.shift && !shiftInfo.office_hour_id)) {
    logger.info(`[${label}] ${verb} reminder skipped - no shift today`);
    return;
  }

  // 4. Already done? Trust the API status, with our own record as a backup.
  const todayStr = time.todayStr();
  const state = accounts.getClockState(account.id, todayStr);
  const clockedIn = !!shiftInfo.has_clocked_in || !!state.clock_in_at;
  const clockedOut = !!shiftInfo.has_clocked_out || !!state.clock_out_at;

  if (isOut) {
    if (!clockedIn) return;   // never clocked in: the clock-in reminder covers it
    if (clockedOut) return;   // already clocked out
  } else if (clockedIn) {
    return;                   // already clocked in
  }

  // 5. Still missing → nudge.
  const schedule = isOut ? account.clock_out_time || '18:15' : account.clock_in_time || '08:50';
  const emoji = isOut ? '🏃' : '⏰';
  await telegram.sendTelegramMessage(
    `${emoji} Reminder (${label})\n\n` +
      `Kamu belum ${verb}.\n` +
      `Jadwal: ${schedule} — sekarang ${nowZoned().toFormat('HH:mm')}.\n` +
      `Jangan lupa ${verb} ya!`,
    account
  );
  accounts.logAction(account, action, 'reminded', `Reminder sent: belum ${verb}`, 'reminder');
  logger.info(`[${label}] ${verb} reminder sent`);
}

module.exports = { clockInForAccount, clockOutForAccount, remindIfMissing };
