// Consistency numbers worked out from stored activities: active days, streaks, weekly targets
// and totals by sport. Nothing here talks to Coros or the database, so it is easy to test.
//
// Definitions:
//   - An active day has at least one recorded activity, of any sport and any length.
//   - A day streak is a run of consecutive active days. Today does not break the current
//     streak until it is over: with no activity yet today, the streak counts up to yesterday.
//   - Weeks run Monday to Sunday. A week is on target when its active days reach the weekly
//     target. The week in progress counts once it reaches the target and never counts against.
//   - Days are YYYY-MM-DD in the Coros account's own time zone, as Coros reports them.

import { SPORT_GROUPS, sportGroup } from '../config/sports.js';

export const DEFAULT_WEEKLY_TARGET = 5;
export const RECENT_DAYS = 28;

const DAY_MS = 86_400_000;
const toUtc = day => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
export const addDays = (day, count) => new Date(toUtc(day) + count * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
export const isDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(toUtc(value))
  && addDays(value, 0) === value;

// The Monday of the week a day falls in.
export function weekStart(day) {
  const weekday = new Date(toUtc(day)).getUTCDay();   // 0 Sunday … 6 Saturday
  return addDays(day, -((weekday + 6) % 7));
}

// Which day counts as today. The viewer's own device knows its local date best, so that is
// used when it is believable (within a day of the server's clock, which runs on UTC).
// Otherwise the account's date at the last sync, and failing that the server's date.
export function resolveToday(fromViewer, lastSyncDay, now = Date.now()) {
  const serverDay = new Date(now).toISOString().slice(0, 10);
  if (isDay(fromViewer) && Math.abs(daysBetween(serverDay, fromViewer)) <= 1) return fromViewer;
  if (isDay(lastSyncDay) && lastSyncDay <= addDays(serverDay, 1)) return lastSyncDay;
  return serverDay;
}

// The weekly target is a whole number of days from 1 to 7. Anything else → null.
export const clampTarget = value => (Number.isInteger(value) && value >= 1 && value <= 7 ? value : null);

// ── Activities as the screens use them ──────────────────────────────────────

export const toView = row => ({
  id: row.label_id,
  sport: sportGroup(row.sport_type),
  sportName: row.sport_name,
  title: row.location || row.sport_name,
  day: row.local_date,
  startTs: row.start_ts ?? null,
  durationS: row.duration_s ?? null,
  distanceM: row.distance_m ?? null,
  avgHr: row.avg_hr ?? null,
  load: row.training_load ?? null,
  elevGainM: row.elev_gain_m ?? null,
});

const newestFirst = (a, b) => (a.day === b.day ? (b.startTs || 0) - (a.startTs || 0) : (a.day < b.day ? 1 : -1));

// ── Streaks ─────────────────────────────────────────────────────────────────

// `activeDays` is a Set of days. Returns the current and the longest run of consecutive days.
export function dayStreaks(activeDays, today) {
  const days = [...activeDays].filter(day => day <= today).sort();
  let longest = { length: 0, start: null, end: null };
  let run = { length: 0, start: null, end: null };
  for (const day of days) {
    run = run.end && daysBetween(run.end, day) === 1
      ? { length: run.length + 1, start: run.start, end: day }
      : { length: 1, start: day, end: day };
    if (run.length > longest.length) longest = run;
  }

  // The last run is current if it reaches today, or yesterday while today is still open.
  const reachesNow = run.end === today || run.end === addDays(today, -1);
  const current = reachesNow ? run : { length: 0, start: null, end: null };
  return { current, longest, activeToday: activeDays.has(today) };
}

// ── Weeks ───────────────────────────────────────────────────────────────────

// One entry per Monday-to-Sunday week from the week holding `from` to the week holding
// `today`, oldest first. `known` is false for a first week that began before the data does.
export function weeklyResults(activeDays, from, today, target) {
  const weeks = [];
  const thisWeek = weekStart(today);
  for (let start = weekStart(from); start <= thisWeek; start = addDays(start, 7)) {
    let active = 0;
    for (let offset = 0; offset < 7; offset += 1) if (activeDays.has(addDays(start, offset))) active += 1;
    weeks.push({
      start,
      end: addDays(start, 6),
      activeDays: active,
      met: active >= target,
      inProgress: start === thisWeek,
      known: start >= from,
    });
  }
  return weeks;
}

// Consecutive weeks on target: the current run (ending now) and the longest.
export function weekStreaks(weeks) {
  let longest = 0;
  let run = 0;
  for (const week of weeks) {
    if (week.met) run += 1;
    else if (!week.inProgress) run = 0;     // the week in progress cannot break a run yet
    if (run > longest) longest = run;
  }
  return { current: run, longest };
}

// ── What the screens ask for ────────────────────────────────────────────────

function totals(activities) {
  return {
    sessions: activities.length,
    durationS: activities.reduce((sum, a) => sum + (a.durationS || 0), 0),
    distanceM: activities.reduce((sum, a) => sum + (a.distanceM || 0), 0),
  };
}

function common(rows, today, target) {
  const activities = rows.map(toView).filter(a => a.day <= today).sort(newestFirst);
  const activeDays = new Set(activities.map(a => a.day));
  const firstDay = activities.length ? activities[activities.length - 1].day : today;
  const weeks = weeklyResults(activeDays, firstDay, today, target);
  return { activities, activeDays, firstDay, weeks };
}

const sports = SPORT_GROUPS.map(({ key, name }) => ({ key, name }));

// The home screen: this week against target, streaks, the latest workout, totals by sport.
export function buildHome(rows, { today, target = DEFAULT_WEEKLY_TARGET }) {
  const { activities, activeDays, weeks } = common(rows, today, target);
  const streak = dayStreaks(activeDays, today);
  const monday = weekStart(today);
  const thisWeek = activities.filter(a => a.day >= monday);
  const activeThisWeek = new Set(thisWeek.map(a => a.day)).size;
  const daysLeft = daysBetween(today, addDays(monday, 6)) + (activeDays.has(today) ? 0 : 1);

  const since = addDays(today, -(RECENT_DAYS - 1));
  const recent = activities.filter(a => a.day >= since);
  const bySport = SPORT_GROUPS.map(({ key, name }) => {
    const own = recent.filter(a => a.sport === key);
    return { key, name, ...totals(own), activeDays: new Set(own.map(a => a.day)).size };
  }).filter(group => group.sessions > 0).sort((a, b) => b.durationS - a.durationS);

  return {
    today,
    target,
    sports,
    hasData: activities.length > 0,
    week: {
      start: monday,
      days: Array.from({ length: 7 }, (_, offset) => {
        const day = addDays(monday, offset);
        return { day, active: activeDays.has(day), isToday: day === today, ahead: day > today };
      }),
      activeDays: activeThisWeek,
      met: activeThisWeek >= target,
      stillNeeded: Math.max(0, target - activeThisWeek),
      reachable: target - activeThisWeek <= daysLeft,
      ...totals(thisWeek),
    },
    streak: {
      current: streak.current.length,
      activeToday: streak.activeToday,
      longest: streak.longest.length,
      longestStart: streak.longest.start,
      longestEnd: streak.longest.end,
    },
    weeksOnTarget: weekStreaks(weeks),
    latest: activities[0] || null,
    recent: { days: RECENT_DAYS, ...totals(recent), bySport },
  };
}

// The calendar: every stored day's activities, each week's result, and the streaks.
export function buildCalendar(rows, { today, target = DEFAULT_WEEKLY_TARGET }) {
  const { activities, activeDays, firstDay, weeks } = common(rows, today, target);
  const days = {};
  for (const activity of [...activities].reverse()) (days[activity.day] ||= []).push(activity);
  const streak = dayStreaks(activeDays, today);
  return {
    today,
    target,
    sports,
    firstDay,
    days,
    weeks: weeks.map(({ start, activeDays: active, met, inProgress, known }) => ({ start, activeDays: active, met, inProgress, known })),
    streak: {
      current: streak.current.length,
      currentStart: streak.current.start,
      longest: streak.longest.length,
      longestStart: streak.longest.start,
      longestEnd: streak.longest.end,
    },
    weeksOnTarget: weekStreaks(weeks),
  };
}

// ── Recovery trends ─────────────────────────────────────────────────────────
//
// Each recovery signal (overnight HRV, resting heart rate, sleep, stress) is shown day by day
// with a 7-day average and its own normal range. The lists below are all the same length, one
// entry per calendar day, with null for a day without a reading: a missing night is never
// treated as zero.

export const BASELINE_DAYS = 60;          // the normal range looks back this far
export const BASELINE_MIN_READINGS = 14;  // and needs at least this many readings
export const AVERAGE_DAYS = 7;
export const AVERAGE_MIN_READINGS = 3;
export const RECOVERY_DAYS = 365;

const reading = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// For each day, the average of the previous `days` days (that day not included), plus and
// minus one standard deviation. Null until there are `min` readings to go on.
//   -> [{ mean, low, high } | null, …]
export function normalRanges(values, { days = BASELINE_DAYS, min = BASELINE_MIN_READINGS } = {}) {
  return values.map((unused, index) => {
    const past = values.slice(Math.max(0, index - days), index).filter(value => reading(value) !== null);
    if (past.length < Math.max(2, min)) return null;
    const mean = past.reduce((sum, value) => sum + value, 0) / past.length;
    const spread = Math.sqrt(past.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (past.length - 1));
    return { mean, low: mean - spread, high: mean + spread };
  });
}

// For each day, the average of the `days` days ending on it. Null with fewer than `min` readings.
export function movingAverage(values, { days = AVERAGE_DAYS, min = AVERAGE_MIN_READINGS } = {}) {
  return values.map((unused, index) => {
    const recent = values.slice(Math.max(0, index - days + 1), index + 1).filter(value => reading(value) !== null);
    return recent.length < min ? null : recent.reduce((sum, value) => sum + value, 0) / recent.length;
  });
}

// Where a value sits against a normal range: 'below', 'within' or 'above' (null if either is unknown).
export function againstRange(value, range) {
  if (reading(value) === null || !range) return null;
  if (value < range.low) return 'below';
  return value > range.high ? 'above' : 'within';
}

// The signals, in the order shown. `read` picks the day's reading from a stored row; `worse`
// says which side of the normal range is the one to watch.
export const RECOVERY_SIGNALS = [
  { key: 'hrv', name: 'Overnight HRV', unit: 'ms', worse: 'below', read: row => reading(row.hrv_avg) },
  { key: 'rhr', name: 'Resting heart rate', unit: 'bpm', worse: 'above', read: row => reading(row.test_rhr) },
  // Time asleep in the main sleep; the day's sleep stages total where Coros gave only that.
  { key: 'sleep', name: 'Sleep', unit: 'min', worse: 'below', read: row => reading(row.sleep_asleep_min) ?? reading(row.sleep_total_min) },
  { key: 'stress', name: 'Stress', unit: '', worse: 'above', read: row => reading(row.stress_avg) },
];

const round1 = value => (value === null ? null : Math.round(value * 10) / 10);

// The recovery screen: up to twelve months, day by day, ending today.
//   rows: stored daily values (any order, days may be missing), ideally reaching 60 days
//         further back than what is shown, so the first days shown have a normal range.
export function buildRecovery(rows, { today, days = RECOVERY_DAYS } = {}) {
  const byDay = new Map(rows.filter(row => isDay(row.day) && row.day <= today).map(row => [row.day, row]));
  const stored = [...byDay.keys()].sort();
  if (stored.length === 0) return { today, hasData: false, days: [], signals: [], load: null };

  const firstShown = stored[0] > addDays(today, -(days - 1)) ? stored[0] : addDays(today, -(days - 1));
  const firstUsed = stored[0] > addDays(firstShown, -BASELINE_DAYS) ? stored[0] : addDays(firstShown, -BASELINE_DAYS);
  const allDays = [];
  for (let day = firstUsed; day <= today; day = addDays(day, 1)) allDays.push(day);
  const skip = daysBetween(firstUsed, firstShown);
  const shown = list => list.slice(skip);

  const signals = RECOVERY_SIGNALS.map(signal => {
    const values = allDays.map(day => (byDay.has(day) ? signal.read(byDay.get(day)) : null));
    const average = movingAverage(values);
    const ranges = normalRanges(values);
    const last = values.length - 1;
    const state = againstRange(average[last], ranges[last]);
    let latest = null;
    for (let index = last; index >= 0 && latest === null; index -= 1) {
      if (values[index] !== null) latest = { day: allDays[index], value: values[index] };
    }
    return {
      key: signal.key, name: signal.name, unit: signal.unit, worse: signal.worse,
      values: shown(values),
      average: shown(average).map(round1),
      low: shown(ranges).map(range => (range ? round1(range.low) : null)),
      high: shown(ranges).map(range => (range ? round1(range.high) : null)),
      readings: shown(values).filter(value => value !== null).length,
      now: {
        average: round1(average[last]),
        low: ranges[last] ? round1(ranges[last].low) : null,
        high: ranges[last] ? round1(ranges[last].high) : null,
        state,
        watch: state !== null && state === signal.worse,
        latest,
      },
    };
  });

  const column = name => shown(allDays.map(day => (byDay.has(day) ? reading(Number(byDay.get(day)[name] ?? NaN)) : null)));
  const short = column('load_7d');
  const long = column('load_6w');
  const lastLoad = short.length - 1 - [...short].reverse().findIndex(value => value !== null);
  const load = short.some(value => value !== null)
    ? {
      short, long,
      now: { day: shown(allDays)[lastLoad], short: short[lastLoad], long: long[lastLoad], ratio: reading(Number(byDay.get(shown(allDays)[lastLoad])?.load_ratio ?? NaN)) },
    }
    : null;

  return {
    today, hasData: signals.some(signal => signal.readings > 0) || load !== null,
    days: shown(allDays), signals, load,
    baselineDays: BASELINE_DAYS, baselineMinReadings: BASELINE_MIN_READINGS, averageDays: AVERAGE_DAYS,
  };
}
