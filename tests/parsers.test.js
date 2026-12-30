import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ParseError, unwrap, minutes, clockSeconds, parseSportRecords, parseActivitySummary,
  parseDailyHealth, parseSleepOverview, parseSleepHrv, parseEvoLabHistory, parseRecoveryHistory,
} from '../src/coros/parsers.js';
import * as sample from './fixtures/responses.js';

test('text that arrives wrapped as a quoted string is unwrapped once', () => {
  assert.equal(unwrap('"Line one\\nLine two"'), 'Line one\nLine two');
  assert.equal(unwrap('Plain text'), 'Plain text');
  assert.equal(unwrap('{"source":"activityDetail"}'), '{"source":"activityDetail"}');
  assert.equal(unwrap('"not closed'), '"not closed');
});

test('durations are read in both of the forms Coros uses', () => {
  assert.equal(minutes('9h 43min'), 583);
  assert.equal(minutes('58 min'), 58);
  assert.equal(minutes('4h'), 240);
  assert.equal(minutes('0 min'), 0);
  assert.equal(minutes('7h 2min (incl. naps)'), 422);
  assert.equal(minutes('No data'), null);
  assert.equal(clockSeconds('1:34:28'), 5668);
  assert.equal(clockSeconds('36:25'), 2185);
  assert.equal(clockSeconds('soon'), null);
});

test('the activity list gives every activity with its id, sport, day, times and totals', () => {
  const { range, activities } = parseSportRecords(sample.sportRecords);
  assert.deepEqual(range, { start: '2030-03-04', end: '2030-03-10' });
  assert.equal(activities.length, 4);
  assert.deepEqual(activities[0], {
    labelId: '900000000000000004', sportType: 200, sportName: 'Cycling', date: '2030-03-10',
    startTs: 1899367200, endTs: 1899372000, durationS: 4800, distanceM: 30500,
    avgHr: 131, calories: 812, location: 'Lakeside Road Bike',
  });
  assert.equal(activities[1].durationS, 36 * 60 + 45);
  assert.equal(activities[1].distanceM, 7020);
});

test('an activity with no distance or time window (a climbing session) still comes through', () => {
  const climb = parseSportRecords(sample.sportRecords).activities[3];
  assert.equal(climb.sportName, 'Bouldering');
  assert.equal(climb.sportType, 801);
  assert.equal(climb.distanceM, null);
  assert.equal(climb.startTs, null);
  assert.equal(climb.durationS, 3910);
  assert.equal(climb.avgHr, 118);
});

test('activity ids stay as text, because they are too long to be safe as numbers', () => {
  const [first] = parseSportRecords(sample.sportRecords).activities;
  assert.equal(typeof first.labelId, 'string');
});

test('start coordinates are never read out of the activity list', () => {
  const text = JSON.stringify(parseSportRecords(sample.sportRecords));
  assert.doesNotMatch(text, /10\.000000|coordinates/i);
});

test('an activity list that does not match its own count is refused', () => {
  const cut = sample.asSent(JSON.parse(sample.sportRecords).split('\n3. Hike')[0]);
  assert.throws(() => parseSportRecords(cut), err => err instanceof ParseError && /says 4 records but 2/.test(err.message));
});

test('an activity with no id is refused instead of being skipped', () => {
  const broken = sample.asSent(JSON.parse(sample.sportRecords).replace('LabelId: 900000000000000003 | ', ''));
  assert.throws(() => parseSportRecords(broken), ParseError);
});

test('an empty activity list is empty, not an error', () => {
  const none = parseSportRecords(sample.asSent('Sport Records — 2030-01-01 to 2030-01-07 (0 records)\n========================'));
  assert.deepEqual(none.activities, []);
  assert.deepEqual(parseSportRecords(sample.asSent('No sport records found for this period.')).activities, []);
});

test('the activity summary gives training load, climb and training effect, and keeps every line', () => {
  const summary = parseActivitySummary(sample.activitySummary);
  assert.equal(summary.trainingLoad, 142);
  assert.equal(summary.elevGainM, 410);
  assert.equal(summary.elevLossM, 405);
  assert.equal(summary.aerobicTe, 3.2);
  assert.equal(summary.anaerobicTe, 0.8);
  assert.equal(summary.trainingFocus, 'Base');
  assert.equal(summary.fields['Max Speed'], '48.2 km/h');
  assert.equal(Object.keys(summary.fields).length, 13);
});

test('a summary without a training load reads as "not known", not zero', () => {
  const text = sample.asSent(JSON.parse(sample.activitySummary).replace('Training Load: 142\n', ''));
  assert.equal(parseActivitySummary(text).trainingLoad, null);
});

test('daily health gives each day, with "No data" and a missing night read as empty', () => {
  const { restingHr, days } = parseDailyHealth(sample.dailyHealth);
  assert.equal(restingHr, 52);
  assert.deepEqual(days.map(day => day.date), ['2030-03-10', '2030-03-09', '2030-03-08']);

  const [today, yesterday] = days;
  assert.equal(today.steps, 2104);
  assert.equal(today.exerciseMin, 80);
  assert.equal(today.testRhr, null);
  assert.equal(today.sleepTotalMin, null);
  assert.equal(today.sleepHrMin, null);

  assert.deepEqual(yesterday, {
    date: '2030-03-09', steps: 12480, calories: 980, exerciseMin: 37, floors: 21, stressAvg: 35,
    hrAvg: 70, hrMin: 48, hrMax: 171, testRhr: 54,
    sleepTotalMin: 485, sleepDeepMin: 100, sleepLightMin: 240, sleepRemMin: 115, sleepAwakeMin: 30,
    sleepHrAvg: 55, sleepHrMin: 47, sleepHrMax: 76,
  });
});

test('the sleep overview leaves out a night that Coros has not finished working out', () => {
  const { days } = parseSleepOverview(sample.sleepOverview);
  assert.deepEqual(days.map(day => day.date), ['2030-03-08', '2030-03-09']);
  assert.deepEqual(days[0], {
    date: '2030-03-08', sleepScore: 82, sleepDailyMin: 422, sleepAsleepMin: 402, sleepPeriodMin: 432,
    sleepAwakeCount: 2, sleepStart: '2030-03-07 23:05', sleepEnd: '2030-03-08 06:17', napsMin: 20,
  });
});

test('overnight HRV comes from the daily assessment, not the minute-by-minute readings', () => {
  const { days } = parseSleepHrv(sample.sleepHrv);
  assert.deepEqual(days, [
    { date: '2030-03-09', hrvAvg: 64, hrvStatus: 'Normal', hrvLow: 52, hrvHigh: 80, hrvBaseline: 66 },
    { date: '2030-03-08', hrvAvg: 49, hrvStatus: 'Low', hrvLow: 52, hrvHigh: 80, hrvBaseline: 66 },
  ]);
});

test('training load history gives a line per day, with fitness values only where Coros gives them', () => {
  const { days } = parseEvoLabHistory(sample.evoLabHistory);
  assert.equal(days.length, 4);
  assert.deepEqual(days[0], {
    date: '2030-03-10', load7d: 98, load6w: 70, loadRatio: 1.4,
    vo2max: null, runningLevel: null, thresholdPaceS: null, thresholdHr: null,
  });
  assert.deepEqual(days[1], {
    date: '2030-03-09', load7d: 90, load6w: 69, loadRatio: 1.3,
    vo2max: 51, runningLevel: 84.5, thresholdPaceS: 260, thresholdHr: 168,
  });
});

test('recovery history gives a percentage per day', () => {
  assert.deepEqual(parseRecoveryHistory(sample.recoveryHistory).days, [
    { date: '2030-03-10', recoveryPct: 62 }, { date: '2030-03-09', recoveryPct: 91 },
    { date: '2030-03-08', recoveryPct: 100 }, { date: '2030-03-07', recoveryPct: 84 },
  ]);
});

test('every parser refuses a response of the wrong kind instead of returning nothing', () => {
  const wrong = [
    [parseSportRecords, sample.dailyHealth],
    [parseActivitySummary, sample.recoveryHistory],
    [parseDailyHealth, sample.sleepOverview],
    [parseSleepOverview, sample.sleepHrv],
    [parseSleepHrv, sample.sleepOverview],
    [parseEvoLabHistory, sample.evoLabNow],
    [parseRecoveryHistory, sample.recoveryNow],
    [parseEvoLabHistory, sample.asSent('<html><body>Service unavailable</body></html>')],
  ];
  for (const [parse, text] of wrong) {
    assert.throws(() => parse(text), err => err instanceof ParseError && err.code === 'parse_error', parse.name);
  }
});

test('the made-up samples hold no real-looking account details', () => {
  const everything = Object.values(sample).filter(value => typeof value === 'string').join('\n');
  assert.doesNotMatch(everything, /@|Bluetooth|Serial/i);
  for (const [, id] of everything.matchAll(/LabelId: (\d+)/g)) assert.match(id, /^9000000000000000\d\d$/);
});
