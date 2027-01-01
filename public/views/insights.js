// Insights: what the stored year says that single workouts and single days do not.
//
//   Training time    hours each week, split by sport, with a four-week average
//   Efficiency       distance covered per heartbeat, workout by workout, for running and cycling
//   Pace against heart rate  each run's pace zone and heart-rate zone, as two lines over time
//   Cadence          average steps a minute, run by run, against a target
//   Time in zone     the share of each week's workout time in heart-rate zone 3 and above
//   Recovery         how far heart rate fell in the minute after each run and ride
//   The morning after  next-morning HRV and resting heart rate, by how hard the day was

import {
  api, el, addDays, formatDate, formatDay, formatDuration, formatPace, formatSpeed, distanceUnit, localToday, plural,
  segments, keyItem,
} from '../api.js';
import { chartGroup, stackedBars, scatterTrend, zoneLines, trendChart } from '../charts.js';

// What the viewer was looking at, kept while they move between tabs.
const view = { weeks: 26, sport: null, recoverySport: null, zoneKind: null };
const RANGES = [[13, '3 months'], [26, '6 months'], [53, '12 months']];

const shortDay = day => formatDay(day, { month: 'short', day: 'numeric' });
const hoursText = minutes => formatDuration(minutes * 60);
const dayNumber = day => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000;

// ── Training time ───────────────────────────────────────────────────────────

function volumeCard(data, weeksShown) {
  const weeks = data.volume.slice(-weeksShown);
  const sports = data.sports.filter(sport => weeks.some(week => week.minutes[sport.key] > 0));
  const whole = data.volume.filter(week => !week.inProgress);
  const recent = whole.slice(-4);
  const before = whole.slice(-8, -4);
  const mean = list => Math.round(list.reduce((sum, week) => sum + week.total, 0) / list.length);

  let headline = null;
  if (recent.length === 4) {
    const now = mean(recent);
    let against = 'The four weeks before that are not stored yet.';
    if (before.length === 4) {
      const then = mean(before);
      const gap = now - then;
      against = Math.abs(gap) < 10
        ? `About the same as the four weeks before (${hoursText(then)}).`
        : `That is ${hoursText(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'} than the four weeks before (${hoursText(then)}).`;
    }
    headline = [
      el('p', { className: 'hero figure' }, el('strong', {}, hoursText(now)), el('span', {}, ' a week')),
      el('p', {}, `Average of the last 4 whole weeks. ${against}`),
    ];
  }

  const most = Math.max(...weeks.map(week => week.total), 60);
  const step = [60, 120, 180, 300, 600].find(size => most / size <= 5) || 1200;
  const group = chartGroup();
  const partial = weeks.findIndex(week => week.inProgress);

  // A label under the first week of each month; every other month when a year is shown.
  let lastMonth = null;
  const monthAt = weeks.map((week, index) => {
    const month = week.start.slice(0, 7);
    const first = month !== lastMonth && index > 0;
    lastMonth = month;
    if (!first) return null;
    if (weeks.length > 30 && Number(month.slice(5)) % 2 === 0) return null;
    return formatDay(week.start, { month: 'short' });
  });

  const readout = index => {
    const week = weeks[index ?? weeks.length - 1];
    const parts = sports.filter(sport => week.minutes[sport.key] > 0)
      .map(sport => `${sport.name} ${hoursText(week.minutes[sport.key])}`);
    return [
      el('strong', {}, `Week of ${shortDay(week.start)}${week.inProgress ? ' (so far)' : ''}: ${week.total > 0 ? hoursText(week.total) : 'no training'}`),
      week.total > 0 && ` · ${plural(week.sessions, 'session')}`,
      week.average !== null && ` · 4-week average ${hoursText(week.average)}`,
      el('br'),
      parts.join(' · ') || 'A week off.',
    ];
  };

  const chart = stackedBars({
    labels: weeks.map(week => week.start),
    series: sports.map(sport => ({ name: sport.name, colourVar: `--sport-${sport.key}`, values: weeks.map(week => week.minutes[sport.key]) })),
    line: { name: '4-week average', values: weeks.map(week => week.average) },
    partial: partial >= 0 ? partial : undefined,
    group,
    readoutLines: 3,
    formatTick: value => `${Math.round(value / 60)}h`,
    stepSize: step,
    tickLabel: index => monthAt[index],
    readout,
    summary: `Training time for each of the last ${weeks.length} weeks, split by sport, with a four-week average. `
      + `The table below has every value.`,
  });

  const table = el('details', {},
    el('summary', {}, 'Show as a table'),
    el('div', { className: 'table-scroll' },
      el('table', { className: 'laps' },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col' }, 'Week of'), el('th', { scope: 'col' }, 'Total'),
          sports.map(sport => el('th', { scope: 'col' }, sport.name)))),
        el('tbody', {}, [...weeks].reverse().map(week => el('tr', {},
          el('th', { scope: 'row' }, shortDay(week.start)),
          el('td', {}, week.total > 0 ? hoursText(week.total) : '–'),
          sports.map(sport => el('td', {}, week.minutes[sport.key] > 0 ? hoursText(week.minutes[sport.key]) : '–'))))))));

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Training time'),
    headline,
    el('ul', { className: 'legend' },
      sports.map(sport => keyItem('key-swatch', sport.name, `sport-${sport.key}`)),
      keyItem('key-ink', '4-week average'),
      partial >= 0 && keyItem('key-swatch key-partial', 'This week so far')),
    chart,
    el('p', { className: 'muted small' }, 'One bar per week, Monday to Sunday. Touch a bar to read that week.'),
    table);
}

// ── Distance per heartbeat ──────────────────────────────────────────────────

const useFeet = distanceUnit === 'mi';
const perBeat = metres => (useFeet ? metres * 3.28084 : metres);
const perBeatUnit = `${useFeet ? 'ft' : 'm'} per heartbeat`;
const perBeatText = metres => `${perBeat(metres).toFixed(2)} ${perBeatUnit}`;

function efficiencyBody(data, sport, weeksShown) {
  const days = weeksShown * 7;
  const from = addDays(data.today, -(days - 1));
  const first = dayNumber(from);
  const shown = sport.points.map((point, index) => ({ ...point, trend: sport.trend[index] })).filter(point => point.day >= from);
  const speedText = sport.key === 'bike' ? formatSpeed : formatPace;

  if (shown.length === 0) {
    return [el('p', { className: 'muted' }, `No ${sport.name.toLowerCase()} workouts of 20 minutes or more in this period.`)];
  }

  const byEffort = shown.some(point => point.effort);
  const latest = [...sport.trend].reverse().find(value => value !== null) ?? null;
  const { change } = sport;
  let against = null;
  if (change) {
    against = Math.abs(change.pct) < 1
      ? ` About the same as twelve weeks earlier (${perBeat(change.then).toFixed(2)}).`
      : ` That is ${Math.abs(change.pct).toFixed(0)}% ${change.pct > 0 ? 'more' : 'less'} than twelve weeks earlier (${perBeat(change.then).toFixed(2)}).`;
  }

  // Month names along the bottom, at the first of each month; every other month for a year.
  const ticks = [];
  for (let offset = 0; offset < days; offset += 1) {
    const day = addDays(from, offset);
    if (day.slice(8) !== '01') continue;
    if (days > 200 && Number(day.slice(5, 7)) % 2 === 0) continue;
    ticks.push({ at: offset, label: formatDay(day, { month: 'short' }) });
  }

  const points = shown.map(point => ({ x: dayNumber(point.day) - first, y: perBeat(point.value) }));
  const trend = shown.filter(point => point.trend !== null).map(point => ({ x: dayNumber(point.day) - first, y: perBeat(point.trend) }));

  const readout = index => {
    const point = shown[index ?? shown.length - 1];
    return [
      el('strong', {}, `${formatDay(point.day)}: ${perBeatText(point.value)}`),
      el('br'),
      `${point.trail ? 'Trail run · ' : ''}${point.effort ? 'effort ' : ''}${speedText(point.speedMps)} at ${point.avgHr} bpm · ${formatDuration(point.durationS)} · `,
      el('a', { href: `#/activity/${point.id}` }, 'Open workout ›'),
    ];
  };

  const chart = scatterTrend({
    points, trend, span: days, ticks, group: chartGroup(),
    colourVar: `--sport-${sport.key}`,
    readoutLines: 3,
    formatTick: value => value.toFixed(useFeet ? 1 : 2),
    readout,
    summary: `${perBeatUnit} for ${plural(shown.length, `${sport.name.toLowerCase()} workout`)}, with the middle value of each six weeks drawn through them. `
      + `The table below has every value.`,
  });

  const table = el('details', {},
    el('summary', {}, 'Show as a table'),
    el('div', { className: 'table-scroll' },
      el('table', { className: 'laps' },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col' }, 'Day'), el('th', { scope: 'col' }, useFeet ? 'ft / beat' : 'm / beat'),
          el('th', { scope: 'col' }, sport.key === 'bike' ? 'Speed' : (byEffort ? 'Effort pace' : 'Pace')), el('th', { scope: 'col' }, 'HR'), el('th', { scope: 'col' }, 'Time'))),
        el('tbody', {}, [...shown].reverse().map(point => el('tr', {},
          el('th', { scope: 'row' }, el('a', { href: `#/activity/${point.id}` }, shortDay(point.day)), point.trail && ' (trail)'),
          el('td', {}, perBeat(point.value).toFixed(2)),
          el('td', {}, speedText(point.speedMps)?.replace(/ \D+$/, '') ?? '–'),
          el('td', {}, String(point.avgHr)),
          el('td', {}, formatDuration(point.durationS))))))));

  return [
    latest !== null && el('p', { className: 'hero figure' },
      el('strong', {}, perBeat(latest).toFixed(2)), el('span', {}, ` ${perBeatUnit}`)),
    latest !== null && el('p', {}, `The middle of the last 6 weeks of workouts.${against || ''}`),
    el('ul', { className: 'legend' },
      keyItem('key-ring', 'One workout', `sport-${sport.key}`),
      keyItem('key-sport-line', 'Middle of the last 6 weeks', `sport-${sport.key}`)),
    chart,
    el('p', { className: 'muted small' }, 'Higher is better. Touch the chart to read a workout.'
      + (byEffort ? ' Running is worked out from effort pace, Coros\'s pace with the hills taken out, so hilly runs, flat runs and trail runs share one line.' : '')),
    table,
  ];
}

function efficiencyCard(data, weeksShown) {
  const sports = data.efficiency.filter(sport => sport.points.length > 0);
  if (sports.length === 0) return null;
  if (!sports.some(sport => sport.key === view.sport)) {
    view.sport = [...sports].sort((a, b) => b.points.length - a.points.length)[0].key;
  }
  const body = el('div', { className: 'stack' });
  const draw = () => body.replaceChildren(...efficiencyBody(data, sports.find(sport => sport.key === view.sport), weeksShown).filter(Boolean));
  draw();
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Efficiency'),
    el('p', { className: 'muted small' },
      'How far each heartbeat carries you: a workout\'s distance divided by its heartbeats. As fitness builds, the same heart rate covers more ground.'),
    sports.length > 1 && segments(sports.map(sport => [sport.key, sport.name]), view.sport, key => { view.sport = key; draw(); }, 'Sport'),
    body,
    el('p', { className: 'muted small' },
      'Heat, wind, rough ground and how hard you pushed all move single workouts, so read the line, not the dots. '
      + 'Workouts under 20 minutes are left out.'));
}

// ── Pace against heart rate ─────────────────────────────────────────────────

const ZONE_LEAN = {
  agree: 'Pace and heart rate mostly agree, so the thresholds in Coros fit you at the moment.',
  pace_higher: 'Pace keeps reading higher than heart rate. That is the pattern of an out-of-date threshold in Coros: '
    + 'a threshold pace that is now too slow for you, or a threshold heart rate set too high.',
  hr_higher: 'Heart rate keeps reading higher than pace: your heart is working harder than the pace suggests. '
    + 'If heat, tiredness or illness do not explain it, the threshold pace in Coros may be too fast or the threshold heart rate too low.',
  mixed: 'They do not lean one way, which points at the days themselves (heat, tiredness, stops) more than at the thresholds.',
};

// One run's reading, in the words its own workout page uses.
const ZONE_READS = {
  agree: ['pace and heart-rate zones agreed', 'Agree'],
  pace_higher: ['pace read a zone above heart rate', 'Pace higher'],
  hr_higher: ['heart rate read a zone above pace', 'HR higher'],
  mixed: ['pace and heart-rate zones only partly agreed', 'Mixed'],
};
const sharePct = value => `${Math.round(value * 100)}%`;

// The second line of a run's readout: how much of the run the reading rests on, and where it sat.
function zoneReadDetail(point) {
  if (!point.byLaps) return `by whole-run averages for now: pace zone ${point.paceZone}, heart-rate zone ${point.hrZone}`;
  const rests = {
    agree: `same zone for ${sharePct(point.sameShare)} of the run`,
    pace_higher: `pace higher for ${sharePct(point.paceHigherShare)} of the run`,
    hr_higher: `heart rate higher for ${sharePct(point.hrHigherShare)} of the run`,
    mixed: `same zone for ${sharePct(point.sameShare)} of the run`,
  }[point.verdict];
  const where = point.paceZone === point.hrZone
    ? `mostly zone ${point.paceZone} by both`
    : `mostly pace zone ${point.paceZone}, heart-rate zone ${point.hrZone}`;
  return `${rests} · ${where}`;
}

function latelyText(name, recent) {
  if (!recent) return null;
  if (recent.verdict === null) return `Only ${plural(recent.count, `${name} run`)} with both figures so far: too few to say which way they lean.`;
  const parts = [
    `${recent.same} agreed by pace and by heart rate`,
    `${recent.paceHigher} read higher by pace`,
    `${recent.hrHigher} higher by heart rate`,
    recent.mixed > 0 && `${recent.mixed} only partly agreed`,
  ].filter(Boolean);
  return `Of your last ${recent.count} ${name} runs, ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}.`;
}

// Month names along the bottom of a chart that runs day by day: the first of each month, and
// every other month once the period is long.
function monthTicks(from, days) {
  const ticks = [];
  for (let offset = 0; offset < days; offset += 1) {
    const day = addDays(from, offset);
    if (day.slice(8) !== '01') continue;
    if (days > 200 && Number(day.slice(5, 7)) % 2 === 0) continue;
    ticks.push({ at: offset, label: formatDay(day, { month: 'short' }) });
  }
  return ticks;
}

const RUN_KINDS = { road: { name: 'Road runs', one: 'Road run', sport: 'run' }, trail: { name: 'Trail runs', one: 'Trail run', sport: 'trail' } };

function zoneFitBody(data, kind, weeksShown) {
  const fit = data.zoneFit;
  const days = weeksShown * 7;
  const from = addDays(data.today, -(days - 1));
  const first = dayNumber(from);
  const { name, one, sport } = RUN_KINDS[kind];
  const shown = fit.points.filter(point => point.kind === kind && point.day >= from);
  const recent = fit.recent[kind];

  const lean = kind === 'road'
    ? recent && recent.verdict && ZONE_LEAN[recent.verdict]
    : 'Rough ground and steep climbs cost heartbeats that effort pace does not count, so heart rate sitting above pace on a trail says little about the thresholds. Judge them by the road runs.';
  const lead = [
    recent && el('p', {}, latelyText(kind, recent)),
    lean && el('p', { className: kind === 'road' ? '' : 'muted small' }, lean),
  ];
  if (shown.length === 0) {
    return [...lead, el('p', { className: 'muted' }, `No ${name.toLowerCase()} with an effort pace and a heart rate in this period.`)];
  }

  const readout = index => {
    const point = shown[index ?? shown.length - 1];
    const figures = [
      point.effortSpeedMps !== null && `effort ${formatPace(point.effortSpeedMps)}`,
      point.avgHr !== null && `${point.avgHr} bpm`,
    ].filter(Boolean).join(' at ');
    return [
      el('strong', {}, `${formatDay(point.day)}: ${ZONE_READS[point.verdict][0]}`),
      el('br'),
      zoneReadDetail(point),
      el('br'),
      figures && `${figures} · `,
      el('a', { href: `#/activity/${point.id}` }, 'Open workout ›'),
    ];
  };

  const chart = zoneLines({
    points: shown.map(point => ({ x: dayNumber(point.day) - first, first: point.paceAt, second: point.hrAt })),
    span: days, ticks: monthTicks(from, days), group: chartGroup(), readout, readoutLines: 4,
    colourVar: `--sport-${sport}`,
    summary: `Where ${plural(shown.length, one.toLowerCase())} sat on the zone scale by pace and by heart rate, as two lines over time. `
      + 'Where the lines sit apart, the two sat in different zones. The table below has every run and how it read.',
  });

  const table = el('details', {},
    el('summary', {}, 'Show as a table'),
    el('div', { className: 'table-scroll' },
      el('table', { className: 'laps' },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col' }, 'Day'), el('th', { scope: 'col' }, 'Read'), el('th', { scope: 'col' }, 'Same zone'),
          el('th', { scope: 'col' }, 'Pace zone'), el('th', { scope: 'col' }, 'HR zone'),
          el('th', { scope: 'col' }, 'Effort pace'), el('th', { scope: 'col' }, 'HR'))),
        el('tbody', {}, [...shown].reverse().map(point => el('tr', {},
          el('th', { scope: 'row' }, el('a', { href: `#/activity/${point.id}` }, shortDay(point.day))),
          el('td', {}, ZONE_READS[point.verdict][1]),
          el('td', {}, point.byLaps ? sharePct(point.sameShare) : '–'),
          el('td', {}, `Z${point.paceZone}`),
          el('td', {}, `Z${point.hrZone}`),
          el('td', {}, point.effortSpeedMps === null ? '–' : formatPace(point.effortSpeedMps).replace(/ \D+$/, '')),
          el('td', {}, point.avgHr === null ? '–' : String(point.avgHr))))))));

  return [
    ...lead,
    el('ul', { className: 'legend' },
      keyItem('key-sport-line', 'Pace zone, by effort pace', `sport-${sport}`),
      keyItem('key-ink', 'Heart-rate zone')),
    chart,
    el('p', { className: 'muted small' },
      'Each mark is where the run sat on average. Where the two lines sit apart, pace and heart rate sat in different zones. Touch the chart to read a run.'),
    table,
    shown.some(point => !point.byLaps) && el('p', { className: 'muted small' },
      'A dash under "Same zone" is a run whose laps have not been read yet. It is placed by its whole-run averages until a sync reaches it.'),
  ];
}

function zoneFitCard(data, weeksShown) {
  const fit = data.zoneFit;
  if (!fit || fit.points.length === 0) return null;
  const kinds = Object.keys(RUN_KINDS).filter(kind => fit.points.some(point => point.kind === kind));
  if (!kinds.includes(view.zoneKind)) [view.zoneKind] = kinds;
  const body = el('div', { className: 'stack' });
  const draw = () => body.replaceChildren(...zoneFitBody(data, view.zoneKind, weeksShown).filter(Boolean));
  draw();
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Pace against heart rate'),
    el('p', { className: 'muted small' },
      'Coros draws six zones from your threshold pace and six from your threshold heart rate. When the thresholds fit you, a run lands in the same zone by both.'),
    kinds.length > 1 && segments(kinds.map(kind => [kind, RUN_KINDS[kind].name]), view.zoneKind, kind => { view.zoneKind = kind; draw(); }, 'Kind of run'),
    body,
    el('p', { className: 'muted small' },
      'Each run is read lap by lap against the thresholds Coros held that day, which is the reading its own workout page gives. '
      + 'A run agrees when pace and heart rate share a zone for most of it.'));
}

// ── Cadence ─────────────────────────────────────────────────────────────────

function cadenceCard(data, weeksShown) {
  const cadence = data.cadence;
  if (!cadence || cadence.points.length === 0) return null;
  const days = weeksShown * 7;
  const from = addDays(data.today, -(days - 1));
  const first = dayNumber(from);
  const shown = cadence.points.map((point, index) => ({ ...point, trend: cadence.trend[index] })).filter(point => point.day >= from);
  const { target, change } = cadence;
  const latest = [...cadence.trend].reverse().find(value => value !== null && value !== undefined) ?? null;
  const trails = shown.some(point => point.trail);

  let against = '';
  if (change) {
    const gap = Math.round(change.now - change.then);
    against = gap === 0 ? ' The same as twelve weeks earlier.' : ` That is ${Math.abs(gap)} ${gap > 0 ? 'more' : 'fewer'} than twelve weeks earlier (${Math.round(change.then)}).`;
  }
  let toTarget = null;
  if (target && latest !== null) {
    const short = target - Math.round(latest);
    toTarget = short > 0 ? `${short} short of your target of ${target}.` : `At or above your target of ${target}.`;
  }

  const body = [];
  if (shown.length === 0) {
    body.push(el('p', { className: 'muted' }, 'No runs of 20 minutes or more with a cadence in this period.'));
  } else {
    const readout = index => {
      const point = shown[index ?? shown.length - 1];
      return [
        el('strong', {}, `${formatDay(point.day)}: ${point.value} steps a minute`),
        el('br'),
        `${point.trail ? 'Trail run · ' : ''}${point.speedMps ? `${point.effort ? 'effort ' : ''}${formatPace(point.speedMps)} · ` : ''}${formatDuration(point.durationS)} · `,
        el('a', { href: `#/activity/${point.id}` }, 'Open workout ›'),
      ];
    };
    body.push(
      el('ul', { className: 'legend' },
        keyItem('key-ring', 'Road run', 'sport-run'),
        trails && keyItem('key-tri', 'Trail run', 'sport-trail'),
        keyItem('key-sport-line', 'Middle of the last 6 weeks of road runs', 'sport-run'),
        target && keyItem('key-dash', 'Your target')),
      scatterTrend({
        points: shown.map(point => ({ x: dayNumber(point.day) - first, y: point.value, other: point.trail })),
        trend: shown.filter(point => point.trend !== null && point.trend !== undefined).map(point => ({ x: dayNumber(point.day) - first, y: point.trend })),
        span: days, ticks: monthTicks(from, days), group: chartGroup(),
        colourVar: '--sport-run', otherColourVar: '--sport-trail',
        reference: target ? { value: target, label: `Target ${target}` } : null,
        readoutLines: 3,
        formatTick: value => String(Math.round(value)),
        readout,
        summary: `Average steps a minute for ${plural(shown.length, 'run')}, with the middle value of each six weeks of road runs drawn through them`
          + `${target ? ` and your target of ${target} as a dashed line` : ''}. The table below has every value.`,
      }),
      el('p', { className: 'muted small' }, 'Touch the chart to read a run.'),
      el('details', {},
        el('summary', {}, 'Show as a table'),
        el('div', { className: 'table-scroll' },
          el('table', { className: 'laps' },
            el('thead', {}, el('tr', {},
              el('th', { scope: 'col' }, 'Day'), el('th', { scope: 'col' }, 'Steps / min'),
              el('th', { scope: 'col' }, 'Pace'), el('th', { scope: 'col' }, 'Time'))),
            el('tbody', {}, [...shown].reverse().map(point => el('tr', {},
              el('th', { scope: 'row' }, el('a', { href: `#/activity/${point.id}` }, shortDay(point.day)), point.trail && ' (trail)'),
              el('td', {}, String(point.value)),
              el('td', {}, point.speedMps ? formatPace(point.speedMps).replace(/ \D+$/, '') : '–'),
              el('td', {}, formatDuration(point.durationS)))))))));
  }

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Cadence'),
    el('p', { className: 'muted small' }, 'Your average steps a minute on each run of 20 minutes or more.'),
    latest !== null && el('p', { className: 'hero figure' },
      el('strong', {}, String(Math.round(latest))), el('span', {}, ' steps a minute')),
    latest !== null && el('p', {}, `The middle of the last 6 weeks of road runs.${against}${toTarget ? ` ${toTarget}` : ''}`),
    body,
    el('p', { className: 'muted small' },
      'Cadence rises with pace, so a fast day reads high and an easy day low: read the line, not the dots. '
      + 'Trail runs are shown but left out of the line, because rough ground lowers cadence. '
      + (target ? 'Change the target in ' : 'Set a target to draw on this chart in '),
      el('a', { href: '#/settings' }, 'Settings'), '.'));
}

// ── Time in zone ────────────────────────────────────────────────────────────

function zoneTimeCard(data, weeksShown) {
  const zoneTime = data.zoneTime;
  if (!zoneTime || zoneTime.weeks.length === 0) return null;
  const { limitPct, hardZone, zones, recent, waiting } = zoneTime;
  const hard = `zone ${hardZone} and above`;
  const least = formatDuration(zoneTime.minMinutes * 60);
  const still = waiting > 0 && el('p', { className: 'muted small' },
    `Time in zone is still being worked out for ${plural(waiting, 'workout')}. The sync does a few each hour, newest first.`);

  if (!zoneTime.hasData) {
    return el('section', { className: 'card stack' },
      el('h2', {}, 'Time in zone'),
      el('p', { className: 'muted' }, zoneTime.needsSchema
        ? 'Time in zone needs a database update first: run supabase/schema.sql in the Supabase SQL editor. The sync then works it out, a few workouts each hour.'
        : 'No workout has its time in each heart-rate zone worked out yet.'),
      still);
  }

  const weeks = zoneTime.weeks.slice(-weeksShown);
  let lastMonth = null;
  const monthAt = weeks.map((week, index) => {
    const month = week.start.slice(0, 7);
    const first = month !== lastMonth && index > 0;
    lastMonth = month;
    if (!first) return null;
    if (weeks.length > 30 && Number(month.slice(5)) % 2 === 0) return null;
    return formatDay(week.start, { month: 'short' });
  });
  const zoneParts = week => zones.filter(({ zone }) => week.seconds[zone - 1] > 0)
    .map(({ zone }) => `Z${zone} ${formatDuration(week.seconds[zone - 1])}`).join(' · ');
  const readout = index => {
    const week = weeks[index ?? weeks.length - 1];
    const name = `Week of ${shortDay(week.start)}${week.inProgress ? ' (so far)' : ''}`;
    if (week.totalS <= 0) return [el('strong', {}, `${name}: no workout time with heart rate`)];
    return [
      el('strong', {}, week.pct === null ? `${name}: too little to judge` : `${name}: ${week.pct}% in ${hard}`),
      week.pct !== null && (week.over ? `, over the ${limitPct}% line` : ''),
      el('br'),
      `${formatDuration(week.totalS)} counted · ${zoneParts(week)}`,
    ];
  };
  const judged = weeks.filter(week => week.pct !== null);
  const over = judged.filter(week => week.over).length;

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Time in zone'),
    el('p', { className: 'muted small' }, `How much of each week's workout time your heart rate spent in ${hard}.`),
    recent && recent.pct !== null && el('p', { className: 'hero figure' },
      el('strong', {}, `${recent.pct}%`), el('span', {}, ` in ${hard}`)),
    recent && recent.pct !== null && el('p', {},
      `Of the ${formatDuration(recent.totalS)} with heart rate in the last 4 whole weeks. `
      + (judged.length > 0 ? `${over === 0 ? 'No week' : plural(over, 'week')} of the ${judged.length} shown ${over === 1 ? 'is' : (over === 0 ? 'is' : 'are')} over the ${limitPct}% line.` : '')),
    judged.length === 0
      ? el('p', { className: 'muted' }, `No week in this period has ${least} of workout time with heart rate, so there is nothing to draw.`)
      : [
        trendChart({
          days: weeks.map(week => week.start),
          lines: [{ values: weeks.map(week => week.pct) }],
          dots: true, min: 0, max: 100, stepSize: 25, size: '',
          reference: { value: limitPct, label: `Flagged above ${limitPct}%` },
          group: chartGroup(),
          readoutLines: 3,
          formatTick: value => `${Math.round(value)}%`,
          tickLabel: index => monthAt[index],
          readout,
          summary: `The share of workout time in heart-rate ${hard} for each of the last ${weeks.length} weeks, against a dashed line at ${limitPct}%. `
            + `${over === 0 ? 'No week is' : `${plural(over, 'week')} ${over === 1 ? 'is' : 'are'}`} over it. The table below has every value.`,
        }),
        el('p', { className: 'muted small' }, 'One point per week, Monday to Sunday. Touch the chart to read a week.'),
      ],
    el('details', {},
      el('summary', {}, 'Show as a table'),
      el('div', { className: 'table-scroll' },
        el('table', { className: 'laps' },
          el('thead', {}, el('tr', {},
            el('th', { scope: 'col' }, 'Week of'), el('th', { scope: 'col' }, `Z${hardZone}+`),
            zones.map(({ zone, name }) => el('th', { scope: 'col', title: name }, `Z${zone}`)))),
          el('tbody', {}, [...weeks].reverse().map(week => el('tr', {},
            el('th', { scope: 'row' }, shortDay(week.start)),
            el('td', {}, week.pct === null ? '–' : `${week.pct}%`),
            zones.map(({ zone }) => el('td', {}, week.seconds[zone - 1] > 0 ? formatDuration(week.seconds[zone - 1]) : '–')))))))),
    still,
    el('p', { className: 'muted small' },
      'Each lap counts in the zone of its average heart rate, using the threshold heart rate Coros had that day; '
      + 'a workout without laps counts whole in the zone of its average. Hard efforts shorter than a lap are smoothed out, '
      + `so the true share is a little higher. Weeks with under ${least} counted are not judged. `
      + `The training status flags any 7 days above ${limitPct}%: see `,
      el('a', { href: '#/status' }, 'Status'), '.'));
}

// ── Recovery ────────────────────────────────────────────────────────────────

function recoveryBody(data, sport, weeksShown) {
  const days = weeksShown * 7;
  const from = addDays(data.today, -(days - 1));
  const first = dayNumber(from);
  const shown = sport.points.map((point, index) => ({ ...point, trend: sport.trend[index] })).filter(point => point.day >= from);
  if (shown.length === 0) {
    return [el('p', { className: 'muted' }, `No ${sport.name.toLowerCase()} workouts with a recovery reading in this period.`)];
  }
  const latest = [...sport.trend].reverse().find(value => value !== null) ?? null;
  const { change } = sport;
  let against = null;
  if (change) {
    const gap = Math.round(change.now - change.then);
    against = gap === 0
      ? ` The same as twelve weeks earlier.`
      : ` That is ${Math.abs(gap)} bpm ${gap > 0 ? 'more' : 'less'} than twelve weeks earlier (${Math.round(change.then)}).`;
  }

  const ticks = [];
  for (let offset = 0; offset < days; offset += 1) {
    const day = addDays(from, offset);
    if (day.slice(8) !== '01') continue;
    if (days > 200 && Number(day.slice(5, 7)) % 2 === 0) continue;
    ticks.push({ at: offset, label: formatDay(day, { month: 'short' }) });
  }
  const readout = index => {
    const point = shown[index ?? shown.length - 1];
    return [
      el('strong', {}, `${formatDay(point.day)}: down ${point.value} bpm in the first minute`),
      el('br'),
      `${point.trail ? 'Trail run · ' : ''}from ${point.startHr} bpm${point.twoMin !== null ? ` · down ${point.twoMin} by the second minute` : ''} · `,
      el('a', { href: `#/activity/${point.id}` }, 'Open workout ›'),
    ];
  };
  const chart = scatterTrend({
    points: shown.map(point => ({ x: dayNumber(point.day) - first, y: point.value })),
    trend: shown.filter(point => point.trend !== null).map(point => ({ x: dayNumber(point.day) - first, y: point.trend })),
    span: days, ticks, group: chartGroup(),
    colourVar: `--sport-${sport.key}`,
    readoutLines: 3,
    formatTick: value => String(Math.round(value)),
    readout,
    summary: `How far heart rate fell in the first minute after ${plural(shown.length, `${sport.name.toLowerCase()} workout`)}, `
      + 'with the middle value of each six weeks drawn through them. The table below has every value.',
  });
  const table = el('details', {},
    el('summary', {}, 'Show as a table'),
    el('div', { className: 'table-scroll' },
      el('table', { className: 'laps' },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col' }, 'Day'), el('th', { scope: 'col' }, 'At the stop'),
          el('th', { scope: 'col' }, '1 min'), el('th', { scope: 'col' }, '2 min'))),
        el('tbody', {}, [...shown].reverse().map(point => el('tr', {},
          el('th', { scope: 'row' }, el('a', { href: `#/activity/${point.id}` }, shortDay(point.day)), point.trail && ' (trail)'),
          el('td', {}, `${point.startHr} bpm`),
          el('td', {}, `−${point.value}`),
          el('td', {}, point.twoMin !== null ? `−${point.twoMin}` : '–')))))));
  return [
    latest !== null && el('p', { className: 'hero figure' },
      el('strong', {}, String(Math.round(latest))), el('span', {}, ' bpm down in the first minute')),
    latest !== null && el('p', {}, `The middle of the last 6 weeks of workouts.${against || ''}`),
    el('ul', { className: 'legend' },
      keyItem('key-ring', 'One workout', `sport-${sport.key}`),
      keyItem('key-sport-line', 'Middle of the last 6 weeks', `sport-${sport.key}`)),
    chart,
    el('p', { className: 'muted small' }, 'Higher is better. Touch the chart to read a workout.'),
    table,
  ];
}

function recoveryCard(data, weeksShown) {
  const sports = (data.recovery || []).filter(sport => sport.points.length > 0);
  if (sports.length === 0) return null;
  if (!sports.some(sport => sport.key === view.recoverySport)) {
    view.recoverySport = [...sports].sort((a, b) => b.points.length - a.points.length)[0].key;
  }
  const body = el('div', { className: 'stack' });
  const draw = () => body.replaceChildren(...recoveryBody(data, sports.find(sport => sport.key === view.recoverySport), weeksShown).filter(Boolean));
  draw();
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Recovery'),
    el('p', { className: 'muted small' },
      'How far your heart rate fell in the first minute after you stopped the watch. A faster fall generally goes with better fitness and a fresher body.'),
    sports.length > 1 && segments(sports.map(sport => [sport.key, sport.name]), view.recoverySport, key => { view.recoverySport = key; draw(); }, 'Sport'),
    body,
    el('p', { className: 'muted small' },
      'How hard the last minutes were, and whether you stood still or walked on, move single workouts, so read the line, not the dots. '
      + 'Coros does not send a reading for every workout. '
      + 'Readings for older workouts arrive a few at a time with each sync, back to three months ago.'));
}

// ── The morning after ───────────────────────────────────────────────────────

const signed = value => `${value > 0 ? '+' : (value < 0 ? '−' : '')}${Math.abs(value).toFixed(Math.abs(value) < 10 ? 1 : 0)}%`;

function responsePanel(signal) {
  const drawn = signal.groups.filter(group => group.median !== null);
  const reach = Math.max(10, Math.ceil(Math.max(...drawn.flatMap(group => [Math.abs(group.low), Math.abs(group.high)])) / 5) * 5);
  const place = value => 50 + (Math.max(-reach, Math.min(reach, value)) / reach) * 50;

  const rows = signal.groups.map(group => {
    if (group.median === null) {
      return el('li', { className: 'resp-row' },
        el('div', { className: 'resp-name' }, el('strong', {}, group.name), el('span', { className: 'muted' }, plural(group.mornings, 'morning'))),
        el('div', { className: 'resp-none muted' }, 'Too few mornings to say'),
        el('div', { className: 'resp-value muted' }, '–'));
    }
    const text = `After a ${group.name.toLowerCase()} day: the next morning is typically ${signed(group.median)} against normal; `
      + `half of the ${group.mornings} mornings fall between ${signed(group.low)} and ${signed(group.high)}.`;
    return el('li', { className: 'resp-row' },
      el('div', { className: 'resp-name' }, el('strong', {}, group.name), el('span', { className: 'muted' }, plural(group.mornings, 'morning'))),
      el('div', { className: 'resp-track', role: 'img', ariaLabel: text, title: text },
        el('span', { className: 'resp-range', style: `left: ${place(group.low)}%; width: ${Math.max(1, place(group.high) - place(group.low))}%` }),
        el('span', { className: 'resp-dot', style: `left: ${place(group.median)}%` })),
      el('div', { className: 'resp-value' }, signed(group.median)));
  });

  return el('div', { className: 'stack tight' },
    el('h3', {}, signal.name, el('span', { className: 'muted unit' }, ' the next morning')),
    el('ul', { className: 'resp' }, rows),
    el('div', { className: 'resp-axis muted', ariaHidden: 'true' },
      el('span', {}), el('div', {}, el('span', {}, `−${reach}%`), el('span', {}, 'normal'), el('span', {}, `+${reach}%`)), el('span', {})));
}

function responseCard(response) {
  if (!response.ready) {
    return el('section', { className: 'card stack' },
      el('h2', {}, 'The morning after'),
      el('p', { className: 'muted' },
        'Not enough to go on yet. This compares the morning after rest, light, moderate and hard days, and needs about '
        + 'fifteen training days that Coros has scored, with overnight readings on the mornings after. '
        + `So far: ${plural(response.trainingDays, 'scored training day')}.`));
  }

  const hrv = response.signals.find(signal => signal.key === 'hrv');
  const rhr = response.signals.find(signal => signal.key === 'rhr');
  const hard = signal => signal?.groups.find(group => group.key === 'hard' && group.median !== null);
  const sentences = [];
  if (hard(hrv)) {
    const { median, mornings } = hard(hrv);
    sentences.push(Math.abs(median) < 2
      ? `After your hard days, HRV the next morning sits about at your normal (${plural(mornings, 'morning')}).`
      : `After your hard days, HRV the next morning is typically ${Math.abs(median).toFixed(0)}% ${median < 0 ? 'below' : 'above'} your normal (${plural(mornings, 'morning')}).`);
  }
  if (hard(rhr) && Math.abs(hard(rhr).median) >= 1) {
    const { median } = hard(rhr);
    sentences.push(`Resting heart rate is ${Math.abs(median).toFixed(0)}% ${median > 0 ? 'higher' : 'lower'}.`);
  }

  const panels = response.signals.filter(signal => signal.groups.some(group => group.median !== null));
  const table = el('details', {},
    el('summary', {}, 'Show as a table'),
    el('div', { className: 'table-scroll' },
      el('table', { className: 'laps' },
        el('thead', {}, el('tr', {},
          el('th', { scope: 'col' }, 'Day before'), el('th', { scope: 'col' }, 'Mornings'),
          el('th', { scope: 'col' }, 'Typical'), el('th', { scope: 'col' }, 'Middle half'))),
        panels.map(signal => el('tbody', {},
          el('tr', {}, el('th', { scope: 'rowgroup', colSpan: 4, className: 'group-head' }, signal.name)),
          signal.groups.map(group => el('tr', {},
            el('th', { scope: 'row' }, group.name),
            el('td', {}, String(group.mornings)),
            el('td', {}, group.median === null ? '–' : signed(group.median)),
            el('td', {}, group.median === null ? '–' : `${signed(group.low)} to ${signed(group.high)}`))))))));

  return el('section', { className: 'card stack' },
    el('h2', {}, 'The morning after'),
    sentences.length > 0 && el('p', { className: 'lead' }, sentences.join(' ')),
    el('ul', { className: 'legend' }, keyItem('key-resp-dot', 'Typical morning'), keyItem('key-resp-range', 'Middle half of mornings')),
    el('div', { className: 'stack trends' }, panels.map(responsePanel)),
    el('p', { className: 'muted small' },
      `Each training day since ${formatDay(response.from, { month: 'short', day: 'numeric', year: 'numeric' })} is sorted by its Coros training load: `
      + `light up to ${response.cuts.light}, moderate up to ${response.cuts.hard}, hard above that. Those lines split your own training days into thirds. `
      + 'The next morning\'s reading is set against the average of the 60 days before it.'),
    response.unscoredDays > 0 && el('p', { className: 'muted small' },
      `${plural(response.unscoredDays, 'day')} left out because Coros has not sent a training load for a workout yet. Mornings without a reading are left out too.`),
    table);
}

// ── The screen ──────────────────────────────────────────────────────────────

export async function insights() {
  const data = await api(`/api/insights?today=${localToday()}`);

  if (!data.hasData) {
    return [el('section', { className: 'card stack' },
      el('h2', {}, 'Nothing to show yet'),
      el('p', { className: 'muted' }, data.lastOkAt
        ? 'The sync has run but found no activities in the last 12 months.'
        : 'Connect Coros and run the first sync to fill this screen.'),
      el('a', { className: 'button primary', href: '#/settings' }, 'Open Settings'))];
  }

  const ranged = el('div', { className: 'stack ranged' });
  const draw = () => ranged.replaceChildren(...[
    volumeCard(data, view.weeks), efficiencyCard(data, view.weeks), zoneFitCard(data, view.weeks),
    cadenceCard(data, view.weeks), zoneTimeCard(data, view.weeks), recoveryCard(data, view.weeks),
  ].filter(Boolean));
  draw();

  return [
    el('div', { className: 'filter-row' },
      segments(RANGES, view.weeks, weeks => { view.weeks = weeks; draw(); }, 'Period shown')),
    ranged,
    responseCard(data.response),
    el('p', { className: 'muted small footnote' },
      (data.lastOkAt ? `Updated ${formatDate(data.lastOkAt)}.` : 'Not synced yet.')
      + (data.historyLoading ? ' Older history is still loading, so these will fill in.' : '')
      + ' A guide worked out from your own numbers, not medical advice.'),
  ];
}
