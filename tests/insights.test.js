// The numbers behind the Insights screen and the load-ratio charts. Every figure here is
// made up for the test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createDb } from '../src/db.js';
import { addDays } from '../src/metrics.js';
import {
  quantile, weeklyVolume, ratioSeries, efficiency, loadResponse, buildInsights,
  EFFICIENCY_MIN_S, RESPONSE_MIN_MORNINGS,
} from '../src/insights.js';

const TODAY = '2030-06-26';   // a Wednesday

let nextId = 1;
const workout = (day, more = {}) => ({
  label_id: String(nextId++), sport_type: 100, local_date: day, duration_s: 3600, distance_m: 10_000, avg_hr: 150, training_load: 100, ...more,
});

test('quantile gives the middle and the quarters, sharing out between neighbours', () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([7], 0.25), 7);
  assert.equal(quantile([4, 1, 3, 2], 0.5), 2.5);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.25), 2);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.75), 4);
});

test('weekly volume splits each Monday-to-Sunday week by sport and marks the week in progress', () => {
  const weeks = weeklyVolume([
    workout('2030-06-24'),                                       // Monday of this week: running, 60 min
    workout('2030-06-25', { sport_type: 200, duration_s: 5400 }),   // cycling, 90 min
    workout('2030-06-23', { sport_type: 104, duration_s: 7200 }),   // Sunday of last week: hike, 120 min
    workout('2030-06-17', { sport_type: 402, duration_s: 1800 }),   // last week: strength, 30 min
    workout('2030-06-27'),                                       // after today: ignored
  ], { today: TODAY });

  assert.deepEqual(weeks.map(week => week.start), ['2030-06-17', '2030-06-24'], 'starts at the first stored week');
  assert.deepEqual(weeks[0].minutes, { run: 0, trail: 120, bike: 0, climb: 0, other: 30 });
  assert.equal(weeks[0].total, 150);
  assert.equal(weeks[0].sessions, 2);
  assert.equal(weeks[0].inProgress, false);
  assert.deepEqual(weeks[1].minutes, { run: 60, trail: 0, bike: 90, climb: 0, other: 0 });
  assert.equal(weeks[1].inProgress, true);
  assert.deepEqual(weeklyVolume([], { today: TODAY }), []);
});

test('weekly volume fills weeks off with zero and averages four whole weeks', () => {
  const rows = [];
  // Six whole weeks of 1, 2, 3, 0, 5 and 6 hours, then the week in progress.
  [1, 2, 3, 0, 5, 6].forEach((hours, index) => {
    if (hours > 0) rows.push(workout(addDays('2030-05-13', index * 7), { duration_s: hours * 3600 }));
  });
  rows.push(workout('2030-06-24'));
  const weeks = weeklyVolume(rows, { today: TODAY });
  assert.deepEqual(weeks.map(week => week.total), [60, 120, 180, 0, 300, 360, 60]);
  assert.deepEqual(weeks.map(week => week.average), [null, null, null, 90, 150, 210, null],
    'nothing until four weeks are stored, and nothing for the week in progress');
  assert.equal(weeklyVolume(rows, { today: TODAY, weeks: 3 }).length, 3, 'no more weeks than asked for');
});

test('the load ratio series runs day by day to today and leaves gaps as gaps', () => {
  const series = ratioSeries([
    { day: '2030-06-23', load_ratio: 1.234, load_7d: 120, load_6w: 97 },
    { day: '2030-06-25', load_ratio: '1.5', load_7d: 150, load_6w: 100 },
    { day: '2030-06-27', load_ratio: 2 },   // after today
  ], { today: TODAY, days: 30 });
  assert.deepEqual(series.days, ['2030-06-23', '2030-06-24', '2030-06-25', '2030-06-26']);
  assert.deepEqual(series.ratio, [1.23, null, 1.5, null]);
  assert.deepEqual(series.short, [120, null, 150, null]);
  assert.deepEqual(series.long, [97, null, 100, null]);
  assert.equal(ratioSeries([{ day: '2030-01-01', load_ratio: 1 }], { today: TODAY, days: 7 }).days.length, 7, 'no more days than asked for');
  assert.deepEqual(ratioSeries([], { today: TODAY }).days, []);
});

test('efficiency is metres per heartbeat for runs and rides long enough to count', () => {
  const [run, bike] = efficiency([
    workout('2030-06-20', { distance_m: 9000, duration_s: 3000, avg_hr: 150 }),      // 9000 / (150 × 50) = 1.2
    workout('2030-06-21', { duration_s: EFFICIENCY_MIN_S - 1 }),                      // too short
    workout('2030-06-22', { avg_hr: null }),                                          // no heart rate
    workout('2030-06-22', { distance_m: 0 }),                                         // no distance
    workout('2030-06-22', { sport_type: 104 }),                                       // a hike: not charted
    workout('2030-06-23', { sport_type: 200, distance_m: 30_000, duration_s: 3600, avg_hr: 125 }),   // 30000 / (125 × 60) = 4
  ], { today: TODAY });
  assert.equal(run.key, 'run');
  assert.deepEqual(run.points.map(point => [point.day, point.value, point.avgHr]), [['2030-06-20', 1.2, 150]]);
  assert.equal(run.points[0].speedMps, 3);
  assert.deepEqual(run.trend, [null], 'one workout is not a trend');
  assert.equal(run.change, null);
  assert.equal(bike.key, 'bike');
  assert.deepEqual(bike.points.map(point => point.value), [4]);
});

test('the efficiency trend is the middle of six weeks, compared with twelve weeks earlier', () => {
  const rows = [];
  // Twenty weekly runs: the first ten at 1.0 metres per heartbeat, the last ten at 1.2.
  for (let index = 0; index < 20; index += 1) {
    const perBeat = index < 10 ? 1.0 : 1.2;
    rows.push(workout(addDays(TODAY, -7 * (19 - index)), { distance_m: perBeat * 150 * 60, duration_s: 3600, avg_hr: 150 }));
  }
  const [run] = efficiency(rows, { today: TODAY });
  assert.equal(run.points.length, 20);
  assert.deepEqual(run.trend.slice(0, 3), [null, null, 1], 'three workouts are needed');
  assert.equal(run.trend[19], 1.2);
  assert.equal(run.trend[10], 1, 'one new value does not move the middle');
  assert.deepEqual(run.change, { now: 1.2, then: 1, thenDay: addDays(TODAY, -84), pct: 20 });
});

// Sixty days of rest, light, moderate and hard days in turn. HRV the morning after a hard
// day is 20% under the usual 60; the morning after any other day it is 60.
function responseData() {
  const activities = [];
  const daily = [];
  const loads = [null, 50, 100, 200];
  const start = addDays(TODAY, -140);
  for (let offset = 0; offset <= 140; offset += 1) {
    const day = addDays(start, offset);
    const kind = offset % 4;
    if (offset >= 80 && loads[kind] !== null) activities.push(workout(day, { training_load: loads[kind] }));
    const afterHard = offset >= 81 && (offset - 1) % 4 === 3;
    daily.push({ day, hrv_avg: afterHard ? 48 : 60, test_rhr: afterHard ? 55 : 50 });
  }
  return { activities, daily };
}

test('the morning after: days are grouped by load and each group compared with normal', () => {
  const { activities, daily } = responseData();
  const response = loadResponse(activities, daily, { today: TODAY });
  assert.equal(response.ready, true);
  assert.equal(response.from, addDays(TODAY, -59));
  assert.equal(response.unscoredDays, 0);
  assert.ok(response.cuts.light >= 50 && response.cuts.light < 100, 'the light line sits between the light and moderate loads');
  assert.ok(response.cuts.hard >= 100 && response.cuts.hard < 200);

  const hrv = response.signals.find(signal => signal.key === 'hrv');
  assert.deepEqual(hrv.groups.map(group => group.key), ['rest', 'light', 'moderate', 'hard']);
  const [rest, , , hard] = hrv.groups;
  assert.ok(hard.mornings >= 14 && hard.mornings <= 15);
  assert.ok(hard.median < -15 && hard.median > -21, `about 20% under normal, with the dips pulling normal down a little: ${hard.median}`);
  assert.ok(hard.low <= hard.median && hard.median <= hard.high);
  assert.ok(rest.median > 0 && rest.median < 6, 'other mornings sit just above a normal that includes the dips');

  const rhr = response.signals.find(signal => signal.key === 'rhr');
  assert.ok(rhr.groups.find(group => group.key === 'hard').median > 5, 'resting heart rate is up after hard days');
});

test('the morning after leaves out what it cannot judge', () => {
  const { activities, daily } = responseData();

  // Too few scored training days: nothing is claimed.
  const few = loadResponse(activities.slice(0, 10), daily, { today: TODAY });
  assert.equal(few.ready, false);
  assert.equal(few.trainingDays, 10);
  assert.deepEqual(few.signals, []);
  assert.equal(loadResponse([], daily, { today: TODAY }).ready, false);

  // Hard days Coros has not scored yet are left out, and the group is not drawn when too
  // few mornings are left.
  const unscored = activities.map(row => (row.training_load === 200 ? { ...row, training_load: null } : row));
  const partial = loadResponse(unscored, daily, { today: TODAY });
  assert.equal(partial.unscoredDays, 15);
  const hard = partial.signals[0].groups.find(group => group.key === 'hard');
  assert.ok(hard.mornings < RESPONSE_MIN_MORNINGS || hard.median > -10, 'the dips no longer count as hard days');

  // Mornings without a reading are left out, not counted as zero.
  const blind = loadResponse(activities, daily.map(row => ({ ...row, hrv_avg: null })), { today: TODAY });
  assert.ok(blind.signals.find(signal => signal.key === 'hrv').groups.every(group => group.mornings === 0 && group.median === null));
  assert.equal(blind.ready, true, 'resting heart rate still has enough');
});

test('the Insights page holds all three and says when there is nothing', () => {
  const { activities, daily } = responseData();
  const page = buildInsights({ activities, daily, today: TODAY });
  assert.equal(page.hasData, true);
  assert.deepEqual(page.sports.map(sport => sport.key), ['run', 'trail', 'bike', 'climb', 'other']);
  assert.ok(page.volume.length >= 9);
  assert.deepEqual(page.efficiency.map(sport => sport.key), ['run', 'bike']);
  assert.equal(page.response.ready, true);
  assert.equal(buildInsights({ activities: [], daily: [], today: TODAY }).hasData, false);
});

// ── Routes ──────────────────────────────────────────────────────────────────

const ENV = { DASHBOARD_PASSWORD: 'made-up password', SESSION_SECRET: 'made-up secret that is long enough to use' };

async function site(t) {
  const db = createDb({});
  const { activities, daily } = responseData();
  await db.upsertActivities(activities);
  await db.upsertDaily(daily.map((row, index) => ({ ...row, load_ratio: index === daily.length - 1 ? 1.42 : 1, load_7d: 100, load_6w: 100 })));
  const app = createApp({ env: ENV, db, now: () => Date.parse(`${TODAY}T15:00:00Z`) });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ENV.DASHBOARD_PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { get: (path, headers = { cookie }) => fetch(base + path, { headers }) };
}

test('the insights address needs a session and answers from what is stored', async t => {
  const { get } = await site(t);
  assert.equal((await get('/api/insights', {})).status, 401);
  const page = await (await get(`/api/insights?today=${TODAY}`)).json();
  assert.equal(page.ok, true);
  assert.equal(page.today, TODAY);
  assert.equal(page.hasData, true);
  assert.equal(page.volume[page.volume.length - 1].inProgress, true);
  assert.equal(page.response.ready, true);
  assert.equal(JSON.stringify(page).includes('location'), false, 'no places');
});

test('the status answers carry the load ratio to draw, with its yellow and red lines', async t => {
  const { get } = await site(t);
  const status = await (await get(`/api/status?today=${TODAY}`)).json();
  assert.equal(status.ratio.days.length, 56, 'eight weeks behind the Home card');
  assert.equal(status.ratio.days[55], TODAY);
  assert.equal(status.ratio.ratio[55], 1.42);
  assert.deepEqual([status.ratio.yellow, status.ratio.red], [1.3, 1.5]);

  const history = await (await get(`/api/status/history?today=${TODAY}`)).json();
  assert.equal(history.ratio.days.length, 141, 'every stored day, up to a year');
  assert.equal(history.ratio.ratio[140], 1.42);
  assert.deepEqual([history.ratio.yellow, history.ratio.red], [1.3, 1.5]);
});
