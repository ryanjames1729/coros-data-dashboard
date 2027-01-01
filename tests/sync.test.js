import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createMemoryDb, MAX_SUMMARY_TRIES, MAX_DETAIL_TRIES, MAX_LAPS_TRIES } from '../src/db.js';
import { ZONES, hrZoneStarts } from '../src/zones.js';
import { READ_ONLY_TOOLS } from '../src/coros/client.js';
import {
  runSync, loadState, describeState, addDays, daysBetween,
  DEFAULT_BUDGET, HISTORY_DAYS, STATE_SETTING, RECOVERIES_PER_RUN, RECOVERY_DAYS, ZONES_PER_RUN,
} from '../src/sync.js';
import { createFakeAccount, standInClient } from './fixtures/fake-account.js';
import { startFakeCoros } from './helpers/fake-coros.js';

const TODAY = '2030-03-10';
const YEAR_AGO = addDays(TODAY, -HISTORY_DAYS);

function setup(options = {}) {
  const account = createFakeAccount({ today: TODAY, ...options });
  const db = createMemoryDb();
  const client = standInClient(account, db);
  const clock = { now: Date.UTC(2030, 2, 10, 15) };
  const sync = (extra = {}) => runSync({ client, db, now: () => clock.now, ...extra });
  return { account, db, client, clock, sync };
}

// Runs syncs until the year of history and every summary is in. Returns how many it took.
async function untilComplete(context, { maxRuns = 60 } = {}) {
  for (let runs = 1; runs <= maxRuns; runs += 1) {
    const before = context.client.calls.length;
    const state = await context.sync();
    assert.equal(state.lastRun.error, null, `run ${runs} failed: ${state.lastRun.error?.message}`);
    assert.ok(context.client.calls.length - before <= DEFAULT_BUDGET, `run ${runs} went over its call budget`);
    const waiting = await context.db.activitiesNeedingSummary(1);
    if (state.todo.length === 0 && waiting.length === 0) return runs;
  }
  assert.fail(`not complete after ${maxRuns} runs`);
}

// Carries on until every workout's time in zone is worked out too, a few per run.
async function untilSettled(context, { maxRuns = 200 } = {}) {
  await untilComplete(context);
  for (let runs = 1; runs <= maxRuns; runs += 1) {
    if ((await context.db.activitiesNeedingZones(1)).length === 0) return;
    await context.sync();
  }
  assert.fail(`time in zone not finished after ${maxRuns} more runs`);
}

const storedIds = db => [...db.activities.keys()].sort();
const accountIds = (account, start = YEAR_AGO, end = TODAY) =>
  account.activitiesBetween(start, end).map(activity => activity.labelId).sort();

// ── The first run ───────────────────────────────────────────────────────────

test('the first run stores the recent week, queues a year of history and stays inside its budget', async () => {
  const context = setup();
  const state = await context.sync();

  assert.equal(state.lastRun.error, null);
  assert.equal(state.lastRun.calls, context.client.calls.length);
  assert.ok(state.lastRun.calls <= DEFAULT_BUDGET);
  assert.equal(state.lastOkDay, TODAY, 'today comes from Coros, not from the server clock');

  for (const id of accountIds(context.account, addDays(TODAY, -6), TODAY)) {
    assert.ok(context.db.activities.has(id), 'every activity of the last week is stored');
  }
  const today = context.db.daily.get(TODAY);
  assert.equal(today.resting_hr, 52);
  assert.ok(today.steps > 0 && today.load_7d > 0 && today.recovery_pct > 0);

  const described = describeState(state);
  assert.equal(described.history.weeksTotal, 52);
  assert.ok(described.history.weeksDone >= 3 && described.history.weeksDone < 52);
  assert.equal(described.history.done, false);
  assert.equal(described.history.trainingLoadYear, true);
  assert.equal(described.history.recoveryYear, true);
});

test('training load and recovery for the whole year arrive in the first run, in two calls', async () => {
  const context = setup();
  await context.sync();
  const yearly = context.client.calls.filter(call => call.name === 'queryEvoLab');
  assert.deepEqual(yearly.map(call => call.args), [
    { section: 'overview', days: 366 }, { section: 'recovery', days: 366 },
  ]);
  assert.equal(context.db.daily.get(YEAR_AGO).recovery_pct > 0, true);
  assert.equal(context.db.daily.get(YEAR_AGO).load_6w > 0, true);

  await context.sync();
  const later = context.client.calls.filter(call => call.name === 'queryEvoLab').slice(2);
  assert.deepEqual(later.map(call => call.args.days), [3, 3], 'after that, only the recent days are asked for');
});

test('only read-only tools are ever called', async () => {
  const context = setup();
  await untilComplete(context);
  for (const call of context.client.calls) assert.ok(READ_ONLY_TOOLS.includes(call.name), call.name);
});

// ── A year of history ───────────────────────────────────────────────────────

test('repeated runs bring in exactly the last twelve months, with a summary for every activity', async () => {
  const context = setup();
  const runs = await untilComplete(context);
  assert.ok(runs <= 25, `took ${runs} runs`);

  assert.deepEqual(storedIds(context.db), accountIds(context.account));
  assert.ok(context.db.activities.size > 200);
  for (const row of context.db.activities.values()) {
    assert.ok(row.local_date >= YEAR_AGO && row.local_date <= TODAY);
    assert.ok(row.summary_at && row.training_load > 0, `summary missing for ${row.label_id}`);
    assert.equal(row.start_coordinates, undefined);
  }

  // One row for every day of the year, each with health, sleep, HRV, load and recovery.
  assert.equal(context.db.daily.size, HISTORY_DAYS + 1);
  const day = context.db.daily.get(addDays(TODAY, -200));
  for (const column of ['steps', 'sleep_total_min', 'sleep_score', 'hrv_avg', 'load_7d', 'recovery_pct']) {
    assert.ok(day[column] > 0, `${column} missing`);
  }

  const described = describeState(await loadState(context.db));
  assert.deepEqual([described.history.done, described.history.weeksDone], [true, 52]);
  assert.deepEqual(described.problems, []);
});

test('a second sync adds no duplicates and uses only a handful of calls', async () => {
  const context = setup();
  await untilSettled(context);
  const idsBefore = storedIds(context.db);
  const dailyBefore = structuredClone([...context.db.daily]);
  const callsBefore = context.client.calls.length;

  const state = await context.sync();

  assert.equal(state.lastRun.activitiesAdded, 0);
  assert.equal(state.lastRun.activitiesRemoved, 0);
  assert.deepEqual(storedIds(context.db), idsBefore);
  assert.deepEqual([...context.db.daily], dailyBefore);
  assert.ok(context.client.calls.length - callsBefore <= 8, 'an hourly sync is 6 to 8 calls');
});

test('a new activity is picked up by the next sync, with its summary', async () => {
  const context = setup();
  await untilComplete(context);
  context.account.extra[TODAY] = 1;

  const state = await context.sync();

  assert.equal(state.lastRun.activitiesAdded, 1);
  assert.equal(state.lastRun.summaries, 1);
  assert.deepEqual(storedIds(context.db), accountIds(context.account));
});

// ── Interruptions ───────────────────────────────────────────────────────────

test('a run that is cut off part-way keeps its progress, and the next run carries on from there', async () => {
  const context = setup();
  context.client.failOnCall = 28;
  const cut = await context.sync();

  assert.equal(cut.lastRun.error.message, 'fetch failed');
  assert.equal(cut.lastOkAt, null, 'a cut-off run does not count as a good sync');
  const weeksBefore = describeState(cut).history.weeksDone;
  assert.ok(weeksBefore >= 1, 'the weeks finished before the cut are kept');

  context.client.failOnCall = null;
  const resumed = await context.sync();
  assert.equal(resumed.lastRun.error, null);
  assert.ok(describeState(resumed).history.weeksDone > weeksBefore);

  // The week that was cut off is asked for again, not skipped.
  const interruptedWeek = context.client.calls[22].args;
  assert.ok(context.client.calls.slice(23).some(call => call.args.startDate === interruptedWeek.startDate));

  await untilComplete(context);
  assert.deepEqual(storedIds(context.db), accountIds(context.account), 'nothing was lost or doubled');
  assert.equal(context.db.daily.size, HISTORY_DAYS + 1);
});

test('a run cut off at any point still ends with complete data', async () => {
  for (const failOnCall of [1, 2, 4, 7, 9, 14, 31]) {
    const context = setup();
    context.client.failOnCall = failOnCall;
    const cut = await context.sync();
    assert.ok(cut.lastRun.error, `call ${failOnCall}`);
    context.client.failOnCall = null;
    await untilComplete(context);
    assert.deepEqual(storedIds(context.db), accountIds(context.account), `cut at call ${failOnCall}`);
    assert.equal(context.db.daily.size, HISTORY_DAYS + 1, `cut at call ${failOnCall}`);
  }
});

test('when the sync has been off for weeks, the days in between are loaded', async () => {
  const context = setup();
  await untilComplete(context);

  context.account.today = addDays(TODAY, 30);
  context.clock.now += 30 * 86_400_000;
  await untilComplete(context);

  assert.deepEqual(storedIds(context.db), accountIds(context.account, YEAR_AGO, context.account.today));
  for (let day = TODAY; day <= context.account.today; day = addDays(day, 1)) {
    assert.ok(context.db.daily.get(day)?.steps > 0, `health missing for ${day}`);
  }
});

// ── Busy weeks ──────────────────────────────────────────────────────────────

test('a week with more activities than one answer holds is split until every one is in', async () => {
  const context = setup();
  context.account.listCap = 20;                       // Coros gives at most 20 whatever is asked
  const busy = addDays(TODAY, -40);
  context.account.extra = { [busy]: 9, [addDays(busy, 1)]: 9, [addDays(busy, 2)]: 9 };

  await untilComplete(context);

  assert.deepEqual(storedIds(context.db), accountIds(context.account));
  const state = await loadState(context.db);
  assert.deepEqual(state.problems, []);
  const compact = day => day.replace(/-/g, '');
  const narrowed = context.client.calls.filter(call => call.name === 'querySportRecords'
    && call.args.startDate <= compact(busy) && call.args.endDate >= compact(busy));
  assert.ok(narrowed.length >= 2, 'the busy week was asked for again in smaller pieces');
});

test('a busy recent week is split the same way', async () => {
  const context = setup();
  context.account.listCap = 20;
  context.account.extra = { [TODAY]: 12, [addDays(TODAY, -3)]: 12 };
  await context.sync();
  for (const id of accountIds(context.account, addDays(TODAY, -6), TODAY)) assert.ok(context.db.activities.has(id));
});

test('a single day that fills an answer is stored with a warning, and nothing is removed for it', async () => {
  const context = setup();
  context.account.listCap = 20;
  context.account.extra = { [TODAY]: 30 };
  const state = await context.sync();

  assert.equal(state.lastRun.error, null);
  assert.ok(state.lastRun.warnings.some(warning => /some may be missing/.test(warning)));
  assert.equal([...context.db.activities.values()].filter(row => row.local_date === TODAY).length, 20);
  assert.equal(state.lastRun.activitiesRemoved, 0);
});

// ── Deleted activities ──────────────────────────────────────────────────────

test('an activity deleted in Coros disappears here too, and others are left alone', async () => {
  const context = setup();
  await untilComplete(context);
  const [newest] = context.account.activitiesBetween(addDays(TODAY, -6), TODAY);
  const total = context.db.activities.size;
  context.account.removed.add(newest.labelId);

  const state = await context.sync();

  assert.equal(state.lastRun.activitiesRemoved, 1);
  assert.equal(context.db.activities.has(newest.labelId), false);
  assert.equal(context.db.activities.size, total - 1);
});

// ── Responses that cannot be read ───────────────────────────────────────────

test('a history week that cannot be read is recorded, the run carries on, and it is retried later', async () => {
  const context = setup();
  const badWeekEnd = addDays(TODAY, -14).replace(/-/g, '');
  context.account.override = (name, args) =>
    (name === 'querySleepOverview' && args.endDate === badWeekEnd ? 'Something new and unexpected' : undefined);

  const first = await context.sync();
  assert.equal(first.lastRun.error, null);
  assert.equal(first.problems.length, 1);
  assert.equal(first.problems[0].dataset, 'sleep');
  assert.equal(first.problems[0].end, addDays(TODAY, -14));
  assert.ok(describeState(first).history.weeksDone >= 3, 'later weeks were still loaded');
  assert.ok(context.db.daily.get(addDays(TODAY, -14)).steps > 0, 'the rest of that week was stored');
  assert.equal(context.db.daily.get(addDays(TODAY, -14)).sleep_score, undefined);

  context.account.override = null;        // Coros is back to normal (or the parser was fixed)
  const second = await context.sync();
  assert.deepEqual(second.problems, []);
  assert.ok(context.db.daily.get(addDays(TODAY, -14)).sleep_score > 0);
});

test('a week that keeps failing is retried a few times and then left alone, still listed', async () => {
  const context = setup();
  const badWeekEnd = addDays(TODAY, -14).replace(/-/g, '');
  context.account.override = (name, args) =>
    (name === 'querySleepHrv' && args.endDate === badWeekEnd ? 'Something new and unexpected' : undefined);
  await untilComplete(context);
  for (let extra = 0; extra < 6; extra += 1) await context.sync();

  const asked = context.client.calls.filter(call => call.name === 'querySleepHrv' && call.args.endDate === badWeekEnd);
  assert.equal(asked.length, 5);
  assert.equal(describeState(await loadState(context.db)).problems.length, 1);
});

test('one unreadable recent response becomes a warning and everything else is still saved', async () => {
  const context = setup();
  context.account.override = (name, args) => (name === 'querySleepHrv' && args.days ? '<html>Bad gateway</html>' : undefined);
  const state = await context.sync();

  assert.equal(state.lastRun.error, null);
  assert.ok(state.lastRun.warnings.some(warning => /^Overnight HRV: .*expected format/.test(warning)));
  assert.ok(context.db.daily.get(addDays(TODAY, -1)).sleep_score > 0);
  assert.equal(context.db.daily.get(addDays(TODAY, -1)).hrv_avg, undefined);
});

test('if the activity list itself cannot be read, the run stops and nothing is changed', async () => {
  const context = setup();
  context.account.override = name => (name === 'querySportRecords' ? 'Maintenance in progress' : undefined);
  const state = await context.sync();

  assert.equal(state.lastRun.error.code, 'parse_error');
  assert.equal(state.lastRun.calls, 1);
  assert.equal(context.db.activities.size + context.db.daily.size, 0);
  assert.equal(state.lastOkDay, null);
});

test('when Coros says to slow down, the run stops instead of marking weeks as unreadable', async () => {
  const context = setup();
  let calls = 0;
  context.account.answer = (name, args) => {
    calls += 1;
    if (calls > 12) return { isError: true, content: [{ type: 'text', text: 'Rate limit exceeded, try again later' }] };
    return { content: [{ type: 'text', text: JSON.stringify(context.account.text(name, args)) }] };
  };
  const state = await context.sync();
  assert.equal(state.lastRun.error.code, 'coros_tool_error');
  assert.deepEqual(state.problems, []);
});

test('a summary Coros will not give is asked for a few times and then left', async () => {
  const context = setup();
  const [newest] = context.account.activitiesBetween(addDays(TODAY, -6), TODAY);
  const realFind = context.account.find;
  context.account.find = id => (id === newest.labelId ? null : realFind(id));

  for (let run = 0; run < 6; run += 1) await context.sync();

  const asked = context.client.calls.filter(call => call.name === 'queryActivitySummary' && call.args.labelId === newest.labelId);
  assert.equal(asked.length, MAX_SUMMARY_TRIES);
  assert.equal(context.db.activities.get(newest.labelId).summary_at, null);
});

test('a lapsed Coros sign-in is reported as the reason the run failed', async () => {
  const db = createMemoryDb();
  const lapsed = Object.assign(new Error('The Coros sign-in has lapsed. Connect Coros again from Settings.'), { code: 'not_connected' });
  const state = await runSync({ client: { withSession: async () => { throw lapsed; } }, db });
  assert.deepEqual(state.lastRun.error, { code: 'not_connected', message: lapsed.message });
  assert.equal(state.lastRun.calls, 0);
});

// ── Stored responses ────────────────────────────────────────────────────────

test('responses from the history load are kept; routine ones are tidied away after two weeks', async () => {
  const context = setup();
  context.clock.now = Date.now();          // stored responses are stamped with the real time
  await context.sync();
  const kept = context.db.rawResponses.filter(row => row.keep).length;
  const routine = context.db.rawResponses.length - kept;
  assert.ok(kept > 10, 'history responses are marked to keep');
  assert.ok(routine >= 4, 'routine responses are still there straight after the run');
  assert.ok(context.db.rawResponses.filter(row => row.args.startDate).every(row => row.keep));

  context.clock.now += 21 * 86_400_000;    // three weeks on
  context.account.today = addDays(TODAY, 21);
  await context.sync();

  assert.ok(context.db.rawResponses.every(row => row.keep), 'only kept responses are left');
  assert.ok(context.db.rawResponses.length >= kept);
});

test('the dates helpers count calendar days', () => {
  assert.equal(addDays('2030-03-01', -1), '2030-02-28');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(daysBetween('2029-12-25', '2030-01-01'), 7);
});

// ── Through the web app ─────────────────────────────────────────────────────

const PASSWORD = 'correct horse battery staple';
const CRON_SECRET = 'a-long-random-string-for-the-hourly-job';

let coros;
before(async () => { coros = await startFakeCoros(); });
after(() => coros.close());

async function startSite({ env = {}, connect = true } = {}) {
  const account = createFakeAccount({ today: TODAY });
  for (const name of READ_ONLY_TOOLS) coros.state.toolResults[name] = args => account.answer(name, args);
  coros.state.toolCalls = [];

  const db = createMemoryDb();
  const app = createApp({
    env: {
      DASHBOARD_PASSWORD: PASSWORD, SESSION_SECRET: 'test-secret', TOKEN_KEY: 'test-token-key',
      APP_URL: 'https://dashboard.example', COROS_MCP_URL: coros.mcpUrl, CRON_SECRET, ...env,
    },
    db,
    corosOptions: { auth: { trustUrl: () => true }, client: { minGapMs: 0 } },
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, { method = 'GET', cookie, secret } = {}) => fetch(base + path, {
    method,
    redirect: 'manual',
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(secret ? { 'x-cron-secret': secret } : {}) },
  });
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];

  if (connect) {
    const start = await request('/auth/coros/start', { cookie });
    const back = coros.approve(start.headers.get('location'));
    await request(back.pathname + back.search, { cookie });
  }
  return {
    app, db, account, request, cookie,
    idle: () => app.locals.sync.idle(),
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

test('the sync routes refuse a visitor with neither a session nor the right secret', async () => {
  const site = await startSite();
  try {
    for (const [path, method] of [['/api/sync', 'POST'], ['/api/sync-status', 'GET']]) {
      assert.equal((await site.request(path, { method })).status, 401);
      assert.equal((await site.request(path, { method, secret: 'wrong' })).status, 401);
      assert.equal((await site.request(path, { method, secret: '' })).status, 401);
    }
    assert.equal(coros.state.toolCalls.length, 0);
  } finally { await site.close(); }
});

test('with no CRON_SECRET set on the server, no header value opens the sync routes', async () => {
  const site = await startSite({ env: { CRON_SECRET: '' } });
  try {
    for (const secret of ['', 'undefined', CRON_SECRET]) {
      assert.equal((await site.request('/api/sync', { method: 'POST', secret })).status, 401);
    }
  } finally { await site.close(); }
});

test('the hourly job\'s secret opens the two sync routes and nothing else', async () => {
  const site = await startSite();
  try {
    for (const path of ['/api/me', '/api/setup', '/api/coros/check', '/api/coros/sample-pack']) {
      assert.equal((await site.request(path, { secret: CRON_SECRET })).status, 401, path);
    }
    assert.equal((await site.request('/api/coros/disconnect', { method: 'POST', secret: CRON_SECRET })).status, 401);
    assert.equal((await site.request('/auth/coros/start', { secret: CRON_SECRET })).headers.get('location'), '/');
  } finally { await site.close(); }
});

test('the hourly job starts a sync, and is told only whether it worked', async () => {
  const site = await startSite();
  try {
    const started = await site.request('/api/sync', { method: 'POST', secret: CRON_SECRET });
    assert.equal(started.status, 202);
    assert.equal((await site.request('/api/sync', { method: 'POST', secret: CRON_SECRET })).status, 409,
      'a second start while one is running is refused');
    assert.equal((await (await site.request('/api/sync-status', { secret: CRON_SECRET })).json()).syncing, true);

    await site.idle();
    const status = await (await site.request('/api/sync-status', { secret: CRON_SECRET })).json();
    assert.deepEqual(Object.keys(status).sort(), ['lastRun', 'ok', 'syncing']);
    // Nothing that varies with how much was synced: the job's log is public, and a count of
    // requests or a run's length would show when new workouts arrived.
    assert.deepEqual(status, { ok: true, syncing: false, lastRun: { failed: false, errorCode: null } });
    assert.ok(site.db.activities.size > 0);
    assert.equal((await site.db.getSetting(STATE_SETTING)).lastRun.trigger, 'hourly');
  } finally { await site.close(); }
});

test('a scheduled start less than an hour after the last one is skipped; a manual one is not', async () => {
  const site = await startSite();
  try {
    assert.equal((await site.request('/api/sync', { method: 'POST', secret: CRON_SECRET })).status, 202);
    await site.idle();
    const callsAfterFirst = coros.state.toolCalls.length;

    const again = await site.request('/api/sync', { method: 'POST', secret: CRON_SECRET });
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), { ok: true, started: false, code: 'too_soon' });
    await site.idle();
    assert.equal(coros.state.toolCalls.length, callsAfterFirst, 'nothing was asked of Coros');

    assert.equal((await site.request('/api/sync', { method: 'POST', cookie: site.cookie })).status, 202);
    await site.idle();
  } finally { await site.close(); }
});

test('a signed-in browser starts a sync and sees progress and what is stored', async () => {
  const site = await startSite();
  try {
    const empty = await (await site.request('/api/sync-status', { cookie: site.cookie })).json();
    assert.equal(empty.lastRun, null);
    assert.equal(empty.stored.activities.total, 0);
    assert.equal(empty.history.started, false);

    assert.equal((await site.request('/api/sync', { method: 'POST', cookie: site.cookie })).status, 202);
    await site.idle();

    const status = await (await site.request('/api/sync-status', { cookie: site.cookie })).json();
    assert.equal(status.syncing, false);
    assert.equal(status.lastRun.trigger, 'manual');
    assert.equal(status.lastRun.error, null);
    assert.equal(status.history.weeksTotal, 52);
    assert.equal(status.stored.activities.total, site.db.activities.size);
    assert.equal(status.stored.activities.byMonth[0].month, '2030-03');
    assert.equal(status.stored.activities.byMonth.reduce((sum, month) => sum + month.count, 0), site.db.activities.size);
    assert.equal(status.stored.daily.lastDay, TODAY);
    assert.ok(coros.state.toolCalls.every(call => READ_ONLY_TOOLS.includes(call.name)));
  } finally { await site.close(); }
});

test('a sync cannot start before Coros is connected', async () => {
  const site = await startSite({ connect: false });
  try {
    const response = await site.request('/api/sync', { method: 'POST', cookie: site.cookie });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'not_connected');
  } finally { await site.close(); }
});

test('after a sync the over-reaching status is noted, and a worse one leaves an email waiting', async () => {
  const site = await startSite();
  try {
    assert.equal(await site.db.getSetting('status_state'), null);
    assert.equal((await site.request('/api/sync', { method: 'POST', secret: CRON_SECRET })).status, 202);
    await site.idle();

    let noted = await site.db.getSetting('status_state');
    assert.equal(noted.day, TODAY);
    assert.equal(noted.level, 'green');
    const outbox = async () => (await (await site.request('/api/alerts/outbox', { secret: CRON_SECRET })).json()).alerts;
    assert.deepEqual(await outbox(), []);

    // Move on to a day when the stand-in account's load ratio is over the yellow line.
    let later = addDays(TODAY, 1);
    while (Math.round(Date.parse(`${later}T00:00:00Z`) / 86_400_000) % 40 !== 39) later = addDays(later, 1);
    site.account.today = later;
    assert.equal((await site.request('/api/sync', { method: 'POST', cookie: site.cookie })).status, 202);
    await site.idle();

    noted = await site.db.getSetting('status_state');
    assert.equal(noted.day, later);
    assert.notEqual(noted.level, 'green', 'the load ratio alone makes it at least yellow');
    const waiting = await outbox();
    assert.equal(waiting.length, 1);
    assert.match(waiting[0].subject, /^Training status: (Yellow|Red)$/);
    assert.match(waiting[0].text, new RegExp(`from green to ${noted.level}`));
    assert.match(waiting[0].text, /Short-term load is 1\.\d\d times your long-term load, above 1\.3\./);

    // The same status at the next sync is not news.
    assert.equal((await site.request('/api/sync', { method: 'POST', cookie: site.cookie })).status, 202);
    await site.idle();
    assert.equal((await outbox()).length, 1);
  } finally { await site.close(); }
});

test('when the Coros sign-in lapses, Home and Settings ask for a reconnect and stored data stays', async () => {
  const site = await startSite();
  const home = async () => (await (await site.request(`/api/home?today=${TODAY}`, { cookie: site.cookie })).json());
  try {
    assert.equal((await site.request('/api/sync', { method: 'POST', cookie: site.cookie })).status, 202);
    await site.idle();
    const before = await home();
    assert.deepEqual(before.upkeep.coros, { state: 'connected', lapsed: false });
    assert.equal(before.upkeep.sync.failed, false);
    const stored = site.db.activities.size;
    assert.ok(stored > 0);

    // Coros stops accepting both the access token and the refresh token.
    coros.expireAccessTokens();
    coros.state.failRefreshWith = { status: 400, body: { error: 'invalid_grant', error_description: 'expired' } };
    assert.equal((await site.request('/api/sync', { method: 'POST', cookie: site.cookie })).status, 202);
    await site.idle();

    const after = await home();
    assert.deepEqual(after.upkeep.coros, { state: 'disconnected', lapsed: true });
    assert.equal(after.upkeep.sync.failed, true);
    assert.equal(after.upkeep.sync.code, 'not_connected');
    assert.match(after.upkeep.sync.message, /lapsed/);
    assert.equal(after.upkeep.sync.lastOkAt, before.upkeep.sync.lastOkAt, 'the last complete sync is still the earlier one');
    assert.equal(site.db.activities.size, stored, 'nothing stored is lost');

    const setup = await (await site.request('/api/setup', { cookie: site.cookie })).json();
    assert.equal(setup.coros.lapsed, true);
    assert.match(setup.coros.message, /Connect Coros again/);

    // The hourly job is told plainly, and nothing more is asked of Coros.
    const calls = coros.state.toolCalls.length;
    const hourly = await site.request('/api/sync', { method: 'POST', secret: CRON_SECRET });
    assert.equal(hourly.status, 409);
    assert.equal((await hourly.json()).code, 'not_connected');
    assert.equal(coros.state.toolCalls.length, calls);

    // Signing in again clears it.
    coros.state.failRefreshWith = null;
    const start = await site.request('/auth/coros/start', { cookie: site.cookie });
    const back = coros.approve(start.headers.get('location'));
    await site.request(back.pathname + back.search, { cookie: site.cookie });
    assert.deepEqual((await home()).upkeep.coros, { state: 'connected', lapsed: false });
  } finally {
    coros.state.failRefreshWith = null;
    await site.close();
  }
});

test('someone who disconnected on purpose, or never connected, is not told the sign-in lapsed', async () => {
  const site = await startSite({ connect: false });
  try {
    const never = await (await site.request(`/api/home?today=${TODAY}`, { cookie: site.cookie })).json();
    assert.deepEqual(never.upkeep.coros, { state: 'disconnected', lapsed: false });
  } finally { await site.close(); }
});

// ── Recovery readings ───────────────────────────────────────────────────────

test('each run asks for a few recovery readings, newest first, and only for the last three months', async () => {
  const context = setup();
  const state = await context.sync();
  const asked = context.client.calls.filter(call => call.name === 'queryActivityDetail');
  assert.equal(asked.length, RECOVERIES_PER_RUN);
  assert.equal(state.lastRun.recoveries, RECOVERIES_PER_RUN);
  const newest = [...context.db.activities.values()]
    .sort((a, b) => (a.local_date === b.local_date ? b.start_ts - a.start_ts : (a.local_date < b.local_date ? 1 : -1)))
    .slice(0, RECOVERIES_PER_RUN);
  assert.deepEqual(asked.map(call => call.args.labelId), newest.map(row => row.label_id));
  assert.ok(newest.every(row => row.detail_at), 'each is marked as asked, reading or not');
  assert.ok(newest.some(row => row.recovery && row.recovery.startHr > row.recovery.oneMinHr));

  await untilComplete(context);
  for (let turn = 0; turn < 30; turn += 1) await context.sync();
  const cutoff = addDays(TODAY, -RECOVERY_DAYS);
  const rows = [...context.db.activities.values()];
  assert.ok(rows.filter(row => row.local_date >= cutoff).every(row => row.detail_at), 'the last three months are all asked');
  assert.ok(rows.filter(row => row.local_date < cutoff).every(row => !row.detail_at), 'older workouts are left alone');
  const before = context.client.calls.length;
  await context.sync();
  assert.equal(context.client.calls.slice(before).filter(call => call.name === 'queryActivityDetail').length, 0, 'nothing is asked twice');
});

test('a recovery reading Coros cannot give is tried a few times, then left alone, without failing the run', async () => {
  const context = setup();
  context.account.override = name => (name === 'queryActivityDetail' ? 'Something else entirely' : undefined);
  const state = await context.sync();
  assert.equal(state.lastRun.error, null);
  assert.equal(state.lastRun.recoveries, 0);
  const tried = [...context.db.activities.values()].filter(row => row.detail_tries > 0).map(row => row.label_id);
  assert.equal(tried.length, RECOVERIES_PER_RUN);
  for (let turn = 1; turn < MAX_DETAIL_TRIES; turn += 1) await context.sync();
  assert.ok(tried.map(id => context.db.activities.get(id)).every(row => row.detail_tries === MAX_DETAIL_TRIES && !row.detail_at));
  const before = context.client.calls.length;
  await context.sync();
  const again = context.client.calls.slice(before).filter(call => call.name === 'queryActivityDetail').map(call => call.args.labelId);
  assert.equal(again.length, RECOVERIES_PER_RUN);
  assert.ok(again.every(id => !tried.includes(id)), 'the same workouts are not asked a fourth time');
});

// ── Time in heart-rate zone ─────────────────────────────────────────────────

const newestFirst = db => [...db.activities.values()]
  .sort((a, b) => (a.local_date === b.local_date ? b.start_ts - a.start_ts : (a.local_date < b.local_date ? 1 : -1)));
const lapCalls = (context, from = 0) => context.client.calls.slice(from).filter(call => call.name === 'queryActivityLapData');

test('each run works out time in zone for a few workouts, newest first, from their laps', async () => {
  const context = setup();
  const state = await context.sync();
  const newest = newestFirst(context.db).slice(0, ZONES_PER_RUN);
  assert.deepEqual(lapCalls(context).map(call => call.args.labelId), newest.map(row => row.label_id));
  assert.equal(state.lastRun.zones, ZONES_PER_RUN);
  for (const row of newest) {
    assert.ok(row.zones_at, 'marked as worked out');
    assert.equal(row.hr_zone_s.length, ZONES.length);
    const total = row.hr_zone_s.reduce((sum, seconds) => sum + seconds, 0);
    assert.ok(Math.abs(total - row.duration_s) <= ZONES.length, `the zones of ${row.label_id} add up to its length`);
    assert.ok(await context.db.getLaps(row.label_id), 'the laps are kept for the workout page');
  }
});

test('a run\'s time in zone follows its laps, against the threshold heart rate Coros sent', async () => {
  const context = setup();
  await untilSettled(context);
  // A made-up run has a lap per kilometre, each a beat higher than the last, starting six
  // below the run's average. Take one whose laps cross a zone edge (threshold 168).
  const starts = hrZoneStarts(168);
  const run = [...context.db.activities.values()].find(row => row.sport_type === 100 && row.distance_m >= 5000
    && starts.some(edge => edge > row.avg_hr - 6 && edge <= row.avg_hr - 3));
  assert.ok(run, 'the made-up year has such a run');
  const edge = starts.find(start => start > run.avg_hr - 6 && start <= run.avg_hr - 3);
  const below = starts.indexOf(edge);            // index of the zone under the edge
  const lapsBelow = edge - (run.avg_hr - 6);     // laps before the heart rate reaches the edge
  assert.ok(run.hr_zone_s[below] > 0 && run.hr_zone_s[below + 1] > 0, JSON.stringify(run.hr_zone_s));
  // Laps are a kilometre each at a nearly even pace, so the early laps' share of the time is
  // close to their share of the distance.
  const share = run.hr_zone_s[below] / run.duration_s;
  const expected = (lapsBelow * 1000) / run.distance_m;
  assert.ok(Math.abs(share - expected) < 0.05, `${share.toFixed(3)} of the time against ${expected.toFixed(3)} of the distance`);
  assert.ok(Math.abs(run.hr_zone_s.reduce((sum, seconds) => sum + seconds, 0) - run.duration_s) <= ZONES.length);
  assert.equal(run.hr_zone_s.slice(0, below).reduce((sum, seconds) => sum + seconds, 0), 0, 'nothing under the first lap\'s zone');
});

test('a run also gets its lap-by-lap zone reading; other sports do not', async () => {
  const context = setup();
  await untilSettled(context);
  const rows = [...context.db.activities.values()];
  const runs = rows.filter(row => row.sport_type === 100);
  assert.ok(runs.length > 0);
  for (const row of runs) {
    assert.ok(row.zone_read, `run ${row.label_id} has a reading`);
    assert.deepEqual(Object.keys(row.zone_read), ['verdict', 'sameShare', 'paceHigherShare', 'hrHigherShare', 'paceZone', 'hrZone', 'paceAt', 'hrAt']);
    assert.ok(['agree', 'pace_higher', 'hr_higher', 'mixed'].includes(row.zone_read.verdict));
    const shares = row.zone_read.sameShare + row.zone_read.paceHigherShare + row.zone_read.hrHigherShare;
    assert.ok(Math.abs(shares - 1) < 0.01, `the shares of ${row.label_id} add up`);
  }
  const others = rows.filter(row => row.sport_type !== 100);
  assert.ok(others.length > 0 && others.every(row => row.zone_read === null), 'a hike, a ride, a climb or a gym session has none');
});

test('a run worked out before the reading was kept is read again from its stored laps, at no cost', async () => {
  const context = setup();
  await untilSettled(context);
  const run = [...context.db.activities.values()].find(row => row.sport_type === 100 && row.zone_read);
  const kept = { ...run.zone_read };
  // As the schema file leaves such a run: time in zone kept, the reading empty, marked to be worked out.
  Object.assign(run, { zone_read: null, zones_at: null });
  const before = context.client.calls.length;
  const state = await context.sync();
  assert.equal(state.lastRun.zones, 1);
  assert.equal(lapCalls(context, before).length, 0, 'the laps were already stored');
  assert.deepEqual(context.db.activities.get(run.label_id).zone_read, kept);
});

test('time in zone works back through the whole stored year, and nothing is asked twice', async () => {
  const context = setup();
  await untilSettled(context);
  const rows = [...context.db.activities.values()];
  assert.ok(rows.every(row => row.zones_at), 'every stored workout is done');
  assert.ok(rows.some(row => row.local_date < addDays(TODAY, -300) && row.hr_zone_s), 'including the oldest months');
  const asked = lapCalls(context).map(call => call.args.labelId);
  assert.equal(new Set(asked).size, asked.length);
  const before = context.client.calls.length;
  await context.sync();
  assert.equal(lapCalls(context, before).length, 0);
});

test('laps already stored for a workout cost no request', async () => {
  const context = setup();
  await context.sync();
  const done = newestFirst(context.db).slice(0, ZONES_PER_RUN);
  // As if their zones had never been worked out: the laps are still stored.
  for (const row of done) Object.assign(row, { hr_zone_s: null, zones_at: null });
  const before = context.client.calls.length;
  const state = await context.sync();
  assert.equal(state.lastRun.zones, ZONES_PER_RUN);
  assert.equal(lapCalls(context, before).length, 0);
  assert.ok(done.every(row => context.db.activities.get(row.label_id).hr_zone_s));
});

test('laps Coros cannot give are tried three times, then the workout counts whole in the zone of its average', async () => {
  const context = setup();
  context.account.override = name => (name === 'queryActivityLapData' ? 'Something else entirely' : undefined);
  const first = await context.sync();
  assert.equal(first.lastRun.error, null);
  assert.equal(first.lastRun.zones, 0);
  const tried = [...context.db.activities.values()].filter(row => row.laps_tries > 0).map(row => row.label_id);
  assert.equal(tried.length, ZONES_PER_RUN);
  for (let turn = 1; turn < MAX_LAPS_TRIES; turn += 1) await context.sync();
  for (const id of tried) {
    const row = context.db.activities.get(id);
    assert.equal(row.laps_tries, MAX_LAPS_TRIES);
    assert.ok(row.zones_at);
    assert.deepEqual(row.hr_zone_s.filter(seconds => seconds > 0), [row.duration_s], 'one zone holds the whole workout');
  }
  const before = context.client.calls.length;
  await context.sync();
  assert.ok(lapCalls(context, before).every(call => !tried.includes(call.args.labelId)), 'not asked a fourth time');
});

test('without a threshold heart rate from Coros, or the columns to keep them in, no laps are fetched', async () => {
  const noThreshold = setup();
  const upsertDaily = noThreshold.db.upsertDaily.bind(noThreshold.db);
  noThreshold.db.upsertDaily = rows => upsertDaily(rows.map(({ threshold_hr, ...row }) => row));
  const state = await noThreshold.sync();
  assert.equal(state.lastRun.error, null);
  assert.equal(lapCalls(noThreshold).length, 0);
  assert.equal(state.lastRun.zones, 0);
  assert.ok([...noThreshold.db.activities.values()].every(row => !row.zones_at), 'left to be worked out once a threshold arrives');

  // A database that has not had the new columns added answers "nothing to do".
  const noColumns = setup();
  noColumns.db.activitiesNeedingZones = async () => [];
  await noColumns.sync();
  assert.equal(lapCalls(noColumns).length, 0);
});

test('time in zone stays inside the run\'s budget', async () => {
  const context = setup();
  const state = await context.sync({ budget: 14 });
  assert.equal(state.lastRun.error, null);
  assert.ok(context.client.calls.length <= 14);
  assert.ok(state.lastRun.zones <= ZONES_PER_RUN);
  assert.equal(lapCalls(context).length, state.lastRun.zones);
});
