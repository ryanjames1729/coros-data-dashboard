// Calendar: a month view and a twelve-month view, coloured by sport, with streaks and each
// week's result against the target. Tapping a day lists that day's activities and its planned
// workouts; a day today or ahead can have workouts planned on it.
//
// Everything is drawn from one /api/calendar answer and one /api/plans answer, so moving
// between months is instant. Plans are the dashboard's own: they are never sent to Coros.

import {
  api, el, formatDate, formatDay, addDays, localToday, plural, activityLink, segments, SignedOut,
  distanceUnit, distanceValue, distanceMetres, planFacts, planOutcome, planRow,
} from '../api.js';

// What the viewer was looking at, kept while they move between tabs. `form` is the plan being
// written, if any: { id, day, sport, by: 'distance' | 'time', amount, zone }.
const view = { mode: 'month', month: null, selected: null, sport: null, form: null };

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
const plannedSwatch = sport => el('span', { className: `swatch planned sport-${sport}`, ariaHidden: 'true' });

// Plans that have no recorded workout standing for them: these get their own outlined mark.
const OPEN_STATES = ['planned', 'waiting', 'missed'];
// A typed number: a comma works as a decimal point. Null when it is not a number above zero.
const typedNumber = text => {
  const value = Number(String(text).trim().replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : null;
};
// 8047 m → "5", 4023 m → "2.5": a stored distance as the viewer would have typed it.
const typedDistance = metres => String(Number(distanceValue(metres).toFixed(2)));

// The sport a day is coloured by in the small year grid: the one with the most time.
function mainSport(activities) {
  const time = {};
  for (const activity of activities) time[activity.sport] = (time[activity.sport] || 0) + (activity.durationS || 1);
  return Object.entries(time).sort((a, b) => b[1] - a[1])[0][0];
}

const describeDay = (day, activities, plans, sportName) => `${formatDay(day, { weekday: 'long', month: 'long', day: 'numeric' })}: `
  + (activities.length ? activities.map(a => a.title).join(', ') : (plans.length ? 'no activity' : (day > localToday() ? 'nothing planned' : 'no activity')))
  + (plans.length ? `. Planned: ${plans.map(plan => `${planFacts(plan)} (${planOutcome(plan, sportName).text})`).join(', ')}` : '');

export async function calendar() {
  // The calendar still shows if the plans cannot be read; planning is then left off.
  const [data, loadedPlans] = await Promise.all([
    api(`/api/calendar?today=${localToday()}`),
    api(`/api/plans?today=${localToday()}`).catch(err => {
      if (err instanceof SignedOut) throw err;
      return null;
    }),
  ]);
  let plans = loadedPlans;
  const plansOn = day => (plans ? plans.plans.filter(plan => plan.day === day) : []);
  const thisMonth = monthOf(data.today);
  const firstMonth = monthOf(data.firstDay);
  const lastPlanDay = plans ? addDays(data.today, plans.rules.aheadDays) : data.today;
  const lastMonth = monthOf(lastPlanDay);
  const weekByStart = new Map(data.weeks.map(week => [week.start, week]));
  const sportName = Object.fromEntries(data.sports.map(sport => [sport.key, sport.name]));

  if (!view.month || view.month > lastMonth || view.month < firstMonth) view.month = thisMonth;
  if (view.form && (!plans || view.form.day !== view.selected)) view.form = null;
  if (view.selected && !view.selected.startsWith(view.month)) view.selected = null;
  if (!view.selected && view.month === thisMonth) view.selected = data.today;

  const body = el('div', { className: 'stack' });
  const draw = () => body.replaceChildren(...(view.mode === 'month' ? monthView() : yearView()));

  const shown = activities => (view.sport ? activities.filter(a => a.sport === view.sport) : activities);
  // After a redraw the thing just touched is gone; this puts the keyboard and screen reader back in the day's card.
  const focusOn = selector => body.querySelector(selector)?.focus();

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

  // ── Planned workouts ──────────────────────────────────────────────────────

  const plansUrl = (id = null) => `/api/plans${id === null ? '' : `/${id}`}?today=${localToday()}`;
  // Every change answers with the whole list again, so the calendar redraws from it.
  const afterChange = answer => {
    plans = answer;
    view.form = null;
    draw();
    focusOn('.day-panel h2');
  };

  // The form for a new plan or a change to one. It redraws itself as choices are made, so
  // what has been typed is kept.
  function planForm(form) {
    const { rules } = plans;
    const node = el('form', { className: 'plan-form stack', noValidate: true, ariaLabel: form.id ? 'Change this plan' : 'Plan a workout' });
    const error = el('p', { className: 'error', role: 'alert', hidden: true });
    const fail = text => { error.textContent = text; error.hidden = false; };
    let busy = false;

    // One choice in a group of chips. Choosing redraws the form, so focus is put back on the
    // chosen chip of the same group.
    const pick = (group, pressed, label, onPick) => {
      const chip = el('button', { type: 'button', className: 'chip' }, label);
      chip.setAttribute('aria-pressed', String(pressed));
      chip.addEventListener('click', () => { onPick(); error.hidden = true; render(); node.querySelector(`[aria-label="${group}"] [aria-pressed="true"]`)?.focus(); });
      return chip;
    };

    const send = async (method, bodyOf) => {
      if (busy) return;
      busy = true;
      error.hidden = true;
      for (const button of node.querySelectorAll('button')) button.disabled = true;
      try {
        afterChange(await api(plansUrl(form.id), { method, body: bodyOf && bodyOf() }));
      } catch (err) {
        if (err instanceof SignedOut) return;
        busy = false;
        for (const button of node.querySelectorAll('button')) button.disabled = false;
        fail(err.message);
      }
    };

    function render() {
      const sport = rules.sports.find(entry => entry.key === form.sport);
      if (!sport.byDistance) Object.assign(form, { by: 'time', zone: null });
      const input = el('input', {
        id: 'plan-amount', className: 'field', type: 'text', inputMode: form.by === 'distance' ? 'decimal' : 'numeric',
        autocomplete: 'off', value: form.amount, enterKeyHint: 'done',
      });
      input.addEventListener('input', () => { form.amount = input.value; error.hidden = true; });
      const zone = form.zone && rules.zones.find(entry => entry.zone === form.zone);

      const remove = form.id && el('button', { type: 'button', className: 'button quiet danger' }, 'Delete');
      if (remove) {
        remove.addEventListener('click', () => {
          if (remove.dataset.armed) return send('DELETE');
          remove.dataset.armed = 'yes';
          remove.textContent = 'Tap again to delete';
          return null;
        });
      }
      const cancel = el('button', { type: 'button', className: 'button' }, 'Cancel');
      cancel.addEventListener('click', () => { view.form = null; draw(); focusOn('.day-panel h2'); });

      node.replaceChildren(
        el('h3', {}, form.id ? 'Change this plan' : 'Plan a workout'),
        el('div', { className: 'chips', role: 'group', ariaLabel: 'Sport' },
          rules.sports.map(entry => pick('Sport', entry.key === form.sport, [swatch(entry.key), entry.name], () => {
            if (entry.byDistance !== sport.byDistance) Object.assign(form, { by: entry.byDistance ? 'distance' : 'time', amount: '' });
            form.sport = entry.key;
          }))),
        sport.byDistance && segments([['distance', 'Distance'], ['time', 'Time']], form.by,
          by => { Object.assign(form, { by, amount: '' }); render(); }, 'Plan by distance or by time'),
        el('div', { className: 'field-row' },
          el('label', { htmlFor: 'plan-amount' }, form.by === 'distance' ? 'Distance' : 'Time'),
          input,
          el('span', { className: 'muted' }, form.by === 'distance' ? distanceUnit : 'minutes')),
        sport.byDistance && el('div', { className: 'stack tight' },
          el('div', { className: 'chips zone-chips', role: 'group', ariaLabel: 'Heart-rate zone' },
            pick('Heart-rate zone', form.zone === null, 'None', () => { form.zone = null; }),
            rules.zones.map(entry => pick('Heart-rate zone', entry.zone === form.zone, `Z${entry.zone}`, () => { form.zone = entry.zone; }))),
          el('p', { className: 'muted small' }, zone
            ? `Z${zone.zone}: ${zone.name}. Done when most of the workout's heart-rate time is in this zone.`
            : 'No zone: the plan is judged on sport and size only.')),
        error,
        el('div', { className: 'form-actions' },
          el('button', { type: 'submit', className: 'button primary' }, form.id ? 'Save' : 'Add to this day'), cancel, remove));
    }

    node.addEventListener('submit', event => {
      event.preventDefault();
      const amount = typedNumber(form.amount);
      if (amount === null) return fail(form.by === 'distance' ? `Type a distance in ${distanceUnit === 'mi' ? 'miles' : 'kilometres'}.` : 'Type the time in minutes.');
      return send(form.id ? 'PUT' : 'POST', () => ({
        day: form.day, sport: form.sport, zone: form.zone,
        ...(form.by === 'distance' ? { distanceM: Math.round(distanceMetres(amount)) } : { durationS: Math.round(amount) * 60 }),
      }));
    });
    render();
    return node;
  }

  // One planned workout in the day's list. Today or ahead it can be changed; once the day has
  // passed it can only be removed.
  function planItem(plan, canChange) {
    const action = el('button', { type: 'button', className: 'button small' }, canChange ? 'Change' : 'Remove');
    action.setAttribute('aria-label', `${canChange ? 'Change' : 'Remove'} the plan: ${planFacts(plan)}`);
    action.addEventListener('click', async () => {
      if (canChange) {
        view.form = {
          id: plan.id, day: plan.day, sport: plan.sport, zone: plan.zone,
          by: plan.distanceM ? 'distance' : 'time',
          amount: plan.distanceM ? typedDistance(plan.distanceM) : String(Math.round(plan.durationS / 60)),
        };
        draw();
        focusOn('.plan-form [aria-pressed="true"]');
        return;
      }
      if (!action.dataset.armed) {
        action.dataset.armed = 'yes';
        action.textContent = 'Tap again';
        return;
      }
      action.disabled = true;
      try {
        afterChange(await api(plansUrl(plan.id), { method: 'DELETE' }));
      } catch (err) {
        if (err instanceof SignedOut) return;
        action.disabled = false;
        action.textContent = 'Could not remove';
      }
    });
    return el('li', { className: 'plan-item' }, planRow(plan, sportName), action);
  }

  function dayPanel(day) {
    const activities = data.days[day] || [];
    const dayPlans = plansOn(day);
    const canPlan = Boolean(plans) && day >= data.today && day <= lastPlanDay;
    const form = view.form && view.form.day === day ? view.form : null;
    const full = dayPlans.length >= (plans ? plans.rules.maxPerDay : 0);

    const start = canPlan && !form && !full && el('button', { type: 'button', className: 'button' }, 'Plan a workout');
    if (start) {
      start.addEventListener('click', () => {
        view.form = { id: null, day, sport: view.sport || 'run', by: 'distance', amount: '', zone: null };
        draw();
        focusOn('.plan-form [aria-pressed="true"]');
      });
    }

    return el('section', { className: 'card stack day-panel' },
      el('h2', { tabIndex: -1 }, day === data.today ? `Today, ${formatDay(day)}` : formatDay(day, { weekday: 'long', month: 'long', day: 'numeric' })),
      activities.length > 0
        ? el('ul', { className: 'activities' }, activities.map(activity => el('li', {}, activityLink(activity))))
        : (dayPlans.length === 0 || day <= data.today) && el('p', { className: 'muted' },
          day > data.today ? 'Nothing planned.' : (day === data.today ? 'No activity yet today.' : (dayPlans.length ? 'No activity recorded.' : 'Rest day.'))),
      dayPlans.length > 0 && el('h3', {}, 'Planned'),
      dayPlans.length > 0 && el('ul', { className: 'activities' }, dayPlans.map(plan => planItem(plan, canPlan))),
      form && planForm(form),
      start,
      canPlan && !form && full && el('p', { className: 'muted small' }, `A day holds up to ${plans.rules.maxPerDay} plans.`),
      !plans && day >= data.today && el('p', { className: 'muted small' }, 'Plans could not be loaded, so planning is off for now.'));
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
        const dayPlans = plansOn(day);
        // A filled dot for each recorded workout, then an outlined one for each plan that no
        // recorded workout stands for.
        const marks = [
          ...mine.map(activity => swatch(activity.sport)),
          ...shown(dayPlans).filter(plan => OPEN_STATES.includes(plan.state)).map(plan => plannedSwatch(plan.sport)),
        ];
        const dots = marks.slice(0, marks.length > 3 ? 2 : 3);
        const cell = el('button', {
          type: 'button',
          className: `day${day === data.today ? ' today' : ''}${day > data.today ? ' ahead' : ''}${mine.length ? ' active' : ''}`,
          title: describeDay(day, all, dayPlans, sportName),
          ariaLabel: describeDay(day, all, dayPlans, sportName),
        },
        el('span', { className: 'day-number' }, String(Number(day.slice(8)))),
        el('span', { className: 'dots' }, dots, marks.length > 3 && el('span', { className: 'more' }, `+${marks.length - 2}`)));
        cell.setAttribute('aria-pressed', String(day === view.selected));
        cell.addEventListener('click', () => { view.selected = day; view.form = null; draw(); });
        grid.append(cell);
      }
      grid.append(weekMark(weekByStart.get(monday)));
    }

    const activeDays = Object.keys(data.days).filter(day => monthOf(day) === month && shown(data.days[day]).length > 0).length;
    const ahead = plans ? shown(plans.plans).filter(plan => monthOf(plan.day) === month && plan.day >= data.today && plan.state !== 'done').length : 0;
    return [
      el('section', { className: 'card stack' },
        nav(monthTitle(month), count => { view.month = shiftMonth(month, count); view.selected = null; view.form = null; },
          month > firstMonth, month < lastMonth, 'month'),
        grid,
        el('p', { className: 'muted small' },
          (month > thisMonth ? '' : `${plural(activeDays, 'active day')}${view.sport ? ` of ${sportName[view.sport].toLowerCase()}` : ''} this month. `)
          + (ahead > 0 ? `${plural(ahead, 'workout')} planned ahead. ` : '')
          + (month > thisMonth ? 'Tap a day to plan a workout on it.' : 'The last column shows each week against your target.')
          + (plans ? ' A filled dot is a recorded workout; an outlined dot is a plan.' : ''))),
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
    const last = view.month > thisMonth ? thisMonth : view.month;   // the year view looks back, not ahead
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
