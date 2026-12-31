// Page shell: sign-in and tab navigation. Each screen lives in views/.

import { api, el, SignedOut } from './api.js';
import { home } from './views/home.js';
import { calendar } from './views/calendar.js';
import { recovery } from './views/recovery.js';
import { insights } from './views/insights.js';
import { settings } from './views/settings.js';
import { activity } from './views/activity.js';
import { status } from './views/status.js';

const $ = selector => document.querySelector(selector);

const loginScreen = $('#login');
const appScreen = $('#app');
const view = $('#view');

// ── Sign-in ─────────────────────────────────────────────────────────────────

function showLogin() {
  appScreen.hidden = true;
  loginScreen.hidden = false;
  $('#password').focus();
}

function showApp() {
  loginScreen.hidden = true;
  appScreen.hidden = false;
  route();
}

$('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.target.querySelector('button');
  const error = $('#login-error');
  error.hidden = true;
  button.disabled = true;
  try {
    await api('/api/login', { method: 'POST', body: { password: $('#password').value } });
    $('#password').value = '';
    showApp();
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
    $('#password').select();
  } finally {
    button.disabled = false;
  }
});

// ── Screens ─────────────────────────────────────────────────────────────────

async function signOut() {
  await api('/api/logout', { method: 'POST' });
  showLogin();
}

const screens = {
  home:     { title: 'Home',     render: home },
  calendar: { title: 'Calendar', render: calendar },
  recovery: { title: 'Recovery', render: recovery },
  insights: { title: 'Insights', render: insights },
  settings: { title: 'Settings', render: () => settings({ signOut, rerender: route }) },
  // Reached from a workout on Home or Calendar (#/activity/<id>), not from a tab.
  activity: { title: 'Workout', tab: false, render: id => activity(id, { back: () => back() }) },
  // Reached from the status card on Home.
  status:   { title: 'Training status', tab: false, render: () => status({ back: () => back('#/home') }) },
};

let routeCount = 0;
let screensShown = 0;
let shownHash = null;

// Back from a workout or the status screen: to the screen it was opened from, or a fixed one
// if it was opened directly.
function back(fallback = '#/calendar') {
  if (screensShown > 1) history.back();
  else location.hash = fallback;
}

async function route() {
  if (appScreen.hidden) return;
  const [name = 'home', detail] = location.hash.replace(/^#\//, '').split('/');
  const current = screens[name] ? name : 'home';
  const screen = screens[current];
  const turn = ++routeCount;

  $('#title').textContent = screen.title;
  document.title = `${screen.title} · Training`;
  if (screen.tab !== false) {   // a workout page leaves the tab it was opened from marked
    for (const link of document.querySelectorAll('.tabs a')) {
      if (link.dataset.view === current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  try {
    const nodes = await screen.render(detail);
    if (turn !== routeCount) return;   // the user moved on while this screen was loading
    // A screen leaves out a card by returning null or false in its place.
    view.replaceChildren(...nodes.filter(node => node !== null && node !== undefined && node !== false));
    if (location.hash !== shownHash) {   // a new screen, not the same one refreshing itself
      shownHash = location.hash;
      screensShown += 1;
      window.scrollTo(0, 0);
    }
  } catch (err) {
    if (err instanceof SignedOut || turn !== routeCount) return;
    view.replaceChildren(el('section', { className: 'card stack' },
      el('h2', {}, 'This screen could not load'),
      el('p', { className: 'error' }, err.message)));
  }
}

window.addEventListener('hashchange', route);
window.addEventListener('signed-out', showLogin);

// ── Start ───────────────────────────────────────────────────────────────────

try {
  await api('/api/me');
  showApp();
} catch (err) {
  if (!(err instanceof SignedOut)) {
    showLogin();
    $('#login-error').textContent = err.message;
    $('#login-error').hidden = false;
  }
}
