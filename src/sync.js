// Copies training data from Coros into the database.
//
// One run does, in this order, until its call budget is used up:
//   1. Recent days   the last week of activities, and the last few days of health, sleep,
//                    overnight HRV, training load and recovery.
//   2. New activities' summaries (training load, climb), then the recovery heart rate of a
//      few recent workouts that have not been asked about yet, then the laps of a few
//      workouts whose time in each heart-rate zone has not been worked out yet.
//   3. History       the twelve months before the first sync, one week at a time, newest
//                    first. Progress is saved after every week, so a run that stops early
//                    carries on from the same place next time.
//   4. Summaries for older activities.
//
// The budget keeps every run short and polite to Coros. Saving the same data twice changes
// nothing, so a run can always be repeated safely. All dates are YYYY-MM-DD in the Coros
// account's own time zone; "today" is taken from Coros, not from this server's clock.

import { CorosToolError } from './coros/client.js';
import {
  ParseError, readText, parseSportRecords, parseActivitySummary, parseActivityDetail, parseDailyHealth,
  parseSleepOverview, parseSleepHrv, parseEvoLabHistory, parseRecoveryHistory, parseLapData,
} from './coros/parsers.js';
import { readLaps } from './activity.js';
import { hrZoneSeconds, thresholdHrOn, thresholdsOn, zoneRead, zoneReadSummary, TRAIL_RUN, THRESHOLD_LOOKBACK_DAYS } from './zones.js';
import { sportGroup } from '../config/sports.js';
import { MAX_LAPS_TRIES } from './db.js';

export const STATE_SETTING = 'sync_state';
export const DEFAULT_BUDGET = 40;        // Coros calls per run
export const HISTORY_DAYS = 365;
export const WINDOW_DAYS = 7;
export const LIST_LIMIT = 50;            // activities asked for per call
export const FULL_AT = 20;               // Coros's own default cap: this many back may mean more exist
export const RAW_KEEP_DAYS = 14;
export const PARSER_VERSION = 1;         // raise after fixing a parser, to retry weeks that failed
const MAX_PROBLEM_TRIES = 5;
const PROBLEM_RETRIES_PER_RUN = 2;
const NEW_SUMMARIES_FIRST = 5;
export const RECOVERIES_PER_RUN = 5;     // recovery readings asked for per run…
export const RECOVERY_DAYS = 90;         // …for workouts this recent, newest first
export const ZONES_PER_RUN = 5;          // workouts whose time in zone is worked out per run, newest first

// ── Dates ───────────────────────────────────────────────────────────────────

const toUtc = day => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
export const addDays = (day, count) => new Date(toUtc(day) + count * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((toUtc(to) - toUtc(from)) / 86_400_000);
const compact = day => day.replace(/-/g, '');
const later = (a, b) => (a > b ? a : b);

// ── Rows for the database ───────────────────────────────────────────────────

const activityRow = a => ({
  label_id: a.labelId,
  sport_type: a.sportType,
  sport_name: a.sportName,
  local_date: a.date,
  start_ts: a.startTs,
  end_ts: a.endTs,
  duration_s: a.durationS,
  distance_m: a.distanceM,
  avg_hr: a.avgHr,
  calories: a.calories,
  location: a.location,
});

const healthRow = d => ({
  day: d.date,
  steps: d.steps, calories: d.calories, exercise_min: d.exerciseMin, floors: d.floors,
  stress_avg: d.stressAvg, hr_avg: d.hrAvg, hr_min: d.hrMin, hr_max: d.hrMax, test_rhr: d.testRhr,
  sleep_total_min: d.sleepTotalMin, sleep_deep_min: d.sleepDeepMin, sleep_light_min: d.sleepLightMin,
  sleep_rem_min: d.sleepRemMin, sleep_awake_min: d.sleepAwakeMin,
  sleep_hr_avg: d.sleepHrAvg, sleep_hr_min: d.sleepHrMin, sleep_hr_max: d.sleepHrMax,
});

const sleepRow = d => ({
  day: d.date,
  sleep_score: d.sleepScore, sleep_daily_min: d.sleepDailyMin, sleep_asleep_min: d.sleepAsleepMin,
  sleep_period_min: d.sleepPeriodMin, sleep_awake_count: d.sleepAwakeCount,
  sleep_start: d.sleepStart, sleep_end: d.sleepEnd, naps_min: d.napsMin,
});

const hrvRow = d => ({
  day: d.date,
  hrv_avg: d.hrvAvg, hrv_status: d.hrvStatus, hrv_low: d.hrvLow, hrv_high: d.hrvHigh, hrv_baseline: d.hrvBaseline,
});

const loadRow = d => ({
  day: d.date,
  load_7d: d.load7d, load_6w: d.load6w, load_ratio: d.loadRatio, vo2max: d.vo2max,
  running_level: d.runningLevel, threshold_pace_s: d.thresholdPaceS, threshold_hr: d.thresholdHr,
});

const recoveryRow = d => ({ day: d.date, recovery_pct: d.recoveryPct });

// ── One run ─────────────────────────────────────────────────────────────────

class BudgetSpent extends Error {}

// A problem with one response (Coros refused that call, or its format was not recognised).
// The rest of the run can carry on. Anything else (no connection, the sign-in lapsed, the
// database is down) stops the run.
// What a parsed activity summary sets on the stored activity.
export const summaryPatch = summary => ({
  training_load: summary.trainingLoad,
  elev_gain_m: summary.elevGainM,
  elev_loss_m: summary.elevLossM,
  aerobic_te: summary.aerobicTe,
  anaerobic_te: summary.anaerobicTe,
  training_focus: summary.trainingFocus,
  max_hr: summary.maxHr,
  summary: summary.fields,
});

// A problem with one answer (Coros refused it, or it was not in the expected format), as
// opposed to a problem with the connection, which ends the run.
export const isResponseProblem = err => err instanceof ParseError
  || (err instanceof CorosToolError && !/rate.?limit|too many requests|limit exceeded|try again later/i.test(err.message));

function freshState() {
  return {
    v: 1,
    parserVersion: PARSER_VERSION,
    lastOkDay: null,
    lastOkAt: null,
    history: { loadDone: false, recoveryDone: false, loadTries: 0, recoveryTries: 0 },
    todo: [],              // stretches of days still to load: { from, next }, loaded from `next` backwards
    windowsTotal: 0,       // weeks of history queued so far
    problems: [],          // weeks that could not be read: { dataset, start, end, message, tries }
    lastRun: null,
  };
}

const windowsIn = range => Math.max(0, Math.ceil((daysBetween(range.from, range.next) + 1) / WINDOW_DAYS));

export async function loadState(db) {
  return (await db.getSetting(STATE_SETTING)) || freshState();
}

// Runs one sync and returns the saved state. `onProgress` is told what the run is doing.
export async function runSync({
  client, db, now = Date.now, budget = DEFAULT_BUDGET, trigger = 'manual', onProgress = () => {},
}) {
  const state = await loadState(db);
  if (state.parserVersion !== PARSER_VERSION) {
    state.parserVersion = PARSER_VERSION;
    for (const problem of state.problems) problem.tries = 0;
  }

  const run = {
    trigger,
    startedAt: new Date(now()).toISOString(),
    finishedAt: null,
    calls: 0,
    activitiesAdded: 0,
    activitiesRemoved: 0,
    summaries: 0,
    recoveries: 0,
    zones: 0,
    weeksLoaded: 0,
    warnings: [],
    error: null,
  };
  const progress = phase => onProgress({ phase, calls: run.calls, budget });
  const save = () => db.setSetting(STATE_SETTING, state);

  try {
    await client.withSession(async session => {
      const left = () => budget - run.calls;

      async function call(tool, args, options) {
        if (left() <= 0) throw new BudgetSpent();
        run.calls += 1;
        const result = await session.callTool(tool, args, options);
        return readText(result);
      }

      // The activities between two days, splitting the stretch in half whenever Coros
      // returns as many as it will give in one answer. `complete` is false if even a single
      // day came back full, in which case some may be missing.
      async function listActivities(start, end, options) {
        const { activities } = parseSportRecords(await call('querySportRecords',
          { startDate: compact(start), endDate: compact(end), limit: LIST_LIMIT }, options));
        if (activities.length < FULL_AT) return { activities, complete: true };
        if (start === end) return { activities, complete: false };
        const middle = addDays(start, Math.floor(daysBetween(start, end) / 2));
        const newer = await listActivities(addDays(middle, 1), end, options);
        const older = await listActivities(start, middle, options);
        return { activities: [...newer.activities, ...older.activities], complete: newer.complete && older.complete };
      }

      async function storeActivities(start, end, { activities, complete }) {
        const inRange = activities.filter(a => a.date >= start && a.date <= end);
        const { added } = await db.upsertActivities(inRange.map(activityRow));
        run.activitiesAdded += added;
        if (complete) {
          run.activitiesRemoved += await db.removeActivitiesMissing(start, end, inRange.map(a => a.labelId));
        } else {
          run.warnings.push(`${start} has ${activities.length} or more activities; some may be missing.`);
        }
      }

      const dated = (start, end) => ({ startDate: compact(start), endDate: compact(end) });

      // Each loads one kind of data for a stretch of days.
      const datasets = {
        activities: async (start, end, options) => storeActivities(start, end, await listActivities(start, end, options)),
        health: async (start, end, options) => db.upsertDaily(
          parseDailyHealth(await call('queryDailyHealthData', dated(start, end), options)).days.map(healthRow)),
        sleep: async (start, end, options) => db.upsertDaily(
          parseSleepOverview(await call('querySleepOverview', dated(start, end), options)).days.map(sleepRow)),
        hrv: async (start, end, options) => db.upsertDaily(
          parseSleepHrv(await call('querySleepHrv', dated(start, end), options)).days.map(hrvRow)),
      };

      // Runs one step; a problem with its response becomes a warning and the run carries on.
      async function attempt(label, work) {
        try {
          await work();
          return true;
        } catch (err) {
          if (!isResponseProblem(err)) throw err;
          run.warnings.push(`${label}: ${err.message}`);
          return false;
        }
      }

      // ── 1. Recent days ──────────────────────────────────────────────────
      progress('Reading recent activities');
      const recent = parseSportRecords(await call('querySportRecords', { limit: LIST_LIMIT }));
      if (!recent.range) {
        throw new ParseError('activity list', 'it did not say which days it covers, so today\'s date is unknown');
      }
      const today = recent.range.end;
      const weekStart = recent.range.start;
      await storeActivities(weekStart, today, recent.activities.length < FULL_AT
        ? { activities: recent.activities, complete: true }
        : await listActivities(weekStart, today));

      // How far back the recent look needs to reach to join up with the last good sync.
      const gap = state.lastOkDay ? daysBetween(state.lastOkDay, today) : null;
      const recentDays = gap === null ? WINDOW_DAYS : Math.min(WINDOW_DAYS, Math.max(3, gap + 2));

      if (state.lastOkDay === null) {
        const range = { from: addDays(today, -HISTORY_DAYS), next: addDays(today, -WINDOW_DAYS) };
        state.todo.push(range);
        state.windowsTotal += windowsIn(range);
      } else if (gap > WINDOW_DAYS - 2) {
        // The sync was off for a while: queue the days in between, ahead of older history.
        const range = { from: addDays(state.lastOkDay, -1), next: addDays(today, -WINDOW_DAYS) };
        if (range.from <= range.next) {
          state.todo.unshift(range);
          state.windowsTotal += windowsIn(range);
        }
      }

      progress('Reading recent health data');
      await attempt('Daily health', async () => {
        const health = parseDailyHealth(await call('queryDailyHealthData', { days: recentDays }));
        await db.upsertDaily(health.days.map(healthRow));
        if (health.restingHr !== null) await db.upsertDaily([{ day: today, resting_hr: health.restingHr }]);
      });
      await attempt('Sleep', async () => db.upsertDaily(
        parseSleepOverview(await call('querySleepOverview', { days: recentDays })).days.map(sleepRow)));
      await attempt('Overnight HRV', async () => db.upsertDaily(
        parseSleepHrv(await call('querySleepHrv', { days: recentDays })).days.map(hrvRow)));

      // Training load and recovery: Coros gives a whole year in one answer, so the first
      // successful run takes the year and later runs take only the recent days.
      const yearly = async (label, section, parse, toRow, doneKey, triesKey) => {
        const wantYear = !state.history[doneKey] && state.history[triesKey] < 3;
        const days = wantYear ? HISTORY_DAYS + 1 : recentDays;
        const ok = await attempt(label, async () => db.upsertDaily(
          parse(await call('queryEvoLab', { section, days }, { keep: wantYear })).days.map(toRow)));
        if (wantYear && ok) state.history[doneKey] = true;
        if (wantYear && !ok) state.history[triesKey] += 1;
      };
      await yearly('Training load', 'overview', parseEvoLabHistory, loadRow, 'loadDone', 'loadTries');
      await yearly('Recovery', 'recovery', parseRecoveryHistory, recoveryRow, 'recoveryDone', 'recoveryTries');

      state.lastOkDay = today;
      await save();

      // ── 2 and 4. Activity summaries ─────────────────────────────────────
      async function fetchSummaries(limit, options) {
        const waiting = await db.activitiesNeedingSummary(Math.min(limit, left()));
        for (const { label_id: labelId, sport_type: sportType } of waiting) {
          try {
            const summary = parseActivitySummary(await call('queryActivitySummary', { labelId, sportType }, options));
            await db.saveActivitySummary(labelId, summaryPatch(summary));
            run.summaries += 1;
          } catch (err) {
            if (!isResponseProblem(err)) throw err;
            await db.noteSummaryFailure(labelId);
            run.warnings.push(`Summary of activity ${labelId}: ${err.message}`);
          }
        }
        return waiting.length;
      }

      progress('Reading activity summaries');
      await fetchSummaries(NEW_SUMMARIES_FIRST);

      // Recovery heart rate, for the trend on Insights. A workout page asks for its own the
      // first time it is opened; this fills in the rest of the last few months, a few per
      // run. A workout Coros has no reading for is marked as asked and left alone.
      progress('Reading recovery heart rates');
      const unasked = await db.activitiesNeedingDetail(Math.min(RECOVERIES_PER_RUN, left()), addDays(today, -RECOVERY_DAYS));
      for (const { label_id: labelId, sport_type: sportType } of unasked) {
        try {
          const detail = parseActivityDetail(await call('queryActivityDetail', { labelId, sportType }));
          await db.saveActivityDetail(labelId, { recovery: detail.recovery });
          run.recoveries += 1;
        } catch (err) {
          if (!isResponseProblem(err)) throw err;
          await db.noteDetailFailure(labelId);
        }
      }

      // Time in each heart-rate zone, for the status and Insights. Coros sends no such figure,
      // so it is worked out from a workout's laps and the threshold heart rate Coros had on
      // that day. Laps already stored (a workout page that has been opened) cost no call.
      // After three failed tries the whole workout is counted in the zone of its average
      // heart rate, so one unreadable workout cannot hold up the rest. A run also gets its
      // lap-by-lap reading of pace zone against heart-rate zone, the one its own page shows,
      // kept so Insights can draw every run without reading a year of laps.
      progress('Working out time in zone');
      const unzoned = await db.activitiesNeedingZones(ZONES_PER_RUN);
      const dailyRows = unzoned.length ? await db.listDaily() : [];
      const thresholdDays = dailyRows.filter(row => Number(row.threshold_hr) > 0);
      for (const row of thresholdDays.length ? unzoned : []) {
        let lapData = await db.getLaps(row.label_id);
        if (lapData === null) {
          if (left() <= 0) break;
          try {
            lapData = parseLapData(await call('queryActivityLapData', { labelId: row.label_id, sportType: row.sport_type }));
            await db.saveLaps(row.label_id, lapData);
          } catch (err) {
            if (!isResponseProblem(err)) throw err;
            if (await db.noteLapsFailure(row.label_id) < MAX_LAPS_TRIES) continue;
          }
        }
        const laps = lapData ? readLaps(lapData, row.distance_m).laps : [];
        const isRun = sportGroup(row.sport_type) === 'run' || row.sport_type === TRAIL_RUN;
        // The same thresholds the workout page reads this run against (see /api/activities/:id).
        const lookFrom = addDays(row.local_date, -THRESHOLD_LOOKBACK_DAYS);
        const thresholds = isRun ? thresholdsOn(dailyRows.filter(day => day.day >= lookFrom), row.local_date) : null;
        await db.saveActivityZones(row.label_id,
          hrZoneSeconds({ laps, durationS: row.duration_s, avgHr: row.avg_hr }, thresholdHrOn(thresholdDays, row.local_date)),
          isRun ? zoneReadSummary(zoneRead(laps, thresholds)) : null);
        run.zones += 1;
      }

      // ── 3. History, one week at a time ──────────────────────────────────
      const retryable = state.problems.filter(problem => problem.tries < MAX_PROBLEM_TRIES)
        .slice(0, PROBLEM_RETRIES_PER_RUN);
      for (const problem of retryable) {
        if (left() <= 0) break;
        try {
          await datasets[problem.dataset](problem.start, problem.end, { keep: false });
          state.problems = state.problems.filter(other => other !== problem);
        } catch (err) {
          if (!isResponseProblem(err)) throw err;
          problem.tries += 1;
          problem.message = err.message;
        }
        await save();
      }

      while (state.todo.length > 0 && left() >= Object.keys(datasets).length) {
        const range = state.todo[0];
        const end = range.next;
        const start = later(range.from, addDays(end, -(WINDOW_DAYS - 1)));
        progress(`Loading history: week of ${start}`);

        for (const [dataset, load] of Object.entries(datasets)) {
          try {
            await load(start, end, { keep: true });
          } catch (err) {
            if (!isResponseProblem(err)) throw err;
            state.problems.push({ dataset, start, end, message: err.message, tries: 1 });
            state.problems = state.problems.slice(-60);
          }
        }

        range.next = addDays(start, -1);
        if (range.next < range.from) state.todo.shift();
        run.weeksLoaded += 1;
        await save();
      }

      if (state.todo.length === 0) {
        progress('Reading older activity summaries');
        await fetchSummaries(left(), { keep: true });
      }
    });
  } catch (err) {
    if (!(err instanceof BudgetSpent)) {
      run.error = { code: err.code || 'sync_failed', message: err.message };
    }
  }

  run.finishedAt = new Date(now()).toISOString();
  if (!run.error) state.lastOkAt = run.finishedAt;
  run.warnings = run.warnings.slice(0, 20);
  state.lastRun = run;
  await save();

  if (!run.error) {
    const cutoff = new Date(now() - RAW_KEEP_DAYS * 86_400_000).toISOString();
    await db.pruneRawResponses(cutoff).catch(err => console.error('Could not tidy old Coros responses:', err.message));
  }
  return state;
}

// ── The part the server talks to ────────────────────────────────────────────

// What the Settings screen and the hourly job are told. Holds no training data.
export function describeState(state, { syncing = false, progress = null } = {}) {
  const weeksLeft = state.todo.reduce((sum, range) => sum + windowsIn(range), 0);
  return {
    syncing,
    progress,
    lastOkAt: state.lastOkAt,
    lastRun: state.lastRun,
    history: {
      started: state.windowsTotal > 0,
      done: state.windowsTotal > 0 && weeksLeft === 0,
      weeksTotal: state.windowsTotal,
      weeksDone: Math.max(0, state.windowsTotal - weeksLeft),
      trainingLoadYear: state.history.loadDone,
      recoveryYear: state.history.recoveryDone,
    },
    problems: state.problems.map(({ dataset, start, end, message }) => ({ dataset, start, end, message })),
  };
}

// One sync at a time. start() returns straight away; the run carries on in the background.
// onFinished(state) is called after each run that got as far as saving its state, whether or
// not it stopped early; the server uses it to bring the over-reaching status up to date.
export function createSync({ client, db, now = Date.now, budget = DEFAULT_BUDGET, onFinished = null }) {
  let running = null;
  let progress = null;

  return {
    isRunning: () => running !== null,

    start(trigger) {
      if (running) return false;
      progress = { phase: 'Starting', calls: 0, budget };
      running = runSync({ client, db, now, budget, trigger, onProgress: update => { progress = update; } })
        .then(state => (onFinished ? onFinished(state) : null))
        .catch(err => console.error('The sync stopped unexpectedly:', err.message))
        .finally(() => { running = null; progress = null; });
      return true;
    },

    // Resolves when the current run, if any, has finished.
    idle: () => running || Promise.resolve(),

    async status() {
      return describeState(await loadState(db), { syncing: running !== null, progress });
    },
  };
}
