// Calendar: a month view and a twelve-month view, coloured by sport, with streaks and each
// week's result against the target. Tapping a day lists that day's activities.
//
// Everything is drawn from one /api/calendar answer, so moving between months is instant.

import { api, el, formatDate, formatDay, addDays, localToday, plural, activityFacts } from '../api.js';

// What the viewer was looking at, kept while they move between tabs.
const view = { mode: 'month', month: null, selected: null, sport: null };

const monthOf = day => day.slice(0, 7);
const firstOf = month => `${month}-01`;
const shiftMonth = (month, count) => {
  const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + count, 1));
  return date.toISOString().slice(0, 7);
};
const daysIn = month => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const mondayOf = day => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const monthTitle = (month, form = 'long') =>
  formatDay(firstOf(month), form === 'long' ? { month: 'long', year: 'numeric' } : { month: 'short' });
const shortDay = day => formatDay(day, { month: 'short', day: 'numeric' });

const swatch = sport => el('span', { className: `swatch sport-${sport}`, ariaHidden: 'true' });

// The sport a day is coloured by in the small year grid: the one with the most time.
function mainSport(activities) {
  const time = {};
  for (const activity of activities) time[activity.sport] = (time[activity.sport] || 0) + (activity.durationS || 1);
  return Object.entries(time).sort((a, b) => b[1] - a[1])[0][0];
}

const describeDay = (day, activities) => `${formatDay(day, { weekday: 'long', month: 'long', day: 'numeric' })}: `
  + (activities.length ? activities.map(a => a.title).join(', ') : 'no activity');

export async function calendar() {
  const data = await api(`/api/calendar?today=${localToday()}`);
  const thisMonth = monthOf(data.today);
  const firstMonth = monthOf(data.firstDay);
  const weekByStart = new Map(data.weeks.map(week => [week.start, week]));
  const sportName = Object.fromEntries(data.sports.map(sport => [sport.key, sport.name]));

  if (!view.month || view.month > thisMonth || view.month < firstMonth) view.month = thisMonth;
  if (view.selected && !view.selected.startsWith(view.month)) view.selected = null;
  if (!view.selected && view.month === thisMonth) view.selected = data.today;

  const body = el('div', { className: 'stack' });
  const draw = () => body.replaceChildren(...(view.mode === 'month' ? monthView() : yearView()));

  const shown = activities => (view.sport ? activities.filter(a => a.sport === view.sport) : activities);

  // ── Streaks ───────────────────────────────────────────────────────────────

  const { streak, weeksOnTarget } = data;
  const stats = el('section', { className: 'card' },
    el('dl', { className: 'stat-row' },
      el('div', {}, el('dt', {}, 'Day streak'), el('dd', {}, String(streak.current))),
      el('div', {}, el('dt', {}, 'Longest'), el('dd', {}, String(streak.longest))),
      el('div', {}, el('dt', {}, 'Weeks on target'), el('dd', {}, String(weeksOnTarget.current))),
      el('div', {}, el('dt', {}, 'Longest'), el('dd', {}, String(weeksOnTarget.longest)))),
    streak.longest > 0 && el('p', { className: 'muted small' },
      `Longest day streak: ${shortDay(streak.longestStart)} to ${shortDay(streak.longestEnd)}. `
      + `Weekly target: ${data.target} active days.`));

  // ── Month or year, and the sport filter ───────────────────────────────────

  const modeButton = (mode, label) => {
    const button = el('button', { type: 'button', className: 'segment' }, label);
    button.setAttribute('aria-pressed', String(view.mode === mode));
    button.addEventListener('click', () => {
      view.mode = mode;
      for (const other of modes.children) other.setAttribute('aria-pressed', String(other === button));
      draw();
    });
    return button;
  };
  const modes = el('div', { className: 'segments', role: 'group', ariaLabel: 'Calendar view' },
    modeButton('month', 'Month'), modeButton('year', '12 months'));

  const sportChip = (key, label) => {
    const chip = el('button', { type: 'button', className: 'chip' }, key && swatch(key), label);
    chip.setAttribute('aria-pressed', String(view.sport === key));
    chip.addEventListener('click', () => {
      view.sport = key;
      for (const other of chips.children) other.setAttribute('aria-pressed', String(other === chip));
      draw();
    });
    return chip;
  };
  const chips = el('div', { className: 'chips', role: 'group', ariaLabel: 'Show one sport' },
    sportChip(null, 'All sports'), data.sports.map(sport => sportChip(sport.key, sport.name)));

  // ── Month view ────────────────────────────────────────────────────────────

  function nav(title, onStep, canGoBack, canGoForward, stepName) {
    const step = (label, symbol, count, enabled) => {
      const button = el('button', { type: 'button', className: 'button nav', ariaLabel: label, disabled: !enabled }, symbol);
      button.addEventListener('click', () => { onStep(count); draw(); });
      return button;
    };
    return el('div', { className: 'cal-nav' },
      step(`Earlier ${stepName}`, '‹', -1, canGoBack),
      el('h2', {}, title),
      step(`Later ${stepName}`, '›', 1, canGoForward));
  }

  function weekMark(week) {
    if (!week || (!week.known && !week.met)) return el('span', { className: 'week-mark' });
    const label = `Week of ${shortDay(week.start)}: ${week.activeDays} of ${data.target} active days`
      + (week.met ? ', target met' : (week.inProgress ? ', in progress' : ', target missed'));
    return el('span', { className: `week-mark ${week.met ? 'met' : (week.inProgress ? 'open' : 'missed')}`, title: label, ariaLabel: label },
      week.met ? '✓' : `${week.activeDays}/${data.target}`);
  }

  function dayPanel(day) {
    const activities = data.days[day] || [];
    return el('section', { className: 'card stack', ariaLive: 'polite' },
      el('h2', {}, day === data.today ? `Today, ${formatDay(day)}` : formatDay(day, { weekday: 'long', month: 'long', day: 'numeric' })),
      activities.length === 0
        ? el('p', { className: 'muted' }, day > data.today ? 'Still to come.' : (day === data.today ? 'No activity yet today.' : 'Rest day.'))
        : el('ul', { className: 'activities' }, activities.map(activity => el('li', { className: 'activity' },
          swatch(activity.sport),
          el('div', {},
            el('strong', {}, activity.title),
            el('span', { className: 'muted' }, activityFacts(activity)))))));
  }

  function monthView() {
    const month = view.month;
    const grid = el('div', { className: 'month-grid', role: 'grid', ariaLabel: monthTitle(month) });
    for (const letter of ['M', 'T', 'W', 'T', 'F', 'S', 'S']) grid.append(el('span', { className: 'weekday', ariaHidden: 'true' }, letter));
    grid.append(el('span', { className: 'weekday', title: 'Active days that week against the target' }, 'Wk'));

    const lastDay = `${month}-${String(daysIn(month)).padStart(2, '0')}`;
    for (let monday = mondayOf(firstOf(month)); monday <= lastDay; monday = addDays(monday, 7)) {
      for (let offset = 0; offset < 7; offset += 1) {
        const day = addDays(monday, offset);
        if (monthOf(day) !== month) {
          grid.append(el('span', { className: 'day blank' }));
          continue;
        }
        const all = data.days[day] || [];
        const mine = shown(all);
        const dots = mine.slice(0, mine.length > 3 ? 2 : 3).map(activity => swatch(activity.sport));
        const cell = el('button', {
          type: 'button',
          className: `day${day === data.today ? ' today' : ''}${day > data.today ? ' ahead' : ''}${mine.length ? ' active' : ''}`,
          title: describeDay(day, all),
          ariaLabel: describeDay(day, all),
        },
        el('span', { className: 'day-number' }, String(Number(day.slice(8)))),
        el('span', { className: 'dots' }, dots, mine.length > 3 && el('span', { className: 'more' }, `+${mine.length - 2}`)));
        cell.setAttribute('aria-pressed', String(day === view.selected));
        cell.addEventListener('click', () => { view.selected = day; draw(); });
        grid.append(cell);
      }
      grid.append(weekMark(weekByStart.get(monday)));
    }

    const activeDays = Object.keys(data.days).filter(day => monthOf(day) === month && shown(data.days[day]).length > 0).length;
    return [
      el('section', { className: 'card stack' },
        nav(monthTitle(month), count => { view.month = shiftMonth(month, count); view.selected = null; },
          month > firstMonth, month < thisMonth, 'month'),
        grid,
        el('p', { className: 'muted small' },
          `${plural(activeDays, 'active day')}${view.sport ? ` of ${sportName[view.sport].toLowerCase()}` : ''} this month. `
          + 'The last column shows each week against your target.')),
      view.selected && dayPanel(view.selected),
    ].filter(Boolean);
  }

  // ── Twelve-month view ─────────────────────────────────────────────────────

  function miniMonth(month) {
    const cells = el('span', { className: 'mini-grid', ariaHidden: 'true' });
    const lead = (new Date(`${firstOf(month)}T00:00:00Z`).getUTCDay() + 6) % 7;
    for (let blank = 0; blank < lead; blank += 1) cells.append(el('span', { className: 'mini blank' }));
    let active = 0;
    for (let number = 1; number <= daysIn(month); number += 1) {
      const day = `${month}-${String(number).padStart(2, '0')}`;
      const all = data.days[day] || [];
      const mine = shown(all);
      if (mine.length) active += 1;
      const tone = mine.length ? `sport-${mainSport(mine)}` : (all.length ? 'other-sport' : (day > data.today ? 'ahead' : ''));
      cells.append(el('span', { className: `mini ${tone}${day === data.today ? ' today' : ''}` }));
    }
    const label = `${monthTitle(month)}: ${plural(active, 'active day')}. Open this month.`;
    const button = el('button', { type: 'button', className: 'mini-month', title: label, ariaLabel: label },
      el('span', { className: 'mini-head' }, el('strong', {}, monthTitle(month, 'short')), el('span', { className: 'muted' }, String(active))),
      cells);
    button.addEventListener('click', () => {
      view.mode = 'month';
      view.month = month;
      view.selected = month === thisMonth ? data.today : null;
      for (const other of modes.children) other.setAttribute('aria-pressed', String(other === modes.firstChild));
      draw();
      window.scrollTo({ top: 0 });
    });
    return button;
  }

  function yearView() {
    const last = view.month;
    const months = Array.from({ length: 12 }, (_, index) => shiftMonth(last, index - 11));
    const title = `${monthTitle(months[0], 'short')} ${months[0].slice(0, 4)} to ${monthTitle(last, 'short')} ${last.slice(0, 4)}`;
    return [el('section', { className: 'card stack' },
      nav(title, count => { view.month = clampMonth(shiftMonth(last, count * 12)); view.selected = null; },
        months[0] > firstMonth, last < thisMonth, 'year'),
      el('div', { className: 'mini-months' }, months.map(miniMonth)),
      el('p', { className: 'muted small' },
        (view.sport
          ? `Coloured days had ${sportName[view.sport].toLowerCase()}; grey days had another sport. `
          : 'Each day takes the colour of the sport with the most time. ')
        + 'The number beside each month is its active days. Tap a month to open it.'))];
  }

  const clampMonth = month => (month > thisMonth ? thisMonth : (month < firstMonth ? firstMonth : month));

  if (Object.keys(data.days).length === 0) {
    return [el('section', { className: 'card stack' },
      el('h2', {}, 'No activities yet'),
      el('p', { className: 'muted' }, 'Connect Coros and run the first sync to fill the calendar.'),
      el('a', { className: 'button primary', href: '#/settings' }, 'Open Settings'))];
  }

  draw();
  return [
    stats,
    el('div', { className: 'stack tight' }, modes, chips),
    body,
    el('p', { className: 'muted small footnote' },
      (data.lastOkAt ? `Updated ${formatDate(data.lastOkAt)}.` : '')
      + (data.historyLoading ? ' Older history is still loading, so earlier months may be incomplete.' : '')),
  ];
}
