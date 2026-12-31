// One workout in depth: laps, heart-rate drift, similar workouts, and the page's data.
// Every number here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createDb } from '../src/db.js';
import { runSync } from '../src/sync.js';
import { parseLapData, ParseError } from '../src/coros/parsers.js';
import {
  readLaps, readClimbs, lapsAsSent, heartRateDrift, similarWorkouts, buildActivity, createActivityReader, RETRY_AFTER_MS,
} from '../src/activity.js';
import { createFakeAccount, standInClient } from './fixtures/fake-account.js';


const lap = (distanceM, timeS, avgHr, extra = {}) => ({ distanceM, timeS, avgHr, ...extra });

// ── Lap response ────────────────────────────────────────────────────────────

const lapResponse = ({ label = 'Distance (cm)', scale = 100 } = {}) => ({
  source: 'activityDetail',
  columns: [{ name: 'distance', label }, { name: 'avgHr', label: 'Avg. HR' }],
  lapGroups: [
    {
      type: 2,
      laps: [
        { lapIndex: 1, distance: 1000 * scale, time: 300.5, avgHr: 140, maxHr: 150, elevGain: 12, totalDescent: 3 },
        { lapIndex: 2, distance: 1000 * scale, time: 310, avgHr: 146, maxHr: 155, elevGain: 0, totalDescent: 9 },
        { lapIndex: 3, distance: 400 * scale, time: 130, avgHr: 150, maxHr: 158, elevGain: 2, totalDescent: 2 },
      ],
    },
    { type: -1, laps: [{ lapIndex: 1, distance: 2400 * scale, time: 740.5, avgHr: 144, maxHr: 158 }] },
  ],
});

test('lap data is read from data, and anything else is refused', () => {
  const data = parseLapData(JSON.stringify(lapResponse()));
  assert.equal(data.lapGroups.length, 2);
  assert.equal(parseLapData(JSON.stringify(JSON.stringify(lapResponse()))).lapGroups.length, 2, 'also when wrapped as a quoted string');
  assert.throws(() => parseLapData('"Sport Records — 2030-03-04 to 2030-03-10 (0 records)"'), ParseError);
  assert.throws(() => parseLapData('{"laps":[]}'), ParseError);
  assert.throws(() => parseLapData(''), ParseError);
});

test('laps come out in metres whether Coros sends centimetres or metres', () => {
  const fromCm = readLaps(lapResponse(), 2400);
  assert.deepEqual(fromCm.laps.map(l => l.distanceM), [1000, 1000, 400]);
  assert.equal(fromCm.laps[0].timeS, 300.5);
  assert.equal(fromCm.laps[0].avgHr, 140);
  assert.equal(fromCm.laps[1].descentM, 9);
  assert.ok(Math.abs(fromCm.laps[0].speedMps - 1000 / 300.5) < 1e-9);
  assert.equal(fromCm.maxHr, 158, 'the highest heart rate comes from the total');

  const fromM = readLaps(lapResponse({ label: 'Distance (m)', scale: 1 }), 2400);
  assert.deepEqual(fromM.laps.map(l => l.distanceM), [1000, 1000, 400]);

  // No unit in the heading: the total that matches the activity decides.
  assert.deepEqual(readLaps(lapResponse({ label: 'Distance' }), 2400).laps.map(l => l.distanceM), [1000, 1000, 400]);
  assert.deepEqual(readLaps(lapResponse({ label: 'Distance', scale: 1 }), 2400).laps.map(l => l.distanceM), [1000, 1000, 400]);
});

test('a response with only a total has no laps', () => {
  const data = { lapGroups: [{ type: -1, laps: [{ lapIndex: 1, distance: 0, time: 1800, maxHr: 131 }] }] };
  assert.deepEqual(readLaps(data), { laps: [], maxHr: 131 });
  assert.deepEqual(readLaps({ lapGroups: [] }), { laps: [], maxHr: null });
});

test('missing lap values stay empty rather than becoming zero', () => {
  const data = { lapGroups: [{ type: 2, laps: [{ lapIndex: 1, distance: 0, time: 600, avgHr: 0 }] }] };
  const [only] = readLaps(data).laps;
  assert.equal(only.distanceM, null);
  assert.equal(only.avgHr, null);
  assert.equal(only.speedMps, null);
  assert.equal(only.timeS, 600);
});

test('laps without distance keep every column Coros lists that holds a value', () => {
  const data = {
    columns: [
      { name: 'lapIndex', label: 'Lap' }, { name: 'distance', label: 'Distance (cm)' }, { name: 'time', label: 'Time' },
      { name: 'avgHr', label: 'Avg. HR' }, { name: 'madeUp', label: 'Made-up column' }, { name: 'avgPower', label: 'Avg. Power' },
      { name: 'nested', label: 'Nested' }, null, { label: 'No name' },
      { name: 'climbStyle', label: 'Style' }, { name: 'madeUpCode', label: 'Climb style' },
    ],
    lapGroups: [
      { type: 2, laps: [
        { lapIndex: 1, distance: 0, time: 95, avgHr: 120, madeUp: 'A', nested: { a: 1 }, unlisted: 7, climbStyle: 203, madeUpCode: 17 },
        { lapIndex: 2, distance: 0, time: 140, avgHr: 0, madeUp: '', nested: [1] },
      ] },
      { type: -1, laps: [{ lapIndex: 1, time: 235 }] },
    ],
  };
  assert.deepEqual(lapsAsSent(data), {
    columns: [
      { name: 'lapIndex', label: 'Lap' }, { name: 'time', label: 'Time' },
      { name: 'avgHr', label: 'Avg. HR' }, { name: 'madeUp', label: 'Made-up column' },
    ],
    rows: [
      { lapIndex: 1, time: 95, avgHr: 120, madeUp: 'A' },
      { lapIndex: 2, time: 140, avgHr: null, madeUp: null },
    ],
  });
  assert.equal(lapsAsSent({ lapGroups: [{ type: -1, laps: [{ time: 5 }] }] }), null);
  assert.equal(lapsAsSent({ lapGroups: [{ type: 2, laps: [{ time: 5 }] }] }), null, 'no column list, nothing to show');

  // The page uses this layout for climbing and strength, and whenever no lap has a distance.
  const climb = buildActivity({ label_id: '1', sport_type: 801, sport_name: 'Made-up', local_date: '2030-01-01', duration_s: 235 }, { lapData: data });
  assert.equal(climb.lapsAsSent.columns.length, 4);
  assert.equal(buildActivity({ label_id: '3', sport_type: 100, sport_name: 'Made-up', local_date: '2030-01-01', duration_s: 235 }, { lapData: data })
    .lapsAsSent.columns.length, 4);

  // A climbing session whose laps carry a distance (the height climbed) still gets every
  // column, with the distance in metres instead of centimetres.
  const withHeight = structuredClone(data);
  withHeight.lapGroups[0].laps[0].distance = 450;
  withHeight.lapGroups[0].laps[1].distance = 1275;
  const tall = buildActivity({ label_id: '4', sport_type: 801, sport_name: 'Made-up', local_date: '2030-01-01', duration_s: 235 }, { lapData: withHeight });
  assert.deepEqual(tall.lapsAsSent.columns.map(column => column.label), ['Lap', 'Distance (m)', 'Time', 'Avg. HR', 'Made-up column']);
  assert.deepEqual(tall.lapsAsSent.rows.map(lap => lap.distance), [4.5, 12.75]);
  assert.equal(buildActivity({ label_id: '2', sport_type: 100, sport_name: 'Made-up', local_date: '2030-01-01', distance_m: 2400, duration_s: 740 },
    { lapData: lapResponse() }).lapsAsSent, null);
});

test('a bouldering session becomes one row per problem, with the rest that followed and a count by grade', () => {
  const columns = [{ name: 'time', label: 'Time' }, { name: 'avgHr', label: 'Avg. HR' }, { name: 'grade', label: 'Grade' }, { name: 'style', label: 'Style' }];
  const data = {
    columns,
    lapGroups: [{ type: 2, laps: [
      { mode: 0, grade: 'V2', style: 1, time: 30, avgHr: 120, maxHr: 131, elevGain: 2.5 },
      { mode: 3, grade: null, style: 1, time: 100, avgHr: 110, elevGain: 0 },
      { mode: 0, grade: null, style: 255, time: 20, avgHr: 0, elevGain: 2 },
      { mode: 3, grade: null, style: 0, time: 60, avgHr: 105 },
      { mode: 3, grade: null, style: 0, time: 15, avgHr: 100 },
      { mode: 0, grade: 'V10', style: 0, time: 45.5, avgHr: 140, elevGain: 0 },
      { mode: 0, grade: 'V2', style: 0, time: 25, avgHr: 135, elevGain: 3 },
    ] }],
  };
  const climbs = readClimbs(data);
  assert.deepEqual(climbs.problems, [
    { n: 1, grade: 'V2', timeS: 30, restS: 100, avgHr: 120, maxHr: 131, heightM: 2.5 },
    { n: 2, grade: null, timeS: 20, restS: 75, avgHr: null, maxHr: null, heightM: 2 },
    { n: 3, grade: 'V10', timeS: 45.5, restS: null, avgHr: 140, maxHr: null, heightM: null },
    { n: 4, grade: 'V2', timeS: 25, restS: null, avgHr: 135, maxHr: null, heightM: 3 },
  ]);
  assert.deepEqual(climbs.grades, [{ grade: 'V2', count: 2 }, { grade: 'V10', count: 1 }, { grade: null, count: 1 }]);
  assert.equal(climbs.climbTimeS, 120.5);
  assert.equal(climbs.restTimeS, 175);

  // Without a grade column the laps are not climbs; a rest before the first climb is ignored.
  assert.equal(readClimbs({ ...data, columns: columns.filter(column => column.name !== 'grade') }), null);
  assert.equal(readClimbs({ columns, lapGroups: [{ type: 2, laps: [{ mode: 3, time: 50 }] }] }), null);
  assert.equal(readClimbs({ columns, lapGroups: [] }), null);

  // On the page: only for climbing sports, with the hardest grade and height from the summary.
  const stored = { label_id: '9', sport_name: 'Made-up', local_date: '2030-01-01', duration_s: 3000, summary: { 'Hardest Grade': 'V10', 'Total Ascent': '21 m', 'Workout Time': '50:00' } };
  const page = buildActivity({ ...stored, sport_type: 801 }, { lapData: data });
  assert.equal(page.climbs.problems.length, 4);
  assert.equal(page.activity.hardestGrade, 'V10');
  assert.equal(page.activity.elevGainM, 21);
  assert.deepEqual(page.more, []);
  assert.equal(buildActivity({ ...stored, sport_type: 100 }, { lapData: data }).climbs, null);
});

// ── Heart-rate drift ────────────────────────────────────────────────────────

test('steady pace with a rising heart rate shows as drift', () => {
  // Same speed throughout; 140 bpm in the first half, 154 in the second: 1 - 140/154 = 9.1%.
  const drift = heartRateDrift([lap(1000, 300, 140), lap(1000, 300, 140), lap(1000, 300, 154), lap(1000, 300, 154)]);
  assert.equal(drift.pct, 9.1);
  assert.equal(drift.first.avgHr, 140);
  assert.equal(drift.second.avgHr, 154);
  assert.ok(Math.abs(drift.first.speedMps - drift.second.speedMps) < 1e-9);
});

test('an even session has no drift, and a stronger second half is negative', () => {
  const even = heartRateDrift(Array.from({ length: 6 }, () => lap(1000, 280, 150)));
  assert.equal(even.pct, 0);
  const stronger = heartRateDrift([lap(1000, 300, 150), lap(1000, 300, 150), lap(1000, 270, 150), lap(1000, 270, 150)]);
  assert.ok(stronger.pct < 0);
});

test('a lap that crosses half-way is shared between the halves by time', () => {
  // Five equal laps of 100 s: the half-way point is the middle of the third lap.
  const drift = heartRateDrift([lap(400, 100, 140), lap(400, 100, 140), lap(400, 100, 150), lap(400, 100, 160), lap(400, 100, 160)]);
  // First half: 200 s at 140 and 50 s at 150 → 142. Second: 50 s at 150 and 200 s at 160 → 158.
  assert.equal(drift.first.avgHr, 142);
  assert.equal(drift.second.avgHr, 158);
  assert.equal(drift.pct, Math.round((1 - 142 / 158) * 1000) / 10);
});

test('drift is not worked out from too little', () => {
  assert.deepEqual(heartRateDrift([]), { pct: null, reason: 'no_laps' });
  assert.deepEqual(heartRateDrift([lap(1000, 300, 140), lap(1000, 300, 150)]), { pct: null, reason: 'too_few_laps' });
  assert.deepEqual(
    heartRateDrift([lap(1000, 300, 140), lap(1000, 300, null), lap(1000, 300, 150), lap(1000, 300, 150)]),
    { pct: null, reason: 'missing_values' },
  );
  assert.equal(heartRateDrift(Array.from({ length: 5 }, () => lap(null, 300, 120))).reason, 'missing_values');
});

// ── Similar workouts ────────────────────────────────────────────────────────

let nextId = 1;
const row = (local_date, sport_type, distance_m, duration_s, extra = {}) => ({
  label_id: String(nextId++), sport_type, sport_name: 'Made-up', local_date,
  start_ts: Date.parse(`${local_date}T07:00:00Z`) / 1000, distance_m, duration_s,
  avg_hr: 150, training_load: 80, location: null, ...extra,
});

test('similar workouts are the same sport, within 15% of the distance, earlier, newest first', () => {
  const mine = row('2030-06-10', 100, 10_000, 3000);
  const rows = [
    row('2030-06-01', 100, 10_500, 3200),            // similar
    row('2030-05-20', 100, 8_500, 2600),             // exactly 15% shorter: similar
    row('2030-05-10', 100, 8_400, 2600),             // too short
    row('2030-05-01', 100, 11_600, 3500),            // too long
    row('2030-04-20', 200, 10_000, 1500),            // another sport
    row('2030-06-12', 100, 10_000, 3000),            // later
    row('2029-06-09', 100, 10_000, 3000),            // more than twelve months earlier
    row('2029-06-11', 100, 9_900, 3000),             // just inside twelve months
    mine,
  ];
  const similar = similarWorkouts(mine, rows);
  assert.equal(similar.basis, 'distance');
  assert.deepEqual(similar.items.map(item => item.day), ['2030-06-01', '2030-05-20', '2029-06-11']);
});

test('only the newest five similar workouts are kept', () => {
  const mine = row('2030-06-10', 100, 5000, 1500);
  const rows = Array.from({ length: 8 }, (unused, index) => row(`2030-05-0${index + 1}`, 100, 5000, 1500));
  const similar = similarWorkouts(mine, [...rows, mine]);
  assert.deepEqual(similar.items.map(item => item.day), ['2030-05-08', '2030-05-07', '2030-05-06', '2030-05-05', '2030-05-04']);
  assert.equal(similar.comparison.count, 5);
});

test('sports without distance are matched on time', () => {
  const mine = row('2030-06-10', 801, null, 3600);
  const rows = [row('2030-06-03', 801, null, 3900), row('2030-05-27', 801, null, 5400), row('2030-05-20', 402, null, 3600), mine];
  const similar = similarWorkouts(mine, rows);
  assert.equal(similar.basis, 'duration');
  assert.deepEqual(similar.items.map(item => item.day), ['2030-06-03']);
});

test('an earlier workout on the same day counts; the workout itself never does', () => {
  const mine = row('2030-06-10', 100, 5000, 1500, { start_ts: 2_000 });
  const earlier = row('2030-06-10', 100, 5000, 1500, { start_ts: 1_000 });
  const later = row('2030-06-10', 100, 5000, 1500, { start_ts: 3_000 });
  assert.deepEqual(similarWorkouts(mine, [mine, earlier, later]).items.map(item => item.id), [earlier.label_id]);
});

test('the comparison sets this workout against the usual for similar ones', () => {
  const mine = row('2030-06-10', 100, 10_000, 2500, { avg_hr: 148, training_load: 90 });
  const rows = [
    row('2030-06-01', 100, 10_000, 2000, { avg_hr: 150, training_load: 100 }),   // 5.0 m/s
    row('2030-05-20', 100, 9_000, 3000, { avg_hr: 160, training_load: null }),   // 3.0 m/s
  ];
  const { comparison } = similarWorkouts(mine, rows);
  assert.equal(comparison.speedMps, 4);
  assert.equal(comparison.usualSpeedMps, 4);
  assert.equal(comparison.usualAvgHr, 155);
  assert.equal(comparison.usualLoad, 100, 'a missing value is left out of the average, not counted as zero');
  assert.equal(similarWorkouts(mine, []).comparison, null);
});

// ── The page's data ─────────────────────────────────────────────────────────

test('the page lists what Coros sent beyond the headline figures', () => {
  const stored = row('2030-06-10', 200, 24_000, 3600, {
    summary_at: '2030-06-10T12:00:00Z', max_hr: 171, elev_gain_m: 240, aerobic_te: 3.1,
    summary: { 'Workout Time': '1:00:00', Distance: '24 km', 'Average Cadence': '82 rpm', 'Training Load': '90' },
  });
  const page = buildActivity(stored, { lapData: lapResponse(), rows: [] });
  assert.equal(page.activity.sport, 'bike');
  assert.equal(page.activity.maxHr, 171);
  assert.ok(Math.abs(page.activity.speedMps - 24_000 / 3600) < 1e-9);
  assert.deepEqual(page.more, [{ label: 'Average Cadence', value: '82 rpm' }]);
  assert.equal(page.laps.length, 3);
  assert.equal(page.hasLaps, true);
  assert.equal(page.drift.reason, 'too_few_laps');

  const bare = buildActivity(row('2030-06-11', 402, null, 1800), {});
  assert.equal(bare.hasLaps, false);
  assert.deepEqual(bare.laps, []);
  assert.equal(bare.activity.speedMps, null);
});

// ── Fetching on first open ──────────────────────────────────────────────────

async function filled() {
  const account = createFakeAccount({ today: '2030-03-10', firstDay: '2030-01-01' });
  const db = createDb({});
  const client = standInClient(account, db);
  await runSync({ client, db, now: () => Date.parse('2030-03-10T12:00:00Z'), budget: 12 });
  client.calls.length = 0;
  return { account, db, client };
}

test('laps are fetched the first time a workout is opened, then kept', async () => {
  const { db, client } = await filled();
  const withDistance = [...db.activities.values()].find(a => a.distance_m > 0 && a.summary_at);
  const reader = createActivityReader({ client, db });

  const first = await reader.load(withDistance.label_id);
  assert.equal(first.notice, null);
  assert.ok(first.lapData.lapGroups.length > 0);
  assert.deepEqual(client.calls.map(call => call.name), ['queryActivityLapData', 'queryActivityDetail']);
  assert.deepEqual(client.calls[0].args, { labelId: withDistance.label_id, sportType: withDistance.sport_type });
  assert.ok(first.row.detail_at, 'the recovery reading was asked for and kept');
  assert.equal(first.row.recovery.samples.length, 120);
  assert.ok(first.row.recovery.startHr > first.row.recovery.oneMinHr);

  await reader.load(withDistance.label_id);
  assert.equal(client.calls.length, 2, 'the second visit asks Coros nothing');
  assert.equal(await reader.load('123'), null);
});

test('a workout the sync has not summarised yet gets its summary on opening', async () => {
  const { db, client } = await filled();
  const waiting = [...db.activities.values()][0];
  Object.assign(waiting, { summary_at: null, training_load: null, summary: null, detail_at: null, recovery: null });   // as if the sync had not reached it
  const reader = createActivityReader({ client, db });
  const found = await reader.load(waiting.label_id);
  assert.deepEqual(client.calls.map(call => call.name), ['queryActivitySummary', 'queryActivityLapData', 'queryActivityDetail']);
  assert.ok(found.row.summary_at);
  assert.ok(found.row.training_load > 0);
});

test('when Coros cannot answer, the stored workout is still shown and Coros is left alone for an hour', async () => {
  const { account, db, client } = await filled();
  const target = [...db.activities.values()].find(a => a.summary_at);
  Object.assign(target, { detail_at: null, recovery: null });   // the sync has not asked for its recovery reading
  let time = 1_000_000;
  const reader = createActivityReader({ client, db, now: () => time });

  account.override = name => (name === 'queryActivityLapData' ? 'Something else entirely' : undefined);
  const refused = await reader.load(target.label_id);
  assert.equal(refused.notice, 'unavailable');
  assert.equal(refused.lapData, null);
  assert.equal(refused.row.label_id, target.label_id);

  assert.deepEqual(client.calls.map(call => call.name), ['queryActivityLapData', 'queryActivityDetail']);

  account.override = null;
  await reader.load(target.label_id);
  assert.equal(client.calls.length, 2, 'not asked again straight away');

  time += RETRY_AFTER_MS;
  const later = await reader.load(target.label_id);
  assert.deepEqual(client.calls.slice(2).map(call => call.name), ['queryActivityLapData'], 'only what is still missing');
  assert.ok(later.lapData);

  // A dropped connection is reported, not thrown.
  const other = [...db.activities.values()].find(a => a.summary_at && a.label_id !== target.label_id);
  client.failOnCall = client.calls.length + 1;
  assert.equal((await reader.load(other.label_id)).notice, 'unreachable');
  const notConnected = createActivityReader({
    client: { withSession: async () => { throw Object.assign(new Error('no'), { code: 'not_connected' }); } }, db,
  });
  assert.equal((await notConnected.load(other.label_id)).notice, 'not_connected');
});

test('without somewhere to keep laps, the workout is shown and Coros is not asked', async () => {
  const { db, client } = await filled();
  const target = [...db.activities.values()].find(a => a.summary_at);
  const noTable = { ...db, getLaps: async () => { throw new Error('Could not read laps: the table is missing'); } };
  const found = await createActivityReader({ client, db: noTable }).load(target.label_id);
  assert.equal(found.notice, 'storage');
  assert.equal(found.row.label_id, target.label_id);
  assert.equal(client.calls.length, 0);
});

test('two requests for the same workout share one fetch', async () => {
  const { db, client } = await filled();
  const target = [...db.activities.values()].find(a => a.summary_at);
  Object.assign(target, { detail_at: null, recovery: null });
  const reader = createActivityReader({ client, db });
  await Promise.all([reader.load(target.label_id), reader.load(target.label_id)]);
  assert.deepEqual(client.calls.map(call => call.name), ['queryActivityLapData', 'queryActivityDetail']);
});

// ── Routes ──────────────────────────────────────────────────────────────────

const ENV = { DASHBOARD_PASSWORD: 'made-up password', SESSION_SECRET: 'made-up secret that is long enough to use' };

async function served() {
  const { db, client } = await filled();
  const app = createApp({ env: ENV, db, corosOptions: { reader: { client } } });
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ENV.DASHBOARD_PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { db, client, base, cookie, close: () => new Promise(resolve => server.close(resolve)) };
}

test('the workout address needs a session, and gives laps, drift and similar workouts', async t => {
  const { db, base, cookie, close } = await served();
  t.after(close);
  const run = [...db.activities.values()].filter(a => a.distance_m > 4000 && a.summary_at).at(-1);

  assert.equal((await fetch(`${base}/api/activities/${run.label_id}`)).status, 401);

  const response = await fetch(`${base}/api/activities/${run.label_id}`, { headers: { cookie } });
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.equal(page.activity.id, run.label_id);
  assert.equal(page.notice, null);
  assert.ok(page.laps.length >= 4);
  const lapTotal = page.laps.reduce((sum, l) => sum + l.distanceM, 0);
  assert.ok(Math.abs(lapTotal - run.distance_m) < 1, 'the laps add up to the activity');
  assert.equal(typeof page.drift.pct, 'number');
  assert.ok(page.drift.pct > 0, 'the made-up laps slow down and rise in heart rate');
  assert.ok(Array.isArray(page.similar.items));

  for (const bad of ['999', 'abc', '12%2F34']) {
    const missing = await fetch(`${base}/api/activities/${bad}`, { headers: { cookie } });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'not_found');
  }
});

test('a workout\u2019s Coros answers can be downloaded, with a session, using read-only requests', async t => {
  const { db, client, base, cookie, close } = await served();
  t.after(close);
  const target = [...db.activities.values()][0];

  assert.equal((await fetch(`${base}/api/activities/${target.label_id}/sample`)).status, 401);
  const response = await fetch(`${base}/api/activities/${target.label_id}/sample`, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /attachment; filename="coros-workout-.*\.samplepack\.json"/);
  const pack = await response.json();
  assert.deepEqual(pack.samples.map(sample => sample.tool), ['queryActivitySummary', 'queryActivityLapData', 'queryActivityDetail']);
  assert.ok(pack.samples.every(sample => sample.ok));
  assert.deepEqual(client.calls.map(call => call.name), ['queryActivitySummary', 'queryActivityLapData', 'queryActivityDetail']);

  assert.equal((await fetch(`${base}/api/activities/999/sample`, { headers: { cookie } })).status, 404);
  client.failOnCall = client.calls.length + 1;
  const failed = await fetch(`${base}/api/activities/${target.label_id}/sample`, { headers: { cookie } });
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).code, 'coros_unreachable');
});

test('the charting library is served from this app', async t => {
  const { base, close } = await served();
  t.after(close);
  const response = await fetch(`${base}/vendor/chart.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /javascript/);
  assert.match(await response.text(), /Chart\.js v4/);
});
