// Home: the over-reaching status, this week against the target, streaks, the latest workout,
// and totals by sport.

import {
  api, el, formatDate, formatDay, formatDuration, formatDistance, localToday, plural, activityLink, SignedOut, planRow,
} from '../api.js';
import { statusCard } from './status.js';

const swatch = sport => el('span', { className: `swatch sport-${sport}`, ariaHidden: 'true' });

const STALE_AFTER_MS = 12 * 3_600_000;   // the hourly job should have run many times by then

// One card when something needs doing before the numbers can be trusted, most urgent first.
function upkeepCard(upkeep) {
  if (!upkeep) return null;
  const { coros, sync } = upkeep;
  const last = sync.lastOkAt ? ` The last complete sync was ${formatDate(sync.lastOkAt)}.` : '';
  const settings = el('a', { className: 'button', href: '#/settings' }, 'Open Settings');
  const card = (title, text, action) => el('section', { className: 'card stack attention', role: 'status' },
    el('h2', {}, el('span', { className: 'attention-mark', ariaHidden: 'true' }, '!'), title),
    el('p', {}, text),
    action);

  if (coros.state === 'disconnected' && coros.lapsed) {
    return card('Coros needs reconnecting',
      `The Coros sign-in has lapsed, so new workouts are not arriving. Everything already stored is kept.${last}`,
      el('a', { className: 'button primary', href: '/auth/coros/start' }, 'Reconnect Coros'));
  }
  if (coros.state !== 'connected') {
    return card('Coros is not connected', `New workouts are not arriving.${last}`, settings);
  }
  if (sync.failed) {
    return card('The last sync did not finish', `${sync.message || 'It stopped early.'}${last} It is tried again every hour.`, settings);
  }
  if (sync.lastOkAt && Date.now() - Date.parse(sync.lastOkAt) > STALE_AFTER_MS) {
    return card('No recent sync', `The hourly sync has not run for a while.${last} Sync now from Settings, and check the hourly job on GitHub.`, settings);
  }
  return null;
}

function weekCard(week, target) {
  const letters = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const pips = el('ol', { className: 'week-pips' }, week.days.map((day, index) => {
    const state = day.active ? 'active' : (day.ahead ? 'ahead' : 'rest');
    const label = `${formatDay(day.day, { weekday: 'long' })}: ${day.active ? 'active' : (day.ahead ? 'still to come' : 'no activity')}`;
    return el('li', { className: `pip ${state}${day.isToday ? ' today' : ''}`, title: label, ariaLabel: label },
      el('span', { className: 'pip-mark' }, day.active ? '✓' : ''),
      el('span', { className: 'pip-letter' }, letters[index]));
  }));

  let outlook;
  if (week.met) outlook = el('p', { className: 'good' }, '✓ Target met this week.');
  else if (week.reachable) outlook = el('p', {}, `${week.stillNeeded} more active ${week.stillNeeded === 1 ? 'day' : 'days'} to reach your target.`);
  else outlook = el('p', { className: 'muted' }, `This week's target is out of reach: ${week.stillNeeded} more days needed.`);

  const totals = [
    plural(week.sessions, 'session'), formatDuration(week.durationS), formatDistance(week.distanceM),
  ].filter(Boolean).join(' · ');

  return el('section', { className: 'card stack' },
    el('h2', {}, 'This week'),
    el('p', { className: 'hero' },
      el('strong', {}, String(week.activeDays)),
      el('span', {}, ` of ${target} active days`)),
    pips, outlook,
    week.sessions > 0 && el('p', { className: 'muted small' }, totals));
}

function tile(label, value, unit, detail) {
  return el('section', { className: 'card tile' },
    el('h2', {}, label),
    el('p', { className: 'tile-value' }, el('strong', {}, String(value)), el('span', {}, ` ${unit}`)),
    el('p', { className: 'muted small' }, detail));
}

function streakTiles(home) {
  const { streak, weeksOnTarget } = home;
  let dayDetail;
  if (streak.current > 0 && !streak.activeToday) dayDetail = 'Nothing yet today. An activity today keeps it going.';
  else if (streak.longest > streak.current) dayDetail = `Longest: ${plural(streak.longest, 'day')}, ending ${formatDay(streak.longestEnd, { month: 'short', day: 'numeric' })}.`;
  else if (streak.current > 0) dayDetail = 'Your longest in the stored history.';
  else dayDetail = streak.longest > 0 ? `Longest: ${plural(streak.longest, 'day')}.` : 'No active days yet.';

  const weekDetail = weeksOnTarget.longest > weeksOnTarget.current
    ? `Longest: ${plural(weeksOnTarget.longest, 'week')}.`
    : (weeksOnTarget.current > 0 ? 'Your longest in the stored history.' : `Target: ${home.target} active days a week.`);

  return el('div', { className: 'tiles' },
    tile('Day streak', streak.current, streak.current === 1 ? 'day' : 'days', dayDetail),
    tile('Weeks on target', weeksOnTarget.current, weeksOnTarget.current === 1 ? 'week' : 'weeks', weekDetail));
}

function latestCard(latest, today) {
  const when = latest.day === today ? 'Today' : formatDay(latest.day);
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Latest workout'),
    activityLink(latest, when));
}

// Today's planned workouts and the next one after today. Nothing is shown without a plan.
function plansCard(plans) {
  if (!plans) return null;
  const names = Object.fromEntries(plans.rules.sports.map(sport => [sport.key, sport.name]));
  const today = plans.plans.filter(plan => plan.day === plans.today);
  const next = plans.plans.find(plan => plan.day > plans.today);
  if (today.length === 0 && !next) return null;
  return el('section', { className: 'card stack' },
    el('h2', {}, 'Planned'),
    el('ul', { className: 'activities' },
      today.map(plan => el('li', {}, planRow(plan, names, 'Today'))),
      next && el('li', {}, planRow(next, names, `Next: ${formatDay(next.day)}`))),
    el('a', { className: 'more-link', href: '#/calendar' }, 'Plan on the calendar ›'));
}

function sportCard(recent) {
  const longest = Math.max(...recent.bySport.map(group => group.durationS), 1);
  const rows = recent.bySport.map(group => el('li', {},
    el('div', { className: 'meter-head' },
      el('span', { className: 'meter-name' }, swatch(group.key), group.name),
      el('span', { className: 'meter-figure' },
        [plural(group.sessions, 'session'), formatDuration(group.durationS), formatDistance(group.distanceM)].filter(Boolean).join(' · '))),
    el('div', { className: 'meter-track' },
      el('div', { className: `meter-fill sport-${group.key}`, style: `width: ${Math.max(2, (group.durationS / longest) * 100)}%` }))));

  return el('section', { className: 'card stack' },
    el('h2', {}, `Last ${recent.days / 7} weeks by sport`),
    recent.bySport.length > 0
      ? el('ul', { className: 'meters' }, rows)
      : el('p', { className: 'muted' }, 'No activities in the last 4 weeks.'),
    recent.bySport.length > 0 && el('p', { className: 'muted small' },
      `Bars compare time. In total: ${plural(recent.sessions, 'session')}, ${formatDuration(recent.durationS)}.`));
}

export async function home() {
  // The rest of Home still shows if the status cannot be worked out.
  const optional = path => api(path).catch(err => {
    if (err instanceof SignedOut) throw err;
    return null;
  });
  const [data, status, plans] = await Promise.all([
    api(`/api/home?today=${localToday()}`),
    optional(`/api/status?today=${localToday()}`),
    optional(`/api/plans?today=${localToday()}`),
  ]);

  if (!data.hasData) {
    const urgent = data.upkeep && (data.upkeep.coros.lapsed || data.upkeep.sync.failed);
    return [urgent && upkeepCard(data.upkeep), el('section', { className: 'card stack' },
      el('h2', {}, 'No activities yet'),
      el('p', { className: 'muted' }, data.lastOkAt
        ? 'The sync has run but found no activities in the last 12 months.'
        : 'Connect Coros and run the first sync to fill this screen.'),
      el('a', { className: 'button primary', href: '#/settings' }, 'Open Settings'))].filter(Boolean);
  }

  return [
    upkeepCard(data.upkeep),
    status && status.hasData && statusCard(status),
    plansCard(plans),
    weekCard(data.week, data.target),
    streakTiles(data),
    latestCard(data.latest, data.today),
    sportCard(data.recent),
    el('p', { className: 'muted small footnote' },
      (data.lastOkAt ? `Updated ${formatDate(data.lastOkAt)}.` : 'Not synced yet.')
      + (data.historyLoading ? ' Older history is still loading, so streaks and totals may grow.' : '')),
  ];
}
