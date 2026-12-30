// Normal ranges, 7-day averages and the recovery screen's data. Every number is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createDb } from '../src/db.js';
import {
  normalRanges, movingAverage, againstRange, buildRecovery, addDays,
  BASELINE_DAYS, BASELINE_MIN_READINGS,
} from '../src/metrics.js';

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, message || `${actual} is not ${expected}`);

// ── Normal range ────────────────────────────────────────────────────────────

test('the normal range is the average of the previous days, plus and minus one standard deviation', () => {
  // 2, 4, 4, 4, 5, 5, 7, 9: average 5, standard deviation (n - 1) = sqrt(32 / 7).
  const values = [2, 4, 4, 4, 5, 5, 7, 9, 100];
  const ranges = normalRanges(values, { days: 60, min: 8 });
  assert.equal(ranges[7], null, 'seven earlier readings are not yet enough');
  close(ranges[8].mean, 5);
  close(ranges[8].low, 5 - Math.sqrt(32 / 7));
  close(ranges[8].high, 5 + Math.sqrt(32 / 7));
});

test('the day itself is not part of its own normal range', () => {
  const values = [...Array(20).fill(50), 500];
  const [range] = normalRanges(values, { days: 60, min: 14 }).slice(-1);
  assert.deepEqual(range, { mean: 50, low: 50, high: 50 });
});

test('only the previous 60 days count', () => {
  const values = [...Array(40).fill(100), ...Array(BASELINE_DAYS).fill(60), 60];
  const ranges = normalRanges(values);
  assert.equal(ranges[ranges.length - 1].mean, 60, 'the older, higher readings have dropped out');
  assert.ok(ranges[45].mean > 60, 'while they were inside the window they counted');
});

test('missing nights are skipped, not counted as zero', () => {
  const values = [];
  for (let index = 0; index < 40; index += 1) values.push(index % 2 === 0 ? 60 : null);   // 20 readings of 60
  values.push(60);
  const [range] = normalRanges(values).slice(-1);
  assert.deepEqual(range, { mean: 60, low: 60, high: 60 });
});

test('there is no normal range in the first weeks, until 14 readings exist', () => {
  const values = Array.from({ length: 30 }, (unused, index) => 50 + (index % 5));
  const ranges = normalRanges(values);
  assert.ok(ranges.slice(0, BASELINE_MIN_READINGS).every(range => range === null));
  assert.ok(ranges[BASELINE_MIN_READINGS] !== null, 'the fifteenth day has fourteen earlier readings');

  // Fourteen calendar days are not enough when some nights are missing.
  const gappy = values.map((value, index) => (index % 3 === 0 ? null : value));
  assert.equal(normalRanges(gappy)[BASELINE_MIN_READINGS], null);
  assert.ok(normalRanges(gappy)[22] !== null);
  assert.deepEqual(normalRanges([]), []);
});

// ── 7-day average ───────────────────────────────────────────────────────────

test('the 7-day average covers the seven days ending on that day, skipping missing ones', () => {
  const values = [10, 20, 30, 40, 50, 60, 70, 80];
  const average = movingAverage(values);
  assert.deepEqual(average.slice(0, 3), [null, null, 20], 'fewer than three readings give no average');
  assert.equal(average[6], 40);
  assert.equal(average[7], 50, 'the first day has dropped out');
  assert.deepEqual(movingAverage([10, null, null, 40, null, 60, null]).slice(-2), [(10 + 40 + 60) / 3, (10 + 40 + 60) / 3]);
  assert.equal(movingAverage([null, null, null, null, null, null, null, 5, 6])[8], null);
});

test('a value is placed below, within or above a range', () => {
  const range = { mean: 50, low: 45, high: 55 };
  assert.equal(againstRange(44.9, range), 'below');
  assert.equal(againstRange(45, range), 'within');
  assert.equal(againstRange(55, range), 'within');
  assert.equal(againstRange(55.1, range), 'above');
  assert.equal(againstRange(null, range), null);
  assert.equal(againstRange(50, null), null);
});

// ── The recovery screen ─────────────────────────────────────────────────────

const today = '2030-06-30';
// A steady stretch, then a hard last week: HRV falls and resting heart rate rises.
function madeUpRows(count = 120) {
  const rows = [];
  for (let back = count - 1; back >= 0; back -= 1) {
    const hard = back < 7;
    const wobble = (back * 7) % 5;   // 0 to 4
    rows.push({
      day: addDays(today, -back),
      hrv_avg: (hard ? 44 : 58) + wobble,
      test_rhr: back % 9 === 0 && !hard ? null : (hard ? 58 : 49) + (wobble % 3),
      sleep_asleep_min: back % 11 === 0 ? null : 420 + wobble * 6,
      sleep_total_min: 400,
      stress_avg: 30 + wobble,
      load_7d: hard ? 120 : 80, load_6w: 82, load_ratio: hard ? 1.46 : 0.98,
    });
  }
  return rows;
}

test('the recovery screen flags a signal whose 7-day average has left its normal range on the worse side', () => {
  const page = buildRecovery(madeUpRows(), { today });
  assert.equal(page.hasData, true);
  assert.equal(page.days.length, 120, 'everything stored is shown');
  assert.equal(page.days[page.days.length - 1], today);
  assert.deepEqual(page.signals.map(signal => signal.key), ['hrv', 'rhr', 'sleep', 'stress']);
  for (const signal of page.signals) {
    for (const list of [signal.values, signal.average, signal.low, signal.high]) assert.equal(list.length, page.days.length);
  }

  const [hrv, rhr, sleep, stress] = page.signals;
  assert.equal(hrv.now.state, 'below');
  assert.equal(hrv.now.watch, true);
  assert.equal(rhr.now.state, 'above');
  assert.equal(rhr.now.watch, true);
  assert.equal(sleep.now.state, 'within');
  assert.equal(sleep.now.watch, false);
  assert.equal(stress.now.watch, false);
  assert.equal(hrv.low[0], null, 'no normal range on the first stored day');
  assert.ok(hrv.low[BASELINE_MIN_READINGS] !== null);
  assert.deepEqual(hrv.now.latest, { day: today, value: 44 });

  assert.equal(page.load.short.length, page.days.length);
  assert.deepEqual(page.load.now, { day: today, short: 120, long: 82, ratio: 1.46 });
});

test('a signal above its range on the harmless side is not flagged', () => {
  const rows = madeUpRows().map((row, index, all) => (index >= all.length - 7 ? { ...row, hrv_avg: 80, sleep_asleep_min: 520 } : row));
  const [hrv, , sleep] = buildRecovery(rows, { today }).signals;
  assert.equal(hrv.now.state, 'above');
  assert.equal(hrv.now.watch, false);
  assert.equal(sleep.now.state, 'above');
  assert.equal(sleep.now.watch, false);
});

test('sleep falls back to the stage total when the time asleep is missing; other gaps stay empty', () => {
  const page = buildRecovery(madeUpRows(), { today });
  const sleep = page.signals.find(signal => signal.key === 'sleep');
  const rhr = page.signals.find(signal => signal.key === 'rhr');
  const index = page.days.indexOf(addDays(today, -11));
  assert.equal(sleep.values[index], 400);
  assert.equal(rhr.values[page.days.indexOf(addDays(today, -9))], null);
  assert.equal(rhr.readings, page.days.length - rhr.values.filter(value => value === null).length);
});

test('with only a few weeks stored, everything is shown and the normal range starts when there is enough to go on', () => {
  const page = buildRecovery(madeUpRows(20), { today });
  assert.equal(page.days.length, 20);
  const hrv = page.signals[0];
  assert.ok(hrv.low.slice(0, BASELINE_MIN_READINGS).every(value => value === null));
  assert.ok(hrv.low[BASELINE_MIN_READINGS] !== null);
  assert.ok(hrv.values.every(value => value !== null));
});

test('days missing from storage, days after today and an empty store are handled', () => {
  const rows = madeUpRows(40).filter((row, index) => index % 4 !== 1);
  rows.push({ day: addDays(today, 1), hrv_avg: 999 });
  const page = buildRecovery(rows, { today });
  assert.equal(page.days.length, 40, 'every calendar day has an entry');
  assert.ok(!page.signals[0].values.includes(999));
  assert.equal(page.signals[0].values.filter(value => value === null).length, 10);

  const empty = buildRecovery([], { today });
  assert.equal(empty.hasData, false);
  assert.deepEqual(empty.days, []);
  const noLoad = buildRecovery(madeUpRows(30).map(({ load_7d, load_6w, load_ratio, ...rest }) => rest), { today });
  assert.equal(noLoad.load, null);
  assert.equal(noLoad.hasData, true);
});

test('at most twelve months are shown, with the normal range ready from the first day', () => {
  const page = buildRecovery(madeUpRows(500), { today });
  assert.equal(page.days.length, 365);
  assert.equal(page.days[0], addDays(today, -364));
  assert.ok(page.signals[0].low[0] !== null);
});

// ── Route ───────────────────────────────────────────────────────────────────

test('the recovery address needs a session and answers from stored daily values', async t => {
  const ENV = { DASHBOARD_PASSWORD: 'made-up password', SESSION_SECRET: 'made-up secret that is long enough to use' };
  const db = createDb({});
  await db.upsertDaily(madeUpRows());
  const app = createApp({ env: ENV, db, now: () => Date.parse(`${today}T15:00:00Z`) });
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  assert.equal((await fetch(`${base}/api/recovery`)).status, 401);
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ENV.DASHBOARD_PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const page = await (await fetch(`${base}/api/recovery?today=${today}`, { headers: { cookie } })).json();
  assert.equal(page.ok, true);
  assert.equal(page.today, today);
  assert.equal(page.signals.length, 4);
  assert.equal(page.signals[0].now.state, 'below');
  assert.equal(page.load.now.short, 120);
});
