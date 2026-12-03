// Headless Chromium automation for Mekari Account's OAuth2 PKCE login.
// Authorized internal testing only - runs the real login page in a real
// browser so its anti-bot fingerprint/CSRF JS executes normally (unlike
// a raw HTTP client, which that page rejects).
//
// Usage: cp .env.example .env, fill MEKARI_EMAIL/MEKARI_PASSWORD, then:
//   npm install && node login.js
//
// Output (stdout, JSON): { code_verifier, code_challenge, auth_code, obtained_at }
// and, if EXCHANGE_TOKEN=true, also access_token/refresh_token/expires_in.

require('dotenv').config();
const crypto = require('crypto');
const { chromium } = require('playwright');

const CLIENT_ID = process.env.CLIENT_ID || 'QOA8dzKDsDAO3a08';
const REDIRECT_URI = process.env.REDIRECT_URI || 'https://api.mekari.com/mobile-platform-oauth2-redirection';
const SCOPE = process.env.SCOPE || 'sso:profile';
const EMAIL = process.env.MEKARI_EMAIL;
const PASSWORD = process.env.MEKARI_PASSWORD;
const EXCHANGE_TOKEN = /^true$/i.test(process.env.EXCHANGE_TOKEN || '');
// account.mekari.com's WAF 403s true headless Chromium outright (rule
// http_bot_simple), so default to a real, non-headless browser. On a VPS
// with no display, use run-headed-vps.sh (Xvfb) instead of setting this false.
const HEADED = !/^false$/i.test(process.env.HEADED || 'true');
const NAV_TIMEOUT_MS = 60_000;

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generatePkcePair() {
  const codeVerifier = b64url(crypto.randomBytes(64)); // 86 chars, within the 43-128 spec range
  const codeChallenge = b64url(crypto.createHash('sha256').update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

function buildAuthUrl(codeChallenge) {
  const url = new URL('https://account.mekari.com/auth');
  url.searchParams.set('client_id', CLIENT_ID);
  url.searchParams.set('scope', SCOPE);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', REDIRECT_URI);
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

async function dumpDebugInfo(page) {
  const dir = __dirname;
  try {
    await page.screenshot({ path: `${dir}/debug-screenshot.png`, fullPage: true });
  } catch (_) {}
  try {
    require('fs').writeFileSync(`${dir}/debug-page.html`, await page.content());
  } catch (_) {}
  console.error(`DEBUG: url=${page.url()} title=${await page.title().catch(() => '?')}`);
  console.error(`DEBUG: saved ${dir}/debug-screenshot.png and ${dir}/debug-page.html`);
}

async function exchangeToken(codeVerifier, authCode) {
  const res = await fetch('https://api.mekari.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: CLIENT_ID,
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

async function main() {
  if (!EMAIL || !PASSWORD) {
    throw new Error('MEKARI_EMAIL / MEKARI_PASSWORD are not set (copy .env.example to .env and fill them in)');
  }

  const { codeVerifier, codeChallenge } = generatePkcePair();
  const authUrl = buildAuthUrl(codeChallenge);

  const browser = await chromium.launch({ headless: !HEADED });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
    page.setDefaultTimeout(NAV_TIMEOUT_MS);

    await page.goto(authUrl, { waitUntil: 'domcontentloaded' });

    // Already-authenticated sessions skip straight to the redirect; a fresh
    // login lands on the sign-in form instead. Handle both.
    if (!page.url().startsWith(REDIRECT_URI)) {
      try {
        await page.waitForSelector('input[name="user[email]"]', { timeout: NAV_TIMEOUT_MS });
      } catch (err) {
        await dumpDebugInfo(page);
        throw err;
      }
      await page.fill('input[name="user[email]"]', EMAIL);
      await page.fill('input[name="user[password]"]', PASSWORD);
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }).catch(() => {}),
        page.click('button[type="submit"], input[type="submit"]'),
      ]);
    }

    // Poll briefly: the sign-in POST itself redirects through sm.mekari.com
    // and back before finally landing on REDIRECT_URI.
    const deadline = Date.now() + NAV_TIMEOUT_MS;
    while (!page.url().startsWith(REDIRECT_URI) && Date.now() < deadline) {
      const loginError = await findLoginError(page);
      if (loginError) {
        throw new Error(`login rejected by account.mekari.com: ${loginError}`);
      }
      await page.waitForTimeout(500);
    }

    if (!page.url().startsWith(REDIRECT_URI)) {
      throw new Error(
        `did not reach ${REDIRECT_URI} in time. Current URL: ${page.url()} ` +
          '(this can mean an extra verification step - e.g. OTP/captcha - appeared; ' +
          'this script does not attempt to solve those. Re-run with HEADED=true locally to see the page.)'
      );
    }

    const finalUrl = new URL(page.url());
    const authCode = finalUrl.searchParams.get('code');
    if (!authCode) {
      throw new Error(`reached redirect URI but found no "code" param: ${page.url()}`);
    }

    const result = {
      code_verifier: codeVerifier,
      code_challenge: codeChallenge,
      auth_code: authCode,
      obtained_at: new Date().toISOString(),
    };

    if (EXCHANGE_TOKEN) {
      Object.assign(result, await exchangeToken(codeVerifier, authCode));
    }

    console.log(JSON.stringify(result, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('ERROR:', err.message);
  process.exit(1);
});
