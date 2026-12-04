// Talenta mobile API client.
//
// Endpoints (base api.mekari.com), all authenticated with a Bearer access token:
//   GET  /internal/talenta-mobile/v1/attendance/companies/{company}/attendance_schedules/active
//        -> current shift + today's clock-in/out status
//   POST /internal/talenta-mobile/v3/attendance/organisations/{company}/attendance_clocks
//        -> submit a clock in/out (multipart/form-data, incl. a selfie photo)
//   GET  /internal/talenta-mobile/v2/attendance/companies/{company}/summary_attendance_clocks
//        -> per-day schedule/history for a period (calendar, tomorrow's shift)

const fs = require('fs');
const config = require('../config/config');
const { getLogger } = require('../core/logger');
const time = require('../core/time');
const cloudinaryImage = require('./cloudinary-image');

const logger = getLogger('talenta');

class AuthError extends Error {}

function deviceHeaders(account) {
  const d = config.DEVICE_DEFAULTS;
  return {
    'X-Device-Id': account.device_id || d.device_id,
    'X-App-Version': account.app_version || d.app_version,
    'X-Device-Model': account.device_model || d.device_model,
    'X-Os-Version': account.os_version || d.os_version,
    'X-Portal-Version': '2',
  };
}

async function apiGet(url, token, account, extraHeaders = {}) {
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Accept-Language': 'id-ID',
      'X-Client-Id': 'talenta',
      'User-Agent': 'okhttp/4.12.0',
      ...deviceHeaders(account),
      ...extraHeaders,
    },
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 401) throw new AuthError(`HTTP 401 on ${url}`);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`non-JSON response (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

// Fetch the current shift and today's clock status in one call. Returns a
// normalized object, or null if unavailable.
async function getCurrentShift(account, token) {
  if (!account.company_id) throw new Error(`account '${account.label}' has no company_id set`);
  const base = config.API_BASE_URL;
  const params = new URLSearchParams({
    device_time: time.deviceTimeUtc(),
    latitude: String(account.latitude || ''),
    longitude: String(account.longitude || ''),
    show_multiple: 'true',
  });
  const url = `${base}/internal/talenta-mobile/v1/attendance/companies/${account.company_id}/attendance_schedules/active?${params}`;
  const json = await apiGet(url, token, account, { 'X-Tl-Legacy-Response': 'true' });

  let data = json && json.data;
  if (Array.isArray(data)) data = data[0];
  if (!data) return null;

  const officeHourId =
    data.attendance_office_hour_setting_id || data.current_shift_id || null;
  return {
    shift: data.current_shift_name || null,
    schedule_date: data.current_shift_date || time.todayStr(),
    office_hour_id: officeHourId,
    has_clocked_in: !!data.is_check_in,
    has_clocked_out: !!data.is_check_out,
    clock_in_at: data.actual_check_in || null,
    clock_out_at: data.actual_check_out || null,
    raw: data,
  };
}

// Submit a clock event. eventType is 'clock_in' or 'clock_out'. Needs the shift
// info (office_hour_id, schedule_date) from getCurrentShift. Returns the parsed
// response; throws on non-200.
async function submitAttendance(account, token, eventType, shift) {
  if (!account.company_id) throw new Error(`account '${account.label}' has no company_id set`);
  const officeHourId = shift && shift.office_hour_id;
  if (!officeHourId) throw new Error('could not determine attendance_office_hour_id for the shift');
  const scheduleDate = (shift && shift.schedule_date) || time.todayStr();

  // Selfie: prefer a random Cloudinary image for this account when configured;
  // fall back to the bundled blank photo on any problem (getSelfieBuffer returns
  // null rather than throwing), so a clock never fails over imagery.
  let photoBuf;
  let photoName = 'selfie.jpg';
  let photoType = 'image/jpeg';
  const cloudPhoto = await cloudinaryImage.getSelfieBuffer(account);
  if (cloudPhoto) {
    photoBuf = cloudPhoto.buffer;
    photoName = cloudPhoto.filename || photoName;
    photoType = cloudPhoto.contentType || photoType;
  } else {
    const photoPath = config.SELFIE_PHOTO_PATH;
    if (!fs.existsSync(photoPath)) {
      throw new Error(`selfie photo not found at ${photoPath}`);
    }
    photoBuf = fs.readFileSync(photoPath);
  }

  const form = new FormData();
  form.append('notes', '');
  form.append('latitude', String(account.latitude || ''));
  form.append('longitude', String(account.longitude || ''));
  form.append('source', 'mobileapp');
  form.append('schedule_date', scheduleDate);
  form.append('attendance_clock_type', 'attendance');
  form.append('attendance_office_hour_id', String(officeHourId));
  form.append('on_live_tracking', 'false');
  form.append('event_type', eventType);
  form.append('mixpanel[Entry point]', 'Home');
  form.append('end_live_tracking', 'false');
  form.append('attendance_office_hour_setting_id', String(officeHourId));
  form.append('selfie_photo', new Blob([photoBuf], { type: photoType }), photoName);

  const url = `${config.API_BASE_URL}/internal/talenta-mobile/v3/attendance/organisations/${account.company_id}/attendance_clocks`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Client-Id': 'talenta',
      'User-Agent': 'okhttp/4.12.0',
      V3: 'true',
      ...deviceHeaders(account),
      // Content-Type (multipart boundary) is set automatically by fetch/FormData.
    },
    body: form,
    signal: AbortSignal.timeout(45000),
  });
  if (res.status === 401) throw new AuthError(`HTTP 401 submitting ${eventType}`);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`non-JSON clock response (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok || json.status !== 200) {
    throw new Error(`clock ${eventType} failed (HTTP ${res.status}): ${JSON.stringify(json).slice(0, 300)}`);
  }
  return json;
}

// The v2 summary endpoint returns periods based on the MONTH of start_date, with
// Talenta's cutoff on the 20th. Day >= 21 belongs to the period ending the 20th
// of next month, so anchor start_date in next month; otherwise current month.
function calculateApiStartDate(targetDt) {
  const day = targetDt.day;
  let month = targetDt.month;
  let year = targetDt.year;
  if (day >= 21) {
    if (month === 12) { month = 1; year += 1; } else { month += 1; }
  }
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

// Fetch the raw per-day attendance array for the period containing startDate.
async function getCalendarPeriod(account, token, apiStartDate) {
  if (!account.company_id) throw new Error(`account '${account.label}' has no company_id set`);
  const params = new URLSearchParams({ start_date: apiStartDate, include_on_call_log: 'false' });
  const url = `${config.API_BASE_URL}/internal/talenta-mobile/v2/attendance/companies/${account.company_id}/summary_attendance_clocks?${params}`;
  const json = await apiGet(url, token, account);
  const data = (json && json.data) || {};
  return Array.isArray(data.attendance) ? data.attendance : [];
}

// Shift info for every date in [startDate, endDate] (inclusive). Returns a list
// of { date, shift, is_work_day, holiday }.
async function getShiftsForDateRange(account, token, startDate, endDate) {
  const start = time.DateTime.fromISO(startDate, { zone: time.ZONE });
  const end = time.DateTime.fromISO(endDate, { zone: time.ZONE });
  if (!start.isValid || !end.isValid || start > end) return [];

  const periodCache = new Map();
  const results = [];
  for (let cur = start; cur <= end; cur = cur.plus({ days: 1 })) {
    const dateStr = time.dateStr(cur);
    const apiStart = calculateApiStartDate(cur);
    if (!periodCache.has(apiStart)) {
      try {
        periodCache.set(apiStart, await getCalendarPeriod(account, token, apiStart));
      } catch (error) {
        logger.debug(`calendar period ${apiStart} failed: ${error.message}`);
        periodCache.set(apiStart, []);
      }
    }
    const entry = periodCache.get(apiStart).find((e) => e.date === dateStr);
    if (entry) {
      const shift = entry.shift || null;
      const holiday = !!entry.holiday;
      const isWork = !!shift && ['wfa', 'wfo'].includes(shift.toLowerCase()) && !holiday;
      results.push({ date: dateStr, shift, is_work_day: isWork, holiday });
    } else {
      results.push({ date: dateStr, shift: null, is_work_day: null, holiday: null });
    }
  }
  return results;
}

async function getShiftForDate(account, token, targetDate) {
  const list = await getShiftsForDateRange(account, token, targetDate, targetDate);
  return list[0] || null;
}

module.exports = {
  AuthError,
  getCurrentShift,
  submitAttendance,
  getShiftsForDateRange,
  getShiftForDate,
  calculateApiStartDate,
};
