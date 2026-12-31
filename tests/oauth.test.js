import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createCorosAuth, NotConnectedError, SCOPES } from '../src/coros/oauth.js';
import { createVault } from '../src/crypto.js';
import { createMemoryDb } from '../src/db.js';
import { startFakeCoros } from './helpers/fake-coros.js';

const APP_URL = 'https://dashboard.example';
const DAY = 86_400_000;

let coros;
before(async () => { coros = await startFakeCoros(); });
after(() => coros.close());
beforeEach(() => {
  Object.assign(coros.state, { failRefreshWith: null, refreshDelayMs: 0, refreshes: 0, registrations: 0, revoked: [] });
});

// A fresh app-side setup pointed at the stand-in server, with a clock the test can move.
function setup(overrides = {}) {
  const clock = { now: Date.now() };
  const db = createMemoryDb();
  const vault = createVault('test-token-key');
  const auth = createCorosAuth({
    db, vault, appUrl: APP_URL, mcpUrl: coros.mcpUrl, now: () => clock.now, trustUrl: () => true, ...overrides,
  });
  return { auth, db, vault, clock };
}

async function connect(s) {
  const url = await s.auth.begin();
  const back = coros.approve(url);
  await s.auth.finish({ code: back.searchParams.get('code'), state: back.searchParams.get('state') });
  return s;
}

const storedTokens = async s => s.vault.open((await s.db.getConnection()).tokens_enc);

// ── Token encryption ────────────────────────────────────────────────────────

test('sealed values open with the same key and nothing else', () => {
  const vault = createVault('key-one');
  const sealed = vault.seal({ refresh_token: 'secret-value' });
  assert.doesNotMatch(sealed, /secret-value/);
  assert.deepEqual(vault.open(sealed), { refresh_token: 'secret-value' });
  assert.notEqual(vault.seal({ a: 1 }), vault.seal({ a: 1 }), 'each sealing uses a fresh nonce');

  assert.throws(() => createVault('key-two').open(sealed), /TOKEN_KEY may have changed/);
  const parts = sealed.split('.');
  parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('AA') ? 'BB' : 'AA');
  assert.throws(() => vault.open(parts.join('.')), /could not be opened/);
  assert.throws(() => vault.open('not-a-sealed-value'), /not in a format/);
  assert.equal(vault.open(null), null);
  assert.equal(createVault(''), null);
});

// ── Sign-in ─────────────────────────────────────────────────────────────────

test('starting a sign-in registers the app once and builds a PKCE request for the discovered server', async () => {
  const s = setup();
  const url = new URL(await s.auth.begin());

  assert.equal(url.origin + url.pathname, `${coros.base}/oauth2/authorize`);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge').length >= 43);
  assert.ok(url.searchParams.get('state').length >= 43);
  assert.equal(url.searchParams.get('redirect_uri'), `${APP_URL}/auth/coros/callback`);
  assert.equal(url.searchParams.get('scope'), SCOPES);
  assert.equal(url.searchParams.get('resource'), coros.mcpUrl);
  assert.equal(coros.state.registrations, 1);

  // A second attempt reuses the registered client and uses a new state and challenge.
  const again = new URL(await s.auth.begin());
  assert.equal(coros.state.registrations, 1);
  assert.equal(again.searchParams.get('client_id'), url.searchParams.get('client_id'));
  assert.notEqual(again.searchParams.get('state'), url.searchParams.get('state'));
  assert.notEqual(again.searchParams.get('code_challenge'), url.searchParams.get('code_challenge'));
});

test('finishing a sign-in stores encrypted tokens and reports connected', async () => {
  const s = await connect(setup());
  const row = await s.db.getConnection();
  const tokens = await storedTokens(s);

  assert.ok(coros.state.accessTokens.has(tokens.access_token));
  assert.ok(coros.state.refreshTokens.has(tokens.refresh_token));
  for (const column of [row.tokens_enc, row.client_enc]) {
    assert.doesNotMatch(column, /access-|refresh-|client-/, 'tokens and client must not be stored in the clear');
  }
  assert.equal(row.pending_enc, null);
  assert.equal(row.mcp_url, coros.mcpUrl);
  assert.equal(row.last_error, null);

  const status = await s.auth.status();
  assert.equal(status.state, 'connected');
  assert.equal(await s.auth.getAccessToken(), tokens.access_token);
});

test('a reply with the wrong state is refused, and the started sign-in cannot be reused', async () => {
  const s = setup();
  const back = coros.approve(await s.auth.begin());
  const code = back.searchParams.get('code');

  await assert.rejects(s.auth.finish({ code, state: 'x'.repeat(43) }), /did not match/);
  await assert.rejects(s.auth.finish({ code, state: back.searchParams.get('state') }), /No Coros sign-in was in progress/);

  const status = await s.auth.status();
  assert.equal(status.state, 'disconnected');
  assert.match(status.message, /No Coros sign-in was in progress/);
});

test('a reply that arrives with no sign-in in progress is refused', async () => {
  const s = setup();
  await assert.rejects(s.auth.finish({ code: 'anything', state: 'anything' }), /No Coros sign-in was in progress/);
});

test('a sign-in left for more than 15 minutes expires', async () => {
  const s = setup();
  const back = coros.approve(await s.auth.begin());
  s.clock.now += 16 * 60_000;
  await assert.rejects(
    s.auth.finish({ code: back.searchParams.get('code'), state: back.searchParams.get('state') }), /expired/);
});

test('declining on the Coros page connects nothing and says so', async () => {
  const s = setup();
  const back = coros.approve(await s.auth.begin(), { deny: true });
  await assert.rejects(
    s.auth.finish({ state: back.searchParams.get('state'), error: back.searchParams.get('error') }), /not granted/);
  assert.equal((await s.auth.status()).state, 'disconnected');
});

test('a sign-in code cannot be swapped without the matching PKCE verifier', async () => {
  // Two separate app setups share one registered client. A code issued for the first
  // sign-in is useless to the second, which holds a different verifier.
  const first = setup();
  const second = setup();
  const backFirst = coros.approve(await first.auth.begin());
  const backSecond = coros.approve(await second.auth.begin());
  await assert.rejects(second.auth.finish({
    code: backFirst.searchParams.get('code'), state: backSecond.searchParams.get('state'),
  }));
  assert.equal((await second.auth.status()).state, 'disconnected');
});

test('sign-in settings that point outside Coros are refused', async () => {
  const s = setup({ trustUrl: undefined });   // the real rule: https and a coros.com host
  await assert.rejects(s.auth.begin(), /outside Coros/);
});

test('without TOKEN_KEY or APP_URL, Coros reports what is missing and cannot be connected', async () => {
  const noKey = setup({ vault: null });
  assert.deepEqual(await noKey.auth.status(), { state: 'not_configured', message: 'TOKEN_KEY is not set on the server.' });
  await assert.rejects(noKey.auth.begin(), NotConnectedError);

  const neither = setup({ vault: null, appUrl: '' });
  assert.match((await neither.auth.status()).message, /TOKEN_KEY and APP_URL are not set/);
});

// ── Token refresh ───────────────────────────────────────────────────────────

test('a fresh access token is used as it is, with no refresh', async () => {
  const s = await connect(setup());
  s.clock.now += 20 * DAY;   // 10 of 30 days left
  await s.auth.getAccessToken();
  assert.equal(coros.state.refreshes, 0);
});

test('a token close to expiry is refreshed, and both tokens are replaced together', async () => {
  const s = await connect(setup());
  const before = await storedTokens(s);

  s.clock.now += 28 * DAY;   // under 3 days left
  const access = await s.auth.getAccessToken();
  const after = await storedTokens(s);

  assert.equal(coros.state.refreshes, 1);
  assert.equal(access, after.access_token);
  assert.notEqual(after.access_token, before.access_token);
  assert.notEqual(after.refresh_token, before.refresh_token);
  assert.ok(coros.state.refreshTokens.has(after.refresh_token));
  assert.ok(!coros.state.refreshTokens.has(before.refresh_token), 'the old refresh token is retired');
  assert.ok(after.expires_at > s.clock.now + 29 * DAY);
});

test('several requests at once cause exactly one refresh', async () => {
  const s = await connect(setup());
  s.clock.now += 31 * DAY;
  coros.state.refreshDelayMs = 50;

  const tokens = await Promise.all([1, 2, 3, 4, 5].map(() => s.auth.getAccessToken()));
  assert.equal(coros.state.refreshes, 1);
  assert.equal(new Set(tokens).size, 1);
});

test('a token Coros rejected is refreshed once, however many requests report it', async () => {
  const s = await connect(setup());
  const rejected = (await storedTokens(s)).access_token;   // still 30 days from expiry

  const first = await s.auth.forceRefresh(rejected);
  const second = await s.auth.forceRefresh(rejected);       // a later request that held the old token
  assert.equal(coros.state.refreshes, 1);
  assert.notEqual(first, rejected);
  assert.equal(first, second);

  await s.auth.forceRefresh(first);                         // the new token is rejected too
  assert.equal(coros.state.refreshes, 2);
});

test('when Coros no longer accepts the refresh token, the tokens are dropped and a reconnect is asked for', async () => {
  const s = await connect(setup());
  s.clock.now += 31 * DAY;
  coros.state.failRefreshWith = { status: 400, body: { error: 'invalid_grant', error_description: 'expired' } };

  await assert.rejects(s.auth.getAccessToken(), err => err instanceof NotConnectedError && /lapsed/.test(err.message));
  const status = await s.auth.status();
  assert.equal(status.state, 'disconnected');
  assert.match(status.message, /Connect Coros again/);
  assert.equal((await s.db.getConnection()).tokens_enc, null);
});

test('a refresh that loses a race with another copy of the server keeps the winner\'s tokens', async () => {
  // During a deploy two copies run side by side for a moment. If both refresh, Coros accepts
  // the first and turns the second down, because the refresh token changes on every use.
  let raced = false;
  const s = setup({
    fetchFn: async (url, options) => {
      if (!raced && String(options?.body || '').includes('grant_type=refresh_token')) {
        raced = true;   // the other copy saves its new tokens just before this request lands
        const mine = await storedTokens(s);
        await s.db.updateConnection({ tokens_enc: s.vault.seal({ ...mine, access_token: 'made-up-newer-access', refresh_token: 'made-up-newer-refresh' }) });
      }
      return fetch(url, options);
    },
  });
  await connect(s);
  s.clock.now += 28 * DAY;
  coros.state.failRefreshWith = { status: 400, body: { error: 'invalid_grant', error_description: 'already used' } };

  assert.equal(await s.auth.getAccessToken(), 'made-up-newer-access');
  assert.equal(raced, true);
  assert.equal((await storedTokens(s)).refresh_token, 'made-up-newer-refresh', 'the good tokens are left stored');
  assert.equal((await s.auth.status()).state, 'connected');
  coros.state.failRefreshWith = null;
});

test('a temporary failure while refreshing keeps the tokens for the next try', async () => {
  const s = await connect(setup());
  const before = await storedTokens(s);
  s.clock.now += 28 * DAY;
  coros.state.failRefreshWith = { status: 503, body: { error: 'temporarily_unavailable' } };

  await assert.rejects(s.auth.getAccessToken());
  assert.deepEqual(await storedTokens(s), before);
  assert.equal((await s.auth.status()).state, 'connected');

  coros.state.failRefreshWith = null;
  assert.notEqual(await s.auth.getAccessToken(), before.access_token);
});

// ── Disconnect ──────────────────────────────────────────────────────────────

test('disconnecting revokes the refresh token at Coros and deletes the local tokens', async () => {
  const s = await connect(setup());
  const { refresh_token } = await storedTokens(s);

  await s.auth.disconnect();
  assert.deepEqual(coros.state.revoked, [refresh_token]);
  assert.equal((await s.db.getConnection()).tokens_enc, null);
  assert.equal((await s.auth.status()).state, 'disconnected');
  await assert.rejects(s.auth.getAccessToken(), NotConnectedError);
});

test('disconnecting still deletes the local tokens when Coros cannot be reached', async () => {
  const s = await connect(setup());
  const failing = createCorosAuth({
    db: s.db, vault: s.vault, appUrl: APP_URL, mcpUrl: coros.mcpUrl, trustUrl: () => true,
    fetchFn: async () => { throw new Error('network down'); },
  });
  await failing.disconnect();
  assert.equal((await s.db.getConnection()).tokens_enc, null);
});
