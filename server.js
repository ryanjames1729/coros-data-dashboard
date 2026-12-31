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
//   GET  /api/status           → today's green / yellow / red status and every check behind it
//   GET  /api/status/history   → the same rules replayed over the stored year, by week
//   GET  /api/status/export    → the numbers behind the status, as a download
//   GET  /api/insights         → weekly time by sport, distance per heartbeat, runs on the zone grid,
//                                recovery after workouts, response to hard days
//   POST /api/alerts/test      → queues a test email for the hourly job to send
//   GET  /api/alerts/outbox    → emails waiting to be sent (hourly job)
//   POST /api/alerts/delivered → the hourly job says which it sent
//   GET  /api/weekly-target    → the weekly target in active days
//   PUT  /api/weekly-target    → changes it (1 to 7)
//   GET  /api/cadence-target   → the cadence target in steps a minute, or none
//   PUT  /api/cadence-target   → changes or clears it
//
//   POST /api/sync          → starts a sync in the background (202), or 409 if one is running
//   GET  /api/sync-status   → whether a sync is running, how the last one went, and counts
//
// Every /api route except login and logout needs a signed session cookie. So do the two
// /auth/coros pages. The two sync routes and the two alert hand-over routes also accept the
// hourly job's x-cron-secret header.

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
import { buildActivity, createActivityReader, pickSimilar, runFigures, SIMILAR_DAYS } from './src/activity.js';
import { thresholdsOn, TRAIL_RUN } from './src/zones.js';
import { statusFor, replay } from './src/status.js';
import { createAlerts } from './src/alerts.js';
import { buildInsights, ratioSeries, zoneWeeks, clampCadence, CADENCE_MIN, CADENCE_MAX } from './src/insights.js';
import { THRESHOLDS } from './config/thresholds.js';
import { sportGroup, SPORT_GROUPS } from './config/sports.js';
import { checkPlan, judgePlans, planRules, MAX_PLANS_PER_DAY } from './src/plans.js';

// The sports a run's effort pace is read for on Insights: road, treadmill and track, and
// trail runs.
const RUN_SPORT_TYPES = [...SPORT_GROUPS.find(group => group.key === 'run').codes, TRAIL_RUN];
const THRESHOLD_LOOKBACK_DAYS = 120;   // how far back a workout page looks for Coros's thresholds
import {
  buildHome, buildCalendar, buildRecovery, resolveToday, clampTarget, addDays, DEFAULT_WEEKLY_TARGET,
  RECOVERY_DAYS, BASELINE_DAYS,
} from './src/metrics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIN_HOURLY_GAP_MS = 60 * 60_000;   // Coros asks for at least an hour between scheduled polls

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
  const alerts = createAlerts({ db, now, appUrl: (env.APP_URL || '').replace(/\/+$/, '') });

  // The over-reaching status for a day, from what is stored. Enough history for the longest
  // look-back: 60 days of normal range plus the 7-day average.
  async function statusOn(day) {
    const [activities, daily] = await Promise.all([
      db.listActivities({ from: addDays(day, -100) }),
      db.listDaily({ from: addDays(day, -100) }),
    ]);
    return statusFor(day, { activities, daily }, { inProgress: true });
  }

  // After each sync: note the status and queue an email if it has got worse.
  const afterSync = async state => {
    if (!state || !state.lastOkDay || (state.lastRun && state.lastRun.error)) return;
    try {
      await alerts.record(await statusOn(state.lastOkDay));
    } catch (err) {
      console.error(`Could not update the status after the sync: ${err.message}`);
    }
  };
  const sync = createSync({ client: coros, db, now, onFinished: afterSync, ...corosOptions.sync });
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
        // only whether the run worked. No times, no request or warning counts: a run makes
        // one more request for each new workout, so a count would show when training happens.
        const last = status.lastRun;
        return res.json({
          ok: true,
          syncing: status.syncing,
          lastRun: last && { failed: Boolean(last.error), errorCode: last.error ? last.error.code : null },
        });
      }
      res.json({ ok: true, ...status, stored: await db.stats() });
    } catch (err) { next(err); }
  });

  // Alert emails are sent by the hourly job, not from here (see src/alerts.js). It collects
  // what is waiting, sends it, and says what it sent.
  app.get('/api/alerts/outbox', auth.requireSessionOrCron, async (req, res, next) => {
    try {
      res.json({ ok: true, alerts: await alerts.pending({ collecting: Boolean(req.viaCron) }) });
    } catch (err) { next(err); }
  });

  app.post('/api/alerts/delivered', auth.requireSessionOrCron, async (req, res, next) => {
    try {
      const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.filter(Number.isInteger).slice(0, 20) : null;
      if (!ids) return res.status(400).json({ ok: false, code: 'bad_request', error: 'Send the ids of the alerts that were delivered.' });
      res.json({ ok: true, ...(await alerts.delivered(ids)) });
    } catch (err) { next(err); }
  });

  app.use('/api', auth.requireSession);

  app.get('/api/me', (req, res) => res.json({ ok: true }));

  app.get('/api/setup', async (req, res) => {
    res.json({
      ok: true,
      database: await db.check(),
      coros: await corosAuth.status(),
      alerts: await alerts.summary(),
      // Which commit is running, where the host says (Render does), to tell whether a deploy
      // has happened.
      version: /^[0-9a-f]{7,40}$/.test(env.RENDER_GIT_COMMIT || '') ? env.RENDER_GIT_COMMIT.slice(0, 7) : null,
    });
  });

  // ── Home and calendar ──────────────────────────────────────────────────────

  const TARGET_SETTING = 'weekly_target';
  const CADENCE_SETTING = 'cadence_target';
  const weeklyTarget = async () => clampTarget(await db.getSetting(TARGET_SETTING)) || DEFAULT_WEEKLY_TARGET;

  // The viewer's device says what day it is for them (?today=YYYY-MM-DD); see resolveToday.
  async function viewContext(req) {
    const state = await loadState(db);
    const today = resolveToday(typeof req.query.today === 'string' ? req.query.today : null, state.lastOkDay, now());
    return { today, target: await weeklyTarget(), lastOkAt: state.lastOkAt, historyLoading: state.todo.length > 0 };
  }

  // What needs the owner's attention before the numbers can be trusted: a Coros sign-in that
  // has lapsed, or a last sync that did not finish.
  async function upkeep() {
    const [coros, state] = await Promise.all([corosAuth.status(), loadState(db)]);
    const failed = state.lastRun && state.lastRun.error;
    return {
      coros: { state: coros.state, lapsed: Boolean(coros.lapsed) },
      sync: {
        lastOkAt: state.lastOkAt,
        failed: Boolean(failed),
        code: failed ? state.lastRun.error.code : null,
        message: failed ? state.lastRun.error.message : null,
      },
    };
  }

  app.get('/api/home', async (req, res, next) => {
    try {
      const { today, target, lastOkAt, historyLoading } = await viewContext(req);
      // Enough history for the longest streak the stored year can hold.
      const rows = await db.listActivities({ from: addDays(today, -400) });
      res.json({ ok: true, ...buildHome(rows, { today, target }), lastOkAt, historyLoading, upkeep: await upkeep() });
    } catch (err) { next(err); }
  });

  app.get('/api/calendar', async (req, res, next) => {
    try {
      const { today, target, lastOkAt, historyLoading } = await viewContext(req);
      const rows = await db.listActivities();
      res.json({ ok: true, ...buildCalendar(rows, { today, target }), lastOkAt, historyLoading });
    } catch (err) { next(err); }
  });

  // The over-reaching status today, with every check behind it and the load ratio of the last
  // eight weeks to draw behind it.
  const RATIO_DAYS_HOME = 56;
  const ratioLines = { yellow: THRESHOLDS.loadRatio.yellow, red: THRESHOLDS.loadRatio.red };
  app.get('/api/status', async (req, res, next) => {
    try {
      const { today } = await viewContext(req);
      const [status, daily] = await Promise.all([statusOn(today), db.listDaily({ from: addDays(today, -RATIO_DAYS_HOME) })]);
      res.json({ ok: true, ...status, ratio: { ...ratioSeries(daily, { today, days: RATIO_DAYS_HOME }), ...ratioLines } });
    } catch (err) { next(err); }
  });

  // The same rules replayed over the stored year, week by week.
  app.get('/api/status/history', async (req, res, next) => {
    try {
      const { today, historyLoading } = await viewContext(req);
      const [activities, daily] = await Promise.all([
        db.listActivities({ from: addDays(today, -470) }),
        db.listDaily({ from: addDays(today, -470) }),
      ]);
      // The hard-zone check as it stands today, so the screen can show the 7-day figure.
      const current = statusFor(today, { activities, daily }, { inProgress: true });
      res.json({
        ok: true, today, ...replay({ activities, daily, today }), rules: THRESHOLDS,
        hardZones: current.checks.find(check => check.key === 'intensity') || null,
        // Each week's share of workout time in the hard zones, by the week's Monday.
        zoneWeeks: Object.fromEntries(zoneWeeks(activities, { today }).weeks.filter(week => week.totalS > 0)
          .map(({ start, totalS, pct, over }) => [start, { totalS, pct, over }])),
        ratio: { ...ratioSeries(daily, { today }), ...ratioLines }, historyLoading,
      });
    } catch (err) { next(err); }
  });

  // Weekly training time by sport, distance per heartbeat, and the morning after hard days.
  app.get('/api/insights', async (req, res, next) => {
    try {
      const { today, lastOkAt, historyLoading } = await viewContext(req);
      const from = addDays(today, -400);
      const [activities, daily, summaries, recoveries] = await Promise.all([
        db.listActivities({ from }),
        db.listDaily({ from: addDays(today, -470) }),
        db.listSummaries({ from, sportTypes: RUN_SPORT_TYPES }),
        db.listRecoveries({ from }),
      ]);
      // Effort pace and cadence come from each run's stored summary, recovery from its activity detail.
      const figures = new Map(summaries.map(entry => [entry.label_id, runFigures(entry.summary)]));
      const recovery = new Map(recoveries.map(entry => [entry.label_id, entry.recovery]));
      const enriched = activities.map(row => ({
        ...row,
        effort_speed_mps: figures.get(row.label_id)?.effortSpeedMps ?? null,
        cadence: figures.get(row.label_id)?.cadence ?? null,
        recovery: recovery.get(row.label_id) ?? null,
      }));
      const page = buildInsights({ activities: enriched, daily, today });
      page.cadence.target = clampCadence(await db.getSetting(CADENCE_SETTING));
      res.json({ ok: true, ...page, lastOkAt, historyLoading });
    } catch (err) { next(err); }
  });

  // The numbers the status is worked out from, as a download, for checking the thresholds
  // against a real year. No names, places, ids or times of day. It holds the owner's data, so
  // it is for sharing by hand, never for the repository.
  app.get('/api/status/export', async (req, res, next) => {
    try {
      const { today } = await viewContext(req);
      const [activities, daily] = await Promise.all([
        db.listActivities({ from: addDays(today, -470) }),
        db.listDaily({ from: addDays(today, -470) }),
      ]);
      const pick = (row, keys) => Object.fromEntries(keys.map(key => [key, row[key] ?? null]));
      const pack = {
        kind: 'status-data', createdAt: new Date(now()).toISOString(), today, rules: THRESHOLDS,
        activities: activities.map(row => ({
          day: row.local_date, group: sportGroup(row.sport_type),
          ...pick(row, ['sport_type', 'sport_name', 'duration_s', 'distance_m', 'avg_hr', 'training_load', 'elev_gain_m', 'hr_zone_s']),
        })),
        daily: daily.map(row => pick(row,
          ['day', 'hrv_avg', 'test_rhr', 'sleep_asleep_min', 'sleep_total_min', 'stress_avg', 'load_7d', 'load_6w', 'load_ratio'])),
        shown: replay({ activities, daily, today }),
      };
      res.set('Content-Disposition', `attachment; filename="coros-status-data-${today}.samplepack.json"`);
      res.type('application/json').send(JSON.stringify(pack));
    } catch (err) { next(err); }
  });

  // Queues a test email; the hourly job sends it on its next run.
  app.post('/api/alerts/test', async (req, res, next) => {
    try {
      res.status(202).json({ ok: true, ...(await alerts.queueTest()), ...(await alerts.summary()) });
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
      // The similar workouts' own summaries, so runs can be compared by effort pace as well.
      const picked = pickSimilar(found.row, rows).map(row => row.label_id);
      const summaries = new Map((picked.length ? await db.getSummaries(picked) : []).map(entry => [entry.label_id, entry.summary]));
      // The thresholds Coros gave around the day of the workout, for its zones.
      const daily = await db.listDaily({ from: addDays(found.row.local_date, -THRESHOLD_LOOKBACK_DAYS) });
      res.json({
        ok: true,
        ...buildActivity(found.row, { lapData: found.lapData, rows, summaries, thresholds: thresholdsOn(daily, found.row.local_date) }),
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

  // The cadence the runner is working towards, in steps a minute, or none.
  app.get('/api/cadence-target', async (req, res, next) => {
    try {
      res.json({ ok: true, spm: clampCadence(await db.getSetting(CADENCE_SETTING)), min: CADENCE_MIN, max: CADENCE_MAX });
    } catch (err) { next(err); }
  });

  app.put('/api/cadence-target', async (req, res, next) => {
    try {
      const asked = req.body ? req.body.spm : undefined;
      const spm = asked === null ? null : clampCadence(asked);
      if (asked !== null && spm === null) {
        return res.status(400).json({
          ok: false, code: 'bad_target', error: `The cadence target is a whole number from ${CADENCE_MIN} to ${CADENCE_MAX} steps a minute, or none.`,
        });
      }
      await db.setSetting(CADENCE_SETTING, spm ?? 0);   // the settings table holds no empty values; 0 reads back as none
      res.json({ ok: true, spm, min: CADENCE_MIN, max: CADENCE_MAX });
    } catch (err) { next(err); }
  });

  // ── Planned workouts ───────────────────────────────────────────────────────
  //
  // Plans are the dashboard's own records. They are kept in its database and never sent to
  // Coros. Every answer is the whole list, each plan set against what was recorded that day,
  // so a screen can redraw from it after a change.

  const PLAN_LOOKBACK_DAYS = 400;
  const planId = text => (/^[1-9]\d{0,14}$/.test(text) ? Number(text) : null);
  const refuse = (res, status, code, error) => res.status(status).json({ ok: false, code, error });
  const noPlan = res => refuse(res, 404, 'no_plan', 'That plan no longer exists.');

  async function plansPage(today) {
    const plans = await db.listPlans({ from: addDays(today, -PLAN_LOOKBACK_DAYS) });
    const due = plans.filter(plan => plan.day <= today);
    const rows = due.length > 0 ? await db.listActivities({ from: due[0].day }) : [];
    return { ok: true, today, plans: judgePlans(plans, rows, { today }), rules: planRules() };
  }
  // A write to a database without the plans table says how to add it.
  const planWrite = work => async (req, res, next) => {
    try {
      await work(req, res);
    } catch (err) {
      if (err.code === 'needs_schema') return refuse(res, 503, 'needs_schema', 'Plans need a new table. Run supabase/schema.sql in the Supabase SQL editor, then try again.');
      next(err);
    }
  };
  const dayIsFull = async (day, exceptId = null) =>
    (await db.listPlans({ from: day, to: day })).filter(plan => plan.id !== exceptId).length >= MAX_PLANS_PER_DAY;
  const fullDay = res => refuse(res, 409, 'day_full', `A day holds up to ${MAX_PLANS_PER_DAY} plans.`);

  app.get('/api/plans', async (req, res, next) => {
    try {
      const { today } = await viewContext(req);
      res.json(await plansPage(today));
    } catch (err) { next(err); }
  });

  app.post('/api/plans', planWrite(async (req, res) => {
    const { today } = await viewContext(req);
    const checked = checkPlan(req.body, { today });
    if (!checked.ok) return refuse(res, 400, 'bad_plan', checked.error);
    if (await dayIsFull(checked.plan.day)) return fullDay(res);
    const added = await db.addPlan(checked.plan);
    res.status(201).json({ ...(await plansPage(today)), id: added.id });
  }));

  app.put('/api/plans/:id', planWrite(async (req, res) => {
    const { today } = await viewContext(req);
    const id = planId(req.params.id);
    const existing = id === null ? null : await db.getPlan(id);
    if (!existing) return noPlan(res);
    if (existing.day < today) return refuse(res, 400, 'bad_plan', 'That day has passed. A past plan can be deleted, not changed.');
    const checked = checkPlan(req.body, { today });
    if (!checked.ok) return refuse(res, 400, 'bad_plan', checked.error);
    if (checked.plan.day !== existing.day && await dayIsFull(checked.plan.day, id)) return fullDay(res);
    if (!(await db.updatePlan(id, checked.plan))) return noPlan(res);
    res.json({ ...(await plansPage(today)), id });
  }));

  app.delete('/api/plans/:id', planWrite(async (req, res) => {
    const { today } = await viewContext(req);
    const id = planId(req.params.id);
    if (id === null || !(await db.deletePlan(id))) return noPlan(res);
    res.json(await plansPage(today));
  }));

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
