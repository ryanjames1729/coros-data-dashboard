// Planned workouts: what a plan may hold, how it compares with what was recorded, and the
// addresses that keep it. Every figure here is made up for the test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createDb } from '../src/db.js';
import { checkPlan, judgeDay, judgePlans, planRules, MAX_PLANS_PER_DAY, PLAN_AHEAD_DAYS } from '../src/plans.js';
import { READ_ONLY_TOOLS } from '../src/coros/client.js';
import { addDays } from '../src/metrics.js';

const TODAY = '2030-06-12';   // a Wednesday
const TOMORROW = addDays(TODAY, 1);
const YESTERDAY = addDays(TODAY, -1);

// ── What a plan may hold ────────────────────────────────────────────────────

test('a plan is a day, a sport, a distance or a time, and a zone or none', () => {
  assert.deepEqual(checkPlan({ day: TOMORROW, sport: 'run', distanceM: 8046.72, zone: 2 }, { today: TODAY }),
    { ok: true, plan: { day: TOMORROW, sport: 'run', distance_m: 8047, duration_s: null, zone: 2 } });
  assert.deepEqual(checkPlan({ day: TODAY, sport: 'bike', durationS: 5400 }, { today: TODAY }).plan,
    { day: TODAY, sport: 'bike', distance_m: null, duration_s: 5400, zone: null });
  assert.deepEqual(checkPlan({ day: TODAY, sport: 'climb', durationS: 3600, zone: null }, { today: TODAY }).plan,
    { day: TODAY, sport: 'climb', distance_m: null, duration_s: 3600, zone: null });
  // Whatever else is sent is dropped.
  assert.deepEqual(Object.keys(checkPlan({ day: TODAY, sport: 'run', distanceM: 5000, id: 9, note: '<b>x</b>' }, { today: TODAY }).plan),
    ['day', 'sport', 'distance_m', 'duration_s', 'zone']);
});

test('every field of a plan is checked, each with its own message', () => {
  const good = { day: TOMORROW, sport: 'run', distanceM: 5000, zone: 2 };
  const refused = (change, pattern) => {
    const result = checkPlan(change === null ? null : { ...good, ...change }, { today: TODAY });
    assert.equal(result.ok, false, JSON.stringify(change));
    assert.match(result.error, pattern);
  };
  refused(null, /needs a day/);
  for (const day of [undefined, 20300613, '2030-6-13', '2030-02-30', '2030-13-01', 'tomorrow', '2030-06-13T00:00']) refused({ day }, /not a date/);
  refused({ day: YESTERDAY }, /has passed/);
  refused({ day: addDays(TODAY, PLAN_AHEAD_DAYS + 1) }, /more than a year ahead/);
  assert.equal(checkPlan({ ...good, day: addDays(TODAY, PLAN_AHEAD_DAYS) }, { today: TODAY }).ok, true);
  for (const sport of [undefined, 'swim', 'Running', 100, '__proto__', 'constructor']) refused({ sport }, /one of the five sports/);

  refused({ durationS: 1800 }, /not both/);
  refused({ distanceM: null }, /not both/);
  for (const distanceM of [99, 500_001, -5, '5000', Number.NaN, Infinity]) refused({ distanceM }, /100 metres to 500 kilometres/);
  for (const durationS of [299, 86_401, 1800.5, '1800']) refused({ distanceM: null, durationS }, /5 minutes to 24 hours/);
  for (const zone of [0, 7, 2.5, '2', true]) refused({ zone }, /from 1 to 6, or none/);

  // Climbing and strength are planned by time and without a zone.
  refused({ sport: 'climb' }, /planned by time/);
  refused({ sport: 'other', distanceM: null, durationS: 1800, zone: 1 }, /without a zone/);
  refused({ sport: 'other', distanceM: null, zone: null }, /Give a time/);
});

test('the form is told the sports, the zones and the limits', () => {
  const rules = planRules();
  assert.deepEqual(rules.sports.map(sport => [sport.key, sport.byDistance]),
    [['run', true], ['trail', true], ['bike', true], ['climb', false], ['other', false]]);
  assert.deepEqual(rules.zones.map(zone => zone.zone), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([rules.maxPerDay, rules.tolerancePct], [MAX_PLANS_PER_DAY, 15]);
});

// ── Done, changed, missed ───────────────────────────────────────────────────

let nextId = 1;
const plan = (more = {}) => ({ id: nextId++, day: YESTERDAY, sport: 'run', distance_m: 8000, duration_s: null, zone: 2, ...more });
const workout = (id, more = {}) => ({
  label_id: id, sport_type: 100, local_date: YESTERDAY, duration_s: 2700, distance_m: 8000, hr_zone_s: [300, 2100, 300, 0, 0, 0], ...more,
});
const judged = (plans, rows, day = YESTERDAY) => {
  const verdicts = judgeDay(plans, rows, { day, today: TODAY });
  return plans.map(entry => verdicts.get(entry.id));
};

test('done: the same sport, within 15% of the planned size, mostly in the planned zone', () => {
  assert.deepEqual(judged([plan()], [workout('a')]), [{ state: 'done', differences: [], activityId: 'a' }]);
  // 15% either way still counts; a metre more does not.
  assert.equal(judged([plan()], [workout('a', { distance_m: 6800 })])[0].state, 'done');
  assert.equal(judged([plan()], [workout('a', { distance_m: 9200 })])[0].state, 'done');
  assert.deepEqual(judged([plan()], [workout('a', { distance_m: 9201 })])[0],
    { state: 'changed', differences: [{ field: 'distance', planned: 8000, actual: 9201 }], activityId: 'a' });
  // A treadmill run (code 101) is still running; a trail run is another sport group.
  assert.equal(judged([plan()], [workout('a', { sport_type: 101 })])[0].state, 'done');
  // Planned by time.
  const timed = plan({ distance_m: null, duration_s: 3600, zone: null });
  assert.equal(judged([timed], [workout('a', { duration_s: 3300, distance_m: 1 })])[0].state, 'done');
  assert.deepEqual(judged([timed], [workout('a', { duration_s: 2700 })])[0].differences, [{ field: 'time', planned: 3600, actual: 2700 }]);
});

test('changed says what differed, with both values', () => {
  const harder = workout('a', { hr_zone_s: [0, 900, 1500, 300, 0, 0] });
  assert.deepEqual(judged([plan()], [harder])[0], { state: 'changed', differences: [{ field: 'zone', planned: 2, actual: 3 }], activityId: 'a' });
  const shortAndHard = workout('a', { distance_m: 5000, hr_zone_s: [0, 0, 0, 1800, 0, 0] });
  assert.deepEqual(judged([plan()], [shortAndHard])[0].differences,
    [{ field: 'distance', planned: 8000, actual: 5000 }, { field: 'zone', planned: 2, actual: 4 }]);
  // Another sport altogether.
  assert.deepEqual(judged([plan()], [workout('a', { sport_type: 200 })])[0],
    { state: 'changed', differences: [{ field: 'sport', planned: 'run', actual: 'bike' }], activityId: 'a' });
  // A workout with no distance recorded cannot match a planned distance.
  assert.deepEqual(judged([plan()], [workout('a', { distance_m: null })])[0].differences, [{ field: 'distance', planned: 8000, actual: null }]);
});

test('a plan with no zone, or a workout whose zones are not worked out, is judged on sport and size only', () => {
  const hard = [0, 0, 0, 2700, 0, 0];
  assert.equal(judged([plan({ zone: null })], [workout('a', { hr_zone_s: hard })])[0].state, 'done');
  assert.equal(judged([plan()], [workout('a', { hr_zone_s: null })])[0].state, 'done');
  assert.equal(judged([plan()], [workout('a', { hr_zone_s: undefined })])[0].state, 'done');
});

test('missed: the day has passed with nothing recorded; today it waits; ahead it is planned', () => {
  assert.deepEqual(judged([plan()], []), [{ state: 'missed', differences: [], activityId: null }]);
  const today = plan({ day: TODAY });
  assert.equal(judged([today], [], TODAY)[0].state, 'waiting');
  // Today a workout of another sport does not answer the plan: the run may still come.
  assert.equal(judged([today], [workout('a', { local_date: TODAY, sport_type: 200 })], TODAY)[0].state, 'waiting');
  assert.equal(judged([today], [workout('a', { local_date: TODAY })], TODAY)[0].state, 'done');
  assert.equal(judged([plan({ day: TOMORROW })], [], TOMORROW)[0].state, 'planned');
});

test('two plans in a day each take their own workout, and one workout answers one plan', () => {
  const run = plan();
  const strength = plan({ sport: 'other', distance_m: null, duration_s: 1800, zone: null });
  const gym = workout('gym', { sport_type: 402, duration_s: 1900, distance_m: null, hr_zone_s: [1900, 0, 0, 0, 0, 0] });
  assert.deepEqual(judged([run, strength], [gym, workout('a')]).map(verdict => [verdict.state, verdict.activityId]),
    [['done', 'a'], ['done', 'gym']]);
  // Only the run happened: the strength plan was missed, not "changed to a run".
  assert.deepEqual(judged([run, strength], [workout('a')]).map(verdict => verdict.state), ['done', 'missed']);
  // Two runs planned, two done: each plan takes the run closest to it.
  const long = plan({ distance_m: 16000 });
  const short = plan({ distance_m: 5000, zone: null });
  assert.deepEqual(judged([long, short], [workout('s', { distance_m: 5100 }), workout('l', { distance_m: 15500 })])
    .map(verdict => [verdict.state, verdict.activityId]), [['done', 'l'], ['done', 's']]);
  // A ride instead of the run, and nothing for strength: the ride answers the first plan only.
  assert.deepEqual(judged([run, strength], [workout('ride', { sport_type: 200 })]).map(verdict => verdict.state), ['changed', 'missed']);
});

test('plans come back in day order with their sport named and their verdict', () => {
  const plans = [plan({ day: TOMORROW, sport: 'trail', zone: 1 }), plan()];
  const list = judgePlans(plans, [workout('a')], { today: TODAY });
  assert.deepEqual(list.map(entry => [entry.day, entry.sportName, entry.state]), [[YESTERDAY, 'Running', 'done'], [TOMORROW, 'Trail & hiking', 'planned']]);
  assert.deepEqual(Object.keys(list[0]), ['id', 'day', 'sport', 'sportName', 'distanceM', 'durationS', 'zone', 'state', 'differences', 'activityId']);
  assert.deepEqual(judgePlans([], [], { today: TODAY }), []);
});

// ── The addresses ───────────────────────────────────────────────────────────

const ENV = { DASHBOARD_PASSWORD: 'a made-up password', SESSION_SECRET: 'a made-up secret', CRON_SECRET: 'a made-up job secret' };

async function site(t) {
  const db = createDb({});
  // Any request the server makes to the outside world is noted here, and refused.
  const outbound = [];
  const fetchFn = async (...args) => { outbound.push(String(args[0])); throw new Error('no network in tests'); };
  const app = createApp({ env: ENV, db, fetchFn, now: () => Date.parse(`${TODAY}T15:00:00Z`) });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ENV.DASHBOARD_PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const call = async (method, path, body, headers = { cookie }) => {
    const response = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}today=${TODAY}`, {
      method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  return { db, call, outbound };
}

test('the plan addresses refuse a visitor with no session, and the hourly job', async t => {
  const { call, db } = await site(t);
  for (const [method, path] of [['GET', '/api/plans'], ['POST', '/api/plans'], ['PUT', '/api/plans/1'], ['DELETE', '/api/plans/1']]) {
    const answer = await call(method, path, method === 'GET' || method === 'DELETE' ? undefined : { day: TOMORROW, sport: 'run', distanceM: 5000 }, {});
    assert.deepEqual([answer.status, answer.body.code], [401, 'signed_out'], `${method} ${path}`);
    assert.equal((await call(method, path, undefined, { 'x-cron-secret': ENV.CRON_SECRET })).status, 401, 'the job\'s secret opens the sync, not the plans');
  }
  assert.deepEqual(await db.listPlans(), []);
});

test('a plan can be added, listed, changed and deleted', async t => {
  const { call } = await site(t);
  const empty = await call('GET', '/api/plans');
  assert.deepEqual([empty.status, empty.body.plans, empty.body.today], [200, [], TODAY]);
  assert.equal(empty.body.rules.maxPerDay, 3);

  const added = await call('POST', '/api/plans', { day: TOMORROW, sport: 'run', distanceM: 8047, zone: 2 });
  assert.equal(added.status, 201);
  assert.deepEqual(added.body.plans, [{
    id: added.body.id, day: TOMORROW, sport: 'run', sportName: 'Running', distanceM: 8047, durationS: null, zone: 2,
    state: 'planned', differences: [], activityId: null,
  }]);

  const changed = await call('PUT', `/api/plans/${added.body.id}`, { day: addDays(TODAY, 3), sport: 'bike', durationS: 5400, zone: null });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.plans.map(plan => [plan.id, plan.day, plan.sport, plan.distanceM, plan.durationS, plan.zone]),
    [[added.body.id, addDays(TODAY, 3), 'bike', null, 5400, null]]);

  const removed = await call('DELETE', `/api/plans/${added.body.id}`);
  assert.deepEqual([removed.status, removed.body.plans], [200, []]);
  assert.deepEqual((await call('DELETE', `/api/plans/${added.body.id}`)).body.code, 'no_plan');
});

test('a bad plan, a full day, a plan that is gone and a past plan are each refused with a reason', async t => {
  const { call, db } = await site(t);
  const bad = await call('POST', '/api/plans', { day: TOMORROW, sport: 'swim', distanceM: 5000 });
  assert.deepEqual([bad.status, bad.body.code, bad.body.error], [400, 'bad_plan', 'Choose one of the five sports.']);
  assert.equal((await call('POST', '/api/plans', undefined)).status, 400);
  assert.equal((await call('POST', '/api/plans', { day: YESTERDAY, sport: 'run', distanceM: 5000 })).body.error, 'That day has passed. A plan is for today or later.');

  const ids = [];
  for (let count = 0; count < MAX_PLANS_PER_DAY; count += 1) ids.push((await call('POST', '/api/plans', { day: TOMORROW, sport: 'run', distanceM: 5000 })).body.id);
  const full = await call('POST', '/api/plans', { day: TOMORROW, sport: 'run', distanceM: 5000 });
  assert.deepEqual([full.status, full.body.code], [409, 'day_full']);
  // Changing one of the three in place is fine; moving a fourth onto the day is not.
  assert.equal((await call('PUT', `/api/plans/${ids[0]}`, { day: TOMORROW, sport: 'trail', durationS: 3600, zone: 1 })).status, 200);
  const other = (await call('POST', '/api/plans', { day: TODAY, sport: 'run', distanceM: 5000 })).body.id;
  assert.equal((await call('PUT', `/api/plans/${other}`, { day: TOMORROW, sport: 'run', distanceM: 5000 })).body.code, 'day_full');
  assert.equal((await call('PUT', `/api/plans/${other}`, { day: TODAY, sport: 'run', distanceM: 0 })).body.code, 'bad_plan');

  for (const id of ['999', '0', 'abc', '1e3', '-1', '1;drop', '99999999999999999999']) {
    assert.deepEqual([(await call('PUT', `/api/plans/${encodeURIComponent(id)}`, { day: TODAY, sport: 'run', distanceM: 5000 })).status,
      (await call('DELETE', `/api/plans/${encodeURIComponent(id)}`)).status], [404, 404], id);
  }

  // A plan whose day has passed can be deleted but not changed.
  const old = await db.addPlan({ day: YESTERDAY, sport: 'run', distance_m: 5000, duration_s: null, zone: null });
  const late = await call('PUT', `/api/plans/${old.id}`, { day: TOMORROW, sport: 'run', distanceM: 5000 });
  assert.deepEqual([late.status, late.body.error], [400, 'That day has passed. A past plan can be deleted, not changed.']);
  assert.equal((await call('DELETE', `/api/plans/${old.id}`)).status, 200);
});

test('once the day has come, each plan is listed with what was recorded against it', async t => {
  const { call, db } = await site(t);
  await db.upsertActivities([
    { label_id: '501', sport_type: 100, sport_name: 'Run', local_date: YESTERDAY, start_ts: 1, duration_s: 2700, distance_m: 8100 },
    { label_id: '502', sport_type: 200, sport_name: 'Ride', local_date: addDays(TODAY, -2), start_ts: 2, duration_s: 3600, distance_m: 30000 },
  ]);
  await db.saveActivityZones('501', [300, 900, 1500, 0, 0, 0]);
  for (const row of [
    { day: YESTERDAY, sport: 'run', distance_m: 8000, zone: 2 },
    { day: addDays(TODAY, -2), sport: 'run', distance_m: 5000, zone: null },
    { day: addDays(TODAY, -3), sport: 'climb', duration_s: 3600 },
    { day: TODAY, sport: 'bike', duration_s: 3600, zone: 2 },
  ]) await db.addPlan(row);
  const { body } = await call('GET', '/api/plans');
  assert.deepEqual(body.plans.map(plan => [plan.day, plan.state, plan.activityId, plan.differences]), [
    [addDays(TODAY, -3), 'missed', null, []],
    [addDays(TODAY, -2), 'changed', '502', [{ field: 'sport', planned: 'run', actual: 'bike' }]],
    [YESTERDAY, 'changed', '501', [{ field: 'zone', planned: 2, actual: 3 }]],
    [TODAY, 'waiting', null, []],
  ]);
});

test('a database without the plans table lists nothing and says how to add it when a plan is saved', async t => {
  const { call, db } = await site(t);
  db.addPlan = async () => { throw Object.assign(new Error('The planned_workouts table is missing.'), { code: 'needs_schema' }); };
  const answer = await call('POST', '/api/plans', { day: TOMORROW, sport: 'run', distanceM: 5000 });
  assert.deepEqual([answer.status, answer.body.code], [503, 'needs_schema']);
  assert.match(answer.body.error, /supabase\/schema\.sql/);
});

test('plans are the dashboard\'s own: adding, changing, listing and deleting one sends nothing anywhere', async t => {
  const { call, outbound } = await site(t);
  const { body } = await call('POST', '/api/plans', { day: TODAY, sport: 'run', distanceM: 5000, zone: 2 });
  await call('GET', '/api/plans');
  await call('PUT', `/api/plans/${body.id}`, { day: TOMORROW, sport: 'bike', durationS: 3600 });
  await call('DELETE', `/api/plans/${body.id}`);
  assert.deepEqual(outbound, [], 'no request left the server');
  // And the only Coros tools the app may call at all are ones that read.
  assert.ok(READ_ONLY_TOOLS.length > 0);
  assert.ok(READ_ONLY_TOOLS.every(name => /^(query|get|list)/i.test(name)), READ_ONLY_TOOLS.join(', '));
});
