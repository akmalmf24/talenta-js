// Chromium (Playwright) login for Mekari's OAuth2 PKCE flow, producing the
// mobile access_token. Ported from experiment/login.js.
//
// account.mekari.com rejects raw HTTP clients and 403s true headless Chromium
// (WAF rule http_bot_simple), so we drive a real, non-headless browser; on a
// displayless VPS run it under Xvfb (scripts/run-headed-vps.sh).

const crypto = require('crypto');
const { chromium } = require('playwright');
const config = require('../config/config');
const { getLogger } = require('../core/logger');

const logger = getLogger('mekari-login');

const NAV_TIMEOUT_MS = 60_000;

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generatePkcePair() {
  const codeVerifier = b64url(crypto.randomBytes(64)); // 86 chars, within spec
  const codeChallenge = b64url(crypto.createHash('sha256').update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

function buildAuthUrl(codeChallenge) {
  // The authorization endpoint is on the account host, separate from the api host.
  const url = new URL('https://account.mekari.com/auth');
  url.searchParams.set('client_id', config.CLIENT_ID);
  url.searchParams.set('scope', config.SCOPE);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', config.REDIRECT_URI);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 's256');
  return url.toString();
}

async function findLoginError(page) {
  const candidates = ['.alert-danger', '.flash', '#error_explanation', '[role="alert"]'];
  for (const sel of candidates) {
    const el = page.locator(sel).first();
    if (await el.count()) {
      const text = (await el.innerText()).trim();
      if (text) return text;
    }
  }
  return null;
}

async function exchangeToken(codeVerifier, authCode) {
  const res = await fetch(`${config.API_BASE_URL}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: config.CLIENT_ID,
      code: authCode,
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`token exchange failed: ${res.status} ${JSON.stringify(body)}`);
  }
  return body;
}

// Perform a full login and return the token response:
//   { access_token, refresh_token, id_token, token_type, expires_in }
async function login(email, password) {
  if (!email || !password) {
    throw new Error('email and password are required for the Chromium login');
  }

  const { codeVerifier, codeChallenge } = generatePkcePair();
  const authUrl = buildAuthUrl(codeChallenge);
  const redirectUri = config.REDIRECT_URI;

  logger.info(`starting Chromium login for ${email} (headed=${config.LOGIN_HEADED})`);
  const browser = await chromium.launch({ headless: !config.LOGIN_HEADED });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
    page.setDefaultTimeout(NAV_TIMEOUT_MS);

    await page.goto(authUrl, { waitUntil: 'domcontentloaded' });

    // A fresh login lands on the sign-in form; an already-authenticated browser
    // profile skips straight to the redirect. Handle both.
    if (!page.url().startsWith(redirectUri)) {
      await page.waitForSelector('input[name="user[email]"]', { timeout: NAV_TIMEOUT_MS });
      await page.fill('input[name="user[email]"]', email);
      await page.fill('input[name="user[password]"]', password);
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }).catch(() => {}),
        page.click('button[type="submit"], input[type="submit"]'),
      ]);
    }

    const deadline = Date.now() + NAV_TIMEOUT_MS;
    while (!page.url().startsWith(redirectUri) && Date.now() < deadline) {
      const loginError = await findLoginError(page);
      if (loginError) throw new Error(`login rejected by account.mekari.com: ${loginError}`);
      await page.waitForTimeout(500);
    }

    if (!page.url().startsWith(redirectUri)) {
      throw new Error(
        `did not reach the redirect in time (current URL: ${page.url()}). ` +
          'An extra verification step (OTP/captcha) may have appeared.'
      );
    }

    const authCode = new URL(page.url()).searchParams.get('code');
    if (!authCode) throw new Error(`reached redirect but found no "code": ${page.url()}`);

    const token = await exchangeToken(codeVerifier, authCode);
    logger.info(`login OK for ${email} (expires_in=${token.expires_in}s)`);
    return token;
  } finally {
    await browser.close();
  }
}

module.exports = { login };
