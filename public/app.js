// Page shell: sign-in and tab navigation. Each screen lives in views/.
// Screens that are not built yet say so plainly.

import { api, el, SignedOut } from './api.js';
import { home } from './views/home.js';
import { calendar } from './views/calendar.js';
import { settings } from './views/settings.js';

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

function notBuilt(what, milestone) {
  return () => [el('section', { className: 'card stack' },
    el('h2', {}, 'Not built yet'),
    el('p', { className: 'muted' }, `${what} arrives with milestone ${milestone}.`))];
}

async function signOut() {
  await api('/api/logout', { method: 'POST' });
  showLogin();
}

const screens = {
  home:     { title: 'Home',     render: home },
  calendar: { title: 'Calendar', render: calendar },
  recovery: { title: 'Recovery', render: notBuilt('The recovery trends screen', 'M6') },
  settings: { title: 'Settings', render: () => settings({ signOut, rerender: route }) },
};

let routeCount = 0;

async function route() {
  if (appScreen.hidden) return;
  const name = location.hash.replace(/^#\//, '') || 'home';
  const screen = screens[name] || screens.home;
  const current = screens[name] ? name : 'home';
  const turn = ++routeCount;

  $('#title').textContent = screen.title;
  document.title = `${screen.title} · Training`;
  for (const link of document.querySelectorAll('.tabs a')) {
    if (link.dataset.view === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  try {
    const nodes = await screen.render();
    if (turn !== routeCount) return;   // the user moved on while this screen was loading
    view.replaceChildren(...nodes);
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
