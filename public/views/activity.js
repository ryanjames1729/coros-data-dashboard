// One workout: its figures, laps (pace and heart rate, charted and as a table), heart-rate
// drift, and how it compares with similar past workouts.
//
// The server sends metres, seconds and beats per minute; this screen shows miles or
// kilometres to suit the device.

import {
  api, el, formatDay, formatClock, formatDistance, formatLapDistance, formatElevation, formatPace, formatSpeed,
  paceSeconds, speedValue, speedUnit, distanceUnit, distanceValue, plural, activityLink,
} from '../api.js';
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
    figure('Avg heart rate', activity.avgHr && `${activity.avgHr} bpm`),
    figure('Max heart rate', activity.maxHr && `${activity.maxHr} bpm`),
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

// Laps of a run or ride, drawn to scale: each lap is as wide as it was long, pace (or speed)
// above and heart rate below on the same distance axis. Touching either marks the lap on both.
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

  const speeds = laps.map(lap => measure.value(lap.speedMps));
  if (speeds.filter(value => value !== null).length >= 2) {
    const average = measure.value(activity.speedMps);
    charts.push(lapProfile({
      title: `${measure.name} by lap`, unit: `${measure.unit}${measure.reverse ? ', faster is higher' : ''}`,
      laps: stretches.map((stretch, index) => ({ ...stretch, value: speeds[index] })),
      group, colourVar, reverse: measure.reverse, formatTick: measure.tick, formatX,
      reference: average ? { value: average, label: `Average ${measure.format(activity.speedMps)}` } : null,
      summary: `${measure.name} for each of ${laps.length} laps, drawn as wide as each lap was long. Average ${measure.format(activity.speedMps) || 'not known'}. The lap table below has every value.`,
    }));
  }
  const rates = laps.map(lap => lap.avgHr);
  if (rates.filter(value => value !== null).length >= 2) {
    charts.push(lapProfile({
      title: 'Heart rate by lap', unit: 'bpm',
      laps: stretches.map((stretch, index) => ({ ...stretch, value: rates[index] })),
      group, colourVar, formatTick: value => String(Math.round(value)), formatX, xTitle: `Distance, ${distanceUnit}`,
      reference: activity.avgHr ? { value: activity.avgHr, label: `Average ${activity.avgHr} bpm` } : null,
      summary: `Average heart rate for each of ${laps.length} laps. Overall average ${activity.avgHr || 'not known'} beats per minute. The lap table below has every value.`,
    }));
  }
  if (charts.length === 0) return [];

  const describe = index => {
    if (index === null) return 'Each lap is drawn as wide as it was long. Touch a chart to read a lap.';
    const lap = laps[index];
    return [
      el('strong', {}, `Lap ${lap.lap}`),
      ` · ${[formatLapDistance(lap.distanceM), formatClock(lap.timeS), measure.format(lap.speedMps), lap.avgHr && `${lap.avgHr} bpm`,
        lap.elevGainM !== null && lap.elevGainM !== undefined && `climb ${formatElevation(lap.elevGainM)}`].filter(Boolean).join(' · ')}`,
    ];
  };
  const readout = el('p', { className: 'readout lap-readout' }, describe(null));
  group.listen(index => readout.replaceChildren(...[describe(index)].flat()));
  return [readout, ...charts];
}

function lapTable(laps, measure) {
  const climbs = laps.some(lap => lap.elevGainM !== null);
  const cell = (value, className = '') => el('td', { className }, value ?? '–');
  return el('div', { className: 'table-scroll' },
    el('table', { className: 'laps' },
      el('thead', {}, el('tr', {},
        el('th', { scope: 'col' }, 'Lap'), el('th', { scope: 'col' }, 'Dist'), el('th', { scope: 'col' }, 'Time'),
        el('th', { scope: 'col' }, measure.column), el('th', { scope: 'col' }, 'HR'),
        climbs && el('th', { scope: 'col' }, 'Climb'))),
      el('tbody', {}, laps.map(lap => el('tr', {},
        el('th', { scope: 'row' }, String(lap.lap)),
        cell(formatLapDistance(lap.distanceM)?.replace(/ \D+$/, '')),
        cell(formatClock(lap.timeS)),
        cell(measure.format(lap.speedMps)?.replace(/ \D+$/, '')),
        cell(lap.avgHr && String(lap.avgHr)),
        climbs && cell(lap.elevGainM === null ? null : formatElevation(lap.elevGainM).replace(/ \D+$/, '')))))));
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
      `Distance in ${distanceUnit}, ${measure.column.toLowerCase()} in ${measure.unit}, climb in ${distanceUnit === 'mi' ? 'feet' : 'metres'}.`),
    lapTable(laps, measure));
}

const DRIFT_NEEDS = {
  no_laps: 'Drift needs laps, and this workout has none.',
  too_few_laps: 'Drift needs at least 4 laps to compare the two halves.',
  missing_values: 'Drift needs distance and heart rate on every lap.',
};

function driftCard({ drift }, measure) {
  if (drift.pct === null) {
    return el('section', { className: 'card stack' },
      el('h2', {}, 'Heart-rate drift'),
      el('p', { className: 'muted' }, DRIFT_NEEDS[drift.reason] || DRIFT_NEEDS.no_laps));
  }
  const size = Math.abs(drift.pct).toFixed(1);
  let headline;
  if (Math.abs(drift.pct) < 0.05) headline = 'You covered the same distance per heartbeat in both halves.';
  else if (drift.pct > 0) headline = `You covered ${size}% less distance per heartbeat in the second half than in the first.`;
  else headline = `You covered ${size}% more distance per heartbeat in the second half than in the first.`;

  const half = (label, part) => el('li', {}, el('span', {}, label),
    el('span', {}, `${measure.format(part.speedMps)} at ${part.avgHr} bpm`));

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Heart-rate drift'),
    el('p', { className: 'hero drift' },
      el('strong', {}, `${drift.pct > 0 ? '+' : (drift.pct < 0 ? '−' : '')}${size}%`)),
    el('p', {}, headline),
    el('ul', { className: 'counts' }, half('First half', drift.first), half('Second half', drift.second)),
    el('p', { className: 'muted small' },
      'On a steady effort, under about 5% is usually read as holding up well; more suggests the effort got harder to hold '
      + '(fatigue, heat, fuelling). Hills, stops and intervals move this number too, so it says most about steady sessions.'));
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
  if (c.avgHr && c.usualAvgHr) {
    const gap = c.avgHr - c.usualAvgHr;
    lines.push(['This workout', `${c.avgHr} bpm`, 'Usual', `${c.usualAvgHr} bpm`,
      gap === 0 ? 'the same' : `${Math.abs(gap)} bpm ${gap > 0 ? 'higher' : 'lower'}`, 'Avg HR']);
  }
  if (c.load && c.usualLoad) {
    const gap = c.load - c.usualLoad;
    lines.push(['This workout', String(c.load), 'Usual', String(c.usualLoad),
      gap === 0 ? 'the same' : `${Math.abs(gap)} ${gap > 0 ? 'higher' : 'lower'}`, 'Load']);
  }

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Similar workouts'),
    el('p', { className: 'muted small' }, `${intro} "Usual" is the average of the ${similar.items.length === 1 ? 'one' : similar.items.length} listed.`),
    lines.length > 0 && el('div', { className: 'table-scroll' }, el('table', { className: 'compare' },
      el('thead', {}, el('tr', {},
        el('td', {}), el('th', { scope: 'col' }, 'This one'), el('th', { scope: 'col' }, 'Usual'), el('th', { scope: 'col' }, 'Difference'))),
      el('tbody', {}, lines.map(([, mine, , usual, difference, label]) => el('tr', {},
        el('th', { scope: 'row' }, label), el('td', {}, mine), el('td', {}, usual), el('td', {}, difference)))))),
    el('ul', { className: 'activities' }, similar.items.map(item => el('li', {},
      activityLink({ ...item, sportName: measure.format(item.distanceM && item.durationS ? item.distanceM / item.durationS : null) },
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
    moving && driftCard(page, measure),
    similarCard(page, measure),
    downloadCard(id),
  ].filter(Boolean);
}
