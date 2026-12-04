// Optional per-account selfie source: pull a RANDOM image from a single
// Cloudinary folder and return its bytes for upload.
//
// Unlike the reference project (which organised images into per-day folders and
// picked by weekday), this uses one flat folder and a uniform random pick.
//
// Every failure path — missing/partial config, bad credentials, rate limit,
// network error, empty folder, non-image response — resolves to `null` instead
// of throwing, so the caller silently falls back to the default blank photo and
// a clock in/out never fails because of imagery.

const { getLogger } = require('../core/logger');

const logger = getLogger('cloudinary');

const SEARCH_TIMEOUT_MS = 10_000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_RESULTS = 100;

// Cloudinary is "configured" for an account only when all three creds are set.
function isConfigured(account) {
  return !!(
    account &&
    account.cloudinary_cloud_name &&
    account.cloudinary_api_key &&
    account.cloudinary_api_secret
  );
}

// Return { buffer, filename, contentType } for a random image in the account's
// Cloudinary folder, or null to signal "use the default photo".
async function getSelfieBuffer(account) {
  if (!isConfigured(account)) return null;

  const label = (account && (account.label || `#${account.id}`)) || 'account';
  try {
    const cloud = account.cloudinary_cloud_name;
    const auth = Buffer.from(
      `${account.cloudinary_api_key}:${account.cloudinary_api_secret}`
    ).toString('base64');

    // One flat folder; empty means "any image in the account".
    const folder = (account.cloudinary_folder || '').trim();
    const expression = folder
      ? `folder:"${folder}" AND resource_type:image`
      : 'resource_type:image';

    const searchRes = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud)}/resources/search`,
      {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expression, max_results: MAX_RESULTS }),
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      }
    );
    if (!searchRes.ok) {
      logger.warn(`[${label}] Cloudinary search HTTP ${searchRes.status}; using default photo`);
      return null;
    }

    const data = await searchRes.json().catch(() => ({}));
    const resources = Array.isArray(data.resources) ? data.resources : [];
    if (resources.length === 0) {
      logger.warn(`[${label}] Cloudinary folder empty${folder ? ` ('${folder}')` : ''}; using default photo`);
      return null;
    }

    // Uniform random pick from the whole folder.
    const pick = resources[Math.floor(Math.random() * resources.length)];
    const url = pick.secure_url || pick.url;
    if (!url) {
      logger.warn(`[${label}] Cloudinary resource had no URL; using default photo`);
      return null;
    }

    const imgRes = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!imgRes.ok) {
      logger.warn(`[${label}] Cloudinary image fetch HTTP ${imgRes.status}; using default photo`);
      return null;
    }

    const buffer = Buffer.from(await imgRes.arrayBuffer());
    if (!buffer.length) {
      logger.warn(`[${label}] Cloudinary image was empty; using default photo`);
      return null;
    }
    const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
    const base =
      pick.filename || (pick.public_id ? String(pick.public_id).split('/').pop() : 'selfie');
    const filename = pick.format ? `${base}.${pick.format}` : `${base}.jpg`;

    logger.info(`[${label}] using Cloudinary selfie: ${filename}`);
    return { buffer, filename, contentType };
  } catch (error) {
    logger.warn(`[${label}] Cloudinary selfie failed (${error.message}); using default photo`);
    return null;
  }
}

module.exports = { getSelfieBuffer, isConfigured };
