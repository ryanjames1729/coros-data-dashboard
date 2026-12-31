// One workout in depth: its laps, the analysis read from them (src/analysis.js), and how it
// compares with similar past workouts.
//
// Everything is worked out in metres, seconds and beats per minute. The screen converts to
// miles or kilometres. All but the last section is plain arithmetic on stored values; the last
// section fetches a workout's laps and recovery heart rate from Coros the first time it is
// opened.

import { toView, addDays } from './metrics.js';
import { sportGroup } from '../config/sports.js';
import { readText, parseActivitySummary, parseLapData, parseActivityDetail } from './coros/parsers.js';
import { summaryPatch, isResponseProblem } from './sync.js';
import { analyse, heartRateDrift, MIN_LAPS_FOR_DRIFT } from './analysis.js';
import { zoneRead, TRAIL_RUN } from './zones.js';

export { heartRateDrift, MIN_LAPS_FOR_DRIFT };

export const SIMILAR_WITHIN = 0.15;      // within 15% of the distance (or of the time)
export const SIMILAR_LIMIT = 5;
export const SIMILAR_DAYS = 365;

// Columns left out of the table of Coros's own lap columns. Coros sends a climb's style as a
// code number from 1 to 255 that only its app can turn into words.
export const HIDDEN_LAP_COLUMNS = [/style/i];

const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const positive = value => (number(value) !== null && value > 0 ? value : null);

// ── Laps ────────────────────────────────────────────────────────────────────

// Coros sends lap distance in centimetres in one response shape and metres in another. The
// column heading says which; failing that, the total that best matches the activity decides.
function distanceScale(data, laps, activityDistanceM) {
  const column = (data.columns || []).find(entry => entry.name === 'distance');
  if (column && /\(cm\)/i.test(column.label || '')) return 0.01;
  if (column && /\((m|meters|metres)\)/i.test(column.label || '')) return 1;
  const total = laps.reduce((sum, lap) => sum + (number(lap.distance) || 0), 0);
  if (activityDistanceM > 0 && total > 0) {
    return Math.abs(total / 100 - activityDistanceM) < Math.abs(total - activityDistanceM) ? 0.01 : 1;
  }
  return 1;
}

// Coros groups laps (recorded laps, and a one-lap total). The recorded group with the most
// laps is the one shown.
function recordedGroup(data) {
  const groups = Array.isArray(data?.lapGroups) ? data.lapGroups : [];
  return groups.filter(group => group.type !== -1 && Array.isArray(group.laps) && group.laps.length > 0)
    .sort((a, b) => b.laps.length - a.laps.length)[0] || null;
}

// The laps as Coros lays them out for the sport: every column it lists that holds a value in
// at least one lap, under Coros's own heading. Used for climbing, strength and any other
// workout whose laps are not stretches of distance, where the columns that matter differ from
// sport to sport. Distance sent in centimetres is given in metres.
//   -> { columns: [{ name, label }], rows: [{ <name>: value }] }, or null without laps
export function lapsAsSent(data) {
  const recorded = recordedGroup(data);
  if (!recorded) return null;
  const filled = value => value !== null && value !== undefined && value !== '' && value !== 0
    && (typeof value === 'number' || typeof value === 'string');
  const hidden = column => HIDDEN_LAP_COLUMNS.some(pattern => pattern.test(column.name) || pattern.test(column.label || ''));
  const listed = (Array.isArray(data.columns) ? data.columns : [])
    .filter(column => column && typeof column.name === 'string' && !hidden(column));
  const inCm = column => /\(cm\)/i.test(column.label || '');
  const columns = listed
    .filter(column => recorded.laps.some(lap => filled(lap[column.name])))
    .map(column => ({
      name: column.name,
      label: inCm(column) ? String(column.label).replace(/\(cm\)/i, '(m)') : String(column.label || column.name),
      scale: inCm(column) ? 0.01 : 1,
    }));
  if (columns.length === 0) return null;
  const value = (lap, column) => {
    const sent = lap[column.name];
    if (!filled(sent)) return null;
    return typeof sent === 'number' && column.scale !== 1 ? Math.round(sent * column.scale * 100) / 100 : sent;
  };
  return {
    columns: columns.map(({ name, label }) => ({ name, label })),
    rows: recorded.laps.map(lap => Object.fromEntries(columns.map(column => [column.name, value(lap, column)]))),
  };
}

// A climbing session, problem by problem. Coros sends each climb as a lap carrying its grade
// ("V3"; nothing when no grade was picked) and each rest as a separate lap of mode 3. Here a
// climb and the rest after it become one row.
//   -> { problems: [{ n, grade, timeS, restS, avgHr, maxHr, heightM }],
//        grades: [{ grade, count }]   easiest first, ungraded (grade null) last
//        climbTimeS, restTimeS }, or null when the laps are not laid out this way
const REST_LAP_MODE = 3;

export function readClimbs(data) {
  const recorded = recordedGroup(data);
  const hasGrades = (Array.isArray(data?.columns) ? data.columns : []).some(column => column && column.name === 'grade');
  if (!recorded || !hasGrades) return null;

  const problems = [];
  for (const lap of recorded.laps) {
    const seconds = positive(lap.time);
    if (lap.mode === REST_LAP_MODE) {
      if (problems.length > 0 && seconds) problems[problems.length - 1].restS += seconds;
      continue;
    }
    problems.push({
      n: problems.length + 1,
      grade: typeof lap.grade === 'string' && lap.grade.trim() ? lap.grade.trim() : null,
      timeS: seconds, restS: 0,
      avgHr: positive(lap.avgHr), maxHr: positive(lap.maxHr), heightM: positive(lap.elevGain),
    });
  }
  if (problems.length === 0) return null;

  const counts = new Map();
  for (const problem of problems) counts.set(problem.grade, (counts.get(problem.grade) || 0) + 1);
  // "V10" sorts after "V9": compare the number in the grade first, then the text.
  const order = grade => (grade === null ? [Infinity, ''] : [Number((grade.match(/\d+/) || [Infinity])[0]), grade]);
  const grades = [...counts.entries()].map(([grade, count]) => ({ grade, count }))
    .sort((a, b) => order(a.grade)[0] - order(b.grade)[0] || (order(a.grade)[1] < order(b.grade)[1] ? -1 : 1));
  return {
    problems: problems.map(problem => ({ ...problem, restS: problem.restS || null })),
    grades,
    climbTimeS: problems.reduce((sum, problem) => sum + (problem.timeS || 0), 0),
    restTimeS: problems.reduce((sum, problem) => sum + problem.restS, 0),
  };
}

// Turns the stored lap response into plain laps.
export function readLaps(data, activityDistanceM = null) {
  const groups = Array.isArray(data?.lapGroups) ? data.lapGroups : [];
  const recorded = recordedGroup(data);
  const total = groups.find(group => group.type === -1 && Array.isArray(group.laps) && group.laps.length > 0);
  const maxHr = positive(total?.laps[0]?.maxHr);
  if (!recorded) return { laps: [], maxHr };

  const scale = distanceScale(data, recorded.laps, activityDistanceM);
  const laps = recorded.laps.map((lap, index) => {
    const distanceM = positive(lap.distance) === null ? null : lap.distance * scale;
    const timeS = positive(lap.time);
    return {
      lap: number(lap.lapIndex) ?? index + 1,
      distanceM,
      timeS,
      speedMps: distanceM && timeS ? distanceM / timeS : null,
      avgHr: positive(lap.avgHr),
      maxHr: positive(lap.maxHr),
      elevGainM: number(lap.elevGain),
      descentM: number(lap.totalDescent),
      // What a run adds. Coros sends effort pace in seconds per kilometre, stride length in
      // centimetres and ground time in milliseconds; a column it leaves out reads as null.
      effortSpeedMps: positive(lap.adjustedPace) === null ? null : 1000 / lap.adjustedPace,
      powerW: positive(lap.avgPower),
      cadence: positive(lap.avgCadence),
      strideM: positive(lap.avgStrideLength) === null ? null : lap.avgStrideLength / 100,
      groundMs: positive(lap.groundTime),
    };
  });
  return { laps, maxHr: maxHr ?? (Math.max(0, ...laps.map(lap => lap.maxHr || 0)) || null) };
}

// ── Similar past workouts ───────────────────────────────────────────────────

// Earlier workouts of the same Coros sport, within 15% of this one's distance (or of its
// time, for sports without distance), from the twelve months before it. Newest first.
// The rows picked, newest first. `rows` may be the short form the activity list gives.
export function pickSimilar(activity, rows) {
  const byDistance = positive(activity.distance_m) !== null;
  const mine = byDistance ? activity.distance_m : positive(activity.duration_s);
  if (mine === null) return [];
  const earliest = addDays(activity.local_date, -SIMILAR_DAYS);
  const before = other => other.local_date < activity.local_date
    || (other.local_date === activity.local_date && (other.start_ts || 0) < (activity.start_ts || 0));
  return rows
    .filter(other => other.label_id !== activity.label_id && other.sport_type === activity.sport_type)
    .filter(other => other.local_date >= earliest && before(other))
    .filter(other => {
      const theirs = byDistance ? positive(other.distance_m) : positive(other.duration_s);
      return theirs !== null && Math.abs(theirs - mine) / mine <= SIMILAR_WITHIN;
    })
    .sort((a, b) => (a.local_date === b.local_date ? (b.start_ts || 0) - (a.start_ts || 0) : (a.local_date < b.local_date ? 1 : -1)))
    .slice(0, SIMILAR_LIMIT);
}

// `summaries` maps an activity's id to its stored summary lines, for the picked rows. With
// them, runs are also compared by effort pace, cadence, stride length and power.
export function similarWorkouts(activity, rows, summaries = new Map()) {
  const byDistance = positive(activity.distance_m) !== null;
  const items = pickSimilar(activity, rows);
  const figures = item => runFigures(item.summary ?? summaries.get(item.label_id));
  return {
    basis: byDistance ? 'distance' : 'duration',
    items: items.map(item => ({ ...toView(item), effortSpeedMps: figures(item).effortSpeedMps })),
    comparison: compare(activity, items, figures),
  };
}

const speedOf = row => (positive(row.distance_m) && positive(row.duration_s) ? row.distance_m / row.duration_s : null);
const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

// What a run's summary adds, read from the lines Coros sent ("Adjusted Pace: 5:20 /km").
//   -> { effortSpeedMps, cadence, strideM, powerW }, each null when the line is absent
export function runFigures(summary) {
  const lines = summary && typeof summary === 'object' ? summary : {};
  const text = label => (typeof lines[label] === 'string' ? lines[label] : '');
  const pace = text('Adjusted Pace').match(/^(\d+):(\d{2})\s*\/\s*(km|mi)\b/i);
  const amount = (label, unit) => {
    const found = text(label).match(new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*${unit}\\b`, 'i'));
    return found && Number(found[1]) > 0 ? Number(found[1]) : null;
  };
  const paceS = pace ? Number(pace[1]) * 60 + Number(pace[2]) : 0;
  return {
    effortSpeedMps: paceS > 0 ? (pace[3].toLowerCase() === 'mi' ? 1609.344 : 1000) / paceS : null,
    cadence: amount('Average Cadence', 'spm'),
    strideM: amount('Average Stride Length', 'm'),
    powerW: amount('Average Power', 'W'),
  };
}

// This workout against the average of the similar ones.
function compare(activity, items, figures) {
  if (items.length === 0) return null;
  const known = values => values.filter(value => value !== null);
  const speeds = known(items.map(speedOf));
  const rates = known(items.map(item => positive(item.avg_hr)));
  const loads = known(items.map(item => positive(item.training_load)));
  const mine = runFigures(activity.summary);
  const theirs = items.map(figures);
  const usual = key => mean(known(theirs.map(entry => entry[key])));
  return {
    count: items.length,
    speedMps: speedOf(activity),
    usualSpeedMps: mean(speeds),
    effortSpeedMps: mine.effortSpeedMps,
    usualEffortSpeedMps: usual('effortSpeedMps'),
    avgHr: positive(activity.avg_hr),
    usualAvgHr: rates.length ? Math.round(mean(rates)) : null,
    cadence: mine.cadence,
    usualCadence: usual('cadence') === null ? null : Math.round(usual('cadence')),
    strideM: mine.strideM,
    usualStrideM: usual('strideM'),
    powerW: mine.powerW,
    usualPowerW: usual('powerW') === null ? null : Math.round(usual('powerW')),
    load: positive(activity.training_load),
    usualLoad: loads.length ? Math.round(mean(loads)) : null,
  };
}

// ── What the screen asks for ────────────────────────────────────────────────

// Summary lines already shown as their own figures; the rest are listed as Coros sent them.
const SHOWN_ELSEWHERE = /^(workout time|distance|calories|average heart rate|max heart rate|elevation gain( \/ loss)?|elevation loss|training load|aerobic te|anaerobic te|training focus|average (speed|pace)|hardest grade|total ascent)$/i;

// A run's lines that become figures of their own, once read (see runFigures).
const RUN_LINES = { 'adjusted pace': 'effortSpeedMps', 'average cadence': 'cadence', 'average stride length': 'strideM', 'average power': 'powerW' };

// "54 m" → 54. Coros gives a climbing session's height gained as "Total Ascent".
const metres = text => {
  const match = typeof text === 'string' ? text.replace(/,/g, '').match(/^(\d+(?:\.\d+)?)\s*m\b/) : null;
  return match ? Number(match[1]) : null;
};

export function buildActivity(row, { lapData = null, rows = [], summaries = new Map(), thresholds = null } = {}) {
  const { laps, maxHr } = lapData ? readLaps(lapData, row.distance_m) : { laps: [], maxHr: null };
  const summary = row.summary && typeof row.summary === 'object' ? row.summary : {};
  const climbs = lapData && sportGroup(row.sport_type) === 'climb' ? readClimbs(lapData) : null;
  // Laps of a climb or a strength session are not stretches of a route, so only the recovery
  // reading is read for those.
  const onFoot = ['run', 'trail'].includes(sportGroup(row.sport_type));
  const analysis = analyse(lapData && !climbs ? laps : [], { recovery: row.recovery, onFoot });
  // Zones are for runs: a hike's effort pace sits below every running zone.
  const runs = sportGroup(row.sport_type) === 'run' || row.sport_type === TRAIL_RUN;
  analysis.zones = runs && lapData ? zoneRead(laps, thresholds) : null;
  const figures = runFigures(summary);
  return {
    activity: {
      ...toView(row),
      elevGainM: row.elev_gain_m ?? metres(summary['Total Ascent']),
      hardestGrade: typeof summary['Hardest Grade'] === 'string' ? summary['Hardest Grade'] : null,
      endTs: row.end_ts ?? null,
      calories: row.calories ?? null,
      speedMps: speedOf(row),
      maxHr: row.max_hr ?? maxHr,
      elevLossM: row.elev_loss_m ?? null,
      aerobicTe: row.aerobic_te ?? null,
      anaerobicTe: row.anaerobic_te ?? null,
      trainingFocus: row.training_focus ?? null,
      hasSummary: Boolean(row.summary_at),
      ...figures,
    },
    more: Object.entries(summary)
      .filter(([label]) => !SHOWN_ELSEWHERE.test(label) && (figures[RUN_LINES[label.toLowerCase()]] ?? null) === null)
      .map(([label, value]) => ({ label, value })),
    laps,
    climbs,
    // Climbing, strength and anything else whose laps are not stretches of distance are shown
    // column by column as Coros sends them.
    lapsAsSent: laps.length > 0 && (['climb', 'other'].includes(sportGroup(row.sport_type)) || laps.every(lap => lap.distanceM === null))
      ? lapsAsSent(lapData) : null,
    hasLaps: lapData !== null,
    analysis,
    drift: analysis.drift,
    similar: similarWorkouts(row, rows, summaries),
  };
}

// ── Fetching what is missing ────────────────────────────────────────────────

export const RETRY_AFTER_MS = 60 * 60_000;

// Reads one activity with its laps. Laps, the recovery heart rate (and the summary, if the
// sync has not reached it yet) are fetched from Coros the first time the activity is opened,
// then kept. Three read-only calls at most; after a failure Coros is not asked again about
// that activity for an hour. A missing recovery reading is never reported as a problem: the
// page simply leaves that read out.
//   load(id) -> null, or { row, lapData, notice }
//   notice: null | 'not_connected' | 'unavailable' | 'unreachable' | 'storage'
export function createActivityReader({ client, db, now = Date.now }) {
  const failedAt = new Map();   // `${id}:${what}` -> time
  const loading = new Map();    // id -> promise, so two requests share one fetch

  const mayAsk = key => !failedAt.has(key) || now() - failedAt.get(key) >= RETRY_AFTER_MS;

  async function fetchMissing(row, wants) {
    let notice = null;
    const args = { labelId: row.label_id, sportType: row.sport_type };
    try {
      await client.withSession(async session => {
        for (const what of wants) {
          try {
            if (what === 'summary') {
              const summary = parseActivitySummary(readText(await session.callTool('queryActivitySummary', args)));
              await db.saveActivitySummary(row.label_id, summaryPatch(summary));
            } else if (what === 'detail') {
              const detail = parseActivityDetail(readText(await session.callTool('queryActivityDetail', args)));
              await db.saveActivityDetail(row.label_id, { recovery: detail.recovery });
            } else {
              await db.saveLaps(row.label_id, parseLapData(readText(await session.callTool('queryActivityLapData', args))));
            }
            failedAt.delete(`${row.label_id}:${what}`);
          } catch (err) {
            if (!isResponseProblem(err)) throw err;
            failedAt.set(`${row.label_id}:${what}`, now());
            if (what !== 'detail') notice = 'unavailable';
          }
        }
      });
    } catch (err) {
      if (err.code === 'not_connected') return 'not_connected';
      console.error(`Could not fetch activity details: ${err.message}`);
      for (const what of wants) failedAt.set(`${row.label_id}:${what}`, now());
      return 'unreachable';
    }
    return notice;
  }

  async function load(labelId) {
    const row = await db.getActivity(labelId);
    if (!row) return null;
    let lapData;
    try {
      lapData = await db.getLaps(labelId);
    } catch (err) {
      // Most likely the laps table has not been created yet. Show the workout without laps
      // and ask Coros nothing, since the answer could not be kept.
      console.error(`Could not read stored laps: ${err.message}`);
      return { row, lapData: null, notice: 'storage' };
    }
    // The recovery reading has its own columns. Until they exist in the database it could not
    // be kept, so it is not asked for.
    const canKeepDetail = 'detail_at' in row;
    const needed = [!row.summary_at && 'summary', lapData === null && 'laps'].filter(Boolean);
    const missing = [...needed, canKeepDetail && !row.detail_at && 'detail'].filter(Boolean);
    const wants = missing.filter(what => mayAsk(`${labelId}:${what}`));
    if (wants.length === 0) return { row, lapData, notice: needed.length ? 'unavailable' : null };

    if (!loading.has(labelId)) {
      loading.set(labelId, fetchMissing(row, wants).finally(() => loading.delete(labelId)));
    }
    const notice = await loading.get(labelId);
    // With only the recovery reading outstanding, the page is whole without it.
    return { row: await db.getActivity(labelId), lapData: await db.getLaps(labelId), notice: needed.length ? notice : null };
  }

  // Coros's own answers about one workout, word for word, as a file to look at when the page
  // does not show something the Coros app does. Three read-only requests.
  async function sample(labelId) {
    const row = await db.getActivity(labelId);
    if (!row) return null;
    const args = { labelId: row.label_id, sportType: row.sport_type };
    const samples = [];
    await client.withSession(async session => {
      for (const tool of ['queryActivitySummary', 'queryActivityLapData', 'queryActivityDetail']) {
        try {
          samples.push({ tool, args, ok: true, result: await session.callTool(tool, args) });
        } catch (err) {
          if (!isResponseProblem(err)) throw err;
          samples.push({ tool, args, ok: false, error: err.message });
        }
      }
    });
    return { createdAt: new Date(now()).toISOString(), sportType: row.sport_type, sportName: row.sport_name, samples };
  }

  return { load, sample };
}
