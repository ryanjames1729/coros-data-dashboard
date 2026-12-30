// Training dashboard server.
//
//   GET  /healthz       → liveness check for Render and the sync job; no sign-in needed
//   POST /api/login     → exchanges the dashboard password for a session cookie
//   POST /api/logout    → ends the session
//   GET  /api/me        → 200 when signed in
//   GET  /api/setup     → what is configured so far (database, Coros)
//
//   GET  /auth/coros/start       → sends the browser to Coros to sign in
//   GET  /auth/coros/callback    → Coros sends the browser back here with a sign-in code
//   POST /api/coros/disconnect   → revokes and deletes the stored Coros tokens
//   POST /api/coros/check        → lists Coros's tools and takes one sample from each
//   GET  /api/coros/check        → the last check's summary
//   GET  /api/coros/sample-pack  → the last check's full responses, as a download
//
//   GET  /api/home             → this week, streaks, latest workout, totals by sport
//   GET  /api/calendar         → every stored day's activities, weekly results, streaks
//   GET  /api/recovery         → HRV, resting heart rate, sleep, stress and load, day by day
//   GET  /api/activities/:id   → one workout: figures, laps, heart-rate drift, similar workouts
//   GET  /api/activities/:id/sample → what Coros sends for that workout, as a download
//   GET  /api/weekly-target    → the weekly target in active days
//   PUT  /api/weekly-target    → changes it (1 to 7)
//
//   POST /api/sync          → starts a sync in the background (202), or 409 if one is running
//   GET  /api/sync-status   → whether a sync is running, how the last one went, and counts
//
// Every /api route except login and logout needs a signed session cookie. So do the two
// /auth/coros pages. The two sync routes also accept the hourly job's x-cron-secret header.

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './src/auth.js';
import { createDb } from './src/db.js';
import { createVault } from './src/crypto.js';
import { createCorosAuth, DEFAULT_MCP_URL, CALLBACK_PATH } from './src/coros/oauth.js';
import { createCorosClient } from './src/coros/client.js';
import { runConnectionCheck, summarize, CHECK_SETTING } from './src/coros/check.js';
import { createSync, loadState } from './src/sync.js';
import { buildActivity, createActivityReader, SIMILAR_DAYS } from './src/activity.js';
import {
  buildHome, buildCalendar, buildRecovery, resolveToday, clampTarget, addDays, DEFAULT_WEEKLY_TARGET,
  RECOVERY_DAYS, BASELINE_DAYS,
} from './src/metrics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIN_HOURLY_GAP_MS = 55 * 60_000;

export function createApp({
  env = process.env,
  db = createDb(env),
  now = Date.now,
  fetchFn = fetch,
  corosOptions = {},   // tests point these at a stand-in Coros server
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);   // Render terminates HTTPS in front of the app

  const auth = createAuth({
    password: env.DASHBOARD_PASSWORD,
    sessionSecret: env.SESSION_SECRET,
    cronSecret: env.CRON_SECRET,
    now,
  });

  const corosAuth = createCorosAuth({
    db,
    vault: createVault(env.TOKEN_KEY),
    appUrl: env.APP_URL,
    mcpUrl: env.COROS_MCP_URL || DEFAULT_MCP_URL,
    fetchFn,
    now,
    ...corosOptions.auth,
  });
  const coros = createCorosClient({ auth: corosAuth, db, fetchFn, now, ...corosOptions.client });
  const sync = createSync({ client: coros, db, now, ...corosOptions.sync });
  const activityReader = createActivityReader({ client: coros, db, now, ...corosOptions.reader });

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  app.use('/api', express.json({ limit: '100kb' }), (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.post('/api/login', auth.login);
  app.post('/api/logout', auth.logout);

  // ── Sync: open to a signed-in browser and to the hourly job ────────────────

  app.post('/api/sync', auth.requireSessionOrCron, async (req, res, next) => {
    try {
      if (sync.isRunning()) {
        return res.status(409).json({ ok: false, code: 'busy', error: 'A sync is already running.' });
      }
      const connection = await corosAuth.status();
      if (connection.state !== 'connected') {
        return res.status(409).json({
          ok: false, code: 'not_connected', error: 'Coros is not connected. Connect it from Settings first.',
        });
      }
      // Coros asks for at least an hour between scheduled polls. GitHub's timer can run late
      // and then on time, so a scheduled start too soon after the last one is skipped.
      if (req.viaCron) {
        const last = (await sync.status()).lastRun;
        const sinceLast = last && last.trigger === 'hourly' ? now() - Date.parse(last.startedAt) : Infinity;
        if (sinceLast < MIN_HOURLY_GAP_MS) {
          return res.json({ ok: true, started: false, code: 'too_soon' });
        }
      }
      sync.start(req.viaCron ? 'hourly' : 'manual');
      res.status(202).json({ ok: true, started: true });
    } catch (err) { next(err); }
  });

  app.get('/api/sync-status', auth.requireSessionOrCron, async (req, res, next) => {
    try {
      const status = await sync.status();
      if (req.viaCron) {
        // The hourly job's log is public (it runs in a public repository), so it is told
        // only whether the run worked: no dates, counts or messages.
        const last = status.lastRun;
        return res.json({
          ok: true,
          syncing: status.syncing,
          lastRun: last && {
            startedAt: last.startedAt,
            finishedAt: last.finishedAt,
            calls: last.calls,
            failed: Boolean(last.error),
            errorCode: last.error ? last.error.code : null,
            warnings: last.warnings.length,
          },
        });
      }
      res.json({ ok: true, ...status, stored: await db.stats() });
    } catch (err) { next(err); }
  });

  app.use('/api', auth.requireSession);

  app.get('/api/me', (req, res) => res.json({ ok: true }));

  app.get('/api/setup', async (req, res) => {
    res.json({
      ok: true,
      database: await db.check(),
      coros: await corosAuth.status(),
      // Which commit is running, where the host says (Render does), to tell whether a deploy
      // has happened.
      version: /^[0-9a-f]{7,40}$/.test(env.RENDER_GIT_COMMIT || '') ? env.RENDER_GIT_COMMIT.slice(0, 7) : null,
    });
  });

  // ── Home and calendar ──────────────────────────────────────────────────────

  const TARGET_SETTING = 'weekly_target';
  const weeklyTarget = async () => clampTarget(await db.getSetting(TARGET_SETTING)) || DEFAULT_WEEKLY_TARGET;

  // The viewer's device says what day it is for them (?today=YYYY-MM-DD); see resolveToday.
  async function viewContext(req) {
    const state = await loadState(db);
    const today = resolveToday(typeof req.query.today === 'string' ? req.query.today : null, state.lastOkDay, now());
    return { today, target: await weeklyTarget(), lastOkAt: state.lastOkAt, historyLoading: state.todo.length > 0 };
  }

  app.get('/api/home', async (req, res, next) => {
    try {
      const { today, target, lastOkAt, historyLoading } = await viewContext(req);
      // Enough history for the longest streak the stored year can hold.
      const rows = await db.listActivities({ from: addDays(today, -400) });
      res.json({ ok: true, ...buildHome(rows, { today, target }), lastOkAt, historyLoading });
    } catch (err) { next(err); }
  });

  app.get('/api/calendar', async (req, res, next) => {
    try {
      const { today, target, lastOkAt, historyLoading } = await viewContext(req);
      const rows = await db.listActivities();
      res.json({ ok: true, ...buildCalendar(rows, { today, target }), lastOkAt, historyLoading });
    } catch (err) { next(err); }
  });

  // Recovery signals day by day, each with its 7-day average and normal range.
  app.get('/api/recovery', async (req, res, next) => {
    try {
      const { today, lastOkAt, historyLoading } = await viewContext(req);
      const rows = await db.listDaily({ from: addDays(today, -(RECOVERY_DAYS + BASELINE_DAYS)) });
      res.json({ ok: true, ...buildRecovery(rows, { today }), lastOkAt, historyLoading });
    } catch (err) { next(err); }
  });

  // One workout in depth. Its laps are fetched from Coros the first time it is opened.
  const NOTICES = {
    not_connected: 'Coros is not connected, so this workout\u2019s laps could not be fetched.',
    unavailable: 'Coros did not have every detail for this workout.',
    storage: 'Laps cannot be stored yet. Run supabase/schema.sql in the Supabase SQL editor, then open this workout again.',
    unreachable: 'Coros could not be reached just now. The laps will be fetched next time you open this workout.',
  };

  app.get('/api/activities/:id', async (req, res, next) => {
    try {
      const found = /^\d{1,40}$/.test(req.params.id) ? await activityReader.load(req.params.id) : null;
      if (!found) {
        return res.status(404).json({ ok: false, code: 'not_found', error: 'That workout is not stored here.' });
      }
      const rows = await db.listActivities({ from: addDays(found.row.local_date, -SIMILAR_DAYS) });
      res.json({
        ok: true,
        ...buildActivity(found.row, { lapData: found.lapData, rows }),
        notice: found.notice ? { code: found.notice, message: NOTICES[found.notice] } : null,
      });
    } catch (err) { next(err); }
  });

  // What Coros says about one workout, as a download. It holds the owner's data, so it is for
  // sharing by hand, never for the repository.
  app.get('/api/activities/:id/sample', async (req, res) => {
    try {
      const pack = /^\d{1,40}$/.test(req.params.id) ? await activityReader.sample(req.params.id) : null;
      if (!pack) return res.status(404).json({ ok: false, code: 'not_found', error: 'That workout is not stored here.' });
      res.set('Content-Disposition', `attachment; filename="coros-workout-${pack.createdAt.slice(0, 10)}.samplepack.json"`);
      res.type('application/json').send(JSON.stringify(pack, null, 2));
    } catch (err) {
      const notConnected = err.code === 'not_connected';
      if (!notConnected) console.error(`Workout sample failed: ${err.message}`);
      res.status(notConnected ? 409 : 502).json({
        ok: false, code: notConnected ? 'not_connected' : 'coros_unreachable',
        error: notConnected ? 'Coros is not connected. Connect it from Settings first.' : 'Coros could not be reached just now. Try again in a minute.',
      });
    }
  });

  app.get('/api/weekly-target', async (req, res, next) => {
    try {
      res.json({ ok: true, days: await weeklyTarget() });
    } catch (err) { next(err); }
  });

  app.put('/api/weekly-target', async (req, res, next) => {
    try {
      const days = clampTarget(req.body && req.body.days);
      if (days === null) {
        return res.status(400).json({ ok: false, code: 'bad_target', error: 'The weekly target is a number of days from 1 to 7.' });
      }
      await db.setSetting(TARGET_SETTING, days);
      res.json({ ok: true, days });
    } catch (err) { next(err); }
  });

  // ── Coros ──────────────────────────────────────────────────────────────────

  const settingsPage = '/#/settings';

  app.get('/auth/coros/start', async (req, res) => {
    if (!auth.hasSession(req)) return res.redirect('/');
    try {
      res.redirect(await corosAuth.begin());
    } catch (err) {
      console.error('Coros sign-in could not start:', err.message);
      await db.updateConnection({ last_error: `The Coros sign-in could not start: ${err.message}` }).catch(() => {});
      res.redirect(settingsPage);
    }
  });

  app.get(CALLBACK_PATH, async (req, res) => {
    if (!auth.hasSession(req)) return res.redirect('/');
    const text = value => (typeof value === 'string' ? value : undefined);
    try {
      await corosAuth.finish({
        code: text(req.query.code),
        state: text(req.query.state),
        iss: text(req.query.iss),
        error: text(req.query.error),
        errorDescription: text(req.query.error_description),
      });
    } catch (err) {
      console.error('Coros sign-in did not finish:', err.message);   // the reason is also saved for Settings
    }
    res.redirect(settingsPage);
  });

  app.post('/api/coros/disconnect', async (req, res, next) => {
    try {
      await corosAuth.disconnect();
      res.json({ ok: true, coros: await corosAuth.status() });
    } catch (err) { next(err); }
  });

  let checking = false;

  app.post('/api/coros/check', async (req, res) => {
    if (checking) {
      return res.status(409).json({ ok: false, code: 'busy', error: 'A connection check is already running.' });
    }
    checking = true;
    try {
      const pack = await runConnectionCheck({ client: coros, db, now });
      res.json({ ok: true, check: summarize(pack) });
    } catch (err) {
      const status = err.code === 'not_connected' ? 409 : 502;
      res.status(status).json({ ok: false, code: err.code || 'coros_error', error: err.message });
    } finally {
      checking = false;
    }
  });

  app.get('/api/coros/check', async (req, res, next) => {
    try {
      const pack = await db.getSetting(CHECK_SETTING);
      res.json({ ok: true, check: pack ? summarize(pack) : null });
    } catch (err) { next(err); }
  });

  app.get('/api/coros/sample-pack', async (req, res, next) => {
    try {
      const pack = await db.getSetting(CHECK_SETTING);
      if (!pack) return res.status(404).json({ ok: false, code: 'no_check', error: 'Run the connection check first.' });
      res.set('Content-Disposition', `attachment; filename="coros-sample-pack-${pack.createdAt.slice(0, 10)}.samplepack.json"`);
      res.type('application/json').send(JSON.stringify(pack, null, 2));
    } catch (err) { next(err); }
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, code: 'not_found', error: 'No such address.' });
  });

  // The charting library, served from this app's own copy (no outside addresses).
  app.get('/vendor/chart.js', (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400')
      .sendFile(path.join(__dirname, 'node_modules', 'chart.js', 'dist', 'chart.umd.js'));
  });

  // The page shell holds no training data, so it is served without a session.
  // Everything it shows comes from /api.
  app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders: res => res.set('Cache-Control', 'no-cache'),
  }));

  app.use((req, res) => res.status(404).type('text').send('Not found'));

  app.use((err, req, res, next) => {   // eslint-disable-line no-unused-vars
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    const error = status === 500 ? 'Something went wrong on the server.' : 'That request could not be read.';
    if (req.path.startsWith('/api')) return res.status(status).json({ ok: false, code: 'error', error });
    res.status(status).type('text').send(error);
  });

  app.locals.sync = sync;   // lets tests wait for a background sync to finish
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const db = createDb();
  createApp({ db }).listen(port, () => {
    console.log(`Training dashboard listening on port ${port}`);
    if (!process.env.DASHBOARD_PASSWORD || !process.env.SESSION_SECRET) {
      console.warn('DASHBOARD_PASSWORD and SESSION_SECRET must both be set before anyone can sign in.');
    }
    if (db.kind === 'memory') {
      console.warn('SUPABASE_URL and SUPABASE_SERVICE_KEY are not set. Nothing will be saved.');
    }
  });
}
