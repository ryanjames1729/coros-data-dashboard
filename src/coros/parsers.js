// Turns Coros's text responses into plain values.
//
// Coros answers in text meant for reading, not in a fixed data format, so every parser here:
//   - checks that the response is the kind it expects, and raises ParseError if it is not,
//     so a format change shows up as a reported problem instead of silently missing data;
//   - treats a value it cannot read ("No data", a missing line) as null, never as zero.
//
// The formats were taken from real responses on 2026-12-30. Dates come back as YYYY-MM-DD in
// the account's own time zone.

import { textOf } from './client.js';

export class ParseError extends Error {
  constructor(what, detail) {
    super(`The ${what} response from Coros was not in the expected format: ${detail}`);
    this.code = 'parse_error';
  }
}

// Most Coros text arrives wrapped as a quoted string ("Sport Records …\n…"). Unwrap it once.
export function unwrap(text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const inner = JSON.parse(trimmed);
      if (typeof inner === 'string') return inner.trim();
    } catch { /* not a quoted string after all */ }
  }
  return trimmed;
}

// The readable text of a tool result.
export const readText = result => unwrap(textOf(result));

// ── Small value readers ─────────────────────────────────────────────────────

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The value after "Label:" up to the next "|" or the end of the line.
function field(block, label) {
  const match = block.match(new RegExp(`(?:^|[|\\n])[ \\t]*${escapeRegex(label)}:[ \\t]*([^|\\n]*)`, 'i'));
  if (!match) return null;
  const value = match[1].trim();
  return value === '' || /^(no data|not available|n\/a|--?)$/i.test(value) ? null : value;
}

// "1,389", "945 kcal", "21.5 km/h", "79 %" → a number. Anything else → null.
function number(value) {
  if (value === null || value === undefined) return null;
  const match = String(value).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

const integer = value => {
  const n = number(value);
  return n === null ? null : Math.round(n);
};

// "9h 43min", "58 min", "2h" → minutes.
export function minutes(value) {
  if (value === null || value === undefined) return null;
  const match = String(value).match(/^\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*min)?/i);
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  return Number(match[1] || 0) * 60 + Number(match[2] || 0);
}

// "1:34:28" or "36:25" → seconds.
export function clockSeconds(value) {
  if (value === null || value === undefined) return null;
  const match = String(value).match(/(\d+):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  return match[3] === undefined
    ? Number(match[1]) * 60 + Number(match[2])
    : Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

// "33.83 km", "850 m", "5.2 mi" → metres.
function metres(value) {
  const n = number(value);
  if (n === null) return null;
  if (/\bmi\b/i.test(value)) return Math.round(n * 1609.344);
  if (/\bkm\b/i.test(value)) return Math.round(n * 1000);
  return Math.round(n);
}

const isoDay = compact => `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;

// True when Coros plainly says there is nothing for the dates asked.
const saysEmpty = text => text.length < 400 && /\bno\b[^.\n]*\b(records?|activit|data|sleep|results?)\b|not available/i.test(text);

// ── Activity list (querySportRecords) ───────────────────────────────────────

// → { range: { start, end } | null, activities: [...] }, newest first as Coros sends them.
export function parseSportRecords(text) {
  const body = unwrap(text);
  const header = body.match(/^Sport Records\s+\S\s+(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})\s+\((\d+) records?\)/);
  if (!header) {
    if (saysEmpty(body)) return { range: null, activities: [] };
    throw new ParseError('activity list', 'the "Sport Records" heading is missing');
  }

  const activities = [];
  const starts = [...body.matchAll(/^\s*\d+\.\s+(.+?)\s+[—–-]\s+(\d{4}-\d{2}-\d{2})\s*$/gm)];
  starts.forEach((start, index) => {
    const block = body.slice(start.index + start[0].length, starts[index + 1]?.index ?? body.length);
    const labelId = field(block, 'LabelId');
    const sportType = integer(field(block, 'SportType'));
    if (!labelId || !/^\d+$/.test(labelId) || sportType === null) {
      throw new ParseError('activity list', `activity ${index + 1} has no LabelId or SportType`);
    }
    const stamp = name => {
      const match = block.match(new RegExp(`${name}=(\\d+)`));
      return match ? Number(match[1]) : null;
    };
    const distance = field(block, 'Distance');
    activities.push({
      labelId,
      sportType,
      sportName: start[1].trim(),
      date: start[2],
      startTs: stamp('startTimestamp'),
      endTs: stamp('endTimestamp'),
      durationS: clockSeconds(field(block, 'Duration')),
      distanceM: distance === null ? null : metres(distance),
      avgHr: integer(field(block, 'Avg HR')),
      calories: integer(field(block, 'Calories')),
      location: field(block, 'Location'),
    });
  });

  if (activities.length !== Number(header[3])) {
    throw new ParseError('activity list',
      `the heading says ${header[3]} records but ${activities.length} could be read`);
  }
  return { range: { start: header[1], end: header[2] }, activities };
}

// ── One activity's summary (queryActivitySummary) ───────────────────────────

// → { trainingLoad, elevGainM, elevLossM, aerobicTe, anaerobicTe, trainingFocus, maxHr, fields }
// `fields` holds every "Label: value" line as text, so later screens can use more of them
// without asking Coros again.
export function parseActivitySummary(text) {
  const body = unwrap(text);
  const fields = {};
  for (const line of body.split('\n')) {
    const match = line.match(/^\s*([A-Za-z0-9][^:]{0,60}):\s+(.+?)\s*$/);
    if (match) fields[match[1].trim()] = match[2];
  }
  if (!/Activity Details/i.test(body.split('\n')[0] || '') || Object.keys(fields).length < 2) {
    throw new ParseError('activity summary', 'the "Activity Details" heading or its values are missing');
  }

  const get = label => {
    const key = Object.keys(fields).find(name => name.toLowerCase() === label.toLowerCase());
    const value = key ? fields[key] : null;
    return value && !/^(no data|not available|n\/a|--?)$/i.test(value) ? value : null;
  };

  let elevGainM = integer(get('Elevation Gain'));
  let elevLossM = integer(get('Elevation Loss'));
  const both = get('Elevation Gain / Loss');
  if (both) {
    const [gain, loss] = both.split('/');
    elevGainM = integer(gain);
    elevLossM = integer(loss);
  }

  return {
    trainingLoad: integer(get('Training Load')),
    elevGainM,
    elevLossM,
    aerobicTe: number(get('Aerobic TE')),
    anaerobicTe: number(get('Anaerobic TE')),
    trainingFocus: get('Training Focus'),
    maxHr: integer(get('Max Heart Rate')),
    fields,
  };
}

// ── One activity's laps (queryActivityLapData) ──────────────────────────────

// This one arrives as data, not prose. It is kept whole, so the laps can be read again later
// without asking Coros; src/activity.js picks out what the screen shows.
export function parseLapData(text) {
  let data;
  try {
    data = JSON.parse(unwrap(text));
  } catch {
    throw new ParseError('lap data', 'it is not in the data format expected');
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.lapGroups)) {
    throw new ParseError('lap data', 'it has no list of lap groups');
  }
  return data;
}

// ── One activity's detail (queryActivityDetail) ─────────────────────────────

// Only the recovery heart rate is read: how heart rate fell once the workout was stopped.
// Coros gives the reading at stop, after one and two minutes, and one reading per second.
// → { recovery: { startHr, oneMinHr, twoMinHr, samples: [bpm, …] } | null }
// recovery is null when Coros has none for the workout ("not available").
export function parseActivityDetail(text) {
  const body = unwrap(text);
  if (!/^Activity detail\b/i.test(body)) {
    throw new ParseError('activity detail', 'the "Activity detail" heading is missing');
  }
  const line = body.match(/^\s*Recovery heart rate:\s*(.+)$/im);
  if (!line || !/\d/.test(line[1])) return { recovery: null };

  const list = body.match(/^\s*Seconds\s+1\D+\d+\s*\(bpm\):\s*([\d\s]+)$/im);
  // A reading the watch missed is kept as a gap, so the rest stay at their own seconds.
  const samples = list ? list[1].trim().split(/\s+/).map(Number).map(value => (value > 0 && value < 260 ? value : null)) : [];
  const read = pattern => { const found = line[1].match(pattern); return found ? Number(found[1]) : null; };
  const startHr = read(/(\d+)\s*(?:→|->|to)\s*\d+\s*bpm/i) ?? samples[0] ?? null;
  const oneMinHr = read(/1\s*min\s+(\d+)\s*bpm/i) ?? samples[59] ?? null;
  const twoMinHr = read(/2\s*min\s+(\d+)\s*bpm/i) ?? samples[119] ?? null;
  if (startHr === null || oneMinHr === null) {
    throw new ParseError('activity detail', 'the recovery heart rate is not in the form expected');
  }
  return { recovery: { startHr, oneMinHr, twoMinHr, samples } };
}

// ── Daily health (queryDailyHealthData) ─────────────────────────────────────

// → { restingHr, days: [...] }. restingHr is Coros's current resting heart rate, given once
// per response rather than per day.
export function parseDailyHealth(text) {
  const body = unwrap(text);
  if (!/^Daily Health Data/.test(body)) {
    if (saysEmpty(body)) return { restingHr: null, days: [] };
    throw new ParseError('daily health', 'the "Daily Health Data" heading is missing');
  }
  const heading = body.split('\n')[0];
  const resting = heading.match(/Resting HR \(current\):\s*(\d+)/);

  const days = [];
  const starts = [...body.matchAll(/^---\s*(\d{8})\s*---\s*$/gm)];
  starts.forEach((start, index) => {
    const block = body.slice(start.index + start[0].length, starts[index + 1]?.index ?? body.length);
    const trio = label => {
      const match = block.match(new RegExp(`${label}:\\s*Avg (\\d+) bpm \\| Min (\\d+) bpm \\| Max (\\d+) bpm`));
      return match ? match.slice(1).map(Number) : [null, null, null];
    };
    const [hrAvg, hrMin, hrMax] = trio('Heart Rate');
    const [sleepHrAvg, sleepHrMin, sleepHrMax] = trio('Sleep HR');
    days.push({
      date: isoDay(start[1]),
      steps: integer(field(block, 'Steps')),
      calories: integer(field(block, 'Calories')),
      exerciseMin: minutes(field(block, 'Exercise')),
      floors: integer(field(block, 'Floors')),
      stressAvg: integer(field(block, 'Average Stress')),
      hrAvg, hrMin, hrMax,
      testRhr: integer(field(block, 'Test RHR')),
      sleepTotalMin: minutes(field(block, 'Total')),
      sleepDeepMin: minutes(field(block, 'Deep')),
      sleepLightMin: minutes(field(block, 'Light')),
      sleepRemMin: minutes(field(block, 'REM')),
      sleepAwakeMin: minutes(field(block, 'Awake')),
      sleepHrAvg, sleepHrMin, sleepHrMax,
    });
  });
  return { restingHr: resting ? Number(resting[1]) : null, days };
}

// ── Sleep overview (querySleepOverview) ─────────────────────────────────────

// → { days: [...] }. A night Coros has not finished processing is left out, not stored as 0.
export function parseSleepOverview(text) {
  const body = unwrap(text);
  if (!/^Sleep Overview/.test(body)) {
    if (saysEmpty(body)) return { days: [] };
    throw new ParseError('sleep overview', 'the "Sleep Overview" heading is missing');
  }
  const days = [];
  const starts = [...body.matchAll(/^(\d{4}-\d{2}-\d{2})\s*$/gm)];
  starts.forEach((start, index) => {
    const block = body.slice(start.index + start[0].length, starts[index + 1]?.index ?? body.length);
    const asleepMin = minutes(field(block, 'Main Sleep (asleep)'));
    const score = integer(field(block, 'Sleep Score'));
    if (asleepMin === null && !score) return;
    const window = (field(block, 'Main Sleep Window') || '')
      .match(/(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s+-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/);
    days.push({
      date: start[1],
      sleepScore: score || null,
      sleepDailyMin: minutes(field(block, 'Daily Sleep')),
      sleepAsleepMin: asleepMin,
      sleepPeriodMin: minutes(field(block, 'Main Sleep Period (incl. awake)')),
      sleepAwakeCount: integer(field(block, 'Awake Count (>5 min)')),
      sleepStart: window ? window[1] : null,
      sleepEnd: window ? window[2] : null,
      napsMin: minutes(field(block, 'Naps Total')),
    });
  });
  return { days };
}

// ── Overnight HRV (querySleepHrv) ───────────────────────────────────────────

// → { days: [...] } from Coros's own daily assessment. The minute-by-minute readings that
// follow it in the response are not used.
export function parseSleepHrv(text) {
  const body = unwrap(text);
  if (!/^Sleep HRV/.test(body)) {
    if (saysEmpty(body)) return { days: [] };
    throw new ParseError('sleep HRV', 'the "Sleep HRV" heading is missing');
  }
  const cut = body.search(/^Sleep HRV Time Series/m);
  const assessment = cut === -1 ? body : body.slice(0, cut);

  const days = [];
  const starts = [...assessment.matchAll(/^(\d{4}-\d{2}-\d{2}):\s*$/gm)];
  starts.forEach((start, index) => {
    const block = assessment.slice(start.index + start[0].length, starts[index + 1]?.index ?? assessment.length);
    const average = (field(block, 'HRV Avg') || '').match(/^(\d+)\s*ms(?:\s*[—–-]\s*(.+))?$/);
    if (!average) return;
    const range = (field(block, 'Normal Range') || '').match(/(\d+)\s*-\s*(\d+)/);
    days.push({
      date: start[1],
      hrvAvg: Number(average[1]),
      hrvStatus: average[2] ? average[2].trim() : null,
      hrvLow: range ? Number(range[1]) : null,
      hrvHigh: range ? Number(range[2]) : null,
      hrvBaseline: integer(field(block, 'Baseline')),
    });
  });
  return { days };
}

// ── Training load and fitness history (queryEvoLab, section overview, with days) ──

// One line per day. Coros's "7-day" load is the short-term load and its "6-week" load the
// long-term one; ratio is the first divided by the second.
export function parseEvoLabHistory(text) {
  const body = unwrap(text);
  if (!/^EvoLab\s+\S\s+\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}/.test(body)) {
    if (saysEmpty(body)) return { days: [] };
    throw new ParseError('training load history', 'the "EvoLab — date to date" heading is missing');
  }
  const days = [];
  for (const [, date, rest] of body.matchAll(/^(\d{4}-\d{2}-\d{2}):[ \t]*(.*)$/gm)) {
    const read = pattern => {
      const match = rest.match(pattern);
      return match ? Number(match[1]) : null;
    };
    const pace = rest.match(/threshold pace (\d+):(\d{2})/i);
    days.push({
      date,
      load7d: read(/load 7-day (\d+(?:\.\d+)?)/i),
      load6w: read(/load 6-week (\d+(?:\.\d+)?)/i),
      loadRatio: read(/ratio (\d+(?:\.\d+)?)/i),
      vo2max: read(/VO2max (\d+(?:\.\d+)?)/i),
      runningLevel: read(/running level (\d+(?:\.\d+)?)/i),
      thresholdPaceS: pace ? Number(pace[1]) * 60 + Number(pace[2]) : null,
      thresholdHr: read(/threshold HR (\d+)/i),
    });
  }
  return { days };
}

// ── Recovery history (queryEvoLab, section recovery, with days) ─────────────

export function parseRecoveryHistory(text) {
  const body = unwrap(text);
  if (!/^Recovery\s+\S\s+\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}/.test(body)) {
    if (saysEmpty(body)) return { days: [] };
    throw new ParseError('recovery history', 'the "Recovery — date to date" heading is missing');
  }
  const days = [];
  for (const [, date, percent] of body.matchAll(/^(\d{4}-\d{2}-\d{2}):\s*(\d+)\s*%/gm)) {
    days.push({ date, recoveryPct: Number(percent) });
  }
  return { days };
}
