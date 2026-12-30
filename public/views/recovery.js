// Recovery: overnight HRV, resting heart rate, sleep and stress day by day, each with a 7-day
// average and its own normal range, under the training load for the same days.

import { api, el, formatDate, formatDay, localToday } from '../api.js';
import { chartGroup, trendChart } from '../charts.js';

// What the viewer was looking at, kept while they move between tabs.
const view = { range: 90 };
const RANGES = [[28, '4 weeks'], [90, '3 months'], [365, '12 months']];

const hours = minutes => `${Math.floor(Math.round(minutes) / 60)}h ${String(Math.round(minutes) % 60).padStart(2, '0')}m`;
const tidy = value => (Number.isInteger(value) ? String(value) : value.toFixed(1));

// How each signal's numbers are written. `range` is a normal range in full; `brief` is the
// same in whole numbers, for the one-line readout above a chart.
const FORMATS = {
  hrv: {
    label: 'overnight HRV', value: v => `${tidy(v)} ms`, tick: v => String(Math.round(v)),
    range: (low, high) => `${tidy(low)} to ${tidy(high)} ms`, brief: (low, high) => `${Math.round(low)}–${Math.round(high)}`,
  },
  rhr: {
    label: 'resting heart rate', value: v => `${tidy(v)} bpm`, tick: v => String(Math.round(v)),
    range: (low, high) => `${tidy(low)} to ${tidy(high)} bpm`, brief: (low, high) => `${Math.round(low)}–${Math.round(high)}`,
  },
  sleep: {
    label: 'sleep', value: hours, tick: v => `${Math.round(v / 60)}h`, stepSize: 60, unit: 'hours',
    range: (low, high) => `${hours(low)} to ${hours(high)}`, brief: (low, high) => `${hours(low)}–${hours(high)}`,
  },
  stress: {
    label: 'stress', value: v => tidy(v), tick: v => String(Math.round(v)),
    range: (low, high) => `${tidy(low)} to ${tidy(high)}`, brief: (low, high) => `${Math.round(low)}–${Math.round(high)}`,
  },
};

const shortDay = day => formatDay(day, { month: 'short', day: 'numeric' });

// Which days get a label under the charts: Mondays for a month, the 1st and 15th for a
// quarter, the 1st of every other month for a year.
function tickLabeller(days) {
  return index => {
    const day = days[index];
    const date = Number(day.slice(8));
    if (days.length <= 31) return new Date(`${day}T00:00:00Z`).getUTCDay() === 1 ? shortDay(day) : null;
    if (days.length <= 100) return date === 1 ? shortDay(day) : (date === 15 ? '15' : null);
    return date === 1 && Number(day.slice(5, 7)) % 2 === 1 ? formatDay(day, { month: 'short' }) : null;
  };
}

const STATE_WORDS = { below: 'Below your normal range', within: 'Within your normal range', above: 'Above your normal range' };

function nowCard(data) {
  const rows = data.signals.map(signal => {
    const format = FORMATS[signal.key];
    const { now } = signal;
    let verdict;
    if (now.average === null) verdict = el('span', { className: 'muted' }, 'Not enough readings this week');
    else if (now.state === null) verdict = el('span', { className: 'muted' }, 'No normal range yet');
    else {
      verdict = el('span', { className: now.watch ? 'watch' : '' },
        now.watch && el('span', { className: 'watch-mark', ariaHidden: 'true' }, now.state === 'below' ? '▼ ' : '▲ '),
        STATE_WORDS[now.state],
        el('span', { className: 'muted' }, ` (${format.range(now.low, now.high)})`));
    }
    return el('li', {},
      el('div', { className: 'now-head' },
        el('span', { className: 'now-name' }, signal.name),
        el('strong', {}, now.average === null ? '–' : format.value(now.average))),
      el('p', { className: 'small' }, verdict));
  });
  const watching = data.signals.filter(signal => signal.now.watch).map(signal => FORMATS[signal.key].label);
  return el('section', { className: 'card stack' },
    el('h2', {}, 'This week against your normal'),
    el('p', { className: 'muted small' }, `Average of the last ${data.averageDays} days, set against your own last ${data.baselineDays} days.`),
    el('ul', { className: 'now-list' }, rows),
    watching.length > 0 && el('p', { className: 'small' },
      `Worth watching: ${watching.join(', ')}. One signal out of range is common after a hard block; several together are a reason to ease off.`));
}

function legend() {
  const item = (className, text) => el('li', {}, el('span', { className: `key ${className}`, ariaHidden: 'true' }), text);
  return el('ul', { className: 'legend' },
    item('key-dot', 'Daily reading'), item('key-line', '7-day average'), item('key-band', 'Your normal range'));
}

function charts(data, range) {
  const count = Math.min(range, data.days.length);
  const cut = list => list.slice(-count);
  const days = cut(data.days);
  const group = chartGroup();
  const tickLabel = tickLabeller(days);
  const dayName = index => formatDay(days[index], { weekday: 'short', month: 'short', day: 'numeric' });
  const figures = [];

  if (data.load) {
    const short = cut(data.load.short);
    const long = cut(data.load.long);
    const describe = index => {
      const at = index ?? short.length - 1 - [...short].reverse().findIndex(value => value !== null);
      if (short[at] === null || short[at] === undefined) return `${dayName(at)} · no reading`;
      const ratio = long[at] ? ` · ratio ${(short[at] / long[at]).toFixed(2)}` : '';
      return `${dayName(at)} · 7-day ${tidy(short[at])} · 6-week ${long[at] === null ? '–' : tidy(long[at])}${ratio}`;
    };
    figures.push(el('div', { className: 'stack tight' },
      trendChart({
        title: 'Training load', unit: 'from Coros', days, group, tickLabel,
        lines: [{ values: long, quiet: true }, { values: short }],
        formatTick: value => String(Math.round(value)),
        readout: describe,
        summary: `Coros's 7-day and 6-week training load for the last ${count} days. ${describe(null)}.`,
      }),
      el('ul', { className: 'legend' },
        el('li', {}, el('span', { className: 'key key-line', ariaHidden: 'true' }), '7-day load'),
        el('li', {}, el('span', { className: 'key key-dash', ariaHidden: 'true' }), '6-week load'))));
  }

  for (const signal of data.signals) {
    const format = FORMATS[signal.key];
    const values = cut(signal.values);
    const average = cut(signal.average);
    const low = cut(signal.low);
    const high = cut(signal.high);
    if (!values.some(value => value !== null)) {
      figures.push(el('div', { className: 'stack tight' },
        el('h3', {}, signal.name),
        el('p', { className: 'muted small' }, `No ${format.label} readings from Coros in this period.`)));
      continue;
    }
    const describe = index => {
      let at = index;
      if (at === null) for (at = values.length - 1; at > 0 && values[at] === null; at -= 1);
      const parts = [dayName(at), values[at] === null ? 'no reading' : format.value(values[at])];
      if (average[at] !== null) parts.push(`7-day ${format.value(average[at]).replace(/ (ms|bpm)$/, '')}`);
      if (low[at] !== null) parts.push(`normal ${format.brief(low[at], high[at])}`);
      return parts.join(' · ');
    };
    figures.push(trendChart({
      title: signal.name, unit: format.unit || signal.unit, days, group, tickLabel,
      values, low, high, lines: [{ values: average }],
      formatTick: format.tick, stepSize: format.stepSize,
      readout: describe,
      summary: `${signal.name} for the last ${count} days, with its 7-day average and normal range. Latest: ${describe(null)}.`,
    }));
  }
  return figures;
}

export async function recovery() {
  const data = await api(`/api/recovery?today=${localToday()}`);

  if (!data.hasData) {
    return [el('section', { className: 'card stack' },
      el('h2', {}, 'No recovery data yet'),
      el('p', { className: 'muted' }, data.lastOkAt
        ? 'The sync has run but Coros sent no HRV, heart rate, sleep or stress readings.'
        : 'Connect Coros and run the first sync to fill this screen.'),
      el('a', { className: 'button primary', href: '#/settings' }, 'Open Settings'))];
  }

  const trends = el('div', { className: 'stack trends' });
  const draw = () => trends.replaceChildren(...charts(data, view.range));

  const rangeButton = ([days, label]) => {
    const button = el('button', { type: 'button', className: 'segment' }, label);
    button.setAttribute('aria-pressed', String(view.range === days));
    button.addEventListener('click', () => {
      view.range = days;
      for (const other of ranges.children) other.setAttribute('aria-pressed', String(other === button));
      draw();
    });
    return button;
  };
  const ranges = el('div', { className: 'segments three', role: 'group', ariaLabel: 'Period shown' }, RANGES.map(rangeButton));
  draw();

  const coverage = data.signals.map(signal => `${FORMATS[signal.key].label} on ${signal.readings}`).join(', ');
  return [
    nowCard(data),
    el('section', { className: 'card stack' },
      el('h2', {}, 'Trends'),
      ranges,
      legend(),
      el('p', { className: 'muted small' }, 'Touch a chart to read the same day on all of them.'),
      trends),
    el('section', { className: 'card stack' },
      el('h2', {}, 'How to read this'),
      el('p', { className: 'small' },
        `Your normal range for a day is the average of your readings from the ${data.baselineDays} days before it, plus and minus one standard deviation. `
        + `It needs at least ${data.baselineMinReadings} readings, so it is missing at the very start of the stored history. Days without a reading are skipped, never counted as zero.`),
      el('p', { className: 'small' },
        'Lower HRV, a higher resting heart rate, shorter sleep and higher stress are the directions to watch, most of all in the days after the 7-day load climbs above the 6-week load.'),
      el('p', { className: 'muted small' },
        `Resting heart rate is Coros's daily resting reading. Sleep is time asleep in the main sleep. Of the ${data.days.length} days stored: ${coverage}.`)),
    el('p', { className: 'muted small footnote' },
      (data.lastOkAt ? `Updated ${formatDate(data.lastOkAt)}.` : 'Not synced yet.')
      + (data.historyLoading ? ' Older history is still loading.' : '')),
  ];
}
