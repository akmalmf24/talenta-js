// Timezone-aware date helpers, built on luxon so "today" always means today in
// the configured attendance timezone (Asia/Jakarta by default) regardless of
// where the server runs.

const { DateTime } = require('luxon');
const config = require('../config/config');

const ZONE = config.TIMEZONE;

function now() {
  return DateTime.now().setZone(ZONE);
}

function todayStr() {
  return now().toFormat('yyyy-MM-dd');
}

function dateStr(dt) {
  return dt.toFormat('yyyy-MM-dd');
}

// ISO8601 UTC timestamp, e.g. 2026-12-03T19:39:17Z — used for the mobile API's
// device_time query parameter.
function deviceTimeUtc() {
  return DateTime.utc().toFormat("yyyy-MM-dd'T'HH:mm:ss'Z'");
}

// Parse 'HH:MM' (also 'HH.MM' / 'HHMM') into { hour, minute }, or null.
function parseHhmm(value) {
  const raw = String(value || '').trim().replace(/\./g, ':');
  let hh, mm;
  if (raw.includes(':')) {
    [hh, mm] = raw.split(':');
  } else if (/^\d{3,4}$/.test(raw)) {
    hh = raw.slice(0, -2);
    mm = raw.slice(-2);
  } else {
    return null;
  }
  const hour = parseInt(hh, 10);
  const minute = parseInt(mm, 10);
  if (!(hour >= 0 && hour < 24 && minute >= 0 && minute < 60)) return null;
  return { hour, minute };
}

module.exports = { ZONE, DateTime, now, todayStr, dateStr, deviceTimeUtc, parseHhmm };
