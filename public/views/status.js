// The over-reaching status: the card on Home, and the screen that replays the rules over the
// stored year so the thresholds can be checked against how those weeks felt.

import { api, el, formatDay, formatDuration, localToday, plural } from '../api.js';
import { chartGroup, ratioChart, dayTicks } from '../charts.js';

const LEVELS = {
  green:  { word: 'Green',  glyph: '✓', headline: 'No warning signs.' },
  yellow: { word: 'Yellow', glyph: '!', headline: 'Something to watch.' },
  red:    { word: 'Red',    glyph: '!', headline: 'Time to ease off.' },
};
const TONE = { ok: 'good', yellow: 'warn', red: 'bad', unknown: '' };
const STATE_WORD = { ok: 'fine', yellow: 'yellow', red: 'red', unknown: 'no data' };

// Each level has its own shape as well as its own colour.
export const levelMark = (level, size = '') => el('span', {
  className: `level-mark ${level} ${size}`.trim(), ariaHidden: 'true',
}, LEVELS[level].glyph);

// Some check texts start with their own name, which the list already shows.
const withoutName = check => {
  const text = check.text.startsWith(`${check.name}: `) ? check.text.slice(check.name.length + 2) : check.text;
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const shortDay = day => formatDay(day, { month: 'short', day: 'numeric' });

// ── The load ratio, drawn ───────────────────────────────────────────────────

// Coros's load ratio day by day over the yellow and red zones. `ratio` is what the server
// sends: { days, ratio, short, long, yellow, red }. Nothing is drawn without two readings.
function ratioFigure(ratio, { title, unit, size }) {
  if (!ratio || ratio.ratio.filter(value => value !== null).length < 2) return null;
  const { days } = ratio;
  let latest = days.length - 1;
  while (ratio.ratio[latest] === null) latest -= 1;
  const zone = value => (value > ratio.red ? 'red zone' : (value > ratio.yellow ? 'yellow zone' : 'below the yellow line'));
  const readout = index => {
    const at = index ?? latest;
    const value = ratio.ratio[at];
    if (value === null) return `${formatDay(days[at])}: no reading`;
    const loads = ratio.short[at] !== null && ratio.long[at] !== null
      ? ` · 7-day load ${Math.round(ratio.short[at])}, 6-week ${Math.round(ratio.long[at])}` : '';
    return [el('strong', {}, `${formatDay(days[at])}: ${value.toFixed(2)}`), `, ${zone(value)}${loads}`];
  };
  return ratioChart({
    title, unit, size, days, values: ratio.ratio, yellow: ratio.yellow, red: ratio.red,
    group: chartGroup(), tickLabel: dayTicks(days), readout,
    summary: `Load ratio for each of the last ${days.length} days against the yellow line at ${ratio.yellow} and the red line at ${ratio.red}. `
      + `Latest: ${ratio.ratio[latest].toFixed(2)}, ${zone(ratio.ratio[latest])}.`,
  });
}

// ── Home card ───────────────────────────────────────────────────────────────

export function statusCard(status) {
  const level = LEVELS[status.level];
  const counted = status.checks.filter(check => check.state !== 'unknown').length;

  const checks = el('details', { className: 'checks' },
    el('summary', {}, `All ${status.checks.length} checks`),
    el('ul', { className: 'checklist compact' }, status.checks.map(check => el('li', {},
      el('span', { className: `dot ${TONE[check.state]}` }),
      el('div', {},
        el('strong', {}, `${check.name}: ${STATE_WORD[check.state]}`),
        el('span', { className: 'muted' }, withoutName(check)))))),
    counted < status.checks.length && el('p', { className: 'muted small' },
      'A check has no data when the watch was not worn overnight, or in the first weeks of history. It never raises the status.'));

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Training status'),
    el('p', { className: 'status-line' },
      levelMark(status.level, 'large'),
      el('span', {}, el('strong', {}, level.word), el('span', { className: 'muted' }, ` ${level.headline}`))),
    status.reasons.length > 0 && el('ul', { className: 'reasons' },
      status.reasons.map(reason => el('li', {}, levelMark(reason.state, 'small'), el('span', {}, reason.text)))),
    status.because && el('p', {}, status.because),
    ratioFigure(status.ratio, { title: 'Load ratio', unit: 'last 8 weeks', size: 'compact' }),
    counted < status.checks.length && el('p', { className: 'muted small' },
      `${status.checks.length - counted} of ${status.checks.length} checks have no data today, so they are not part of this.`),
    checks,
    el('a', { className: 'more-link', href: '#/status' }, 'How the last 12 months look ›'));
}

// ── The year, week by week ──────────────────────────────────────────────────

const weekSummary = week => {
  const parts = [];
  if (week.days.red > 0) parts.push(`red on ${plural(week.days.red, 'day')}`);
  if (week.days.yellow > 0) parts.push(`yellow on ${plural(week.days.yellow, 'day')}`);
  return parts.length > 0 ? parts.join(', ') : 'green all week';
};
const weekReasons = week => week.reasons.map(reason => `${reason.name} (${plural(reason.days, 'day')})`).join(' · ');
// A week's time in the hard zones, where the sync has worked it out: "Zone 3 and above: 62% of 4h 40m".
const weekZones = (history, week) => {
  const zones = history.zoneWeeks && history.zoneWeeks[week.start];
  if (!zones) return null;
  return zones.pct === null
    ? `Zone 3 and above: too little workout time to judge (${formatDuration(zones.totalS)})`
    : `Zone 3 and above: ${zones.pct}% of ${formatDuration(zones.totalS)}`;
};

function yearCard(history) {
  const weeks = [...history.weeks].reverse();   // oldest on the left
  const readout = el('p', { className: 'strip-readout', ariaLive: 'polite' });
  const bars = weeks.map(week => el('div', { className: `week-bar ${week.level}` }));
  const strip = el('div', {
    className: 'week-strip', role: 'img',
    ariaLabel: `Status of each of the last ${weeks.length} weeks: ${history.totals.green} green, `
      + `${history.totals.yellow} yellow, ${history.totals.red} red. The list below names the yellow and red weeks.`,
  }, bars);

  let selected = -1;
  const select = index => {
    if (index === selected || index < 0 || index >= weeks.length) return;
    if (selected >= 0) bars[selected].classList.remove('selected');
    selected = index;
    bars[index].classList.add('selected');
    const week = weeks[index];
    const reasons = weekReasons(week);
    const zones = weekZones(history, week);
    readout.replaceChildren(
      levelMark(week.level, 'small'),
      el('span', {},
        el('strong', {}, `Week of ${shortDay(week.start)}: `),
        `${weekSummary(week)}.${reasons ? ` ${reasons}` : ''}`,
        zones && el('span', { className: 'muted' }, ` ${zones}.`)));
  };
  const point = event => {
    const box = strip.getBoundingClientRect();
    select(Math.min(weeks.length - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * weeks.length))));
  };
  strip.addEventListener('pointerdown', point);
  strip.addEventListener('pointermove', point);
  select(weeks.length - 1);

  // A label under the first week of each month, where there is room for it.
  let lastMonth = null;
  const months = el('div', { className: 'strip-months', ariaHidden: 'true' }, weeks.map((week, index) => {
    const month = week.start.slice(0, 7);
    const show = month !== lastMonth && index > 0 && index < weeks.length - 3;
    lastMonth = month;
    return el('span', {}, show ? formatDay(week.start, { month: 'short' }) : '');
  }));

  const key = el('ul', { className: 'legend' }, ['green', 'yellow', 'red'].map(level => el('li', {},
    levelMark(level, 'small'), `${LEVELS[level].word}: ${plural(history.totals[level], 'week')}`)));

  return el('section', { className: 'card stack' },
    el('h2', {}, `The last ${plural(weeks.length, 'week')}`),
    key,
    el('div', { className: 'strip-wrap' }, strip, months),
    readout,
    el('p', { className: 'muted small' },
      'One bar per week, Monday to Sunday, taking the worst day of the week. Taller means worse. '
      + 'Touch a bar to see that week, with its share of workout time in zone 3 and above.'
      + (history.historyLoading ? ' Older history is still loading.' : '')));
}

function ratioCard(history) {
  const figure = ratioFigure(history.ratio, { size: 'tall' });
  if (!figure) return null;
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Load ratio, day by day'),
    el('p', { className: 'muted small' },
      'Coros\'s 7-day training load divided by its 6-week load: how the last week compares with what you are used to. '
      + 'It decides most red days. Touch the chart to read a day.'),
    figure);
}

const changedByZones = week => week.levelWithoutIntensity && week.levelWithoutIntensity !== week.level;

// Today's hard-zone check: the 7-day figure the rule is judged on.
function hardZonesCard(history) {
  const check = history.hardZones;
  if (!check) return null;
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Hard zones, last 7 days'),
    el('ul', { className: 'checklist compact' }, el('li', {},
      el('span', { className: `dot ${TONE[check.state]}` }),
      el('div', {},
        el('strong', {}, `${check.name}: ${STATE_WORD[check.state]}`),
        el('span', { className: 'muted' }, check.text)))),
    el('a', { className: 'more-link', href: '#/insights' }, 'Week by week on Insights ›'));
}

function flaggedCard(history) {
  const flagged = history.weeks.filter(week => week.level !== 'green');
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Yellow and red weeks'),
    flagged.length === 0
      ? el('p', { className: 'muted' }, 'No yellow or red weeks in the stored history.')
      : el('ul', { className: 'flagged' }, flagged.map(week => el('li', {},
        levelMark(week.level),
        el('div', {},
          el('strong', {}, `Week of ${shortDay(week.start)}`),
          el('span', {}, weekSummary(week).replace(/^./, letter => letter.toUpperCase())),
          el('span', { className: 'muted' }, weekReasons(week)),
          weekZones(history, week) && el('span', { className: 'muted' }, weekZones(history, week)),
          changedByZones(week) && el('span', { className: 'muted' },
            `${LEVELS[week.levelWithoutIntensity].word} without the hard-zone rule.`))))),
    history.intensityChanged > 0 && el('p', { className: 'muted small' },
      `The hard-zone rule changed ${history.intensityChanged} of these weeks, each marked above. `
      + 'It can only count workouts whose time in zone has been worked out, so older weeks fill in as the sync works back.'),
    flagged.length > 0 && el('p', { className: 'muted small' },
      'Compare these with how those weeks felt. If weeks that felt fine are flagged, or hard weeks '
      + 'are missing, the numbers below are the ones to change.'));
}

function rulesCard(rules) {
  const hours = rules.sleep.shortNightMin / 60;
  const rows = [
    ['Load ratio', `Coros's 7-day load divided by its 6-week load. Yellow above ${rules.loadRatio.yellow}, red above ${rules.loadRatio.red}.`],
    ['HRV', 'Yellow when the 7-day average is below your normal range.'],
    ['Resting heart rate', 'Yellow when the 7-day average is above your normal range.'],
    ['Sleep', `Yellow when ${rules.sleep.shortNights} of the last ${rules.sleep.nights} nights were under ${hours} hours.`],
    ['Training time', `Yellow when the last 7 days hold ${rules.trainingTime.yellowPct === 100 ? 'at least twice' : `${rules.trainingTime.yellowPct}% more than`} `
      + `the average of the four weeks before, and at least ${rules.trainingTime.minCurrentMin / 60} hours.`],
    ['Rest days', `Yellow after ${rules.noRestDays.yellow} training days in a row.`],
    ['Climbing', `Yellow after climbing ${rules.climbingDays.yellow} days in a row.`],
    rules.intensity && ['Hard zones', `Yellow when more than ${rules.intensity.hardSharePct}% of the last ${rules.intensity.days} days' workout time `
      + `was in heart-rate zone 3 and above, with at least ${rules.intensity.minMinutes} minutes counted.`],
  ].filter(Boolean);
  return el('section', { className: 'card stack' },
    el('h2', {}, 'The rules'),
    el('dl', { className: 'rules' }, rows.flatMap(([name, text]) => [el('dt', {}, name), el('dd', { className: 'muted' }, text)])),
    el('p', {}, 'The day is ', el('strong', {}, 'red'),
      ' when the load ratio is red, when it is yellow while HRV, resting heart rate, sleep or the hard zones are flagged too, '
      + 'or when HRV, resting heart rate and sleep are all flagged at once. It is ', el('strong', {}, 'yellow'),
      ' when anything else is flagged.'),
    el('p', {}, el('strong', {}, 'Recovery sessions'),
      ` are not training. A session Coros scores at ${rules.recovery.maxLoadPerHour} training load an hour or less, and `
      + `${rules.recovery.maxLoad} or less in all, such as an easy hike or walk, is left out of training time and counts as a `
      + 'rest day. The load ratio already weighs how hard each session was.'),
    el('p', { className: 'muted small' },
      'Every number is in config/thresholds.js. This is a guide worked out from your own numbers, not medical advice.'));
}

function tuneCard() {
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Do these weeks look wrong?'),
    el('p', { className: 'muted small' },
      'This file holds the numbers the status is worked out from: each workout\'s day, sport, length and '
      + 'training load, and each day\'s HRV, resting heart rate, sleep and load. No names, places or routes. '
      + 'It is your own data, so share it only by hand.'),
    el('a', { className: 'button', href: `/api/status/export?today=${localToday()}`, download: '' }, 'Download status data'));
}

export async function status({ back }) {
  const backButton = el('button', { type: 'button', className: 'button quiet back' }, '‹ Back');
  backButton.addEventListener('click', back);
  const history = await api(`/api/status/history?today=${localToday()}`);

  if (history.weeks.length === 0) {
    return [backButton, el('section', { className: 'card stack' },
      el('h2', {}, 'Nothing to replay yet'),
      el('p', { className: 'muted' }, 'The status is worked out from synced data. Run the first sync from Settings.'))];
  }
  return [backButton, yearCard(history), ratioCard(history), hardZonesCard(history), flaggedCard(history), rulesCard(history.rules), tuneCard()].filter(Boolean);
}
