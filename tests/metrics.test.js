import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createMemoryDb } from '../src/db.js';
import { sportGroup, SPORT_GROUPS } from '../config/sports.js';
import {
  weekStart, addDays, isDay, resolveToday, clampTarget, dayStreaks, weeklyResults, weekStreaks,
  buildHome, buildCalendar, DEFAULT_WEEKLY_TARGET,
} from '../src/metrics.js';
import { STATE_SETTING } from '../src/sync.js';

// A made-up stored activity. Ids only need to be unique.
let nextId = 1;
const activity = (day, extra = {}) => ({
  label_id: String(nextId++), sport_type: 100, sport_name: 'Outdoor Run', local_date: day,
  start_ts: Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), 12) / 1000,
  duration_s: 1800, distance_m: 5000, avg_hr: 140, location: 'Riverside Run', training_load: 60, ...extra,
});
const days = (...list) => new Set(list);
const run = (from, length) => Array.from({ length }, (_, index) => addDays(from, index));

// ── Sport groups ────────────────────────────────────────────────────────────

test('every Coros sport lands in one of the five groups, and unknown ones in "Strength & other"', () => {
  assert.deepEqual(SPORT_GROUPS.map(group => group.key), ['run', 'trail', 'bike', 'climb', 'other']);
  assert.equal(sportGroup(100), 'run');
  assert.equal(sportGroup(103), 'run');
  assert.equal(sportGroup(102), 'trail');
  assert.equal(sportGroup(104), 'trail');
  assert.equal(sportGroup(200), 'bike');
  assert.equal(sportGroup(203), 'bike');
  assert.equal(sportGroup(801), 'climb');
  assert.equal(sportGroup(800), 'climb');
  assert.equal(sportGroup(402), 'other');
  assert.equal(sportGroup(300), 'other');
  assert.equal(sportGroup(98765), 'other');
  const codes = SPORT_GROUPS.flatMap(group => group.codes);
  assert.equal(new Set(codes).size, codes.length, 'no code is in two groups');
});

// ── Dates ───────────────────────────────────────────────────────────────────

test('weeks start on Monday, across month and year ends', () => {
  assert.equal(weekStart('2026-12-28'), '2026-12-28');   // a Monday
  assert.equal(weekStart('2027-01-03'), '2026-12-28');   // the Sunday that ends that week
  assert.equal(weekStart('2027-01-04'), '2027-01-04');
  assert.equal(weekStart('2028-03-01'), '2028-02-28');   // leap year: 29 February is in this week
  assert.equal(isDay('2026-02-30'), false);
  assert.equal(isDay('2026-2-3'), false);
  assert.equal(isDay('2028-02-29'), true);
});

test('today comes from the viewer\'s device when believable, else from the last sync', () => {
  const now = Date.UTC(2026, 11, 30, 2, 30);              // 02:30 UTC on 30 Dec = evening of 29 Dec in the US
  assert.equal(resolveToday('2026-12-29', '2026-12-28', now), '2026-12-29', 'the evening before, by the viewer\'s clock');
  assert.equal(resolveToday('2026-12-31', null, now), '2026-12-31', 'ahead of UTC');
  assert.equal(resolveToday('2026-11-01', '2026-12-29', now), '2026-12-29', 'a device with the wrong date is ignored');
  assert.equal(resolveToday('not a date', '2026-12-29', now), '2026-12-29');
  assert.equal(resolveToday(null, null, now), '2026-12-30');
  assert.equal(resolveToday(undefined, '2030-01-01', now), '2026-12-30', 'a sync date in the future is ignored');
});

// ── Day streaks ─────────────────────────────────────────────────────────────

test('a streak counts consecutive active days and runs across month and year ends', () => {
  const streak = dayStreaks(days(...run('2026-12-29', 5)), '2027-01-02');   // 29 Dec to 2 Jan
  assert.equal(streak.current.length, 5);
  assert.equal(streak.current.start, '2026-12-29');
  assert.deepEqual(streak.longest, { length: 5, start: '2026-12-29', end: '2027-01-02' });

  const february = dayStreaks(days(...run('2028-02-27', 4)), '2028-03-01');   // through 29 Feb
  assert.equal(february.current.length, 4);
});

test('two workouts in one day count as one active day', () => {
  const rows = [activity('2026-12-28'), activity('2026-12-28', { sport_type: 200 }), activity('2026-12-29')];
  const home = buildHome(rows, { today: '2026-12-29' });
  assert.equal(home.streak.current, 2);
  assert.equal(home.week.activeDays, 2);
  assert.equal(home.week.sessions, 3);
});

test('a rest day ends a streak', () => {
  const streak = dayStreaks(days('2026-12-20', '2026-12-21', '2026-12-22', '2026-12-24', '2026-12-25'), '2026-12-25');
  assert.equal(streak.current.length, 2);
  assert.equal(streak.longest.length, 3);
  assert.equal(streak.longest.end, '2026-12-22');
});

test('today does not break the streak until it is over', () => {
  const active = days('2026-12-27', '2026-12-28', '2026-12-29');
  assert.equal(dayStreaks(active, '2026-12-30').current.length, 3, 'nothing yet today: still 3');
  assert.equal(dayStreaks(active, '2026-12-30').activeToday, false);
  assert.equal(dayStreaks(active, '2026-12-31').current.length, 0, 'a whole day missed: the streak is over');
  assert.equal(dayStreaks(active, '2026-12-31').longest.length, 3);
});

test('with no activities there is no streak', () => {
  const streak = dayStreaks(days(), '2026-12-30');
  assert.deepEqual([streak.current.length, streak.longest.length], [0, 0]);
});

test('an activity dated after today (a clock set wrong) is not counted', () => {
  const home = buildHome([activity('2026-12-29'), activity('2027-06-01')], { today: '2026-12-30' });
  assert.equal(home.streak.current, 1);
  assert.equal(home.latest.day, '2026-12-29');
});

// ── Weekly targets ──────────────────────────────────────────────────────────

test('a week is on target when its active days reach the target', () => {
  // Week of Mon 14 Dec: 5 days. Week of 21 Dec: 4 days. Week of 28 Dec (in progress): 2 days.
  const active = days(...run('2026-12-14', 5), ...run('2026-12-21', 4), '2026-12-28', '2026-12-30');
  const weeks = weeklyResults(active, '2026-12-14', '2026-12-30', 5);
  assert.deepEqual(weeks.map(week => [week.start, week.activeDays, week.met, week.inProgress]), [
    ['2026-12-14', 5, true, false],
    ['2026-12-21', 4, false, false],
    ['2026-12-28', 2, false, true],
  ]);
  assert.deepEqual(weeklyResults(active, '2026-12-14', '2026-12-30', 4).map(week => week.met), [true, true, false]);
});

test('weeks on target count consecutive weeks; the week in progress helps but cannot hurt', () => {
  const week = (met, inProgress = false) => ({ met, inProgress });
  assert.deepEqual(weekStreaks([week(true), week(true), week(false, true)]), { current: 2, longest: 2 });
  assert.deepEqual(weekStreaks([week(true), week(true), week(true, true)]), { current: 3, longest: 3 });
  assert.deepEqual(weekStreaks([week(true), week(true), week(false), week(true), week(false, true)]), { current: 1, longest: 2 });
  assert.deepEqual(weekStreaks([week(true), week(false), week(false, true)]), { current: 0, longest: 1 });
  assert.deepEqual(weekStreaks([]), { current: 0, longest: 0 });
});

test('a first week that began before the data does is marked as not fully known', () => {
  const weeks = weeklyResults(days('2026-12-17'), '2026-12-17', '2026-12-30', 5);   // data starts on a Thursday
  assert.deepEqual(weeks.map(week => week.known), [false, true, true]);
});

test('a week that spans New Year is one week', () => {
  const active = days('2026-12-28', '2026-12-30', '2027-01-01', '2027-01-02', '2027-01-03');
  const [week] = weeklyResults(active, '2026-12-28', '2027-01-03', 5);
  assert.deepEqual([week.start, week.end, week.activeDays, week.met], ['2026-12-28', '2027-01-03', 5, true]);
});

test('the weekly target must be a whole number of days from 1 to 7', () => {
  assert.deepEqual([1, 5, 7].map(clampTarget), [1, 5, 7]);
  for (const bad of [0, 8, 2.5, '5', null, undefined, true, NaN]) assert.equal(clampTarget(bad), null);
});

// ── The home screen ─────────────────────────────────────────────────────────

test('the home screen shows this week against the target, day by day', () => {
  // Today is Wednesday 30 Dec 2026. Active Monday and Wednesday.
  const home = buildHome([activity('2026-12-28'), activity('2026-12-30'), activity('2026-12-26')], { today: '2026-12-30', target: 5 });
  assert.equal(home.week.start, '2026-12-28');
  assert.deepEqual(home.week.days.map(day => day.active), [true, false, true, false, false, false, false]);
  assert.deepEqual(home.week.days.map(day => day.isToday), [false, false, true, false, false, false, false]);
  assert.deepEqual(home.week.days.map(day => day.ahead), [false, false, false, true, true, true, true]);
  assert.deepEqual([home.week.activeDays, home.week.stillNeeded, home.week.met, home.week.reachable], [2, 3, false, true]);
  assert.equal(home.week.sessions, 2, 'last Saturday\'s run belongs to last week');
  assert.equal(home.target, 5);
});

test('the home screen says when this week\'s target can no longer be reached', () => {
  // Saturday 2 Jan 2027 with one active day so far: at most Saturday and Sunday are left.
  const home = buildHome([activity('2026-12-28')], { today: '2027-01-02', target: 5 });
  assert.deepEqual([home.week.stillNeeded, home.week.reachable], [4, false]);
  const close = buildHome(run('2026-12-28', 3).map(day => activity(day)), { today: '2027-01-02', target: 5 });
  assert.deepEqual([close.week.stillNeeded, close.week.reachable], [2, true]);
});

test('the latest workout and the totals by sport cover every sport group', () => {
  const rows = [
    activity('2026-12-29', { sport_type: 200, sport_name: 'Cycling', location: 'Lakeside Road Bike', duration_s: 5400, distance_m: 30000 }),
    activity('2026-12-29', { sport_type: 801, sport_name: 'Bouldering', location: null, duration_s: 3600, distance_m: null, start_ts: 1798600000 }),
    activity('2026-12-20', { sport_type: 104, sport_name: 'Hike', duration_s: 7200, distance_m: 8000 }),
    activity('2026-12-10', { duration_s: 1800, distance_m: 5000 }),
    activity('2026-12-12', { duration_s: 1800, distance_m: 5000 }),
    activity('2026-11-01', { sport_type: 402, sport_name: 'Strength' }),      // more than 4 weeks ago
  ];
  const home = buildHome(rows, { today: '2026-12-30' });

  assert.equal(home.latest.sport, 'climb');
  assert.equal(home.latest.title, 'Bouldering', 'with no place name, the sport name is the title');
  assert.equal(home.latest.distanceM, null);

  assert.deepEqual(home.recent.bySport.map(group => [group.key, group.sessions, group.durationS, group.activeDays]), [
    ['trail', 1, 7200, 1], ['bike', 1, 5400, 1], ['run', 2, 3600, 2], ['climb', 1, 3600, 1],
  ]);
  assert.deepEqual([home.recent.days, home.recent.sessions, home.recent.durationS], [28, 5, 19800]);
  assert.deepEqual(home.sports.map(sport => sport.key), ['run', 'trail', 'bike', 'climb', 'other']);
});

test('with nothing stored, the home screen is empty, not broken', () => {
  const home = buildHome([], { today: '2026-12-30' });
  assert.equal(home.hasData, false);
  assert.equal(home.latest, null);
  assert.deepEqual([home.streak.current, home.streak.longest, home.week.activeDays], [0, 0, 0]);
  assert.deepEqual(home.weeksOnTarget, { current: 0, longest: 0 });
  assert.deepEqual(home.recent.bySport, []);
  assert.equal(home.target, DEFAULT_WEEKLY_TARGET);
});

// ── The calendar ────────────────────────────────────────────────────────────

test('the calendar lists each day\'s activities in the order they happened', () => {
  const rows = [
    activity('2026-12-29', { start_ts: 2000, sport_type: 200, location: 'Evening ride' }),
    activity('2026-12-29', { start_ts: 1000, location: 'Morning run' }),
    activity('2026-12-27'),
  ];
  const calendar = buildCalendar(rows, { today: '2026-12-30', target: 2 });
  assert.deepEqual(Object.keys(calendar.days).sort(), ['2026-12-27', '2026-12-29']);
  assert.deepEqual(calendar.days['2026-12-29'].map(a => [a.title, a.sport]), [['Morning run', 'run'], ['Evening ride', 'bike']]);
  assert.equal(calendar.firstDay, '2026-12-27');
  assert.deepEqual(calendar.weeks.map(week => [week.start, week.activeDays, week.met, week.known]), [
    ['2026-12-21', 1, false, false], ['2026-12-28', 1, false, true],
  ]);
  assert.equal(calendar.streak.current, 1);
  assert.equal(calendar.days['2026-12-29'][0].location, undefined, 'only what the screen shows is sent');
});

// ── Through the web app ─────────────────────────────────────────────────────

async function startSite({ rows = [], state = null, now = Date.UTC(2026, 11, 30, 15) } = {}) {
  const db = createMemoryDb();
  await db.upsertActivities(rows);
  if (state) await db.setSetting(STATE_SETTING, state);
  const app = createApp({ env: { DASHBOARD_PASSWORD: 'pw', SESSION_SECRET: 'secret' }, db, now: () => now });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const request = (path, { method = 'GET', body, signedIn = true } = {}) => fetch(base + path, {
    method,
    headers: { ...(signedIn ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { db, request, close: () => new Promise(resolve => server.close(resolve)) };
}

test('home, calendar and the weekly target are closed to a visitor with no session', async () => {
  const site = await startSite({ rows: [activity('2026-12-29')] });
  try {
    for (const path of ['/api/home', '/api/calendar', '/api/weekly-target']) {
      const response = await site.request(path, { signedIn: false });
      assert.equal(response.status, 401, path);
      assert.doesNotMatch(await response.text(), /Riverside|2026-12-29/);
    }
    assert.equal((await site.request('/api/weekly-target', { method: 'PUT', body: { days: 3 }, signedIn: false })).status, 401);
  } finally { await site.close(); }
});

test('the home and calendar routes use the viewer\'s date and the saved target', async () => {
  const rows = [activity('2026-12-28'), activity('2026-12-29')];
  const site = await startSite({ rows, now: Date.UTC(2026, 11, 30, 2, 30) });   // already 30 Dec in UTC
  try {
    const home = await (await site.request('/api/home?today=2026-12-29')).json();
    assert.equal(home.today, '2026-12-29');
    assert.deepEqual([home.streak.current, home.streak.activeToday, home.week.activeDays, home.target], [2, true, 2, 5]);
    assert.equal(home.lastOkAt, null);

    const put = await site.request('/api/weekly-target', { method: 'PUT', body: { days: 2 } });
    assert.deepEqual(await put.json(), { ok: true, days: 2 });
    assert.deepEqual(await (await site.request('/api/weekly-target')).json(), { ok: true, days: 2 });

    const calendar = await (await site.request('/api/calendar?today=2026-12-29')).json();
    assert.equal(calendar.target, 2);
    assert.deepEqual(calendar.weeks.map(week => week.met), [true]);
    assert.equal(calendar.days['2026-12-28'].length, 1);
    assert.equal((await (await site.request('/api/home?today=2026-12-29')).json()).week.met, true);
  } finally { await site.close(); }
});

test('a weekly target outside 1 to 7 is refused and the old one kept', async () => {
  const site = await startSite();
  try {
    for (const days of [0, 8, 2.5, '4', null]) {
      assert.equal((await site.request('/api/weekly-target', { method: 'PUT', body: { days } })).status, 400);
    }
    assert.equal((await (await site.request('/api/weekly-target')).json()).days, DEFAULT_WEEKLY_TARGET);
  } finally { await site.close(); }
});

test('without a date from the viewer, today is the account\'s date at the last sync', async () => {
  const state = { lastOkDay: '2026-12-29', lastOkAt: '2026-12-30T02:00:00.000Z', todo: [{ from: '2026-01-01', next: '2026-06-01' }] };
  const site = await startSite({ rows: [activity('2026-12-29')], state, now: Date.UTC(2026, 11, 30, 2, 30) });
  try {
    const home = await (await site.request('/api/home')).json();
    assert.equal(home.today, '2026-12-29');
    assert.equal(home.historyLoading, true);
    assert.equal(home.lastOkAt, '2026-12-30T02:00:00.000Z');
    assert.equal((await (await site.request('/api/home?today=1999-01-01')).json()).today, '2026-12-29');
  } finally { await site.close(); }
});
