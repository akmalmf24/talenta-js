// Express admin panel + JSON control API. Routes mirror the legacy Flask app so
// the existing single-page frontend works unchanged.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');

const config = require('../config/config');
const accounts = require('../core/accounts');
const tokenStore = require('../core/token-store');
const talenta = require('../api/talenta');
const time = require('../core/time');
const { getLogger } = require('../core/logger');

const logger = getLogger('server');
const WEB_DIR = path.join(__dirname, '..', 'web');

function readWeb(name) {
  return fs.readFileSync(path.join(WEB_DIR, name), 'utf8');
}

function renderLogin(error = '') {
  const banner = error ? `<div class="error">${error}</div>` : '';
  return readWeb('login.html').replace('<!--ERROR-->', banner);
}

function createApp() {
  const app = express();
  app.use(express.json());

  app.use(
    session({
      secret: config.SECRET_KEY || crypto.randomBytes(32).toString('hex'),
      resave: false,
      saveUninitialized: false,
      cookie: { maxAge: 7 * 24 * 60 * 60 * 1000, httpOnly: true, sameSite: 'lax' },
    })
  );

  const isAuthed = (req) => req.session && req.session.authed === true;

  const pageAuth = (req, res, next) => (isAuthed(req) ? next() : res.redirect('/login'));
  const apiAuth = (req, res, next) =>
    isAuthed(req) ? next() : res.status(401).json({ success: false, message: 'Authentication required' });

  // --- Auth ---
  app.get('/login', (req, res) => {
    if (isAuthed(req)) return res.redirect('/');
    res.type('html').send(renderLogin());
  });

  app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
    const password = (req.body && req.body.password) || '';
    const expected = config.ADMIN_PASSWORD;
    const a = Buffer.from(String(password));
    const b = Buffer.from(String(expected));
    const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (ok) {
      req.session.authed = true;
      logger.info('admin logged in');
      return res.redirect('/');
    }
    logger.warn('failed login attempt');
    res.status(401).type('html').send(renderLogin('Incorrect password'));
  });

  app.get('/logout', (req, res) => {
    req.session.destroy(() => res.redirect('/login'));
  });

  // --- Pages / static ---
  app.get('/', pageAuth, (req, res) => res.type('html').send(readWeb('admin.html')));
  app.get('/base.css', (req, res) => res.type('css').send(readWeb('base.css')));
  app.get('/health', (req, res) => res.json({ status: 'healthy' }));
  app.get('/favicon.ico', (req, res) => res.status(204).end());

  // --- Account CRUD ---
  app.get('/api/accounts', apiAuth, (req, res) => {
    const data = accounts.listAccounts().map(accounts.publicAccount);
    res.json({ success: true, accounts: data });
  });

  app.post('/api/accounts', apiAuth, (req, res) => {
    try {
      const account = accounts.createAccount(req.body || {});
      res.status(201).json({ success: true, account: accounts.publicAccount(account) });
    } catch (error) {
      const code = error instanceof accounts.ValueError ? 400 : 500;
      if (code === 500) logger.error(`create account failed: ${error.message}`);
      res.status(code).json({ success: false, message: error.message });
    }
  });

  app.get('/api/accounts/:id', apiAuth, (req, res) => {
    const account = accounts.getAccount(Number(req.params.id));
    if (!account) return res.status(404).json({ success: false, message: 'Account not found' });
    res.json({ success: true, account: accounts.publicAccount(account) });
  });

  app.put('/api/accounts/:id', apiAuth, (req, res) => {
    try {
      const account = accounts.updateAccount(Number(req.params.id), req.body || {});
      if (!account) return res.status(404).json({ success: false, message: 'Account not found' });
      res.json({ success: true, account: accounts.publicAccount(account) });
    } catch (error) {
      const code = error instanceof accounts.ValueError ? 400 : 500;
      if (code === 500) logger.error(`update account failed: ${error.message}`);
      res.status(code).json({ success: false, message: error.message });
    }
  });

  app.delete('/api/accounts/:id', apiAuth, (req, res) => {
    if (accounts.deleteAccount(Number(req.params.id))) {
      return res.json({ success: true, message: 'Account deleted' });
    }
    res.status(404).json({ success: false, message: 'Account not found' });
  });

  app.post('/api/accounts/:id/enabled', apiAuth, (req, res) => {
    const enabled = !!(req.body && req.body.enabled);
    const account = accounts.setEnabled(Number(req.params.id), enabled);
    if (!account) return res.status(404).json({ success: false, message: 'Account not found' });
    res.json({ success: true, account: accounts.publicAccount(account) });
  });

  // --- Manual clock ---
  const manualClock = async (req, res, action) => {
    const account = accounts.getAccount(Number(req.params.id));
    if (!account) return res.status(404).json({ success: false, message: 'Account not found' });
    const force = !!(req.body && req.body.force);
    const jobs = require('../core/jobs');
    const runner = action === 'clockout' ? jobs.clockOutForAccount : jobs.clockInForAccount;
    try {
      const result = await runner(account, 'manual', force);
      res.status(result.success ? 200 : 502).json({
        success: result.success,
        message: result.message,
        data: result,
      });
    } catch (error) {
      logger.error(`manual ${action} failed: ${error.message}`);
      res.status(500).json({ success: false, message: error.message });
    }
  };
  app.post('/api/accounts/:id/clockin', apiAuth, (req, res) => manualClock(req, res, 'clockin'));
  app.post('/api/accounts/:id/clockout', apiAuth, (req, res) => manualClock(req, res, 'clockout'));

  // --- Today status (shift + clock in/out) ---
  app.get('/api/accounts/:id/today', apiAuth, async (req, res) => {
    const account = accounts.getAccount(Number(req.params.id));
    if (!account) return res.status(404).json({ success: false, message: 'Account not found' });

    const today = time.todayStr();
    let shift = null, clockedIn = null, clockedOut = null, clockInAt = null, clockOutAt = null;

    try {
      const token = await tokenStore.ensureToken(account);
      const info = await talenta.getCurrentShift(account, token);
      if (info) {
        shift = info.shift;
        clockedIn = info.has_clocked_in;
        clockedOut = info.has_clocked_out;
        clockInAt = info.clock_in_at;
        clockOutAt = info.clock_out_at;
      }
    } catch (error) {
      logger.debug(`today summary failed: ${error.message}`);
    }

    // Merge our own records on top (the API lags for minutes after a clock).
    const state = accounts.getClockState(account.id, today);
    if (state.clock_in_at && !clockInAt) clockInAt = state.clock_in_at;
    if (state.clock_out_at && !clockOutAt) clockOutAt = state.clock_out_at;
    if (state.clock_in_at) clockedIn = true;
    if (state.clock_out_at) clockedOut = true;

    res.json({
      success: true,
      date: today,
      shift,
      clocked_in: clockedIn,
      clocked_out: clockedOut,
      clock_in_at: clockInAt,
      clock_out_at: clockOutAt,
    });
  });

  // --- Schedule (date range) ---
  app.get('/api/accounts/:id/schedule', apiAuth, async (req, res) => {
    const account = accounts.getAccount(Number(req.params.id));
    if (!account) return res.status(404).json({ success: false, message: 'Account not found' });
    const { start_date: startDate, end_date: endDate } = req.query;
    if (!startDate || !endDate) {
      return res.status(400).json({ success: false, message: 'start_date and end_date are required' });
    }
    try {
      const token = await tokenStore.ensureToken(account);
      const shifts = await talenta.getShiftsForDateRange(account, token, startDate, endDate);
      if (!shifts || !shifts.length) {
        return res.status(404).json({ success: false, message: 'No schedule data. Check the company_id for this account.' });
      }
      res.json({ success: true, start_date: startDate, end_date: endDate, schedule: shifts });
    } catch (error) {
      logger.error(`schedule fetch failed: ${error.message}`);
      res.status(500).json({ success: false, message: error.message });
    }
  });

  // --- Activity log ---
  app.get('/api/logs', apiAuth, (req, res) => {
    let limit = parseInt(req.query.limit, 10);
    if (!Number.isFinite(limit)) limit = 50;
    limit = Math.min(limit, 200);
    res.json({ success: true, logs: accounts.recentLogs(limit) });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    logger.error(`error processing request: ${error.message}`);
    res.status(500).json({ success: false, message: error.message });
  });

  return app;
}

module.exports = { createApp };
