// The over-reaching rules: one test per rule and per way of combining them. Made-up numbers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusFor, replay, rank, worst, isRecovery } from '../src/status.js';
import { THRESHOLDS } from '../config/thresholds.js';
import { addDays } from '../src/metrics.js';

const today = '2030-06-30';   // a Sunday

// A calm ten weeks: an hour's easy run on Monday, Wednesday, Friday and Saturday (ten minutes in
// heart-rate zone 1, fifty in zone 2); steady readings.
function calm() {
  const activities = [];
  const daily = [];
  let id = 1;
  for (let back = 69; back >= 0; back -= 1) {
    const day = addDays(today, -back);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if ([1, 3, 5, 6].includes(weekday)) {
      activities.push({ label_id: String(id++), sport_type: 100, local_date: day, duration_s: 3600, hr_zone_s: [600, 3000, 0, 0, 0, 0] });
    }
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
  assert.deepEqual(status.checks.map(entry => entry.key), ['loadRatio', 'hrv', 'rhr', 'sleep', 'time', 'noRest', 'intensity']);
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

test('training time: double the 4-week average is yellow, and never red on its own', () => {
  // The calm week holds 4 hours. Extra time on a rest day this week:
  const withExtra = minutes => add(calm(), addDays(today, -5), 100, minutes);   // Tuesday
  assert.equal(check(statusFor(today, withExtra(239)), 'time').state, 'ok');
  const yellow = statusFor(today, withExtra(240));
  assert.equal(check(yellow, 'time').state, 'yellow');
  assert.match(check(yellow, 'time').text, /8h 00m of training in the last 7 days, 100% above your 4-week average of 4h 00m/);
  assert.equal(yellow.level, 'yellow');
  assert.equal(statusFor(today, withExtra(900)).level, 'yellow', 'however large the jump');
  assert.equal(THRESHOLDS.trainingTime.yellowPct, 100);
});

test('training time with a recovery flag stays yellow: only the load ratio leads to red', () => {
  const data = lastDays(add(calm(), addDays(today, -5), 100, 300), 8, { hrv_avg: 30 });
  const status = statusFor(today, data);
  assert.deepEqual(status.reasons.map(reason => reason.key).sort(), ['hrv', 'time']);
  assert.equal(status.level, 'yellow');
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

// ── Recovery sessions ───────────────────────────────────────────────────────

const session = (day, minutes, load, sport_type = 104) => ({
  label_id: `s${day}${minutes}${load}`, sport_type, local_date: day, duration_s: minutes * 60, training_load: load,
});

test('a session Coros scores lightly is recovery; a harder, longer or unscored one is training', () => {
  assert.equal(isRecovery(session(today, 90, 30)), true, 'an easy hike: 20 an hour');
  assert.equal(isRecovery(session(today, 60, 40)), true, 'exactly at the line');
  assert.equal(isRecovery(session(today, 60, 41)), false, 'too much for its length');
  assert.equal(isRecovery(session(today, 240, 80)), false, 'gentle but long: too much in all');
  assert.equal(isRecovery(session(today, 60, null)), false, 'not scored by Coros yet');
  assert.equal(isRecovery({ ...session(today, 60, 10), training_load: undefined }), false);
  assert.equal(isRecovery(session(today, 0, 0)), false, 'no length to judge by');
  assert.deepEqual(THRESHOLDS.recovery, { maxLoadPerHour: 40, maxLoad: 60 });
});

test('recovery sessions are left out of training time', () => {
  // Five hours of easy hiking on top of the calm week's four hours of running.
  let data = calm();
  for (const back of [1, 3, 5]) data = { ...data, activities: [...data.activities, session(addDays(today, -back), 100, 25)] };
  const status = statusFor(today, data);
  assert.equal(check(status, 'time').state, 'ok');
  assert.match(check(status, 'time').text, /^4h 00m of training in the last 7 days/);

  // The same hours as trail runs do count.
  let hard = calm();
  for (const back of [1, 3, 5]) hard = { ...hard, activities: [...hard.activities, session(addDays(today, -back), 100, 150)] };
  assert.equal(check(statusFor(today, hard), 'time').state, 'yellow');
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

test('ten training days in a row is yellow; nine is not', () => {
  const streak = days => {
    let data = calm();
    data.activities = data.activities.filter(row => row.local_date < addDays(today, -20));   // nothing else in the last three weeks
    for (let back = 0; back < days; back += 1) data = add(data, addDays(today, -back), 402, 10);   // ten minutes, not scored yet
    return data;
  };
  assert.equal(check(statusFor(today, streak(9)), 'noRest').state, 'ok');
  const ten = statusFor(today, streak(10));
  assert.equal(check(ten, 'noRest').state, 'yellow');
  assert.match(check(ten, 'noRest').text, /10 training days in a row without a rest or recovery day/);
  assert.equal(ten.level, 'yellow');
  assert.equal(THRESHOLDS.noRestDays.yellow, 10);
});

test('a day with only a recovery session counts as a rest day', () => {
  const run = recoveryDay => {
    const data = calm();
    data.activities = data.activities.filter(row => row.local_date < addDays(today, -20));
    for (let back = 0; back < 12; back += 1) {
      const day = addDays(today, -back);
      data.activities.push(back === recoveryDay ? session(day, 60, 15) : session(day, 60, 110, 100));
    }
    return statusFor(today, data);
  };
  assert.match(check(run(-1), 'noRest').text, /12 training days in a row/);
  const broken = run(4);   // an easy hike five days ago
  assert.equal(check(broken, 'noRest').state, 'ok');
  assert.match(check(broken, 'noRest').text, /^4 training days in a row/);
});

test('a climb counts as climbing however lightly Coros scores it', () => {
  let data = calm();
  for (const back of [0, 1, 2]) data = { ...data, activities: [...data.activities, session(addDays(today, -back), 60, 5, 801)] };
  assert.equal(check(statusFor(today, data), 'climbing').state, 'yellow');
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

// ── Hard zones ──────────────────────────────────────────────────────────────

// The calm weeks with the last 7 days' four runs given these zone times instead.
const zonesLately = (zones, data = calm()) => ({
  ...data,
  activities: data.activities.map(row => (row.local_date > addDays(today, -7) ? { ...row, hr_zone_s: zones } : row)),
});

test('hard zones: more than half of the last 7 days in zone 3 and above is yellow; exactly half is not', () => {
  const half = statusFor(today, zonesLately([0, 1800, 1200, 600, 0, 0]));
  assert.equal(check(half, 'intensity').state, 'ok');
  assert.equal(half.level, 'green');
  assert.match(check(half, 'intensity').text, /^50% of your workout time in the last 7 days was in zone 3 and above \(2h 00m of 4h 00m; flagged above 50%\)/);
  assert.deepEqual(half.intensity, { totalS: 14400, hardS: 7200, pct: 50 });

  const over = statusFor(today, zonesLately([0, 1790, 1200, 610, 0, 0]));
  assert.equal(check(over, 'intensity').state, 'yellow');
  assert.equal(over.level, 'yellow', 'yellow by itself, never red');
  assert.equal(over.because, null);
  assert.match(check(over, 'intensity').text, /^51% .* more than 50%\.$/, 'a share just over the line never reads as 50%');
  assert.deepEqual(over.reasons.map(reason => [reason.key, reason.kind, reason.state]), [['intensity', 'intensity', 'yellow']]);
  assert.equal(over.levelWithoutIntensity, 'green');
});

test('hard zones are not judged on under 90 minutes, and are unknown without any zone times', () => {
  // Only the last run has zone times: 80 minutes, all of it hard.
  const data = calm();
  const lastRun = data.activities[data.activities.length - 1].label_id;
  const little = {
    ...data,
    activities: data.activities.map(row => (row.local_date > addDays(today, -7)
      ? { ...row, hr_zone_s: row.label_id === lastRun ? [0, 0, 0, 4800, 0, 0] : null } : row)),
  };
  assert.equal(check(statusFor(today, little), 'intensity').state, 'ok');
  assert.match(check(statusFor(today, little), 'intensity').text, /1h 20m .* too little to judge/);
  assert.equal(statusFor(today, little).intensity, null);

  const none = statusFor(today, zonesLately(null));
  assert.equal(check(none, 'intensity').state, 'unknown');
  assert.equal(none.level, 'green', 'missing data is not bad news');

  const enough = { ...little, activities: little.activities.map(row => (row.label_id === lastRun ? { ...row, hr_zone_s: [0, 0, 0, 5400, 0, 0] } : row)) };
  assert.equal(check(statusFor(today, enough), 'intensity').state, 'yellow', '90 minutes is enough');
});

test('hard zones count easy time from recovery sessions, which balances the hard time', () => {
  const hard = zonesLately([0, 1500, 1500, 600, 0, 0]);   // 58% hard
  assert.equal(statusFor(today, hard).level, 'yellow');
  // A two-hour easy hike, scored lightly by Coros: not training, but easy time all the same.
  const hike = { label_id: 'hike', sport_type: 104, local_date: addDays(today, -1), duration_s: 7200, training_load: 20, hr_zone_s: [7200, 0, 0, 0, 0, 0] };
  const balanced = statusFor(today, { ...hard, activities: [...hard.activities, hike] });
  assert.equal(check(balanced, 'intensity').state, 'ok');
  assert.match(check(balanced, 'intensity').text, /^38% /);
});

test('hard zones with a yellow load ratio is red; with a recovery flag or a pattern it stays yellow', () => {
  const hard = zonesLately([0, 600, 1800, 1200, 0, 0]);
  const withLoad = statusFor(today, lastDays(hard, 1, { load_ratio: 1.4 }));
  assert.equal(withLoad.level, 'red');
  assert.equal(withLoad.because, 'Load is up while most of your training is in the hard zones.');
  assert.equal(withLoad.levelWithoutIntensity, 'yellow');

  const withHrv = statusFor(today, lastDays(hard, 7, { hrv_avg: 40 }));
  assert.deepEqual([withHrv.level, check(withHrv, 'hrv').state, check(withHrv, 'intensity').state], ['yellow', 'yellow', 'yellow']);
});

test('the hard-zone rule can be switched off in the thresholds', () => {
  const { intensity, ...rest } = THRESHOLDS;
  assert.deepEqual(intensity, { hardSharePct: 50, minMinutes: 90, days: 7 });
  const data = zonesLately([0, 0, 3600, 0, 0, 0]);
  const engine = replay({ ...data, today, thresholds: rest });
  assert.equal(engine.totals.yellow, 0);
  assert.equal(engine.intensityChanged, 0);
});

// ── Replay ──────────────────────────────────────────────────────────────────

test('the replay marks the weeks the hard-zone rule changed', () => {
  // Three weeks ago every run was hard; the ratio was also yellow that Friday.
  const data = calm();
  const from = addDays(today, -20);   // that week's Monday
  const to = addDays(today, -14);
  data.activities = data.activities.map(row => (row.local_date >= from && row.local_date <= to ? { ...row, hr_zone_s: [0, 600, 2400, 600, 0, 0] } : row));
  const plain = replay({ ...data, today });
  const week = plain.weeks.find(entry => entry.start === from);
  assert.deepEqual([week.level, week.levelWithoutIntensity], ['yellow', 'green']);
  assert.deepEqual(week.reasons.map(reason => reason.name), ['Hard zones']);
  // The 7-day window carries the hard week into the days after it.
  assert.ok(plain.intensityChanged >= 1 && plain.intensityChanged <= 2);
  assert.equal(plain.weeks.filter(entry => entry.level !== 'green').length, plain.intensityChanged);
  assert.equal(plain.weeks[0].levelWithoutIntensity, 'green');

  data.daily = data.daily.map(row => (row.day === addDays(today, -16) ? { ...row, load_ratio: 1.4 } : row));
  const both = replay({ ...data, today }).weeks.find(entry => entry.start === from);
  assert.deepEqual([both.level, both.levelWithoutIntensity], ['red', 'yellow']);
});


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
