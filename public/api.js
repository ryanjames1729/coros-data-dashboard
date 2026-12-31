// Shared helpers for every screen: calling the server and building page elements.

export class SignedOut extends Error {}

// Calls the server. A 401 means the session ended: the app shell shows the sign-in screen.
export async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await response.json(); } catch { /* an empty or non-JSON reply */ }
  if (response.status === 401 && path !== '/api/login') {
    window.dispatchEvent(new Event('signed-out'));
    throw new SignedOut();
  }
  if (!response.ok) throw new Error((data && data.error) || `The server answered with an error (${response.status}).`);
  return data;
}

// el('p', { className: 'muted' }, 'text', childNode, …). Empty children are skipped.
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

// A row of buttons where one is chosen. options: [[value, text], …]
export function segments(options, current, onPick, label) {
  const buttons = options.map(([value, text]) => {
    const button = el('button', { type: 'button', className: 'segment' }, text);
    button.setAttribute('aria-pressed', String(value === current));
    button.addEventListener('click', () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      onPick(value);
    });
    return button;
  });
  const size = { 3: 'three', 4: 'four' }[options.length] || '';
  return el('div', { className: `segments ${size}`.trim(), role: 'group', ariaLabel: label }, buttons);
}

// One entry of a chart's key: a mark and its name.
export const keyItem = (className, text, sport = '') => el('li', {},
  el('span', { className: `key ${className} ${sport}`.trim(), ariaHidden: 'true' }), text);

export const formatDate = iso => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// ── Dates, durations and distances ──────────────────────────────────────────

const two = number => String(number).padStart(2, '0');

// The date on this device, as YYYY-MM-DD. Sent to the server so "today" matches the viewer.
export function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

// Day arithmetic on YYYY-MM-DD text, free of time zones.
const utc = day => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
export const addDays = (day, count) => new Date(utc(day) + count * 86_400_000).toISOString().slice(0, 10);

// formatDay('2026-12-29') → "Tue, Dec 29". Pass other Intl options to change the form.
export const formatDay = (day, options = { weekday: 'short', month: 'short', day: 'numeric' }) =>
  new Date(utc(day)).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });

export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined) return null;
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${two(minutes % 60)}m` : `${minutes}m`;
}

// Miles where the device's region uses them (US, UK, Liberia, Myanmar), kilometres elsewhere.
const useMiles = /-(US|GB|LR|MM)\b/i.test(navigator.language || '');

export function formatDistance(metres) {
  if (metres === null || metres === undefined || metres <= 0) return null;
  const value = useMiles ? metres / 1609.344 : metres / 1000;
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${useMiles ? 'mi' : 'km'}`;
}

export const distanceUnit = useMiles ? 'mi' : 'km';
const unitMetres = useMiles ? 1609.344 : 1000;

// Metres as a number of miles or kilometres, for a chart axis; and the other way round.
export const distanceValue = metres => metres / unitMetres;
export const distanceMetres = value => value * unitMetres;

// Distance to two places, for laps: "0.62 mi".
export const formatLapDistance = metres =>
  (metres === null || metres === undefined ? null : `${(metres / unitMetres).toFixed(2)} ${distanceUnit}`);

// 3725 → "1:02:05", 307.4 → "5:07". For times where seconds matter.
export function formatClock(seconds) {
  if (seconds === null || seconds === undefined) return null;
  const whole = Math.round(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  return hours > 0 ? `${hours}:${two(minutes)}:${two(whole % 60)}` : `${minutes}:${two(whole % 60)}`;
}

// Speed in metres a second → seconds for one mile or kilometre; and the other way round.
export const paceSeconds = speedMps => (speedMps > 0 ? unitMetres / speedMps : null);
export const formatPace = speedMps => (speedMps > 0 ? `${formatClock(paceSeconds(speedMps))} /${distanceUnit}` : null);
export const speedUnit = useMiles ? 'mph' : 'km/h';
export const speedValue = speedMps => (speedMps > 0 ? (speedMps * 3600) / unitMetres : null);
export const formatSpeed = speedMps => (speedMps > 0 ? `${speedValue(speedMps).toFixed(1)} ${speedUnit}` : null);

// Climb and descent: feet alongside miles, metres alongside kilometres.
export const formatElevation = metres => (metres === null || metres === undefined
  ? null
  : `${Math.round(useMiles ? metres * 3.28084 : metres).toLocaleString()} ${useMiles ? 'ft' : 'm'}`);

// Stride length: feet alongside miles, metres alongside kilometres.
export const strideUnit = useMiles ? 'ft' : 'm';
export const strideValue = metres => (metres > 0 ? (useMiles ? metres * 3.28084 : metres) : null);
export const formatStride = metres => (metres > 0 ? `${strideValue(metres).toFixed(2)} ${strideUnit}` : null);

export const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

// One line of facts about an activity: "Cycling · 1h 34m · 21.0 mi · 138 bpm · load 169".
export const activityFacts = activity => [
  activity.sportName,
  formatDuration(activity.durationS),
  formatDistance(activity.distanceM),
  activity.avgHr && `${activity.avgHr} bpm`,
  activity.load && `load ${activity.load}`,
].filter(Boolean).join(' · ');

// An activity as a row that opens its page: coloured dot, title, a line of facts.
export const activityLink = (activity, lead = null) => el('a', { className: 'activity', href: `#/activity/${activity.id}` },
  el('span', { className: `swatch sport-${activity.sport}`, ariaHidden: 'true' }),
  el('div', {},
    el('strong', {}, activity.title),
    el('span', { className: 'muted' }, [lead, activityFacts(activity)].filter(Boolean).join(' · '))),
  el('span', { className: 'chevron', ariaHidden: 'true' }, '›'));

// ── Planned workouts ────────────────────────────────────────────────────────

// "Running · 5.0 mi · Z2": what was planned, in one line.
export const planFacts = plan => [
  plan.sportName,
  plan.distanceM ? formatDistance(plan.distanceM) : formatDuration(plan.durationS),
  plan.zone && `Z${plan.zone}`,
].filter(Boolean).join(' · ');

// How a plan stands against what was recorded: a mark, a word, and what differed.
// `sportNames` maps a sport key to its name.
export function planOutcome(plan, sportNames = {}) {
  const differed = difference => {
    if (difference.field === 'sport') return `planned ${sportNames[difference.planned] || difference.planned}, did ${sportNames[difference.actual] || difference.actual}`;
    if (difference.field === 'zone') return `planned Z${difference.planned}, mostly Z${difference.actual}`;
    if (difference.field === 'distance') return `planned ${formatDistance(difference.planned)}, did ${formatDistance(difference.actual) || 'no distance'}`;
    return `planned ${formatDuration(difference.planned)}, did ${formatDuration(difference.actual) || 'no time'}`;
  };
  switch (plan.state) {
    case 'done': return { mark: '✓', tone: 'good', text: 'Done as planned' };
    case 'changed': return { mark: '≠', tone: 'warn', text: `Changed: ${plan.differences.map(differed).join('; ')}` };
    case 'missed': return { mark: '–', tone: 'muted', text: 'Missed' };
    case 'waiting': return { mark: '○', tone: 'muted', text: 'Planned for today' };
    default: return { mark: '○', tone: 'muted', text: 'Planned' };
  }
}

// A plan as a row: an outlined dot in the sport's colour (a recorded workout's is filled),
// what was planned, and how it turned out.
export function planRow(plan, sportNames, lead = null) {
  const outcome = planOutcome(plan, sportNames);
  return el('div', { className: 'activity plan' },
    el('span', { className: `swatch planned sport-${plan.sport}`, ariaHidden: 'true' }),
    el('div', {},
      el('strong', {}, [lead, planFacts(plan)].filter(Boolean).join(' · ')),
      el('span', { className: `plan-outcome ${outcome.tone}` },
        el('span', { className: 'plan-mark', ariaHidden: 'true' }, outcome.mark), ` ${outcome.text}`)));
}
