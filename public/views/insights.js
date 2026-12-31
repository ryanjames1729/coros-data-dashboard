// Insights: what the stored year says that single workouts and single days do not.
//
//   Training time    hours each week, split by sport, with a four-week average
//   Efficiency       distance covered per heartbeat, workout by workout, for running and cycling
//   The morning after  next-morning HRV and resting heart rate, by how hard the day was

import {
  api, el, addDays, formatDate, formatDay, formatDuration, formatPace, formatSpeed, distanceUnit, localToday, plural,
} from '../api.js';
import { chartGroup, stackedBars, scatterTrend } from '../charts.js';

// What the viewer was looking at, kept while they move between tabs.
const view = { weeks: 26, sport: null };
const RANGES = [[13, '3 months'], [26, '6 months'], [53, '12 months']];

const shortDay = day => formatDay(day, { month: 'short', day: 'numeric' });
const hoursText = minutes => formatDuration(minutes * 60);
const dayNumber = day => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000;

function segments(options, current, onPick, label) {
  const buttons = options.map(([value, text]) => {
    const button = el('button', { type: 'button', className: 'segment' }, text);
    button.setAttribute('aria-pressed', String(value === current));
    button.addEventListener('click', () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      onPick(value);
    });
    return button;
  });
  return el('div', { className: `segments ${options.length === 3 ? 'three' : ''}`.trim(), role: 'group', ariaLabel: label }, buttons);
}

const keyItem = (className, text, sport = '') => el('li', {},
  el('span', { className: `key ${className} ${sport}`.trim(), ariaHidden: 'true' }), text);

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
      `${speedText(point.speedMps)} at ${point.avgHr} bpm · ${formatDuration(point.durationS)} · `,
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
          el('th', { scope: 'col' }, sport.key === 'bike' ? 'Speed' : 'Pace'), el('th', { scope: 'col' }, 'HR'), el('th', { scope: 'col' }, 'Time'))),
        el('tbody', {}, [...shown].reverse().map(point => el('tr', {},
          el('th', { scope: 'row' }, el('a', { href: `#/activity/${point.id}` }, shortDay(point.day))),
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
    el('p', { className: 'muted small' }, 'Higher is better. Touch the chart to read a workout.'),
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
      'Hills, heat, wind and how hard you pushed all move single workouts, so read the line, not the dots. '
      + 'Workouts under 20 minutes are left out.'));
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
  const draw = () => ranged.replaceChildren(...[volumeCard(data, view.weeks), efficiencyCard(data, view.weeks)].filter(Boolean));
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
