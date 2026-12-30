// The over-reaching rules: one test per rule and per way of combining them. Made-up numbers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusFor, replay, rank, worst } from '../src/status.js';
import { THRESHOLDS } from '../config/thresholds.js';
import { addDays } from '../src/metrics.js';

const today = '2030-06-30';   // a Sunday

// A calm ten weeks: an hour's run on Monday, Wednesday, Friday and Saturday; steady readings.
function calm() {
  const activities = [];
  const daily = [];
  let id = 1;
  for (let back = 69; back >= 0; back -= 1) {
    const day = addDays(today, -back);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if ([1, 3, 5, 6].includes(weekday)) activities.push({ label_id: String(id++), sport_type: 100, local_date: day, duration_s: 3600 });
    daily.push({
      day, hrv_avg: 58 + (back % 5), test_rhr: 50 + (back % 3), sleep_asleep_min: 430 + (back % 4) * 5,
      load_7d: 80, load_6w: 80, load_ratio: 1.0,
    });
  }
  return { activities, daily };
}
const lastDays = (data, count, change) => ({
  ...data,
  daily: data.daily.map(row => (row.day > addDays(today, -count) ? { ...row, ...change } : row)),
});
const check = (status, key) => status.checks.find(entry => entry.key === key);
const add = (data, day, sport_type, minutes) => ({
  ...data, activities: [...data.activities, { label_id: `x${day}${sport_type}${minutes}`, sport_type, local_date: day, duration_s: minutes * 60 }],
});

test('a calm stretch is green, with every check listed', () => {
  const status = statusFor(today, calm());
  assert.equal(status.level, 'green');
  assert.deepEqual(status.reasons, []);
  assert.deepEqual(status.checks.map(entry => entry.key), ['loadRatio', 'time', 'hrv', 'rhr', 'sleep', 'noRest']);
  assert.ok(status.checks.every(entry => entry.state === 'ok'), JSON.stringify(status.checks));
});

// ── Load ────────────────────────────────────────────────────────────────────

test('load ratio: yellow above 1.3, red above 1.5, and not at exactly the line', () => {
  const at = ratio => statusFor(today, lastDays(calm(), 1, { load_ratio: ratio }));
  assert.equal(check(at(1.3), 'loadRatio').state, 'ok');
  assert.equal(at(1.31).level, 'yellow');
  assert.equal(check(at(1.5), 'loadRatio').state, 'yellow');
  assert.equal(at(1.51).level, 'red');
  assert.match(check(at(1.42), 'loadRatio').text, /1\.42 times your long-term load, above 1\.3/);
});

test('load ratio: a reading up to three days old is used; an older one is not', () => {
  const data = calm();
  const stale = days => ({
    ...data, daily: data.daily.map(row => {
      if (row.day > addDays(today, -days)) return { ...row, load_ratio: null };
      return row.day === addDays(today, -days) ? { ...row, load_ratio: 1.6 } : row;
    }),
  });
  assert.equal(check(statusFor(today, stale(3)), 'loadRatio').state, 'red');
  assert.equal(check(statusFor(today, stale(4)), 'loadRatio').state, 'unknown');
  assert.equal(statusFor(today, stale(4)).level, 'green', 'no reading is not bad news');
});

test('training time: 25% above the 4-week average is yellow, 50% is red', () => {
  // The calm week holds 4 hours. Extra time on rest days this week:
  const withExtra = minutes => add(calm(), addDays(today, -5), 100, minutes);   // Tuesday
  assert.equal(check(statusFor(today, withExtra(59)), 'time').state, 'ok');
  const yellow = statusFor(today, withExtra(60));
  assert.equal(check(yellow, 'time').state, 'yellow');
  assert.match(check(yellow, 'time').text, /5h 00m in the last 7 days, 25% above your 4-week average of 4h 00m/);
  assert.equal(yellow.level, 'yellow');
  assert.equal(check(statusFor(today, withExtra(119)), 'time').state, 'yellow');
  const red = statusFor(today, withExtra(120));
  assert.equal(check(red, 'time').state, 'red');
  assert.equal(red.level, 'red');
});

test('training time is not judged on very little training or before five weeks of history', () => {
  const light = { activities: [], daily: calm().daily };
  for (let back = 69; back >= 0; back -= 7) light.activities.push({ label_id: `l${back}`, sport_type: 100, local_date: addDays(today, -back), duration_s: 1800 });
  const jump = add(light, today, 100, 100);   // 30 minutes a week, then 100 more: a big jump on a tiny base
  assert.equal(check(statusFor(today, jump), 'time').state, 'ok');

  const young = calm();
  young.activities = young.activities.filter(row => row.local_date > addDays(today, -30));
  young.daily = young.daily.filter(row => row.day > addDays(today, -30));
  assert.equal(check(statusFor(today, add(young, today, 100, 300)), 'time').state, 'unknown');
});

test('one sport can be flagged on its own while the total is steady', () => {
  // Swap this week's four runs for cycling: the total is unchanged, cycling has jumped from nothing.
  const data = calm();
  const swapped = { ...data, activities: data.activities.map(row => (row.local_date > addDays(today, -7) ? { ...row, sport_type: 200 } : row)) };
  assert.equal(check(statusFor(today, swapped), 'time:bike'), undefined, 'a sport with no history has nothing to compare with');

  // An hour of climbing a week for ten weeks, then three hours this week.
  let climber = calm();
  for (let week = 1; week <= 9; week += 1) climber = add(climber, addDays(today, -7 * week - 2), 801, 60);
  climber = add(add(add(climber, addDays(today, -6), 801, 60), addDays(today, -3), 801, 60), addDays(today, -1), 801, 60);
  const status = statusFor(today, climber);
  assert.equal(check(status, 'time:climb').state, 'red');
  assert.match(check(status, 'time:climb').text, /Climbing: 3h 00m in the last 7 days, 200% above your 4-week average of 1h 00m/);
  assert.equal(status.level, 'red');
});

// ── Recovery ────────────────────────────────────────────────────────────────

test('HRV: a 7-day average below the normal range is a recovery flag (yellow on its own)', () => {
  const status = statusFor(today, lastDays(calm(), 7, { hrv_avg: 44 }));
  assert.equal(check(status, 'hrv').state, 'yellow');
  assert.match(check(status, 'hrv').text, /HRV: 7-day average 44 ms, below your normal range of/);
  assert.equal(status.level, 'yellow');
  assert.equal(check(statusFor(today, lastDays(calm(), 7, { hrv_avg: 80 })), 'hrv').state, 'ok', 'above the range is not a flag');
});

test('resting heart rate: a 7-day average above the normal range is a recovery flag', () => {
  const status = statusFor(today, lastDays(calm(), 7, { test_rhr: 60 }));
  assert.equal(check(status, 'rhr').state, 'yellow');
  assert.equal(status.level, 'yellow');
  assert.equal(check(statusFor(today, lastDays(calm(), 7, { test_rhr: 44 })), 'rhr').state, 'ok', 'below the range is not a flag');
});

test('sleep: three of the last five nights under six hours is a recovery flag', () => {
  const short = nights => {
    const data = calm();
    return { ...data, daily: data.daily.map(row => (nights.includes(row.day) ? { ...row, sleep_asleep_min: 359 } : row)) };
  };
  const two = statusFor(today, short([today, addDays(today, -2)]));
  assert.equal(check(two, 'sleep').state, 'ok');
  const three = statusFor(today, short([today, addDays(today, -2), addDays(today, -4)]));
  assert.equal(check(three, 'sleep').state, 'yellow');
  assert.match(check(three, 'sleep').text, /3 of the last 5 nights were under 6 hours/);
  assert.equal(three.level, 'yellow');
  assert.equal(check(statusFor(today, short([addDays(today, -5), addDays(today, -6), addDays(today, -7)])), 'sleep').state, 'ok', 'older nights do not count');

  const exactly = calm();
  exactly.daily = exactly.daily.map(row => (row.day > addDays(today, -5) ? { ...row, sleep_asleep_min: 360 } : row));
  assert.equal(check(statusFor(today, exactly), 'sleep').state, 'ok', 'six hours exactly is not short');
});

test('recovery signals without readings are unknown, never flagged', () => {
  const status = statusFor(today, lastDays(calm(), 7, { hrv_avg: null, test_rhr: null, sleep_asleep_min: null, sleep_total_min: null }));
  for (const key of ['hrv', 'rhr', 'sleep']) assert.equal(check(status, key).state, 'unknown');
  assert.equal(status.level, 'green');
});

// ── Patterns ────────────────────────────────────────────────────────────────

test('ten active days in a row is yellow; nine is not; a rest day resets it', () => {
  const streak = days => {
    let data = calm();
    data.activities = data.activities.filter(row => row.local_date < addDays(today, -20));   // nothing else in the last three weeks
    for (let back = 0; back < days; back += 1) data = add(data, addDays(today, -back), 402, 10);   // ten minutes of strength
    return data;
  };
  assert.equal(check(statusFor(today, streak(9)), 'noRest').state, 'ok');
  const ten = statusFor(today, streak(10));
  assert.equal(check(ten, 'noRest').state, 'yellow');
  assert.match(check(ten, 'noRest').text, /10 active days in a row without a rest day/);
  assert.equal(ten.level, 'yellow');
  assert.equal(THRESHOLDS.noRestDays.yellow, 10);
});

test('a day still in progress does not end a run of active days; a finished one does', () => {
  let data = calm();
  data.activities = data.activities.filter(row => row.local_date !== today);
  for (let back = 1; back <= 10; back += 1) data = add(data, addDays(today, -back), 402, 10);
  assert.equal(check(statusFor(today, data, { inProgress: true }), 'noRest').state, 'yellow');
  assert.equal(check(statusFor(today, data, { inProgress: false }), 'noRest').state, 'ok');
});

test('climbing three days in a row is yellow; two is not', () => {
  const climbs = days => {
    let data = calm();
    for (let back = 0; back < days; back += 1) data = add(data, addDays(today, -back), 801, 20);
    return data;
  };
  assert.equal(check(statusFor(today, climbs(2)), 'climbing'), undefined);
  const three = statusFor(today, climbs(3));
  assert.equal(check(three, 'climbing').state, 'yellow');
  assert.equal(three.level, 'yellow');
});

// ── Combining ───────────────────────────────────────────────────────────────

test('red when a load signal is yellow and a recovery flag is up', () => {
  const status = statusFor(today, lastDays(lastDays(calm(), 7, { hrv_avg: 44 }), 1, { load_ratio: 1.35 }));
  assert.equal(status.level, 'red');
  assert.equal(status.because, 'Load is up and recovery is down at the same time.');
  assert.deepEqual(status.reasons.map(reason => reason.key), ['loadRatio', 'hrv']);
});

test('red when all three recovery flags are up, yellow with two', () => {
  const two = lastDays(calm(), 7, { hrv_avg: 44, test_rhr: 60 });
  assert.equal(statusFor(today, two).level, 'yellow');
  const three = lastDays(two, 5, { sleep_asleep_min: 300 });
  const status = statusFor(today, three);
  assert.equal(status.level, 'red');
  assert.equal(status.because, 'HRV, resting heart rate and sleep are all off at once.');
});

test('a pattern with a recovery flag stays yellow: only load makes that combination red', () => {
  let data = lastDays(calm(), 7, { hrv_avg: 44 });
  for (let back = 0; back < 3; back += 1) data = add(data, addDays(today, -back), 801, 5);
  const status = statusFor(today, data);
  assert.equal(check(status, 'climbing').state, 'yellow');
  assert.equal(status.level, 'yellow');
});

test('levels are ordered green, yellow, red', () => {
  assert.ok(rank('green') < rank('yellow') && rank('yellow') < rank('red'));
  assert.equal(worst(['green', 'red', 'yellow']), 'red');
  assert.equal(worst([]), 'green');
});

test('with nothing stored, the status is green and says it has no data', () => {
  const status = statusFor(today, { activities: [], daily: [] });
  assert.equal(status.level, 'green');
  assert.equal(status.hasData, false);
});

test('today can be later than the last stored day', () => {
  const data = calm();
  const tomorrow = addDays(today, 1);
  const status = statusFor(tomorrow, data, { inProgress: true });
  assert.equal(status.level, 'green');
  assert.equal(check(status, 'hrv').state, 'ok', 'the 7-day average still has six readings');
});

// ── Replay ──────────────────────────────────────────────────────────────────

test('the replay gives each week its worst day and what was flagged', () => {
  // A hard week three weeks ago: ratio 1.6 on its Wednesday to Friday.
  const data = calm();
  const hard = [addDays(today, -18), addDays(today, -17), addDays(today, -16)];   // Wed to Fri
  data.daily = data.daily.map(row => (hard.includes(row.day) ? { ...row, load_ratio: 1.6 } : row));
  const result = replay({ ...data, today });
  assert.equal(result.weeks[0].start, addDays(today, -6), 'newest week first, starting on its Monday');
  const week = result.weeks.find(entry => entry.start === addDays(today, -20));
  assert.equal(week.level, 'red');
  assert.deepEqual(week.days, { green: 4, yellow: 0, red: 3 });
  assert.deepEqual(week.reasons, [{ key: 'loadRatio', name: 'Load ratio', days: 3, worst: 'red' }]);
  assert.equal(result.totals.red, 1);
  assert.equal(result.totals.green, result.weeks.length - 1);
  assert.deepEqual(replay({ activities: [], daily: [], today }).weeks, []);
});
