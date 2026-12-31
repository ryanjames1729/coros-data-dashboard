// The workout analysis: hills, heart-rate drift corrected for hills, form and recovery.
// Every number here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createDb } from '../src/db.js';
import { runSync } from '../src/sync.js';
import { analyse, heartRateDrift, READ_THRESHOLDS } from '../src/analysis.js';
import { readLaps, runFigures, similarWorkouts, buildActivity, createActivityReader } from '../src/activity.js';
import { parseActivityDetail, ParseError } from '../src/coros/parsers.js';
import { createFakeAccount, standInClient } from './fixtures/fake-account.js';

// A lap of a run: a kilometre in `timeS` seconds, with an effort pace of `effortS` a kilometre.
const lap = (timeS, avgHr, effortS = timeS, extra = {}) => ({
  distanceM: 1000, timeS, speedMps: 1000 / timeS, avgHr, effortSpeedMps: 1000 / effortS,
  powerW: null, cadence: null, strideM: null, groundMs: null, ...extra,
});
const near = (actual, expected, margin = 0.05) => assert.ok(Math.abs(actual - expected) <= margin, `${actual} is not within ${margin} of ${expected}`);

// ── The recovery reading ────────────────────────────────────────────────────

const detail = lines => JSON.stringify(['Activity detail 900000000000000001 (Outdoor Run)', 'Devices: Made-up Watch, type 1', ...lines].join('\n'));

test('the recovery heart rate is read from the activity detail', () => {
  const curve = Array.from({ length: 120 }, (unused, second) => 160 - Math.round(second / 3));
  const { recovery } = parseActivityDetail(detail([
    'Gear: not available',
    `Recovery heart rate: stopped 2030-03-10 07:00:00 -05:00, 160 → 121 bpm; 1 min 141 bpm, 2 min 121 bpm (120 samples)`,
    `  Seconds 1–120 (bpm): ${curve.join(' ')}`,
  ]));
  assert.equal(recovery.startHr, 160);
  assert.equal(recovery.oneMinHr, 141);
  assert.equal(recovery.twoMinHr, 121);
  assert.deepEqual(recovery.samples, curve);

  // A second the watch missed stays as a gap, and the one- and two-minute readings fall back
  // to the right seconds when the line does not give them.
  const gappy = [...curve];
  gappy[10] = 0;
  const bare = parseActivityDetail(detail([
    'Recovery heart rate: stopped 2030-03-10 07:00:00 -05:00 (120 samples)',
    `  Seconds 1–120 (bpm): ${gappy.join(' ')}`,
  ])).recovery;
  assert.equal(bare.samples.length, 120);
  assert.equal(bare.samples[10], null);
  assert.deepEqual([bare.startHr, bare.oneMinHr, bare.twoMinHr], [curve[0], curve[59], curve[119]]);
});

test('a workout without a recovery reading has none, and other text is refused', () => {
  assert.deepEqual(parseActivityDetail(detail(['Recovery heart rate: not available', 'Climbing routes:', '  style redpoint, falls 0'])), { recovery: null });
  assert.deepEqual(parseActivityDetail(detail(['Gear: not available'])), { recovery: null });
  // The one- and two-minute readings can be taken from the curve when the line leaves them out.
  const curve = Array.from({ length: 120 }, (unused, second) => 150 - Math.floor(second / 4));
  const fromCurve = parseActivityDetail(detail([`Recovery heart rate: stopped, 150 → 121 bpm`, `  Seconds 1–120 (bpm): ${curve.join(' ')}`])).recovery;
  assert.equal(fromCurve.oneMinHr, curve[59]);
  assert.equal(fromCurve.twoMinHr, curve[119]);
  assert.throws(() => parseActivityDetail('"Sport Records — 2030-03-04 to 2030-03-10 (0 records)"'), ParseError);
  assert.throws(() => parseActivityDetail(detail(['Recovery heart rate: 150 and falling'])), ParseError);
});

// ── What a run adds to its laps and summary ─────────────────────────────────

test('a run\u2019s laps carry effort pace, power, cadence, stride length and ground time', () => {
  const data = {
    columns: [{ name: 'distance', label: 'Distance (cm)' }],
    lapGroups: [{ type: 2, laps: [
      { lapIndex: 1, distance: 100_000, time: 300, avgHr: 150, adjustedPace: 250, avgPower: 260, avgCadence: 176, avgStrideLength: 114, groundTime: 230 },
      { lapIndex: 2, distance: 100_000, time: 300, avgHr: 150, avgPower: 0, avgCadence: 0 },
    ] }],
  };
  const [first, second] = readLaps(data, 2000).laps;
  assert.equal(first.effortSpeedMps, 4, '250 seconds a kilometre is 4 metres a second');
  assert.equal(first.powerW, 260);
  assert.equal(first.cadence, 176);
  assert.equal(first.strideM, 1.14);
  assert.equal(first.groundMs, 230);
  assert.deepEqual([second.effortSpeedMps, second.powerW, second.cadence, second.strideM, second.groundMs], [null, null, null, null, null],
    'a column left out, or sent as zero, is empty and never zero');
});

test('a run\u2019s summary gives effort pace, cadence, stride length and power', () => {
  const figures = runFigures({ 'Adjusted Pace': '5:00 /km', 'Average Cadence': '176 spm', 'Average Stride Length': '1.14 m', 'Average Power': '260 W' });
  near(figures.effortSpeedMps, 1000 / 300, 1e-9);
  assert.deepEqual([figures.cadence, figures.strideM, figures.powerW], [176, 1.14, 260]);
  near(runFigures({ 'Adjusted Pace': '8:00 /mi' }).effortSpeedMps, 1609.344 / 480, 1e-9);
  // A ride's cadence is in turns of the pedals, which is another thing: it is left alone.
  assert.deepEqual(runFigures({ 'Average Cadence': '82 rpm' }), { effortSpeedMps: null, cadence: null, strideM: null, powerW: null });
  assert.deepEqual(runFigures(null), { effortSpeedMps: null, cadence: null, strideM: null, powerW: null });
});

// ── Hills ───────────────────────────────────────────────────────────────────

test('hills are what effort pace adds to or takes from the pace on the watch', () => {
  const climbing = analyse(Array.from({ length: 4 }, () => lap(300, 150, 285))).hills;
  assert.equal(climbing.finding, 'cost');
  near(climbing.pct, (300 / 285 - 1) * 100);
  near(climbing.speedMps, 1000 / 300, 1e-9);
  near(climbing.effortSpeedMps, 1000 / 285, 1e-9);
  assert.equal(analyse(Array.from({ length: 4 }, () => lap(300, 150, 315))).hills.finding, 'gave');
  assert.equal(analyse(Array.from({ length: 4 }, () => lap(300, 150, 302))).hills.finding, 'flat');
  assert.equal(analyse([lap(300, 150), { ...lap(300, 150), effortSpeedMps: null }]).hills, null, 'effort pace is needed on every lap');
  assert.equal(analyse([]).hills, null);
});

// ── Drift ───────────────────────────────────────────────────────────────────

test('a climb in the second half is not read as fading once effort pace is used', () => {
  // The same effort and heart rate throughout; the second half is uphill, so slower on the watch.
  const laps = [lap(300, 150, 300), lap(300, 150, 300), lap(330, 150, 300), lap(330, 150, 300)];
  const plain = heartRateDrift(laps);
  assert.ok(plain.pct > 4, 'by real pace it looks like fading');
  assert.equal(plain.basis, 'actual');

  const { drift } = analyse(laps);
  assert.equal(drift.basis, 'effort');
  near(drift.pct, 0);
  near(drift.first.speedMps, 1000 / 300, 1e-9);
  assert.equal(drift.first.avgHr, 150);
});

test('without effort pace, drift is worked out from real pace as before', () => {
  const laps = [lap(300, 140), lap(300, 140), lap(300, 154), lap(300, 154)].map(entry => ({ ...entry, effortSpeedMps: null }));
  const { drift, hills } = analyse(laps);
  assert.equal(hills, null);
  assert.equal(drift.basis, 'actual');
  near(drift.pct, (1 - 140 / 154) * 100);
  assert.equal(drift.power, null);
  assert.equal(drift.powerAgrees, null);
  assert.deepEqual(analyse([]).drift, { pct: null, reason: 'no_laps' });
  assert.equal(analyse([lap(300, 140), lap(300, 150)]).drift.reason, 'too_few_laps');
});

test('power per heartbeat is the cross-check on drift', () => {
  const run = (rates, watts) => rates.map((avgHr, index) => lap(300, avgHr, 300, { powerW: watts[index] }));
  // Heart rate rises 10% at the same effort and power: both measures say drift.
  const both = analyse(run([140, 140, 154, 154], [250, 250, 250, 250])).drift;
  near(both.pct, (1 - 140 / 154) * 100);
  near(both.power.pct, (1 - 140 / 154) * 100);
  assert.deepEqual(both.power.first, { powerW: 250, avgHr: 140 });
  assert.equal(both.powerAgrees, true);
  // Steady on both.
  assert.equal(analyse(run([150, 150, 151, 151], [250, 250, 251, 251])).drift.powerAgrees, true);
  // Pace says drift; power rose with the heart rate, so power says steady.
  const apart = analyse(run([140, 140, 154, 154], [250, 250, 275, 275])).drift;
  near(apart.power.pct, 0);
  assert.equal(apart.powerAgrees, false);
  // Power missing from one lap: no cross-check.
  assert.equal(analyse(run([140, 140, 154, 154], [250, 250, 250, null])).drift.power, null);
});

// ── Form ────────────────────────────────────────────────────────────────────

const formed = (effortS, cadences, grounds = [null, null, null, null], strides = null) => effortS.map((seconds, index) => lap(seconds, 150, seconds, {
  cadence: cadences[index], groundMs: grounds[index], strideM: strides ? strides[index] : (1000 / seconds) * 60 / cadences[index],
}));

test('form is judged against the effort in each half', () => {
  const held = analyse(formed([300, 300, 300, 300], [176, 176, 176, 176], [230, 230, 232, 232])).form;
  assert.equal(held.verdict, 'held');
  near(held.cadence.pct, 0);
  near(held.ground.pct, 0.9);
  assert.equal(held.effortBasis, 'effort');

  assert.equal(analyse(formed([300, 300, 300, 300], [176, 176, 170, 170])).form.verdict, 'slipped', 'cadence down at the same effort');
  assert.equal(analyse(formed([300, 300, 300, 300], [176, 176, 176, 176], [230, 230, 240, 240])).form.verdict, 'slipped', 'ground time up at the same effort');
  assert.equal(analyse(formed([300, 300, 285, 285], [176, 176, 178, 178])).form.verdict, 'pushed');
  assert.equal(analyse(formed([300, 300, 315, 315], [176, 176, 176, 176])).form.verdict, 'slowed');
  assert.equal(analyse(formed([300, 300, 315, 315], [176, 176, 170, 170])).form.verdict, 'slowed_and_slipped');
  assert.equal(READ_THRESHOLDS.cadencePct, 2);
});

test('form says whether pace was changed with stride length or with cadence', () => {
  const byStride = analyse(formed([300, 280, 320, 290], [176, 176, 177, 176])).form;
  assert.equal(byStride.driver, 'stride');
  assert.deepEqual(byStride.cadenceRange, { low: 176, high: 177 });
  near(byStride.strideRange.high, (1000 / 280) * 60 / 176, 1e-9);
  assert.equal(analyse(formed([300, 280, 320, 290], [176, 189, 165, 182], undefined, [1.136, 1.134, 1.136, 1.137])).form.driver, 'cadence');
  assert.equal(analyse(formed([300, 280, 320, 290], [176, 182, 170, 179], undefined, [1.136, 1.177, 1.103, 1.156])).form.driver, 'both');
});

test('form needs cadence on every lap, and leaves out what was not sent', () => {
  const noGround = analyse(formed([300, 300, 300, 300], [176, 176, 176, 176])).form;
  assert.equal(noGround.ground, null, 'a trail run comes without ground time');
  assert.ok(noGround.stride);
  const noStride = analyse(formed([300, 300, 300, 300], [176, 176, 176, 176]).map(entry => ({ ...entry, strideM: null }))).form;
  assert.equal(noStride.stride, null);
  assert.equal(noStride.driver, null);
  assert.equal(analyse(formed([300, 300, 300, 300], [176, 176, 176, null])).form, null);
  assert.equal(analyse(formed([300, 300], [176, 176])).form, null, 'too few laps to compare halves');
  // A ride with a cadence sensor: pedal turns are not steps, so no form read.
  assert.equal(analyse(formed([300, 300, 300, 300], [85, 85, 80, 80]), { onFoot: false }).form, null);
  // A few seconds at the end do not set the range.
  const tail = [...formed([300, 300, 300, 300], [176, 176, 176, 176]), lap(15, 150, 15, { distanceM: 50, cadence: 190, strideM: 1.3 })];
  assert.deepEqual(analyse(tail).form.cadenceRange, { low: 176, high: 176 });
});

// ── Recovery ────────────────────────────────────────────────────────────────

test('recovery is how far heart rate fell after one and two minutes', () => {
  const stored = { startHr: 160, oneMinHr: 132, twoMinHr: 121, samples: [160, 159, 0, 158] };
  const { recovery } = analyse([], { recovery: stored });
  assert.equal(recovery.dropOne, 28);
  assert.equal(recovery.dropTwo, 39);
  assert.deepEqual(recovery.samples, [160, 159, null, 158], 'a missed reading stays as a gap, so the rest keep their seconds');
  assert.equal(analyse([], { recovery: { startHr: 160, oneMinHr: 132, twoMinHr: null, samples: [] } }).recovery.dropTwo, null);
  assert.equal(analyse([], { recovery: null }).recovery, null);
  assert.equal(analyse([]).recovery, null);
});

// ── The page and the fetch ──────────────────────────────────────────────────

const row = (day, type, distanceM, durationS, extra = {}) => ({
  label_id: `9000${day.replace(/-/g, '')}000001`, sport_type: type, sport_name: 'Made-up', local_date: day,
  start_ts: 1_900_000_000, duration_s: durationS, distance_m: distanceM, avg_hr: 150, training_load: 80, ...extra,
});

test('similar runs are compared by effort pace, cadence, stride length and power', () => {
  const mine = row('2030-06-10', 100, 10_000, 3000, { summary: { 'Adjusted Pace': '4:50 /km', 'Average Cadence': '178 spm', 'Average Stride Length': '1.16 m', 'Average Power': '270 W' } });
  const earlier = [row('2030-06-01', 100, 10_200, 3100), row('2030-05-20', 100, 9_800, 3050), row('2030-05-10', 100, 10_100, 3000)];
  earlier.forEach((entry, index) => { entry.label_id = `90002030050${index}000001`; });
  const summaries = new Map([
    [earlier[0].label_id, { 'Adjusted Pace': '5:00 /km', 'Average Cadence': '174 spm', 'Average Stride Length': '1.10 m', 'Average Power': '250 W' }],
    [earlier[1].label_id, { 'Adjusted Pace': '5:10 /km', 'Average Cadence': '176 spm', 'Average Stride Length': '1.12 m', 'Average Power': '260 W' }],
  ]);   // the third has no summary yet
  const { comparison, items } = similarWorkouts(mine, earlier, summaries);
  near(comparison.effortSpeedMps, 1000 / 290, 1e-9);
  near(comparison.usualEffortSpeedMps, (1000 / 300 + 1000 / 310) / 2, 1e-9);
  assert.deepEqual([comparison.cadence, comparison.usualCadence], [178, 175]);
  near(comparison.usualStrideM, 1.11, 1e-9);
  assert.deepEqual([comparison.powerW, comparison.usualPowerW], [270, 255]);
  near(items[0].effortSpeedMps, 1000 / 300, 1e-9);
  assert.equal(items[2].effortSpeedMps, null);

  const plain = similarWorkouts(mine, earlier).comparison;
  assert.equal(plain.usualEffortSpeedMps, null, 'without the summaries there is nothing to compare effort with');
  assert.equal(plain.usualCadence, null);
});

test('the page gives a run\u2019s figures and analysis, and a climb only its recovery', () => {
  const lapData = {
    columns: [{ name: 'distance', label: 'Distance (cm)' }, { name: 'grade', label: 'Grade' }],
    lapGroups: [{ type: 2, laps: Array.from({ length: 4 }, (unused, index) => ({
      lapIndex: index + 1, distance: 100_000, time: 300, avgHr: 150, adjustedPace: 290, avgPower: 250, avgCadence: 176, avgStrideLength: 114, grade: 'V1',
    })) }],
  };
  const stored = { startHr: 160, oneMinHr: 132, twoMinHr: 121, samples: [] };
  const run = buildActivity(row('2030-06-10', 100, 4000, 1200, {
    summary: { 'Adjusted Pace': '4:50 /km', 'Average Cadence': '176 spm', 'Total Time': '20:30' }, recovery: stored,
  }), { lapData });
  assert.equal(run.activity.cadence, 176);
  near(run.activity.effortSpeedMps, 1000 / 290, 1e-9);
  assert.deepEqual(run.more, [{ label: 'Total Time', value: '20:30' }], 'lines shown as figures are not listed twice');
  assert.equal(run.analysis.hills.finding, 'cost');
  assert.equal(run.analysis.drift.basis, 'effort');
  assert.equal(run.drift, run.analysis.drift);
  assert.equal(run.analysis.form.verdict, 'held');
  assert.equal(run.analysis.recovery.dropOne, 28);

  const climb = buildActivity(row('2030-06-10', 801, null, 1200, { recovery: stored }), { lapData });
  assert.ok(climb.climbs, 'the laps are read as problems');
  assert.deepEqual([climb.analysis.hills, climb.analysis.form], [null, null]);
  assert.equal(climb.analysis.drift.reason, 'no_laps');
  assert.equal(climb.analysis.recovery.dropTwo, 39);
});

async function filled() {
  const account = createFakeAccount({ today: '2030-03-10', firstDay: '2030-01-01' });
  const db = createDb({});
  const client = standInClient(account, db);
  await runSync({ client, db, now: () => Date.parse('2030-03-10T12:00:00Z'), budget: 12 });
  client.calls.length = 0;
  return { account, db, client };
}

test('a workout with no recovery reading is asked about once and then left alone', async () => {
  const { db, client } = await filled();
  const strength = [...db.activities.values()].find(a => a.sport_type === 402 && a.summary_at);
  const reader = createActivityReader({ client, db });
  const first = await reader.load(strength.label_id);
  assert.equal(first.row.recovery, null);
  assert.ok(first.row.detail_at);
  assert.equal(first.notice, null);
  const asked = client.calls.length;
  await reader.load(strength.label_id);
  assert.equal(client.calls.length, asked);
});

test('a recovery reading that cannot be read is no reason for a notice', async () => {
  const { account, db, client } = await filled();
  const target = [...db.activities.values()].find(a => a.distance_m > 0 && a.summary_at);
  let time = 1_000_000;
  const reader = createActivityReader({ client, db, now: () => time });
  account.override = name => (name === 'queryActivityDetail' ? 'Something else entirely' : undefined);
  const found = await reader.load(target.label_id);
  assert.equal(found.notice, null);
  assert.ok(found.lapData);
  assert.equal(found.row.detail_at, null);
  assert.equal(found.row.recovery, null);

  await reader.load(target.label_id);
  assert.equal(client.calls.filter(call => call.name === 'queryActivityDetail').length, 1, 'not asked again within the hour');

  // With laps stored and only the recovery reading outstanding, a dropped connection is not
  // reported either: the page is whole without it.
  account.override = null;
  time += 2 * 60 * 60_000;
  client.failOnCall = client.calls.length + 1;
  assert.equal((await reader.load(target.label_id)).notice, null);
});

test('until the database has somewhere to keep it, the recovery reading is not asked for', async () => {
  const { db, client } = await filled();
  const target = [...db.activities.values()].find(a => a.distance_m > 0 && a.summary_at);
  // A database from before the recovery columns were added: rows come back without them.
  const older = {
    ...db,
    getActivity: async id => { const found = await db.getActivity(id); if (found) { delete found.detail_at; delete found.recovery; } return found; },
  };
  const found = await createActivityReader({ client, db: older }).load(target.label_id);
  assert.deepEqual(client.calls.map(call => call.name), ['queryActivityLapData']);
  assert.equal(found.notice, null);
});

const ENV = { DASHBOARD_PASSWORD: 'made-up password', SESSION_SECRET: 'made-up secret that is long enough to use' };

test('the workout address gives a run its analysis and compares it by effort pace', async t => {
  const { db, client } = await filled();
  // Enough further runs of the sync for the whole period, and every workout's summary, to be in.
  for (let turn = 0; turn < 12; turn += 1) await runSync({ client, db, now: () => Date.parse('2030-03-10T12:00:00Z') });
  assert.equal((await db.activitiesNeedingSummary(1)).length, 0);
  client.calls.length = 0;
  const app = createApp({ env: ENV, db, corosOptions: { reader: { client } } });
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ENV.DASHBOARD_PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const page = async id => (await fetch(`${base}/api/activities/${id}`, { headers: { cookie } })).json();

  const runs = [...db.activities.values()].filter(a => a.sport_type === 100 && a.distance_m > 4000 && a.summary_at);
  const run = await page(runs.at(-1).label_id);
  assert.ok(run.laps.every(entry => entry.effortSpeedMps > 0 && entry.cadence > 0 && entry.groundMs > 0));
  assert.equal(run.analysis.drift.basis, 'effort');
  assert.equal(typeof run.analysis.hills.pct, 'number');
  assert.ok(run.analysis.form.ground, 'a road run has ground time');
  assert.equal(run.analysis.recovery.samples.length, 120);
  assert.ok(run.analysis.recovery.dropOne > 0);
  assert.ok(run.activity.effortSpeedMps > 0);
  if (run.similar.items.length > 0) assert.ok(run.similar.comparison.usualEffortSpeedMps > 0);
  // Zones, from the thresholds the made-up account sends: 168 bpm and 4:20 per kilometre.
  const { zones } = run.analysis;
  assert.deepEqual(zones.hrStarts, [134, 152, 161, 172, 179]);
  assert.equal(zones.thresholds.hr, 168);
  assert.equal(Math.round(1000 / zones.thresholds.speedMps), 260);
  assert.equal(zones.zones.length, 6);
  const lapSeconds = run.laps.reduce((sum, entry) => sum + entry.timeS, 0);
  assert.equal(zones.zones.reduce((sum, zone) => sum + zone.paceS, 0), Math.round(lapSeconds));
  assert.equal(zones.zones.reduce((sum, zone) => sum + zone.hrS, 0), Math.round(lapSeconds));
  assert.ok(['agree', 'pace_higher', 'hr_higher', 'mixed'].includes(zones.verdict));
  assert.equal(Math.round((zones.sameShare + zones.paceHigherShare + zones.hrHigherShare) * 100), 100);

  const hike = await page([...db.activities.values()].find(a => a.sport_type === 104 && a.distance_m > 4000 && a.summary_at).label_id);
  assert.equal(hike.analysis.form.ground, null, 'no ground time was sent, so none is shown');
  assert.equal(hike.analysis.zones, null, 'a hike is not judged by pace zone');
  assert.ok(hike.analysis.form.stride);

  const ride = await page([...db.activities.values()].find(a => a.sport_type === 200 && a.distance_m > 4000 && a.summary_at).label_id);
  assert.deepEqual([ride.analysis.hills, ride.analysis.form], [null, null]);
  assert.equal(ride.analysis.drift.basis, 'actual');
  assert.ok(ride.analysis.recovery);
  assert.equal(ride.analysis.zones, null);

  const strength = await page([...db.activities.values()].find(a => a.sport_type === 402 && a.summary_at).label_id);
  assert.deepEqual(strength.analysis, { hills: null, drift: { pct: null, reason: 'no_laps' }, form: null, recovery: null, zones: null });
});
