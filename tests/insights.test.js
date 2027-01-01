// The numbers behind the Insights screen and the load-ratio charts. Every figure here is
// made up for the test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createDb } from '../src/db.js';
import { addDays } from '../src/metrics.js';
import {
  quantile, weeklyVolume, ratioSeries, efficiency, recoveryTrend, cadenceTrend, clampCadence, loadResponse, buildInsights, zoneWeeks,
  EFFICIENCY_MIN_S, RESPONSE_MIN_MORNINGS,
} from '../src/insights.js';
import { runSync } from '../src/sync.js';
import { createMemoryDb } from '../src/db.js';
import { createFakeAccount, standInClient } from './fixtures/fake-account.js';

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

test('running efficiency uses effort pace where Coros sent one, which lets trail runs join', () => {
  const [run] = efficiency([
    // 3 m/s on the watch, but worth 3.3 m/s with the hills taken out: 3.3 × 60 / 150 = 1.32
    workout('2030-06-18', { distance_m: 9000, duration_s: 3000, avg_hr: 150, effort_speed_mps: 3.3 }),
    workout('2030-06-19', { distance_m: 9000, duration_s: 3000, avg_hr: 150 }),                                  // no effort pace: real pace, 1.2
    workout('2030-06-20', { sport_type: 102, distance_m: 8000, duration_s: 4000, avg_hr: 160, effort_speed_mps: 2.8 }),   // 2.8 × 60 / 160 = 1.05
    workout('2030-06-21', { sport_type: 102, distance_m: 8000, duration_s: 4000, avg_hr: 160 }),                 // a trail run without one: left out
    workout('2030-06-22', { sport_type: 104, effort_speed_mps: 2 }),                                             // a hike stays out
    workout('2030-06-23', { sport_type: 200, distance_m: 30_000, duration_s: 3600, avg_hr: 125, effort_speed_mps: 9 }),   // rides ignore it
  ], { today: TODAY });
  assert.deepEqual(run.points.map(point => [point.day, point.value, point.speedMps, point.effort, point.trail]), [
    ['2030-06-18', 1.32, 3.3, true, false],
    ['2030-06-19', 1.2, 3, false, false],
    ['2030-06-20', 1.05, 2.8, true, true],
  ]);
  const [, bike] = efficiency([workout('2030-06-23', { sport_type: 200, distance_m: 30_000, duration_s: 3600, avg_hr: 125, effort_speed_mps: 9 })], { today: TODAY });
  assert.deepEqual([bike.points[0].value, bike.points[0].effort], [4, false]);
});

test('recovery is the fall in the first minute after each run and ride, with the same six-week middle', () => {
  const reading = (startHr, oneMinHr, twoMinHr = null) => ({ startHr, oneMinHr, twoMinHr, samples: [] });
  const [run, bike] = recoveryTrend([
    workout('2030-06-01', { recovery: reading(160, 135, 120) }),
    workout('2030-06-08', { recovery: reading(150, 120) }),
    workout('2030-06-15', { sport_type: 102, recovery: reading(170, 148, 139) }),
    workout('2030-06-16', { recovery: null }),                              // Coros had no reading
    workout('2030-06-17', {}),                                              // not asked yet
    workout('2030-06-18', { sport_type: 104, recovery: reading(120, 100) }),   // a hike: not charted
    workout('2030-06-20', { sport_type: 200, recovery: reading(140, 110, 100) }),
  ], { today: TODAY });
  assert.deepEqual(run.points.map(point => [point.day, point.value, point.startHr, point.twoMin, point.trail]), [
    ['2030-06-01', 25, 160, 40, false],
    ['2030-06-08', 30, 150, null, false],
    ['2030-06-15', 22, 170, 31, true],
  ]);
  assert.deepEqual(run.trend, [null, null, 25], 'the middle of 25, 30 and 22');
  assert.equal(run.change, null);
  assert.deepEqual(bike.points.map(point => point.value), [30]);
});

test('cadence is steps a minute run by run, with the trend drawn from road runs only', () => {
  const cadence = cadenceTrend([
    workout('2030-06-01', { cadence: 168, effort_speed_mps: 3.1 }),
    workout('2030-06-05', { cadence: 170.4 }),                                   // no effort pace: real pace, 10000 / 3600
    workout('2030-06-08', { sport_type: 102, cadence: 160, effort_speed_mps: 2.6 }),   // a trail run: shown, not in the line
    workout('2030-06-10', { cadence: 173 }),
    workout('2030-06-11', { cadence: null }),                                    // no cadence sent
    workout('2030-06-12', { cadence: 176, duration_s: EFFICIENCY_MIN_S - 1 }),   // too short
    workout('2030-06-13', { sport_type: 104, cadence: 120 }),                    // a hike
    workout('2030-06-14', { sport_type: 200, cadence: 85 }),                     // a ride's pedal turns
  ], { today: TODAY });
  assert.deepEqual(cadence.points.map(point => [point.day, point.value, point.trail, point.effort]), [
    ['2030-06-01', 168, false, true],
    ['2030-06-05', 170, false, false],
    ['2030-06-08', 160, true, true],
    ['2030-06-10', 173, false, false],
  ]);
  assert.equal(cadence.points[0].speedMps, 3.1);
  assert.equal(cadence.points[1].speedMps, 2.778);
  assert.deepEqual(cadence.trend, [null, null, null, 170], 'the middle of 168, 170 and 173; the trail run is left out');
  assert.equal(cadence.change, null);

  // Twelve weeks on, the road trend has moved from 166 to 172.
  const early = ['2030-03-01', '2030-03-05', '2030-03-10', '2030-03-15'].map(day => workout(day, { cadence: 166 }));
  const late = ['2030-06-01', '2030-06-05', '2030-06-07'].map(day => workout(day, { cadence: 172 }));
  const moved = cadenceTrend([...early, ...late], { today: TODAY });
  assert.deepEqual([moved.change.now, moved.change.then], [172, 166]);
  assert.deepEqual(cadenceTrend([], { today: TODAY }), { points: [], trend: [], change: null });
});

test('a cadence target is a whole number of steps a minute in a sensible range, or none', () => {
  assert.deepEqual([140, 175, 220, '180'].map(clampCadence), [140, 175, 220, 180]);
  assert.deepEqual([139, 221, 0, 172.5, null, undefined, '', 'fast', true, {}].map(clampCadence), Array(10).fill(null));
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

test('time in zone adds up by week, with the hard share judged only on enough time', () => {
  // 2030-03-10 is a Sunday; its week starts on Monday the 4th.
  const row = (id, day, zones, avgHr = 150) => ({ label_id: id, sport_type: 100, local_date: day, duration_s: 3600, avg_hr: avgHr, hr_zone_s: zones });
  const rows = [
    row('a', '2030-02-18', [0, 3000, 600, 0, 0, 0]),
    row('b', '2030-02-20', [600, 1200, 1200, 600, 0, 0]),
    row('c', '2030-02-27', [0, 0, 1800, 1800, 0, 0]),          // an hour only: too little to judge
    row('d', '2030-03-05', [0, 1799, 1200, 601, 0, 0]),
    row('e', '2030-03-06', [0, 1799, 1200, 601, 0, 0]),
    row('f', '2030-03-07', null),                              // not worked out yet
    row('g', '2030-03-08', null, null),                        // no heart rate: nothing to wait for
    row('h', '2030-03-09', undefined),                         // a database without the column
  ];
  const result = zoneWeeks(rows, { today: '2030-03-10' });
  assert.deepEqual(result.weeks.map(week => week.start), ['2030-02-18', '2030-02-25', '2030-03-04']);
  assert.deepEqual(result.weeks[0], {
    start: '2030-02-18', inProgress: false, seconds: [600, 4200, 1800, 600, 0, 0], totalS: 7200, hardS: 2400, pct: 33, over: false,
  });
  assert.deepEqual([result.weeks[1].totalS, result.weeks[1].pct, result.weeks[1].over], [3600, null, false]);
  assert.deepEqual([result.weeks[2].inProgress, result.weeks[2].pct, result.weeks[2].over], [true, 51, true], 'just over half never reads as 50%');
  assert.equal(result.waiting, 2);
  assert.equal(result.needsSchema, false);
  assert.equal(result.recent, null, 'needs four whole weeks');
  assert.deepEqual([result.limitPct, result.minMinutes, result.hardZone, result.hasData], [50, 90, 3, true]);
  assert.deepEqual(result.zones.map(entry => entry.zone), [1, 2, 3, 4, 5, 6]);

  const longer = zoneWeeks([row('z', '2030-01-28', [0, 3000, 600, 0, 0, 0]), row('y', '2030-02-05', [0, 3600, 0, 0, 0, 0]), ...rows], { today: '2030-03-10' });
  // The last four whole weeks: 4 Feb, 11 Feb (off), 18 Feb and 25 Feb.
  assert.deepEqual(longer.recent, { totalS: 14400, hardS: 6000, pct: 41, over: false });

  assert.deepEqual(zoneWeeks([], { today: '2030-03-10' }).weeks, []);
  assert.equal(zoneWeeks([row('n', '2030-03-05', null)], { today: '2030-03-10' }).hasData, false);
  // A database without the column: nothing is waiting, because nothing can be worked out yet.
  const before = zoneWeeks([row('p', '2030-03-05', undefined), row('q', '2030-03-06', undefined)], { today: '2030-03-10' });
  assert.deepEqual([before.needsSchema, before.waiting, before.hasData], [true, 0, false]);
});

test('the Insights page holds all three and says when there is nothing', () => {
  const { activities, daily } = responseData();
  const page = buildInsights({ activities, daily, today: TODAY });
  assert.equal(page.hasData, true);
  assert.deepEqual(page.sports.map(sport => sport.key), ['run', 'trail', 'bike', 'climb', 'other']);
  assert.ok(page.volume.length >= 9);
  assert.deepEqual(page.efficiency.map(sport => sport.key), ['run', 'bike']);
  assert.equal(page.response.ready, true);
  assert.deepEqual(page.zoneFit.points, [], 'no effort paces in this data, so nothing on the zone grid');
  assert.deepEqual(page.zoneFit.recent, { road: null, trail: null });
  assert.deepEqual(page.recovery.map(sport => [sport.key, sport.points.length]), [['run', 0], ['bike', 0]]);
  assert.deepEqual(page.cadence, { points: [], trend: [], change: null }, 'no cadences in this data');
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

test('the insights address adds effort pace, zones and recovery from what the sync stored', async t => {
  const today = '2030-03-10';
  const db = createMemoryDb();
  const client = standInClient(createFakeAccount({ today }), db);
  for (let turn = 0; turn < 30; turn += 1) await runSync({ client, db, now: () => Date.parse(`${today}T12:00:00Z`) });
  // Carry on until the sync has read every workout's zones, a few per run.
  for (let turn = 0; turn < 200 && (await db.activitiesNeedingZones(1)).length > 0; turn += 1) {
    await runSync({ client, db, now: () => Date.parse(`${today}T12:00:00Z`) });
  }
  const app = createApp({ env: ENV, db, now: () => Date.parse(`${today}T15:00:00Z`) });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ENV.DASHBOARD_PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const page = await (await fetch(`${base}/api/insights?today=${today}`, { headers: { cookie } })).json();

  const run = page.efficiency.find(sport => sport.key === 'run');
  assert.ok(run.points.length > 0 && run.points.every(point => point.effort), 'every made-up run has an effort pace');
  assert.ok(page.zoneFit.points.length > 0);
  assert.ok(page.zoneFit.points.every(point => point.kind === 'road' && point.paceZone >= 1 && point.hrZone >= 1));
  // Every run has been read lap by lap, and says what its own workout page says.
  assert.ok(page.zoneFit.points.every(point => point.byLaps === true), 'no run is left on whole-run averages');
  for (const point of page.zoneFit.points) {
    const workout = await (await fetch(`${base}/api/activities/${point.id}`, { headers: { cookie } })).json();
    const { zones } = workout.analysis;
    assert.ok(zones, `the workout page of ${point.id} reads its zones`);
    for (const key of ['verdict', 'sameShare', 'paceHigherShare', 'hrHigherShare', 'paceZone', 'hrZone', 'paceAt', 'hrAt']) {
      assert.equal(point[key], zones[key], `${key} of ${point.id} is the same on Insights and on its workout page`);
    }
  }
  const tallied = page.zoneFit.recent.road;
  assert.equal(tallied.same + tallied.paceHigher + tallied.hrHigher + tallied.mixed, tallied.count);
  assert.equal(page.zoneFit.recent.road.count, Math.min(10, page.zoneFit.points.length));
  const recovered = page.recovery.find(sport => sport.key === 'run');
  assert.ok(recovered.points.length > 0, 'the sync fetched recovery readings without a workout being opened');
  assert.ok(recovered.points.every(point => point.value > 0 && point.startHr > 0));
  assert.ok(page.zoneFit.points.every(point => point.paceAt >= 1 && point.paceAt < 7 && point.hrAt >= 1 && point.hrAt < 7));
  assert.ok(page.cadence.points.length > 0 && page.cadence.points.every(point => point.value >= 160 && point.value <= 180 && !point.trail));
  assert.equal(page.cadence.target, null, 'no target until one is set');

  // The cadence target: needs a session, takes a whole number in range or none, and shows on Insights.
  const target = (method, body, headers = { cookie, 'content-type': 'application/json' }) =>
    fetch(`${base}/api/cadence-target`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await target('GET', undefined, {})).status, 401);
  assert.equal((await target('PUT', { spm: 176 }, { 'content-type': 'application/json' })).status, 401);
  assert.deepEqual(await (await target('GET')).json(), { ok: true, spm: null, min: 140, max: 220 });
  for (const bad of [{ spm: 300 }, { spm: 'quick' }, { spm: 171.5 }, {}]) assert.equal((await target('PUT', bad)).status, 400);
  assert.equal((await (await target('PUT', { spm: 176 })).json()).spm, 176);
  assert.equal((await (await fetch(`${base}/api/insights?today=${today}`, { headers: { cookie } })).json()).cadence.target, 176);
  assert.equal((await (await target('PUT', { spm: null })).json()).spm, null);
  assert.equal((await (await target('GET')).json()).spm, null);
  assert.notEqual(await db.getSetting('cadence_target'), null, 'cleared is stored as a value, because the settings table takes no empty ones');
  assert.equal(JSON.stringify(page).includes('samples'), false, 'the second-by-second readings stay on the workout page');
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
