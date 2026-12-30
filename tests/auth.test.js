import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createMemoryDb } from '../src/db.js';
import { SESSION_COOKIE, SESSION_DAYS, MAX_WRONG_ATTEMPTS, LOCKOUT_MINUTES } from '../src/auth.js';

const PASSWORD = 'correct horse battery staple';
const ENV = { DASHBOARD_PASSWORD: PASSWORD, SESSION_SECRET: 'test-secret' };

// Starts the app on a free port. `clock.now` can be moved to test expiry and lockouts.
async function start(env = ENV) {
  const clock = { now: Date.now() };
  const app = createApp({ env, db: createMemoryDb(), now: () => clock.now });
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const request = (path, { method = 'GET', body, cookie, headers = {} } = {}) => fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });

  const login = (password, headers) => request('/api/login', { method: 'POST', body: { password }, headers });

  // Signs in and returns the cookie as a browser would send it back.
  const signIn = async () => {
    const response = await login(PASSWORD);
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  };

  return { app, clock, request, login, signIn, close: () => new Promise(resolve => server.close(resolve)) };
}

let site;
before(async () => { site = await start(); });
after(() => site.close());

// Every route the app registers under /api, read from the app itself so a route added
// later cannot be left out of the "locked without a session" test by accident.
function apiRoutes(app) {
  return app._router.stack
    .filter(layer => layer.route && layer.route.path.startsWith('/api'))
    .flatMap(layer => Object.keys(layer.route.methods).map(method => ({
      method: method.toUpperCase(),
      path: layer.route.path,
    })));
}

test('the health check answers without a session and says nothing else', async () => {
  const response = await site.request('/healthz');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('every /api route except login and logout refuses a visitor with no session', async () => {
  const routes = apiRoutes(site.app).filter(r => !['/api/login', '/api/logout'].includes(r.path));
  assert.ok(routes.some(r => r.path === '/api/me'), 'expected to find the app\'s routes');
  for (const { method, path } of routes) {
    const response = await site.request(path, { method });
    assert.equal(response.status, 401, `${method} ${path} should need a session`);
    assert.equal((await response.json()).code, 'signed_out');
  }
});

test('an unknown /api address also refuses a visitor with no session', async () => {
  const response = await site.request('/api/anything-else');
  assert.equal(response.status, 401);
});

test('the page shell is served without a session and carries no data', async () => {
  const response = await site.request('/');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
});

test('a wrong password is refused and sets no cookie', async () => {
  const s = await start();
  try {
    const response = await s.login('not the password');
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal((await response.json()).code, 'wrong_password');
  } finally { await s.close(); }
});

test('a missing or non-text password is refused', async () => {
  const s = await start();
  try {
    assert.equal((await s.request('/api/login', { method: 'POST', body: {} })).status, 401);
    assert.equal((await s.request('/api/login', { method: 'POST', body: { password: [PASSWORD] } })).status, 401);
    assert.equal((await s.request('/api/login', { method: 'POST', body: '{not json' })).status, 400);
  } finally { await s.close(); }
});

test('the right password sets a signed, HttpOnly, 30-day cookie that opens the API', async () => {
  const response = await site.login(PASSWORD);
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, new RegExp(`^${SESSION_COOKIE}=`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, new RegExp(`Max-Age=${SESSION_DAYS * 86400}`));
  assert.doesNotMatch(cookie, /Secure/, 'plain http (local runs) must not mark the cookie Secure');

  const me = await site.request('/api/me', { cookie: cookie.split(';')[0] });
  assert.equal(me.status, 200);
  assert.equal(me.headers.get('cache-control'), 'no-store');
});

test('behind HTTPS (as on Render) the cookie is marked Secure', async () => {
  const response = await site.login(PASSWORD, { 'X-Forwarded-Proto': 'https' });
  assert.match(response.headers.get('set-cookie'), /; Secure/);
  assert.ok(response.headers.get('strict-transport-security'));
});

test('a tampered cookie is refused', async () => {
  const cookie = await site.signIn();
  const [name, value] = cookie.split('=');
  const [expires, signature] = value.split('.');

  const later = `${name}=${Number(expires) + 1000}.${signature}`;
  assert.equal((await site.request('/api/me', { cookie: later })).status, 401);

  const flipped = `${name}=${expires}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`;
  assert.equal((await site.request('/api/me', { cookie: flipped })).status, 401);

  assert.equal((await site.request('/api/me', { cookie: `${name}=garbage` })).status, 401);
});

test('a session stops working after 30 days', async () => {
  const s = await start();
  try {
    const cookie = await s.signIn();
    s.clock.now += (SESSION_DAYS * 86_400_000) - 1000;
    assert.equal((await s.request('/api/me', { cookie })).status, 200);
    s.clock.now += 2000;
    assert.equal((await s.request('/api/me', { cookie })).status, 401);
  } finally { await s.close(); }
});

test('changing the password or the session secret signs existing sessions out', async () => {
  const cookie = await site.signIn();
  for (const env of [
    { ...ENV, DASHBOARD_PASSWORD: 'a new password' },
    { ...ENV, SESSION_SECRET: 'a new secret' },
  ]) {
    const s = await start(env);
    try {
      assert.equal((await s.request('/api/me', { cookie })).status, 401);
    } finally { await s.close(); }
  }
});

test('signing out clears the cookie', async () => {
  const response = await site.request('/api/logout', { method: 'POST' });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), new RegExp(`^${SESSION_COOKIE}=;.*Max-Age=0`));
});

test('repeated wrong passwords lock sign-in for a while, even for the right password', async () => {
  const s = await start();
  try {
    for (let i = 0; i < MAX_WRONG_ATTEMPTS; i++) {
      assert.equal((await s.login('wrong')).status, 401);
    }
    const locked = await s.login(PASSWORD);
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    assert.equal((await locked.json()).code, 'locked');

    s.clock.now += LOCKOUT_MINUTES * 60_000 + 1000;
    assert.equal((await s.login(PASSWORD)).status, 200);
  } finally { await s.close(); }
});

test('a correct sign-in resets the wrong-attempt count', async () => {
  const s = await start();
  try {
    for (let i = 0; i < MAX_WRONG_ATTEMPTS - 1; i++) await s.login('wrong');
    assert.equal((await s.login(PASSWORD)).status, 200);
    for (let i = 0; i < MAX_WRONG_ATTEMPTS - 1; i++) {
      assert.equal((await s.login('wrong')).status, 401);
    }
    assert.equal((await s.login(PASSWORD)).status, 200);
  } finally { await s.close(); }
});

test('with no password or no session secret set, the app stays locked and says which is missing', async () => {
  for (const [env, missing] of [
    [{ SESSION_SECRET: 'x' }, /DASHBOARD_PASSWORD is not set/],
    [{ DASHBOARD_PASSWORD: PASSWORD }, /SESSION_SECRET is not set/],
    [{}, /DASHBOARD_PASSWORD and SESSION_SECRET are not set/],
  ]) {
    const s = await start(env);
    try {
      const login = await s.login(PASSWORD);
      assert.equal(login.status, 503);
      assert.match((await login.json()).error, missing);
      assert.equal((await s.request('/api/me')).status, 503);
    } finally { await s.close(); }
  }
});

test('the setup check reports that storage is not configured when Supabase is not set', async () => {
  const cookie = await site.signIn();
  const response = await site.request('/api/setup', { cookie });
  assert.equal(response.status, 200);
  const setup = await response.json();
  assert.equal(setup.database.state, 'not_configured');
});
