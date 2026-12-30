// Page shell: sign-in, tab navigation, and the Settings checklist.
// Screens that are not built yet say so plainly.

const $ = selector => document.querySelector(selector);

const loginScreen = $('#login');
const appScreen = $('#app');
const view = $('#view');

class SignedOut extends Error {}

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await response.json(); } catch { /* an empty or non-JSON reply */ }
  if (response.status === 401 && path !== '/api/login') {
    showLogin();
    throw new SignedOut();
  }
  if (!response.ok) throw new Error((data && data.error) || `The server answered with an error (${response.status}).`);
  return data;
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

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

async function settings() {
  const list = el('ul', { className: 'checklist' });
  const card = el('section', { className: 'card stack' }, el('h2', {}, 'Setup'), list);
  const signOut = el('button', { className: 'button', type: 'button' }, 'Sign out');
  signOut.addEventListener('click', async () => {
    await api('/api/logout', { method: 'POST' });
    showLogin();
  });

  const item = (tone, title, detail) => el('li', {},
    el('span', { className: `dot ${tone}` }),
    el('div', {}, el('strong', {}, title), el('span', { className: 'muted' }, detail)));

  list.append(item('good', 'Password protection', 'On. This device stays signed in for 30 days.'));

  try {
    const setup = await api('/api/setup');
    const databaseTone = { connected: 'good', not_configured: 'bad', needs_schema: 'warn', error: 'bad' };
    list.append(
      item(databaseTone[setup.database.state] || 'bad', 'Database', setup.database.message),
      item('', 'Coros', setup.coros.message));
  } catch (err) {
    if (err instanceof SignedOut) throw err;
    list.append(item('bad', 'Setup check failed', err.message));
  }

  return [card, signOut];
}

const screens = {
  home:     { title: 'Home',     render: notBuilt('The home screen', 'M4') },
  calendar: { title: 'Calendar', render: notBuilt('The consistency calendar', 'M4') },
  recovery: { title: 'Recovery', render: notBuilt('The recovery trends screen', 'M6') },
  settings: { title: 'Settings', render: settings },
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
