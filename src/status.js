// The over-reaching status: green, yellow or red for a day, with the reasons in plain words.
//
// Three kinds of signal:
//   load      Coros's load ratio (short-term load against long-term load)
//   recovery  HRV and resting heart rate against your normal range; short nights
//   pattern   training time doubling; many training days without a rest or recovery day;
//             climbing several days running
//
// Overall: RED if the load ratio is red, or it is yellow together with at least one recovery
// flag, or all three recovery flags are up. YELLOW if anything else is flagged. Otherwise
// GREEN. Only the load ratio can lead to red on its own: it is the one signal that weighs how
// hard each session was. Every number comes from config/thresholds.js.
//
// Sessions Coros scores as very light (an easy hike, a walk) are recovery, not training: they
// are left out of training time and do not break a run of rest days.
//
// A signal Coros gave no data for is "unknown" and never flags: missing data is not bad news.

import { THRESHOLDS } from '../config/thresholds.js';
import { sportGroup } from '../config/sports.js';
import { addDays, daysBetween, isDay, movingAverage, normalRanges, againstRange, RECOVERY_SIGNALS } from './metrics.js';

export const LEVELS = ['green', 'yellow', 'red'];
export const rank = level => Math.max(0, LEVELS.indexOf(level));
export const worst = levels => LEVELS[Math.max(0, ...levels.map(rank))];

const duration = minutes => {
  const whole = Math.round(minutes);
  return whole >= 60 ? `${Math.floor(whole / 60)}h ${String(whole % 60).padStart(2, '0')}m` : `${whole}m`;
};
const tidy = value => (Number.isInteger(value) ? String(value) : value.toFixed(1));

// A recovery session: Coros gave it a low training load for its length, and a low load in
// all. An easy hike or walk is one; so is most strength work, which Coros scores by heart
// rate. A session Coros has not scored yet counts as training.
export function isRecovery(row, limits = THRESHOLDS.recovery) {
  const load = row.training_load === null || row.training_load === undefined ? NaN : Number(row.training_load);
  const hours = (row.duration_s || 0) / 3600;
  if (!limits || !Number.isFinite(load) || hours <= 0) return false;
  return load <= limits.maxLoad && load / hours <= limits.maxLoadPerHour;
}

// Works out everything that can be worked out once, then answers for any day.
//   activities: stored activity rows (label_id, sport_type, local_date, duration_s)
//   daily:      stored daily rows (day, hrv_avg, test_rhr, sleep_…, load_ratio, …)
//   until:      the last day that will be asked about (today), if later than the stored days
//   -> { firstDay, lastDay, at(day, { inProgress }) }
export function createStatusEngine({ activities = [], daily = [], until = null, thresholds = THRESHOLDS } = {}) {
  const activityDays = activities.map(row => row.local_date).filter(isDay);
  const dailyDays = daily.map(row => row.day).filter(isDay);
  const everyDay = [...activityDays, ...dailyDays].sort();
  const firstDay = everyDay[0] || null;
  const lastStored = everyDay[everyDay.length - 1] || null;
  const lastDay = lastStored && isDay(until) && until > lastStored ? until : lastStored;
  const length = firstDay ? daysBetween(firstDay, lastDay) + 1 : 0;
  const indexOf = day => daysBetween(firstDay, day);

  // Minutes of training per day; whether the day had training at all; and whether it had a
  // climb. Recovery sessions (see isRecovery) are left out of the
  // minutes and do not make a day a training day.
  const minutes = { all: new Array(length).fill(0) };
  const active = new Array(length).fill(false);
  const climbed = new Array(length).fill(false);
  for (const row of activities) {
    if (!isDay(row.local_date)) continue;
    const index = indexOf(row.local_date);
    const group = sportGroup(row.sport_type);
    if (group === 'climb') climbed[index] = true;
    if (isRecovery(row, thresholds.recovery)) continue;
    const spent = (row.duration_s || 0) / 60;
    minutes.all[index] += spent;
    active[index] = true;
  }

  const byDay = new Map(daily.filter(row => isDay(row.day)).map(row => [row.day, row]));
  const column = read => Array.from({ length }, (unused, index) => {
    const row = byDay.get(addDays(firstDay, index));
    return row ? read(row) : null;
  });
  const signal = key => {
    const values = column(RECOVERY_SIGNALS.find(entry => entry.key === key).read);
    return { values, average: movingAverage(values), ranges: normalRanges(values) };
  };
  const hrv = length ? signal('hrv') : null;
  const rhr = length ? signal('rhr') : null;
  const sleep = length ? signal('sleep') : null;
  const number = value => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value));
  const ratio = column(row => number(row.load_ratio));

  const sum = (list, from, to) => {
    let total = 0;
    for (let index = Math.max(0, from); index <= to && index < length; index += 1) total += list[index];
    return total;
  };
  const runEndingAt = (flags, index) => {
    let count = 0;
    for (let at = index; at >= 0 && flags[at]; at -= 1) count += 1;
    return count;
  };

  // Last 7 days against the average of the four 7-day periods before them. Yellow only.
  function timeCheck(list, index, limits) {
    const current = sum(list, index - 6, index);
    if (index < 34) return { state: 'unknown', current };   // not yet five weeks of history
    const usual = sum(list, index - 34, index - 7) / 4;
    if (usual < limits.minBaselineMin || current < limits.minCurrentMin) return { state: 'ok', current, usual };
    const exact = (current / usual - 1) * 100;
    const state = exact >= limits.yellowPct ? 'yellow' : 'ok';
    // Rounded down for showing, so a figure never reads as having reached a line it has not.
    return { state, current, usual, pct: Math.floor(exact) };
  }

  function at(day, { inProgress = false } = {}) {
    if (!firstDay || day < firstDay) return { day, level: 'green', checks: [], reasons: [], hasData: false };
    const index = Math.min(indexOf(day), length - 1);
    const checks = [];
    const add = (key, kind, name, state, text) => checks.push({ key, kind, name, state, text });

    // ── Load ──────────────────────────────────────────────────────────────
    let latest = null;
    for (let back = 0; back <= thresholds.loadRatio.maxAgeDays && latest === null; back += 1) {
      if (index - back >= 0 && ratio[index - back] !== null) latest = ratio[index - back];
    }
    if (latest === null) add('loadRatio', 'load', 'Load ratio', 'unknown', 'No recent load ratio from Coros.');
    else {
      const state = latest > thresholds.loadRatio.red ? 'red' : (latest > thresholds.loadRatio.yellow ? 'yellow' : 'ok');
      add('loadRatio', 'load', 'Load ratio', state, state === 'ok'
        ? `Short-term load is ${latest.toFixed(2)} times your long-term load (yellow above ${thresholds.loadRatio.yellow}).`
        : `Short-term load is ${latest.toFixed(2)} times your long-term load, above ${state === 'red' ? thresholds.loadRatio.red : thresholds.loadRatio.yellow}.`);
    }

    // ── Recovery ──────────────────────────────────────────────────────────
    const recovery = (key, name, series, worse, unit) => {
      const average = series.average[index];
      const range = series.ranges[index];
      const where = againstRange(average, range);
      if (where === null) return add(key, 'recovery', name, 'unknown', average === null ? 'Not enough readings this week.' : 'No normal range yet.');
      const span = `${tidy(Math.round(range.low * 10) / 10)} to ${tidy(Math.round(range.high * 10) / 10)} ${unit}`;
      const value = `${tidy(Math.round(average * 10) / 10)} ${unit}`;
      return add(key, 'recovery', name, where === worse ? 'yellow' : 'ok', where === worse
        ? `${name}: 7-day average ${value}, ${worse} your normal range of ${span}.`
        : `${name}: 7-day average ${value}, ${where === 'within' ? 'within' : where} your normal range of ${span}.`);
    };
    recovery('hrv', 'HRV', hrv, 'below', 'ms');
    recovery('rhr', 'Resting heart rate', rhr, 'above', 'bpm');

    const nights = sleep.values.slice(Math.max(0, index - thresholds.sleep.nights + 1), index + 1).filter(value => value !== null);
    const short = nights.filter(value => value < thresholds.sleep.shortNightMin).length;
    if (nights.length < thresholds.sleep.shortNights) add('sleep', 'recovery', 'Sleep', 'unknown', 'Not enough sleep readings this week.');
    else {
      add('sleep', 'recovery', 'Sleep', short >= thresholds.sleep.shortNights ? 'yellow' : 'ok',
        `${short} of the last ${nights.length} nights were under ${thresholds.sleep.shortNightMin / 60} hours.`);
    }

    // ── Patterns ──────────────────────────────────────────────────────────
    // While the day is still in progress, a day with nothing yet does not end a run.
    const runOf = flags => {
      const today = runEndingAt(flags, index);
      return today > 0 || !inProgress ? today : runEndingAt(flags, index - 1);
    };
    const time = timeCheck(minutes.all, index, thresholds.trainingTime);
    if (time.state === 'unknown') add('time', 'pattern', 'Training time', 'unknown', 'Needs five weeks of history to compare.');
    else if (time.pct === undefined) add('time', 'pattern', 'Training time', 'ok', `${duration(time.current)} of training in the last 7 days; too little to compare with your 4-week average.`);
    else {
      add('time', 'pattern', 'Training time', time.state,
        `${duration(time.current)} of training in the last 7 days, ${time.pct >= 0 ? `${time.pct}% above` : `${-time.pct}% below`} your 4-week average of ${duration(time.usual)}.`);
    }

    const activeRun = runOf(active);
    add('noRest', 'pattern', 'Rest days', activeRun >= thresholds.noRestDays.yellow ? 'yellow' : 'ok',
      activeRun >= thresholds.noRestDays.yellow
        ? `${activeRun} training days in a row without a rest or recovery day.`
        : `${activeRun} training ${activeRun === 1 ? 'day' : 'days'} in a row (flagged at ${thresholds.noRestDays.yellow}).`);
    const climbRun = runOf(climbed);
    if (climbRun >= thresholds.climbingDays.yellow) {
      add('climbing', 'pattern', 'Climbing', 'yellow', `Climbing ${climbRun} days in a row.`);
    }

    // ── Overall ───────────────────────────────────────────────────────────
    const flagged = checks.filter(check => check.state === 'yellow' || check.state === 'red');
    const load = flagged.filter(check => check.kind === 'load');
    const recoveryFlags = flagged.filter(check => check.kind === 'recovery').length;
    let level = flagged.length > 0 ? 'yellow' : 'green';
    let because = null;
    if (load.some(check => check.state === 'red')) { level = 'red'; because = 'The load ratio is over the red line.'; }
    else if (load.length > 0 && recoveryFlags > 0) { level = 'red'; because = 'Load is up and recovery is down at the same time.'; }
    else if (recoveryFlags >= 3) { level = 'red'; because = 'HRV, resting heart rate and sleep are all off at once.'; }

    return {
      day, level, because, hasData: true,
      reasons: flagged.map(check => ({ key: check.key, kind: check.kind, state: check.state, text: check.text })),
      checks,
    };
  }

  return { firstDay, lastDay, at };
}

// The status for one day.
export function statusFor(day, data, options = {}) {
  return createStatusEngine({ ...data, until: day }).at(day, options);
}

// The rules replayed over stored history, week by week (Monday to Sunday), newest first.
//   -> { weeks: [{ start, level, days: { green, yellow, red }, reasons: [{ key, name, days }] }], totals }
export function replay({ activities, daily, today, days = 365, thresholds = THRESHOLDS }) {
  const engine = createStatusEngine({ activities, daily, thresholds, until: today });
  if (!engine.firstDay) return { weeks: [], totals: { green: 0, yellow: 0, red: 0 }, from: null };
  const earliest = addDays(today, -(days - 1));
  const from = engine.firstDay > earliest ? engine.firstDay : earliest;
  const weeks = new Map();
  const totals = { green: 0, yellow: 0, red: 0 };
  for (let day = from; day <= today; day = addDays(day, 1)) {
    const status = engine.at(day, { inProgress: day === today });
    const monday = addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
    if (!weeks.has(monday)) weeks.set(monday, { start: monday, level: 'green', days: { green: 0, yellow: 0, red: 0 }, reasons: new Map() });
    const week = weeks.get(monday);
    week.days[status.level] += 1;
    week.level = worst([week.level, status.level]);
    for (const reason of status.reasons) {
      const name = status.checks.find(check => check.key === reason.key).name;
      const entry = week.reasons.get(reason.key) || { key: reason.key, name, days: 0, worst: 'yellow' };
      entry.days += 1;
      if (reason.state === 'red') entry.worst = 'red';
      week.reasons.set(reason.key, entry);
    }
  }
  const list = [...weeks.values()].map(week => ({ ...week, reasons: [...week.reasons.values()].sort((a, b) => b.days - a.days) }))
    .sort((a, b) => (a.start < b.start ? 1 : -1));
  for (const week of list) totals[week.level] += 1;
  return { weeks: list, totals, from };
}
