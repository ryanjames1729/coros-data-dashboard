// The numbers behind the Insights screen and the load-ratio charts, worked out from stored
// activities and daily values. Nothing here talks to Coros or the database.
//
//   weeklyVolume   training time each week, split by sport
//   ratioSeries    Coros's load ratio day by day
//   efficiency     distance covered per heartbeat, workout by workout, for running and cycling
//   recoveryTrend  how far heart rate fell in the minute after each run and ride
//   cadenceTrend   average steps a minute, run by run
//   zoneWeeks      time in each heart-rate zone week by week, and the share in the hard zones
//   loadResponse   the next morning's HRV and resting heart rate, grouped by how hard the day was
//   (zoneFit, pace zone against heart-rate zone run by run, is in src/zones.js)

import { SPORT_GROUPS, sportGroup } from '../config/sports.js';
import { addDays, daysBetween, isDay, weekStart, normalRanges } from './metrics.js';
import { zoneFit, TRAIL_RUN, ZONES, HARD_ZONE, hardSharePct } from './zones.js';
import { THRESHOLDS } from '../config/thresholds.js';

export const VOLUME_WEEKS = 53;
export const INSIGHT_DAYS = 365;

const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const positive = value => (number(value) !== null && value > 0 ? value : null);
const round = (value, places = 1) => (value === null ? null : Math.round(value * 10 ** places) / 10 ** places);

// The value a share of the way through a sorted list (0.5 is the median).
export function quantile(values, share) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * share;
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below] + (sorted[above] - sorted[below]) * (at - below);
}

// ── Training time by week and sport ─────────────────────────────────────────

export const AVERAGE_WEEKS = 4;

// One entry per Monday-to-Sunday week, oldest first, ending with the week in progress. It
// starts at the first stored activity, or `weeks` weeks back, whichever is later.
//   -> [{ start, inProgress, sessions, minutes: { run, trail, … }, total, average }]
// `average` is the mean of this week and the three before it; null for the week in progress
// and until four whole weeks are stored.
export function weeklyVolume(rows, { today, weeks = VOLUME_WEEKS } = {}) {
  const usable = rows.filter(row => isDay(row.local_date) && row.local_date <= today);
  if (usable.length === 0) return [];
  const thisWeek = weekStart(today);
  const firstStored = weekStart(usable.reduce((first, row) => (row.local_date < first ? row.local_date : first), today));
  const earliest = addDays(thisWeek, -7 * (weeks - 1));
  const from = firstStored > earliest ? firstStored : earliest;

  const byWeek = new Map();
  for (let start = from; start <= thisWeek; start = addDays(start, 7)) {
    byWeek.set(start, {
      start, inProgress: start === thisWeek, sessions: 0,
      seconds: Object.fromEntries(SPORT_GROUPS.map(group => [group.key, 0])),
    });
  }
  for (const row of usable) {
    const week = byWeek.get(weekStart(row.local_date));
    if (!week) continue;
    week.sessions += 1;
    week.seconds[sportGroup(row.sport_type)] += positive(row.duration_s) || 0;
  }

  const list = [...byWeek.values()].map(({ seconds, ...week }) => {
    const minutes = Object.fromEntries(Object.entries(seconds).map(([key, value]) => [key, Math.round(value / 60)]));
    return { ...week, minutes, total: Object.values(minutes).reduce((sum, value) => sum + value, 0) };
  });
  return list.map((week, index) => {
    const span = list.slice(Math.max(0, index - AVERAGE_WEEKS + 1), index + 1);
    const whole = !week.inProgress && span.length === AVERAGE_WEEKS;
    return { ...week, average: whole ? Math.round(span.reduce((sum, each) => sum + each.total, 0) / AVERAGE_WEEKS) : null };
  });
}

// ── Load ratio day by day ───────────────────────────────────────────────────

// Coros's 7-day load, 6-week load and their ratio for each of the last `days` days, ending
// today. A day Coros has no figure for is null. Starts at the first stored day.
//   -> { days: [...], ratio: [...], short: [...], long: [...] }
export function ratioSeries(dailyRows, { today, days = INSIGHT_DAYS } = {}) {
  const byDay = new Map(dailyRows.filter(row => isDay(row.day) && row.day <= today).map(row => [row.day, row]));
  if (byDay.size === 0) return { days: [], ratio: [], short: [], long: [] };
  const firstStored = [...byDay.keys()].sort()[0];
  const earliest = addDays(today, -(days - 1));
  const list = [];
  for (let day = firstStored > earliest ? firstStored : earliest; day <= today; day = addDays(day, 1)) list.push(day);
  const column = name => list.map(day => number(Number(byDay.get(day)?.[name] ?? NaN)));
  return { days: list, ratio: column('load_ratio').map(value => round(value, 2)), short: column('load_7d'), long: column('load_6w') };
}

// ── Distance per heartbeat ──────────────────────────────────────────────────
//
// How far each heartbeat carried you: distance divided by the number of heartbeats in the
// workout (average heart rate times minutes). More ground for the same heart rate is the
// plainest sign of aerobic fitness the stored figures can give. Hills, heat, wind and how hard
// the session was all move it, so single workouts say little; the middle of several says more.

export const EFFICIENCY_SPORTS = ['run', 'bike'];
export const EFFICIENCY_MIN_S = 20 * 60;       // shorter workouts are mostly warm-up
export const EFFICIENCY_TREND_DAYS = 42;       // the trend is the median of this many days…
export const EFFICIENCY_TREND_MIN = 3;         // …with at least this many workouts in them
export const EFFICIENCY_COMPARE_DAYS = 84;     // "then" is this far before the latest workout

// The middle of the last six weeks at each point, and that trend now against twelve weeks
// earlier. `points` are in date order, each with a `value`.
function trendOf(points, places = 3) {
  const trend = points.map(point => {
    const recent = points.filter(other => other.day <= point.day && daysBetween(other.day, point.day) < EFFICIENCY_TREND_DAYS);
    return recent.length >= EFFICIENCY_TREND_MIN ? round(quantile(recent.map(other => other.value), 0.5), places) : null;
  });
  let change = null;
  const last = points.length - 1;
  if (last >= 0 && trend[last] !== null) {
    const target = addDays(points[last].day, -EFFICIENCY_COMPARE_DAYS);
    let then = -1;
    for (let index = 0; index < points.length; index += 1) if (points[index].day <= target && trend[index] !== null) then = index;
    if (then >= 0 && daysBetween(points[then].day, target) <= EFFICIENCY_TREND_DAYS) {
      change = {
        now: trend[last], then: trend[then], thenDay: points[then].day,
        pct: round(((trend[last] - trend[then]) / trend[then]) * 100, 1),
      };
    }
  }
  return { trend, change };
}

const inOrder = (a, b) => (a.local_date === b.local_date ? (a.start_ts || 0) - (b.start_ts || 0) : (a.local_date < b.local_date ? -1 : 1));
const inPeriod = (row, from, today) => isDay(row.local_date) && row.local_date >= from && row.local_date <= today;
const groupName = key => SPORT_GROUPS.find(group => group.key === key).name;

// Running is worked out from effort pace (row.effort_speed_mps, Coros's pace with the hills
// taken out) wherever Coros sent one, so a hilly run and a flat one compare. That also lets
// trail runs join the running series; a trail run without an effort pace is left out, and a
// road run without one falls back to its real pace. Each point says which was used.
export function efficiency(rows, { today, days = INSIGHT_DAYS } = {}) {
  const from = addDays(today, -(days - 1));
  return EFFICIENCY_SPORTS.map(key => {
    const belongs = row => sportGroup(row.sport_type) === key
      || (key === 'run' && row.sport_type === TRAIL_RUN && positive(row.effort_speed_mps) !== null);
    const points = rows
      .filter(row => belongs(row) && inPeriod(row, from, today))
      .filter(row => positive(row.distance_m) && positive(row.avg_hr) && positive(row.duration_s) >= EFFICIENCY_MIN_S)
      .sort(inOrder)
      .map(row => {
        const byEffort = key === 'run' && positive(row.effort_speed_mps) !== null;
        const speedMps = byEffort ? row.effort_speed_mps : row.distance_m / row.duration_s;
        return {
          id: row.label_id,
          day: row.local_date,
          value: round((speedMps * 60) / row.avg_hr, 3),   // metres per heartbeat
          speedMps: round(speedMps, 3),
          avgHr: row.avg_hr,
          durationS: row.duration_s,
          effort: byEffort,
          trail: row.sport_type === TRAIL_RUN,
        };
      });
    return { key, name: groupName(key), points, ...trendOf(points) };
  });
}

// ── Heart-rate recovery, workout by workout ─────────────────────────────────
//
// How far heart rate fell in the first minute after a run or ride was stopped
// (row.recovery, read from Coros's activity detail). The same sports and the same six-week
// middle as efficiency. A faster fall generally goes with better fitness and a fresher body;
// it also depends on how hard the last minutes were, so the trend says more than one workout.
export function recoveryTrend(rows, { today, days = INSIGHT_DAYS } = {}) {
  const from = addDays(today, -(days - 1));
  return EFFICIENCY_SPORTS.map(key => {
    const belongs = row => sportGroup(row.sport_type) === key || (key === 'run' && row.sport_type === TRAIL_RUN);
    const points = rows
      .filter(row => belongs(row) && inPeriod(row, from, today))
      .filter(row => row.recovery && positive(row.recovery.startHr) && positive(row.recovery.oneMinHr))
      .sort(inOrder)
      .map(row => ({
        id: row.label_id,
        day: row.local_date,
        value: row.recovery.startHr - row.recovery.oneMinHr,   // beats per minute
        startHr: row.recovery.startHr,
        twoMin: positive(row.recovery.twoMinHr) ? row.recovery.startHr - row.recovery.twoMinHr : null,
        trail: row.sport_type === TRAIL_RUN,
      }));
    return { key, name: groupName(key), points, ...trendOf(points, 0) };
  });
}

// ── How the body answers a hard day ─────────────────────────────────────────
//
// Every stored day is put in one of four groups by its training load: rest (no activity),
// then light, moderate and hard, which split the training days into thirds. For each group,
// the next morning's HRV and resting heart rate are compared with that morning's own normal
// (the average of the 60 days before it).
//
// A day is left out when any of its workouts has no training load from Coros yet, and a
// morning is left out when it has no reading or no normal to compare with.

export const RESPONSE_MIN_TRAINING_DAYS = 15;   // needed before the thirds mean anything
export const RESPONSE_MIN_MORNINGS = 5;         // a group with fewer is not drawn

export const RESPONSE_GROUPS = [
  { key: 'rest', name: 'Rest' },
  { key: 'light', name: 'Light' },
  { key: 'moderate', name: 'Moderate' },
  { key: 'hard', name: 'Hard' },
];

const RESPONSE_SIGNALS = [
  { key: 'hrv', name: 'Overnight HRV', column: 'hrv_avg', worse: 'below' },
  { key: 'rhr', name: 'Resting heart rate', column: 'test_rhr', worse: 'above' },
];

export function loadResponse(rows, dailyRows, { today } = {}) {
  const activities = rows.filter(row => isDay(row.local_date) && row.local_date <= today);
  const empty = { ready: false, trainingDays: 0, cuts: null, from: null, signals: [] };
  if (activities.length === 0) return empty;

  const loadOn = new Map();       // day → total training load
  const unknown = new Set();      // days with a workout Coros has not scored yet
  for (const row of activities) {
    if (positive(row.training_load) === null) unknown.add(row.local_date);
    loadOn.set(row.local_date, (loadOn.get(row.local_date) || 0) + (positive(row.training_load) || 0));
  }
  const firstDay = activities.reduce((first, row) => (row.local_date < first ? row.local_date : first), today);
  const trainingLoads = [...loadOn].filter(([day]) => !unknown.has(day)).map(([, load]) => load);
  if (trainingLoads.length < RESPONSE_MIN_TRAINING_DAYS) return { ...empty, trainingDays: trainingLoads.length };

  const cuts = { light: Math.round(quantile(trainingLoads, 1 / 3)), hard: Math.round(quantile(trainingLoads, 2 / 3)) };
  const groupOf = day => {
    if (!loadOn.has(day)) return 'rest';
    const load = loadOn.get(day);
    if (load <= cuts.light) return 'light';
    return load <= cuts.hard ? 'moderate' : 'hard';
  };

  // Every calendar day from the first workout to today, so normal ranges can look back.
  const byDay = new Map(dailyRows.filter(row => isDay(row.day)).map(row => [row.day, row]));
  const start = addDays(firstDay, -60);
  const allDays = [];
  for (let day = start; day <= today; day = addDays(day, 1)) allDays.push(day);
  const indexOf = new Map(allDays.map((day, index) => [day, index]));

  const signals = RESPONSE_SIGNALS.map(signal => {
    const values = allDays.map(day => number(Number(byDay.get(day)?.[signal.column] ?? NaN)));
    const ranges = normalRanges(values);
    const changes = Object.fromEntries(RESPONSE_GROUPS.map(group => [group.key, []]));
    for (let day = firstDay; day < today; day = addDays(day, 1)) {
      if (unknown.has(day)) continue;
      const morning = indexOf.get(addDays(day, 1));
      if (values[morning] === null || !ranges[morning]) continue;
      changes[groupOf(day)].push(((values[morning] - ranges[morning].mean) / ranges[morning].mean) * 100);
    }
    const groups = RESPONSE_GROUPS.map(group => {
      const list = changes[group.key];
      const enough = list.length >= RESPONSE_MIN_MORNINGS;
      return {
        key: group.key, name: group.name, mornings: list.length,
        median: enough ? round(quantile(list, 0.5)) : null,
        low: enough ? round(quantile(list, 0.25)) : null,
        high: enough ? round(quantile(list, 0.75)) : null,
      };
    });
    return { key: signal.key, name: signal.name, worse: signal.worse, groups };
  });

  return {
    ready: signals.some(signal => signal.groups.filter(group => group.median !== null).length >= 2),
    trainingDays: trainingLoads.length,
    unscoredDays: unknown.size,
    cuts,
    from: firstDay,
    signals,
  };
}

// ── Cadence, run by run ─────────────────────────────────────────────────────
//
// Average steps a minute for each run long enough to count (row.cadence, from the run's
// stored summary). Road and trail runs are both points, but the six-week middle and the
// change against twelve weeks earlier are worked out from road runs alone: rough ground
// lowers cadence, so a block of trail running would look like a step back. Cadence also
// rises with pace, so each point carries the run's pace to read beside it.
export const CADENCE_MIN = 140;   // a target is a whole number of steps a minute between these
export const CADENCE_MAX = 220;

export function clampCadence(value) {
  const spm = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
  return Number.isInteger(spm) && spm >= CADENCE_MIN && spm <= CADENCE_MAX ? spm : null;
}

export function cadenceTrend(rows, { today, days = INSIGHT_DAYS } = {}) {
  const from = addDays(today, -(days - 1));
  const points = rows
    .filter(row => (sportGroup(row.sport_type) === 'run' || row.sport_type === TRAIL_RUN) && inPeriod(row, from, today))
    .filter(row => positive(row.cadence) && positive(row.duration_s) >= EFFICIENCY_MIN_S)
    .sort(inOrder)
    .map(row => {
      const byEffort = positive(row.effort_speed_mps) !== null;
      const speedMps = byEffort ? row.effort_speed_mps : (positive(row.distance_m) ? row.distance_m / row.duration_s : null);
      return {
        id: row.label_id,
        day: row.local_date,
        value: Math.round(row.cadence),
        speedMps: speedMps === null ? null : round(speedMps, 3),
        effort: byEffort,
        durationS: row.duration_s,
        trail: row.sport_type === TRAIL_RUN,
      };
    });
  const road = points.filter(point => !point.trail);
  const { trend: roadTrend, change } = trendOf(road, 0);
  const trendOn = new Map(road.map((point, index) => [point.id, roadTrend[index]]));
  return { points, trend: points.map(point => (point.trail ? null : trendOn.get(point.id))), change };
}

// ── Time in zone, week by week ──────────────────────────────────────────────

// Each workout's stored seconds in every heart-rate zone (hr_zone_s, worked out by the sync),
// added up by Monday-to-Sunday week over the same weeks as weeklyVolume. `pct` is the share of
// the week's counted time in the hard zones; null for a week with too little counted time to
// judge, by the same minimum the status uses for its 7 days. `waiting` is how many workouts
// with a heart rate have no zone times yet. `needsSchema` is true when no workout carries
// the column at all: the database has not had it added, so nothing is being worked out.
//   -> { weeks: [{ start, inProgress, seconds: [×6], totalS, hardS, pct, over }], recent,
//        limitPct, minMinutes, hardZone, zones: [{ zone, name }], waiting, needsSchema, hasData }
export function zoneWeeks(rows, { today, weeks = VOLUME_WEEKS, limits = THRESHOLDS.intensity } = {}) {
  const usable = rows.filter(row => isDay(row.local_date) && row.local_date <= today);
  const shape = {
    limitPct: limits.hardSharePct, minMinutes: limits.minMinutes, hardZone: HARD_ZONE,
    zones: ZONES.map(({ n, name }) => ({ zone: n, name })),
  };
  if (usable.length === 0) return { weeks: [], recent: null, ...shape, waiting: 0, needsSchema: false, hasData: false };
  const needsSchema = !usable.some(row => row.hr_zone_s !== undefined);
  const thisWeek = weekStart(today);
  const firstStored = weekStart(usable.reduce((first, row) => (row.local_date < first ? row.local_date : first), today));
  const earliest = addDays(thisWeek, -7 * (weeks - 1));
  const from = firstStored > earliest ? firstStored : earliest;

  const byWeek = new Map();
  for (let start = from; start <= thisWeek; start = addDays(start, 7)) {
    byWeek.set(start, { start, inProgress: start === thisWeek, seconds: new Array(ZONES.length).fill(0) });
  }
  let waiting = 0;
  for (const row of usable) {
    const week = byWeek.get(weekStart(row.local_date));
    if (!week) continue;
    if (!Array.isArray(row.hr_zone_s)) {
      if (positive(Number(row.avg_hr))) waiting += 1;
      continue;
    }
    row.hr_zone_s.forEach((seconds, index) => { if (index < ZONES.length && positive(seconds)) week.seconds[index] += seconds; });
  }

  const judged = (seconds) => {
    const totalS = seconds.reduce((sum, value) => sum + value, 0);
    const hardS = seconds.slice(HARD_ZONE - 1).reduce((sum, value) => sum + value, 0);
    const enough = totalS >= limits.minMinutes * 60;
    return { totalS, hardS, pct: null, over: false, ...(enough ? hardSharePct(hardS, totalS, limits.hardSharePct) : {}) };
  };
  const list = [...byWeek.values()].map(week => ({ ...week, ...judged(week.seconds) }));
  const whole = list.filter(week => !week.inProgress).slice(-AVERAGE_WEEKS);
  const sums = whole.reduce((total, week) => total.map((value, index) => value + week.seconds[index]), new Array(ZONES.length).fill(0));
  const recent = whole.length === AVERAGE_WEEKS ? judged(sums) : null;
  return { weeks: list, recent, ...shape, waiting: needsSchema ? 0 : waiting, needsSchema, hasData: list.some(week => week.totalS > 0) };
}

// ── What the Insights screen asks for ───────────────────────────────────────

// `activities` may carry effort_speed_mps, cadence and recovery (see /api/insights in server.js);
// without them the effort-based views simply have nothing to show.
export function buildInsights({ activities, daily, today }) {
  const volume = weeklyVolume(activities, { today });
  return {
    today,
    hasData: volume.length > 0,
    sports: SPORT_GROUPS.map(({ key, name }) => ({ key, name })),
    volume,
    efficiency: efficiency(activities, { today }),
    zoneFit: zoneFit(activities, daily, { today, from: addDays(today, -(INSIGHT_DAYS - 1)) }),
    recovery: recoveryTrend(activities, { today }),
    cadence: cadenceTrend(activities, { today }),
    zoneTime: zoneWeeks(activities, { today }),
    response: loadResponse(activities, daily, { today }),
  };
}
