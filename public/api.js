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

export const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

// One line of facts about an activity: "Cycling · 1h 34m · 21.0 mi · 138 bpm · load 169".
export const activityFacts = activity => [
  activity.sportName,
  formatDuration(activity.durationS),
  formatDistance(activity.distanceM),
  activity.avgHr && `${activity.avgHr} bpm`,
  activity.load && `load ${activity.load}`,
].filter(Boolean).join(' · ');
