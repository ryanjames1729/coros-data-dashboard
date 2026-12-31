// One workout: its figures, laps (charted to scale and as a table), one analysis that reads
// hills, heart-rate drift, form, zones and recovery together, and how it compares with
// similar past workouts.
//
// The server sends metres, seconds and beats per minute; this screen shows miles or
// kilometres to suit the device.

import {
  api, el, formatDay, formatClock, formatDistance, formatLapDistance, formatElevation, formatPace, formatSpeed,
  paceSeconds, speedValue, speedUnit, distanceUnit, distanceValue, plural, activityLink,
  formatStride, strideValue, strideUnit, segments, keyItem,
} from '../api.js';

// Which extra lap chart was last chosen, kept while moving between workouts.
const view = { extra: 'cadence' };
import { lineChart, lapProfile, chartGroup } from '../charts.js';

// Cyclists think in speed; everyone else on the move thinks in pace.
const measureFor = sport => (sport === 'bike'
  ? {
    name: 'Speed', column: 'Speed', format: formatSpeed, value: speedValue, reverse: false,
    tick: value => value.toFixed(0), unit: speedUnit, faster: (mine, usual) => mine > usual,
    difference: (mine, usual) => `${Math.abs(speedValue(mine) - speedValue(usual)).toFixed(1)} ${speedUnit}`,
  }
  : {
    name: 'Pace', column: 'Pace', format: formatPace, value: paceSeconds, reverse: true,
    tick: value => formatClock(value), unit: `min/${distanceUnit}`, faster: (mine, usual) => mine > usual,
    difference: (mine, usual) => `${formatClock(Math.abs(paceSeconds(mine) - paceSeconds(usual)))} /${distanceUnit}`,
  });

const startTime = startTs => (startTs
  ? new Date(startTs * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  : null);

function figure(label, value) {
  return value ? [el('dt', {}, label), el('dd', {}, value)] : null;
}

function summaryCard({ activity, more, notice }, measure) {
  const figures = [
    figure('Hardest grade', activity.hardestGrade),
    figure('Distance', formatDistance(activity.distanceM)),
    figure('Time', formatClock(activity.durationS)),
    figure(measure.name, measure.format(activity.speedMps)),
    figure('Effort pace', formatPace(activity.effortSpeedMps)),
    figure('Avg heart rate', activity.avgHr && `${activity.avgHr} bpm`),
    figure('Max heart rate', activity.maxHr && `${activity.maxHr} bpm`),
    figure('Cadence', activity.cadence && `${activity.cadence} spm`),
    figure('Stride length', formatStride(activity.strideM)),
    figure('Power', activity.powerW && `${activity.powerW} W`),
    figure('Climb', activity.elevGainM > 0 && formatElevation(activity.elevGainM)),
    figure('Calories', activity.calories && `${activity.calories.toLocaleString()} kcal`),
    figure('Training load', activity.load && String(activity.load)),
  ].filter(Boolean);

  const effect = [
    activity.aerobicTe !== null && `Aerobic effect ${activity.aerobicTe}`,
    activity.anaerobicTe !== null && `Anaerobic effect ${activity.anaerobicTe}`,
    activity.trainingFocus && `Focus: ${activity.trainingFocus}`,
  ].filter(Boolean).join(' · ');

  return el('section', { className: 'card stack' },
    el('div', { className: 'activity-head' },
      el('span', { className: `swatch sport-${activity.sport}`, ariaHidden: 'true' }),
      el('div', {},
        el('h2', {}, activity.title),
        el('p', { className: 'muted' },
          [formatDay(activity.day, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
            startTime(activity.startTs), activity.sportName].filter(Boolean).join(' · ')))),
    el('dl', { className: 'figures' }, figures.map(([dt, dd]) => el('div', {}, dt, dd))),
    effect && el('p', { className: 'muted small' }, effect),
    more.length > 0 && el('details', {},
      el('summary', {}, `${plural(more.length, 'more figure')} from Coros`),
      el('ul', { className: 'counts' }, more.map(({ label, value }) => el('li', {}, el('span', {}, label), el('span', {}, value)))),
      el('p', { className: 'muted small' }, 'Shown as Coros reports them.')),
    notice && el('p', { className: 'muted small', role: 'status' }, notice.message));
}

// Laps of a sport without distance: one point per lap.
function lapLines(page, measure) {
  const { laps, activity } = page;
  const labels = laps.map(lap => String(lap.lap));
  const title = index => [`Lap ${laps[index].lap}`, formatLapDistance(laps[index].distanceM), formatClock(laps[index].timeS)]
    .filter(Boolean).join(' · ');
  const charts = [];

  const speeds = laps.map(lap => measure.value(lap.speedMps));
  if (speeds.filter(value => value !== null).length >= 2) {
    const average = measure.value(activity.speedMps);
    charts.push(el('div', { className: 'stack tight' },
      el('h3', {}, `${measure.name} by lap`, el('span', { className: 'muted unit' }, ` ${measure.unit}${measure.reverse ? ', faster is higher' : ''}`)),
      lineChart({
        name: measure.name, labels, values: speeds, reverse: measure.reverse,
        colourVar: `--sport-${activity.sport}`,
        formatTick: measure.tick,
        formatValue: value => (measure.reverse ? `${formatClock(value)} /${distanceUnit}` : `${value.toFixed(1)} ${speedUnit}`),
        tooltipTitle: title,
        reference: average ? { value: average, label: `Average ${measure.format(activity.speedMps)}` } : null,
        summary: `${measure.name} for each of ${laps.length} laps. Average ${measure.format(activity.speedMps) || 'not known'}. The lap table below has every value.`,
      })));
  }

  const rates = laps.map(lap => lap.avgHr);
  if (rates.filter(value => value !== null).length >= 2) {
    charts.push(el('div', { className: 'stack tight' },
      el('h3', {}, 'Heart rate by lap', el('span', { className: 'muted unit' }, ' bpm')),
      lineChart({
        name: 'Heart rate', labels, values: rates,
        colourVar: `--sport-${activity.sport}`,
        formatTick: value => String(Math.round(value)),
        formatValue: value => `${Math.round(value)} bpm`,
        tooltipTitle: title,
        xTitle: 'Lap',
        reference: activity.avgHr ? { value: activity.avgHr, label: `Average ${activity.avgHr} bpm` } : null,
        summary: `Average heart rate for each of ${laps.length} laps. Overall average ${activity.avgHr || 'not known'} beats per minute. The lap table below has every value.`,
      })));
  }
  return charts;
}

// The measures a run adds to its laps, each drawn on request as a third chart.
const LAP_EXTRAS = [
  { key: 'cadence', name: 'Cadence', unit: 'steps a minute', short: 'spm', read: lap => lap.cadence, text: value => `${Math.round(value)} spm` },
  { key: 'stride', name: 'Stride', unit: strideUnit, short: strideUnit, read: lap => strideValue(lap.strideM), text: value => `stride ${value.toFixed(2)} ${strideUnit}`, tick: value => value.toFixed(2) },
  { key: 'ground', name: 'Ground time', pick: 'Ground', unit: 'milliseconds', short: 'ms', read: lap => lap.groundMs, text: value => `ground ${Math.round(value)} ms` },
  { key: 'power', name: 'Power', unit: 'watts', short: 'W', read: lap => lap.powerW, text: value => `${Math.round(value)} W` },
];
// A bike's cadence sensor counts pedal turns, not steps.
const lapExtrasFor = sport => LAP_EXTRAS.map(extra => (extra.key === 'cadence' && sport === 'bike'
  ? { ...extra, unit: 'pedal turns a minute', short: 'rpm', text: value => `${Math.round(value)} rpm` }
  : extra));
const sentFor = (laps, extra) => laps.filter(lap => extra.read(lap) !== null && extra.read(lap) !== undefined).length >= 2;

// Laps of a run or ride, drawn to scale: each lap is as wide as it was long, pace (or speed)
// above and heart rate below on the same distance axis. A run adds effort pace to the pace
// chart and a third chart of cadence, stride length, ground time or power. Touching any of
// them marks the lap on all.
function lapProfiles(page, measure) {
  const { laps, activity } = page;
  let along = 0;
  const stretches = laps.map(lap => {
    const from = along;
    along += distanceValue(lap.distanceM);
    return { from, to: along };
  });
  const group = chartGroup();
  const charts = [];
  const colourVar = `--sport-${activity.sport}`;
  const formatX = value => String(Math.round(value * 100) / 100);
  const extras = lapExtrasFor(activity.sport).filter(extra => sentFor(laps, extra));
  const xTitle = `Distance, ${distanceUnit}`;

  const speeds = laps.map(lap => measure.value(lap.speedMps));
  const efforts = measure.reverse && laps.filter(lap => lap.effortSpeedMps).length >= 2
    ? laps.map(lap => measure.value(lap.effortSpeedMps)) : null;
  if (speeds.filter(value => value !== null).length >= 2) {
    const average = measure.value(activity.speedMps);
    charts.push(el('div', { className: 'stack tight' },
      lapProfile({
        title: `${measure.name} by lap`, unit: `${measure.unit}${measure.reverse ? ', faster is higher' : ''}`,
        laps: stretches.map((stretch, index) => ({ ...stretch, value: speeds[index], second: efforts ? efforts[index] : null })),
        group, colourVar, reverse: measure.reverse, formatTick: measure.tick, formatX,
        reference: average ? { value: average, label: `Average ${measure.format(activity.speedMps)}` } : null,
        summary: `${measure.name} for each of ${laps.length} laps, drawn as wide as each lap was long${efforts ? ', with effort pace as a second line' : ''}. Average ${measure.format(activity.speedMps) || 'not known'}. The lap table below has every value.`,
      }),
      efforts && el('ul', { className: 'legend' },
        keyItem('key-sport-line', 'Pace', `sport-${activity.sport}`),
        keyItem('key-ink', 'Effort pace: pace with the hills taken out'))));
  }
  const rates = laps.map(lap => lap.avgHr);
  if (rates.filter(value => value !== null).length >= 2) {
    charts.push(lapProfile({
      title: 'Heart rate by lap', unit: 'bpm',
      laps: stretches.map((stretch, index) => ({ ...stretch, value: rates[index] })),
      group, colourVar, formatTick: value => String(Math.round(value)), formatX, xTitle: extras.length ? undefined : xTitle,
      reference: activity.avgHr ? { value: activity.avgHr, label: `Average ${activity.avgHr} bpm` } : null,
      summary: `Average heart rate for each of ${laps.length} laps. Overall average ${activity.avgHr || 'not known'} beats per minute. The lap table below has every value.`,
    }));
  }
  if (charts.length === 0) return [];

  if (extras.length > 0) {
    const holder = el('div', {});
    const draw = key => {
      const extra = extras.find(entry => entry.key === key) || extras[0];
      view.extra = extra.key;
      holder.replaceChildren(lapProfile({
        title: `${extra.name} by lap`, unit: extra.unit,
        laps: stretches.map((stretch, index) => ({ ...stretch, value: extra.read(laps[index]) ?? null })),
        group, colourVar, formatTick: extra.tick || (value => String(Math.round(value))), formatX, xTitle,
        summary: `${extra.name} for each of ${laps.length} laps. The lap table below has every value.`,
      }));
    };
    const chosen = (extras.find(entry => entry.key === view.extra) || extras[0]).key;
    draw(chosen);
    charts.push(el('div', { className: 'stack tight' },
      extras.length > 1 && segments(extras.map(extra => [extra.key, extra.pick || extra.name]), chosen, draw, 'Third chart'),
      holder));
  }

  const describe = index => {
    if (index === null) return 'Each lap is drawn as wide as it was long. Touch a chart to read a lap.';
    const lap = laps[index];
    return [
      el('strong', {}, `Lap ${lap.lap}`),
      ` · ${[formatLapDistance(lap.distanceM), formatClock(lap.timeS), measure.format(lap.speedMps),
        efforts && lap.effortSpeedMps && `effort ${measure.format(lap.effortSpeedMps)}`,
        lap.avgHr && `${lap.avgHr} bpm`,
        lap.elevGainM !== null && lap.elevGainM !== undefined && `climb ${formatElevation(lap.elevGainM)}`,
        ...extras.map(extra => (extra.read(lap) ? extra.text(extra.read(lap)) : null))].filter(Boolean).join(' · ')}`,
    ];
  };
  const readout = el('p', { className: `readout lap-readout${extras.length ? ' long' : ''}` }, describe(null));
  group.listen(index => readout.replaceChildren(...[describe(index)].flat()));
  return [readout, ...charts];
}

function lapTable(laps, measure, sport) {
  const climbs = laps.some(lap => lap.elevGainM !== null);
  const efforts = measure.reverse && laps.some(lap => lap.effortSpeedMps);
  const extras = lapExtrasFor(sport).filter(extra => laps.some(lap => extra.read(lap)));
  const cell = (value, className = '') => el('td', { className }, value ?? '–');
  const bare = text => text?.replace(/ \D+$/, '');
  return el('div', { className: 'table-scroll' },
    el('table', { className: 'laps' },
      el('thead', {}, el('tr', {},
        el('th', { scope: 'col' }, 'Lap'), el('th', { scope: 'col' }, 'Dist'), el('th', { scope: 'col' }, 'Time'),
        el('th', { scope: 'col' }, measure.column),
        efforts && el('th', { scope: 'col' }, 'Effort'),
        el('th', { scope: 'col' }, 'HR'),
        climbs && el('th', { scope: 'col' }, 'Climb'),
        extras.map(extra => el('th', { scope: 'col' }, extra.pick || extra.name)))),
      el('tbody', {}, laps.map(lap => el('tr', {},
        el('th', { scope: 'row' }, String(lap.lap)),
        cell(bare(formatLapDistance(lap.distanceM))),
        cell(formatClock(lap.timeS)),
        cell(bare(measure.format(lap.speedMps))),
        efforts && cell(bare(measure.format(lap.effortSpeedMps))),
        cell(lap.avgHr && String(lap.avgHr)),
        climbs && cell(lap.elevGainM === null ? null : bare(formatElevation(lap.elevGainM))),
        extras.map(extra => cell(extra.read(lap) ? (extra.tick || (value => String(Math.round(value))))(extra.read(lap)) : null)))))));
}

// Laps as Coros lays them out, for sports without distance. Times are shown as clock times;
// everything else is shown as sent.
const CLOCK_COLUMNS = new Set(['time', 'totalLength', 'restTime', 'totalTime']);

function sentValue(name, value) {
  if (value === null) return '–';
  if (typeof value !== 'number') return value;
  if (CLOCK_COLUMNS.has(name)) return formatClock(value);
  return String(Math.round(value * 100) / 100);
}

function sentTable({ columns, rows }) {
  return el('div', { className: 'table-scroll' },
    el('table', { className: 'laps' },
      el('thead', {}, el('tr', {}, columns.map(column => el('th', { scope: 'col' }, column.label)))),
      el('tbody', {}, rows.map(row => el('tr', {}, columns.map((column, index) =>
        el(index === 0 ? 'th' : 'td', index === 0 ? { scope: 'row' } : {}, sentValue(column.name, row[column.name]))))))));
}

// A climbing session: how many problems at each grade, then one row per problem.
function climbsCard(page) {
  const { climbs, activity } = page;
  const graded = climbs.grades.filter(entry => entry.grade !== null);
  const ungraded = climbs.grades.find(entry => entry.grade === null);
  const most = Math.max(...climbs.grades.map(entry => entry.count));
  const hasRest = climbs.problems.some(problem => problem.restS);
  const hasHeight = climbs.problems.some(problem => problem.heightM);
  const cell = value => el('td', {}, value ?? '–');
  const feet = distanceUnit === 'mi';

  const rates = climbs.problems.map(problem => problem.avgHr);
  const chart = rates.filter(value => value !== null).length >= 2 && el('div', { className: 'stack tight' },
    el('h3', {}, 'Heart rate by problem', el('span', { className: 'muted unit' }, ' bpm')),
    lineChart({
      name: 'Heart rate', labels: climbs.problems.map(problem => String(problem.n)), values: rates,
      colourVar: `--sport-${activity.sport}`,
      formatTick: value => String(Math.round(value)),
      formatValue: value => `${Math.round(value)} bpm`,
      tooltipTitle: index => [`Problem ${climbs.problems[index].n}`, climbs.problems[index].grade, formatClock(climbs.problems[index].timeS)].filter(Boolean).join(' · '),
      xTitle: 'Problem',
      reference: activity.avgHr ? { value: activity.avgHr, label: `Session average ${activity.avgHr} bpm` } : null,
      summary: `Average heart rate on each of ${climbs.problems.length} problems. The table below has every value.`,
    }));

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Problems'),
    el('p', {},
      el('strong', {}, plural(climbs.problems.length, 'problem')),
      el('span', { className: 'muted' },
        ` · ${formatClock(climbs.climbTimeS)} climbing${climbs.restTimeS ? ` · ${formatClock(climbs.restTimeS)} resting` : ''}`)),
    graded.length > 0 && el('ul', { className: 'meters' }, graded.map(entry => el('li', {},
      el('div', { className: 'meter-head' },
        el('span', { className: 'meter-name' }, entry.grade),
        el('span', { className: 'meter-figure' }, String(entry.count))),
      el('div', { className: 'meter-track' },
        el('div', { className: `meter-fill sport-${activity.sport}`, style: `width: ${(entry.count / most) * 100}%` }))))),
    ungraded && el('p', { className: 'muted small' }, `${plural(ungraded.count, 'problem')} had no grade picked on the watch.`),
    chart,
    el('div', { className: 'table-scroll' },
      el('table', { className: 'laps' },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col' }, '#'), el('th', { scope: 'col' }, 'Grade'), el('th', { scope: 'col' }, 'Time'),
          hasRest && el('th', { scope: 'col' }, 'Rest after'), el('th', { scope: 'col' }, 'HR'),
          hasHeight && el('th', { scope: 'col' }, feet ? 'Height (ft)' : 'Height (m)'))),
        el('tbody', {}, climbs.problems.map(problem => el('tr', {},
          el('th', { scope: 'row' }, String(problem.n)),
          cell(problem.grade),
          cell(formatClock(problem.timeS)),
          hasRest && cell(formatClock(problem.restS)),
          cell(problem.avgHr && String(problem.avgHr)),
          hasHeight && cell(problem.heightM && String(Math.round(feet ? problem.heightM * 3.28084 : problem.heightM * 10) / (feet ? 1 : 10)))))))));
}

// A file of Coros's own answers about this workout, for checking what the page leaves out.
function downloadCard(id) {
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Missing something?'),
    el('p', { className: 'muted small' },
      'If the Coros app shows something this page does not, this file has everything Coros sends for the workout. '
      + 'It holds your own data, so share it only by hand.'),
    el('a', { className: 'button', href: `/api/activities/${id}/sample`, download: '' }, 'Download Coros data'));
}

function lapsCard(page, measure) {
  const { laps, hasLaps } = page;
  if (laps.length === 0) {
    return el('section', { className: 'card stack' },
      el('h2', {}, 'Laps'),
      el('p', { className: 'muted' }, hasLaps
        ? 'Coros recorded no laps for this workout.'
        : 'The laps for this workout have not been fetched from Coros yet.'));
  }
  if (page.lapsAsSent) {
    return el('section', { className: 'card stack' },
      el('h2', {}, 'Laps'),
      page.lapsAsSent.columns.some(column => column.name === 'avgHr') ? lapLines({ ...page, laps: laps.map(lap => ({ ...lap, speedMps: null })) }, measure) : null,
      el('p', { className: 'muted small' }, 'Every column Coros records for this kind of workout, under Coros\u2019s own headings.'),
      sentTable(page.lapsAsSent));
  }
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Laps'),
    laps.every(lap => lap.distanceM > 0) ? lapProfiles(page, measure) : lapLines(page, measure),
    el('p', { className: 'muted small' },
      `Distance in ${distanceUnit}, ${measure.column.toLowerCase()} in ${measure.unit}, climb in ${distanceUnit === 'mi' ? 'feet' : 'metres'}.`
      + (laps.some(lap => lap.effortSpeedMps) && measure.reverse ? ' Effort is Coros\u2019s effort pace.' : '')
      + lapExtrasFor(page.activity.sport).filter(extra => laps.some(lap => extra.read(lap))).map(extra => ` ${extra.name} in ${extra.unit}.`).join('')),
    lapTable(laps, measure, page.activity.sport));
}

// ── The analysis: hills, drift, form and recovery read together ─────────────

const DRIFT_NEEDS = {
  no_laps: 'Drift needs laps, and this workout has none.',
  too_few_laps: 'Drift needs at least 4 laps to compare the two halves.',
  missing_values: 'Drift needs distance and heart rate on every lap.',
};
const DRIFT_HELD_PCT = 5;   // under about 5% is usually read as holding up well

const size = value => Math.abs(value).toFixed(1);
const read = (title, ...parts) => el('div', { className: 'read stack tight' }, el('h3', {}, title), ...parts.flat().filter(Boolean));
const pair = (label, value) => el('li', {}, el('span', {}, label), el('span', {}, value));
const paceGap = (a, b) => {
  const seconds = Math.round(Math.abs(paceSeconds(a) - paceSeconds(b)));
  return `${seconds < 60 ? plural(seconds, 'second') : formatClock(seconds)} per ${distanceUnit === 'mi' ? 'mile' : 'kilometre'}`;
};

// Each read gives { clause, node }: a few words for the card's opening sentence, and the read
// itself.
function hillsRead(hills) {
  if (!hills) return null;
  const pace = formatPace(hills.speedMps);
  const effort = formatPace(hills.effortSpeedMps);
  const gap = paceGap(hills.speedMps, hills.effortSpeedMps);
  let clause;
  let text;
  if (hills.finding === 'cost') {
    clause = `the hills cost ${gap}`;
    text = `Your effort was worth ${effort}, ${gap} faster than the ${pace} on the watch. That is what the climbing cost.`;
  } else if (hills.finding === 'gave') {
    clause = `the route gave back ${gap}`;
    text = `Your effort was worth ${effort}, ${gap} slower than the ${pace} on the watch. The descending gave you that.`;
  } else {
    clause = 'the route read as flat';
    text = `Effort pace (${effort}) and pace (${pace}) all but match: the route read as flat.`;
  }
  return { title: 'Hills', clause, node: read('Hills', el('p', {}, text)) };
}

function driftRead(drift, measure) {
  if (drift.pct === null) return null;
  const byEffort = drift.basis === 'effort';
  const lead = byEffort ? 'With the hills taken out, you' : 'You';
  let text;
  if (Math.abs(drift.pct) < 0.05) text = `${lead} covered the same distance per heartbeat in both halves.`;
  else text = `${lead} covered ${size(drift.pct)}% ${drift.pct > 0 ? 'less' : 'more'} distance per heartbeat in the second half than in the first.`;

  let clause = 'heart rate held';
  if (drift.pct >= DRIFT_HELD_PCT) clause = `heart rate drifted ${size(drift.pct)}%`;
  else if (drift.pct <= -DRIFT_HELD_PCT) clause = 'each heartbeat took you further as it went on';
  if (drift.power && drift.powerAgrees === false) clause = 'pace and power disagree on heart-rate drift';

  const half = (label, part) => pair(label, `${byEffort ? 'effort ' : ''}${measure.format(part.speedMps)} at ${part.avgHr} bpm`);
  const power = drift.power;
  let powerText = null;
  if (power) {
    const amount = Math.abs(power.pct) < 0.05 ? 'the same power' : `${size(power.pct)}% ${power.pct > 0 ? 'less' : 'more'} power`;
    const halves = `${power.first.powerW} W at ${power.first.avgHr} bpm, then ${power.second.powerW} W at ${power.second.avgHr} bpm`;
    powerText = drift.powerAgrees
      ? `Power agrees: ${amount} per heartbeat in the second half (${halves}).`
      : `Power reads differently: ${amount} per heartbeat in the second half (${halves}). With the two apart, treat this one as unclear.`;
  }
  return {
    title: 'Heart-rate drift',
    clause,
    node: read('Heart-rate drift',
      el('p', {}, el('strong', { className: 'read-figure' }, `${drift.pct > 0 ? '+' : (drift.pct < 0 ? '−' : '')}${size(drift.pct)}%`), ` ${text}`),
      el('ul', { className: 'counts' }, half('First half', drift.first), half('Second half', drift.second)),
      powerText && el('p', {}, powerText),
      el('p', { className: 'muted small' }, byEffort
        ? 'Worked out from effort pace, so a climb in one half does not count as fading. Under about 5% is usually read as holding up well; stops and intervals still move this number.'
        : 'On a steady effort, under about 5% is usually read as holding up well; more suggests the effort got harder to hold '
          + '(fatigue, heat, fuelling). Hills, stops and intervals move this number too, so it says most about steady sessions.')),
  };
}

function formRead(form) {
  if (!form) return null;
  const changes = [
    form.cadence.pct <= -2 && `cadence fell ${size(form.cadence.pct)}%`,
    form.ground && form.ground.pct >= 3 && `ground time rose ${size(form.ground.pct)}%`,
  ].filter(Boolean).join(' and ');
  const held = form.ground ? 'cadence and ground time held' : 'cadence held';
  const effort = form.effortBasis === 'effort' ? 'effort' : 'pace';
  const texts = {
    held: ['form held', `Form held: at the same ${effort} in both halves, ${held}.`],
    slipped: ['form slipped in the second half', `Form slipped: at the same ${effort}, ${changes} in the second half.`],
    pushed: ['you ran the second half harder', changes
      ? `You ran the second half ${size(form.effortPct)}% harder by ${effort}, yet ${changes}.`
      : `You ran the second half ${size(form.effortPct)}% harder by ${effort}, and ${held}.`],
    slowed: ['you eased off in the second half', `You eased off ${size(form.effortPct)}% in the second half by ${effort}; ${held}.`],
    slowed_and_slipped: ['you slowed, and form went with it', `You slowed ${size(form.effortPct)}% in the second half by ${effort}, and ${changes}.`],
  };
  const [clause, text] = texts[form.verdict];

  const cadenceRange = form.cadenceRange && `${Math.round(form.cadenceRange.low)} to ${Math.round(form.cadenceRange.high)} spm`;
  const strideRange = form.strideRange && `${strideValue(form.strideRange.low).toFixed(2)} to ${formatStride(form.strideRange.high)}`;
  const drivers = {
    stride: `Your changes of pace came from stride length (${strideRange} across laps); cadence stayed within ${cadenceRange}.`,
    cadence: `Your changes of pace came from cadence (${cadenceRange} across laps); stride length stayed within ${strideRange}.`,
    both: `You changed pace with both cadence (${cadenceRange} across laps) and stride length (${strideRange}).`,
  };
  const arrow = (first, second, format) => `${format(first)} → ${format(second)}`;
  return {
    title: 'Form',
    clause,
    node: read('Form',
      el('p', {}, text),
      form.driver && el('p', {}, drivers[form.driver]),
      el('p', { className: 'muted small' }, 'First half → second half'),
      el('ul', { className: 'counts' },
        pair('Cadence', arrow(form.cadence.first, form.cadence.second, value => `${Math.round(value)}`) + ' spm'),
        form.stride && pair('Stride length', `${arrow(form.stride.first, form.stride.second, value => strideValue(value).toFixed(2))} ${strideUnit}`),
        form.ground && pair('Ground time', `${arrow(form.ground.first, form.ground.second, value => `${Math.round(value)}`)} ms`)),
      form.stride && el('p', { className: 'muted small' }, 'Stride length follows the slope as well as the effort, so it is shown here and not judged.')),
  };
}

function recoveryRead(recovery, activity) {
  if (!recovery) return null;
  const text = `Heart rate fell ${recovery.dropOne} bpm in the first minute after you stopped`
    + `${recovery.dropTwo !== null ? `, ${recovery.dropTwo} bpm by the second` : ''}.`;
  const samples = recovery.samples;
  const stamp = index => `${Math.floor((index + 1) / 60)}:${String((index + 1) % 60).padStart(2, '0')}`;
  const chart = samples.filter(value => value !== null).length >= 30 && lineChart({
    name: 'Heart rate', labels: samples.map((unused, index) => stamp(index)), values: samples,
    colourVar: `--sport-${activity.sport}`,
    formatTick: value => String(Math.round(value)),
    formatValue: value => `${Math.round(value)} bpm`,
    tooltipTitle: index => `${stamp(index)} after stopping`,
    xTitle: 'Minutes after stopping', tickEvery: 30,
    summary: `Heart rate for ${samples.length} seconds after the workout was stopped, from ${recovery.startHr} beats per minute. The list above has the readings at one and two minutes.`,
  });
  return {
    title: 'Recovery',
    clause: `heart rate came down ${recovery.dropOne} bpm in the first minute`,
    node: read('Recovery',
      el('p', {}, text),
      el('ul', { className: 'counts' },
        pair('At the stop', `${recovery.startHr} bpm`),
        pair('After 1 minute', `${recovery.oneMinHr} bpm`),
        recovery.twoMinHr !== null && pair('After 2 minutes', `${recovery.twoMinHr} bpm`)),
      chart,
      el('p', { className: 'muted small' },
        'A faster fall generally goes with better fitness and a fresher body. Walking on after stopping the watch slows it, so compare like with like.')),
  };
}

// Whether the pace zone and the heart-rate zone agreed, lap by lap.
const share = value => `${Math.round(value * 100)}%`;
function zonesRead(zones, activity) {
  if (!zones) return null;
  const texts = {
    agree: ['pace and heart-rate zones agreed',
      `Pace and heart rate agreed: both sat in the same zone for ${share(zones.sameShare)} of the run.`],
    pace_higher: ['pace read a zone above heart rate',
      `Your pace read a zone or more above your heart rate for ${share(zones.paceHigherShare)} of the run.`],
    hr_higher: ['heart rate read a zone above pace',
      `Your heart rate read a zone or more above your pace for ${share(zones.hrHigherShare)} of the run.`],
    mixed: ['pace and heart-rate zones only partly agreed',
      `Pace and heart rate only partly agreed: ${[
        zones.sameShare > 0 && `the same zone for ${share(zones.sameShare)} of the run`,
        zones.paceHigherShare > 0 && `pace higher for ${share(zones.paceHigherShare)}`,
        zones.hrHigherShare > 0 && `heart rate higher for ${share(zones.hrHigherShare)}`,
      ].filter(Boolean).join(', ')}.`],
  };
  const meaning = {
    pace_higher: 'The pace was easier on your heart than Coros expects. On one run that can be a cool day or fresh legs; '
      + 'if it keeps happening, a threshold in Coros is out of date.',
    hr_higher: activity.sport === 'trail'
      ? 'Your heart worked harder than the pace suggests. On a trail that is expected: rough ground and steep climbs cost heartbeats '
        + 'that effort pace does not count, so this says little about your thresholds.'
      : 'Your heart worked harder than the pace suggests. Heat, tiredness and stops all do that on one run; '
        + 'if it keeps happening, a threshold in Coros is out of date.',
  }[zones.verdict];
  const [clause, text] = texts[zones.verdict];

  // Only the stretch of zones the run touched is drawn.
  const used = zones.zones.filter(zone => zone.paceS > 0 || zone.hrS > 0).map(zone => zone.n);
  const shown = zones.zones.filter(zone => zone.n >= Math.min(...used) && zone.n <= Math.max(...used));
  const longest = Math.max(...shown.map(zone => Math.max(zone.paceS, zone.hrS)));
  const bar = (kind, seconds) => el('span', { className: `zone-bar ${kind}` },
    el('span', { className: 'zone-track', ariaHidden: 'true' }, seconds > 0
      && el('span', { className: `zone-fill ${kind === 'pace' ? `sport-${activity.sport}` : ''}`.trim(), style: `width: ${(seconds / longest) * 100}%` })),
    el('span', { className: 'zone-time' }, el('span', { className: 'visually-hidden' }, kind === 'pace' ? 'by pace ' : 'by heart rate '),
      seconds > 0 ? formatClock(seconds) : '–'));
  const bars = el('ul', { className: 'zone-bars' }, shown.map(zone => el('li', {},
    el('strong', { className: 'zone-name' }, `Z${zone.n}`, el('span', { className: 'visually-hidden' }, ` ${zone.name}`)),
    el('span', { className: 'zone-pair' }, bar('pace', zone.paceS), bar('hr', zone.hrS)))));

  const clock = speedMps => formatClock(paceSeconds(speedMps));
  const { paceStarts, hrStarts } = zones;
  const paceRange = n => {
    if (n === 1) return `slower than ${clock(paceStarts[0])}`;
    if (n === 6) return `${clock(paceStarts[4])} or faster`;
    return `${clock(paceStarts[n - 2])}–${clock(paceStarts[n - 1])}`;
  };
  const hrRange = n => {
    if (n === 1) return `under ${hrStarts[0]}`;
    if (n === 6) return `${hrStarts[4]} and up`;
    return `${hrStarts[n - 2]}–${hrStarts[n - 1] - 1}`;
  };
  const edges = el('details', {},
    el('summary', {}, 'The zones used'),
    el('p', { className: 'muted small' },
      `Worked out the way the Coros app does, from the thresholds Coros sent on ${formatDay(zones.thresholds.day, { month: 'short', day: 'numeric', year: 'numeric' })}: `
      + `${formatPace(zones.thresholds.speedMps)} and ${Math.round(zones.thresholds.hr)} bpm. `
      + 'The paces can sit a second or two from the app\'s through rounding.'),
    el('div', { className: 'table-scroll' },
      el('table', { className: 'laps' },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col' }, 'Zone'), el('th', { scope: 'col' }, `Pace /${distanceUnit}`), el('th', { scope: 'col' }, 'Heart rate'))),
        el('tbody', {}, zones.zones.map(zone => el('tr', {},
          el('th', { scope: 'row' }, `Z${zone.n}`, el('span', { className: 'muted zone-label' }, zone.name)),
          el('td', {}, paceRange(zone.n)), el('td', {}, hrRange(zone.n))))))));

  return {
    title: 'Zones',
    clause,
    node: read('Zones',
      el('p', {}, text),
      meaning && el('p', {}, meaning, ' ', el('a', { href: '#/insights' }, 'See your recent runs on Insights ›')),
      el('ul', { className: 'legend' },
        keyItem('key-swatch', 'Time by effort pace', `sport-${activity.sport}`),
        keyItem('key-swatch key-ink-fill', 'Time by heart rate')),
      bars,
      el('p', { className: 'muted small' },
        'Each lap is placed whole in a zone, by its effort pace and by its average heart rate. Coros sends nothing finer, '
        + 'so this is coarser than the second-by-second zones in its app, and the opening minutes read low on heart rate while it catches up.'),
      edges),
  };
}

function analysisCard({ analysis, activity }, measure, moving) {
  const reads = [
    hillsRead(analysis.hills), driftRead(analysis.drift, measure), formRead(analysis.form),
    zonesRead(analysis.zones, activity), recoveryRead(analysis.recovery, activity),
  ].filter(Boolean);
  if (reads.length === 0) {
    if (!moving) return null;
    return el('section', { className: 'card stack' },
      el('h2', {}, 'Heart-rate drift'),
      el('p', { className: 'muted' }, DRIFT_NEEDS[analysis.drift.reason] || DRIFT_NEEDS.no_laps));
  }
  if (reads.length === 1) {
    const [only] = reads;
    only.node.querySelector('h3').remove();
    return el('section', { className: 'card stack' }, el('h2', {}, only.title), only.node);
  }
  // The opening line: each read in a few words, a sentence apiece.
  const opening = reads.map(entry => `${entry.clause[0].toUpperCase()}${entry.clause.slice(1)}.`).join(' ');
  return el('section', { className: 'card stack analysis' },
    el('h2', {}, 'How it went'),
    el('p', { className: 'lead' }, opening),
    reads.map(entry => entry.node),
    moving && analysis.drift.pct === null && el('p', { className: 'muted small' }, DRIFT_NEEDS[analysis.drift.reason] || DRIFT_NEEDS.no_laps));
}

function similarCard({ activity, similar }, measure) {
  const what = activity.sportName.toLowerCase();
  const basis = similar.basis === 'distance' ? 'distance' : 'time';
  const intro = `Earlier ${what} workouts within 15% of this ${basis}, from the 12 months before.`;
  if (similar.items.length === 0) {
    return el('section', { className: 'card stack' },
      el('h2', {}, 'Similar workouts'),
      el('p', { className: 'muted' }, `Nothing to compare with yet: no earlier ${what} workouts within 15% of this ${basis} in the 12 months before.`));
  }

  const c = similar.comparison;
  const lines = [];
  if (c.speedMps && c.usualSpeedMps) {
    const same = measure.format(c.speedMps) === measure.format(c.usualSpeedMps);
    lines.push(['This workout', measure.format(c.speedMps), 'Usual', measure.format(c.usualSpeedMps),
      same ? 'the same' : `${measure.difference(c.speedMps, c.usualSpeedMps)} ${measure.faster(c.speedMps, c.usualSpeedMps) ? 'faster' : 'slower'}`,
      measure.name]);
  }
  const byEffort = Boolean(c.effortSpeedMps && c.usualEffortSpeedMps);
  if (byEffort) {
    const same = formatPace(c.effortSpeedMps) === formatPace(c.usualEffortSpeedMps);
    lines.push(['This workout', formatPace(c.effortSpeedMps), 'Usual', formatPace(c.usualEffortSpeedMps),
      same ? 'the same' : `${measure.difference(c.effortSpeedMps, c.usualEffortSpeedMps)} ${c.effortSpeedMps > c.usualEffortSpeedMps ? 'faster' : 'slower'}`,
      'Effort pace']);
  }
  if (c.avgHr && c.usualAvgHr) {
    const gap = c.avgHr - c.usualAvgHr;
    lines.push(['This workout', `${c.avgHr} bpm`, 'Usual', `${c.usualAvgHr} bpm`,
      gap === 0 ? 'the same' : `${Math.abs(gap)} bpm ${gap > 0 ? 'higher' : 'lower'}`, 'Avg HR']);
  }
  const plain = (label, mine, usual, unit, digits = 0) => {
    if (!mine || !usual) return;
    const gap = Number((mine - usual).toFixed(digits));
    lines.push(['This workout', `${mine.toFixed(digits)} ${unit}`, 'Usual', `${usual.toFixed(digits)} ${unit}`,
      gap === 0 ? 'the same' : `${Math.abs(gap).toFixed(digits)} ${unit} ${gap > 0 ? 'higher' : 'lower'}`, label]);
  };
  plain('Cadence', c.cadence, c.usualCadence, 'spm');
  plain('Stride', strideValue(c.strideM), strideValue(c.usualStrideM), strideUnit, 2);
  plain('Power', c.powerW, c.usualPowerW, 'W');
  if (c.load && c.usualLoad) {
    const gap = c.load - c.usualLoad;
    lines.push(['This workout', String(c.load), 'Usual', String(c.usualLoad),
      gap === 0 ? 'the same' : `${Math.abs(gap)} ${gap > 0 ? 'higher' : 'lower'}`, 'Load']);
  }

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Similar workouts'),
    el('p', { className: 'muted small' }, `${intro} "Usual" is the average of the ${similar.items.length === 1 ? 'one' : similar.items.length} listed.`
      + (byEffort ? ' Effort pace takes the hills out, so it is the fairer line to compare.' : '')),
    lines.length > 0 && el('div', { className: 'table-scroll' }, el('table', { className: 'compare' },
      el('thead', {}, el('tr', {},
        el('td', {}), el('th', { scope: 'col' }, 'This one'), el('th', { scope: 'col' }, 'Usual'), el('th', { scope: 'col' }, 'Difference'))),
      el('tbody', {}, lines.map(([, mine, , usual, difference, label]) => el('tr', {},
        el('th', { scope: 'row' }, label), el('td', {}, mine), el('td', {}, usual), el('td', {}, difference)))))),
    el('ul', { className: 'activities' }, similar.items.map(item => el('li', {},
      activityLink({
        ...item,
        sportName: [measure.format(item.distanceM && item.durationS ? item.distanceM / item.durationS : null),
          item.effortSpeedMps && `effort ${formatPace(item.effortSpeedMps)}`].filter(Boolean).join(', '),
      },
        formatDay(item.day, { month: 'short', day: 'numeric', year: 'numeric' }))))));
}

export async function activity(id, { back }) {
  const backButton = el('button', { type: 'button', className: 'button quiet back' }, '‹ Back');
  backButton.addEventListener('click', back);

  if (!/^\d+$/.test(id || '')) {
    return [backButton, el('section', { className: 'card stack' },
      el('h2', {}, 'No such workout'),
      el('p', { className: 'muted' }, 'Open a workout from Home or the Calendar.'))];
  }

  let page;
  try {
    page = await api(`/api/activities/${id}`);
  } catch (err) {
    if (err.constructor.name === 'SignedOut') throw err;
    return [backButton, el('section', { className: 'card stack' },
      el('h2', {}, 'This workout could not be shown'),
      el('p', { className: 'error' }, err.message))];
  }

  const measure = measureFor(page.activity.sport);
  const moving = page.activity.distanceM > 0;
  return [
    backButton,
    summaryCard(page, measure),
    page.climbs ? climbsCard(page) : lapsCard(page, measure),
    analysisCard(page, measure, moving),
    similarCard(page, measure),
    downloadCard(id),
  ].filter(Boolean);
}
