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
