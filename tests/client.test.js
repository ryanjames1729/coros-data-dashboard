import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createCorosAuth } from '../src/coros/oauth.js';
import {
  createCorosClient, READ_ONLY_TOOLS, ToolNotAllowedError, CorosToolError, textOf, withoutCoordinates,
} from '../src/coros/client.js';
import { runConnectionCheck, firstActivity, summarize } from '../src/coros/check.js';
import { createVault } from '../src/crypto.js';
import { createMemoryDb } from '../src/db.js';
import { startFakeCoros, FAKE_TOOLS } from './helpers/fake-coros.js';

const APP_URL = 'https://dashboard.example';

let coros;
before(async () => { coros = await startFakeCoros(); });
after(() => coros.close());
beforeEach(() => {
  Object.assign(coros.state, {
    failRefreshWith: null, refreshes: 0, toolCalls: [], requests: [], missingTools: [], toolResults: {},
  });
});

// A connected app-side setup. Calls are not spaced out unless the test asks for it.
async function connected({ minGapMs = 0, ...clientOptions } = {}) {
  const db = createMemoryDb();
  const auth = createCorosAuth({
    db, vault: createVault('test-token-key'), appUrl: APP_URL, mcpUrl: coros.mcpUrl, trustUrl: () => true,
  });
  const back = coros.approve(await auth.begin());
  await auth.finish({ code: back.searchParams.get('code'), state: back.searchParams.get('state') });
  const client = createCorosClient({ auth, db, minGapMs, ...clientOptions });
  coros.state.requests = [];
  return { db, auth, client };
}

// ── Calls ───────────────────────────────────────────────────────────────────

test('lists the tools Coros offers', async () => {
  const { client } = await connected();
  const tools = await client.withSession(session => session.listTools());
  assert.deepEqual(tools.map(tool => tool.name), FAKE_TOOLS);
});

test('a read-only tool is called and its response is saved exactly as received', async () => {
  const { client, db } = await connected();
  const result = await client.withSession(session => session.callTool('queryDailyHealthData', { days: 3 }));

  assert.match(textOf(result), /queryDailyHealthData sample/);
  assert.deepEqual(coros.state.toolCalls, [{ name: 'queryDailyHealthData', arguments: { days: 3 } }]);
  assert.equal(db.rawResponses.length, 1);
  assert.equal(db.rawResponses[0].tool, 'queryDailyHealthData');
  assert.deepEqual(db.rawResponses[0].args, { days: 3 });
  assert.equal(db.rawResponses[0].is_error, false);
  assert.deepEqual(db.rawResponses[0].body.content, result.content);
});

test('start coordinates are taken out of a response before it is stored', () => {
  const result = {
    isError: false,
    content: [{ type: 'text', text: '1. Made-up Run\n   Start Coordinates: 10.000000, 20.000000\n   Distance: 5.00 km\n2. Made-up Ride\n   start coordinates: -1.5, 2.5' }],
  };
  const stored = withoutCoordinates(result);
  assert.equal(stored.content[0].text,
    '1. Made-up Run\n   Start Coordinates: not stored\n   Distance: 5.00 km\n2. Made-up Ride\n   start coordinates: not stored');
  assert.match(result.content[0].text, /10\.000000/, 'the response itself is untouched, for the parser');
  assert.deepEqual(withoutCoordinates({ isError: true, content: [] }), { isError: true, content: [] });
});

test('every tool that is not on the read-only list is refused before anything is sent', async () => {
  const { client, db } = await connected();
  const writeTools = FAKE_TOOLS.filter(name => !READ_ONLY_TOOLS.includes(name));
  assert.ok(writeTools.includes('saveWeight') && writeTools.includes('createTrainingPlan'));

  await client.withSession(async session => {
    for (const name of [...writeTools, 'somethingCorosAddsLater']) {
      await assert.rejects(session.callTool(name, {}), ToolNotAllowedError, `${name} must be refused`);
    }
  });
  assert.deepEqual(coros.state.toolCalls, [], 'no tool call may reach Coros');
  assert.equal(db.rawResponses.length, 0);
});

test('the read-only list holds only query tools', () => {
  for (const name of READ_ONLY_TOOLS) assert.match(name, /^query[A-Z]/);
  assert.ok(Object.isFrozen(READ_ONLY_TOOLS));
});

test('a tool error from Coros is saved and raised', async () => {
  const { client, db } = await connected();
  coros.state.toolResults.queryEvoLab = { isError: true, content: [{ type: 'text', text: 'startDate is not accepted here' }] };

  await assert.rejects(
    client.withSession(session => session.callTool('queryEvoLab', { section: 'trainingLoad', startDate: '20261201' })),
    err => err instanceof CorosToolError && /startDate is not accepted/.test(err.message));
  assert.equal(db.rawResponses.length, 1);
  assert.equal(db.rawResponses[0].is_error, true);
});

test('when Coros rejects the access token mid-session, it is refreshed once and the call goes through', async () => {
  const { client, auth } = await connected();
  const before = await auth.getAccessToken();

  const result = await client.withSession(async session => {
    coros.expireAccessTokens();
    return session.callTool('queryUserInfo', {});
  });
  assert.match(textOf(result), /queryUserInfo sample/);
  assert.equal(coros.state.refreshes, 1);
  assert.notEqual(await auth.getAccessToken(), before);
});

test('calls are spaced out by the minimum gap', async () => {
  const clock = { now: 1_000_000 };
  const sleeps = [];
  const { client } = await connected({
    minGapMs: 1000,
    now: () => clock.now,
    sleep: async ms => { sleeps.push(ms); clock.now += ms; },
  });

  await client.withSession(async session => {
    await session.callTool('queryUserInfo', {});   // first call: no wait
    await session.callTool('queryDevices', {});    // straight after: waits the full gap
    clock.now += 400;
    await session.callTool('queryDevices', {});    // 400 ms later: waits the rest
    clock.now += 5000;
    await session.callTool('queryDevices', {});    // long after: no wait
  });
  assert.deepEqual(sleeps, [1000, 600]);
});

test('with no connection, opening a session fails with a clear reason', async () => {
  const db = createMemoryDb();
  const auth = createCorosAuth({ db, vault: createVault('k'), appUrl: APP_URL, mcpUrl: coros.mcpUrl, trustUrl: () => true });
  const client = createCorosClient({ auth, db, minGapMs: 0 });
  await assert.rejects(client.withSession(() => {}), /not connected/i);
});

// ── Connection check ────────────────────────────────────────────────────────

test('finds the activity ID and sport code in text and in structured replies', () => {
  const text = { content: [{ type: 'text', text: '1. Run — 2026-12-28\n   labelId: 472819305566 | sportType: 100\n   startTimestamp: 1798444800 | endTimestamp: 1798447510' }] };
  assert.deepEqual(firstActivity(text),
    { labelId: '472819305566', sportType: 100, startTimestamp: 1798444800, endTimestamp: 1798447510 });

  const jsonText = { content: [{ type: 'text', text: JSON.stringify({ records: [{ labelId: 'abc-123', sportType: 402 }] }) }] };
  assert.deepEqual(firstActivity(jsonText), { labelId: 'abc-123', sportType: 402, startTimestamp: null, endTimestamp: null });

  const structured = { content: [], structuredContent: { records: [{ labelId: '99', sportType: 200, startTimestamp: 1798444800000 }] } };
  assert.equal(firstActivity(structured).labelId, '99');
  assert.equal(firstActivity(structured).startTimestamp, 1798444800000);

  assert.equal(firstActivity({ content: [{ type: 'text', text: 'Sport Records (0 records)' }] }), null);
});

test('the connection check samples each read-only tool and follows an activity into its details', async () => {
  const { client, db } = await connected();
  const pack = await runConnectionCheck({ client, db });

  assert.equal(pack.tools.length, FAKE_TOOLS.length);
  assert.deepEqual(pack.missingTools, []);
  assert.equal(pack.foundActivity, true);
  assert.ok(pack.samples.every(sample => sample.ok));

  const called = new Set(coros.state.toolCalls.map(call => call.name));
  assert.deepEqual([...called].sort(), [...READ_ONLY_TOOLS].sort(), 'every read-only tool is sampled, and nothing else');

  const byTool = name => coros.state.toolCalls.filter(call => call.name === name).map(call => call.arguments);
  assert.deepEqual(byTool('queryActivitySummary'), [{ labelId: '472819305566', sportType: 100 }]);
  assert.deepEqual(byTool('queryCustomActivityLapData'),
    [{ labelId: '472819305566', sportType: 100, startTimestamp: 1798444800, endTimestamp: 1798446155 }]);
  assert.deepEqual(byTool('queryEvoLab').map(args => args.section),
    ['overview', 'overview', 'recovery', 'recovery', 'trainingLoad']);

  assert.deepEqual(await db.getSetting('coros_last_check'), pack);
  const summary = summarize(pack);
  assert.equal(summary.samples.find(s => s.tool === 'queryActivityLapData').format, 'JSON text');
  assert.equal(summary.samples.find(s => s.tool === 'queryUserInfo').format, 'plain text');
  assert.ok(!JSON.stringify(summary).includes('sample for'), 'the summary leaves the response contents out');
});

test('the check carries on past a failing tool and reports tools Coros no longer offers', async () => {
  const { client, db } = await connected();
  coros.state.missingTools = ['querySleepHrv'];
  coros.state.toolResults.querySleepHrv = { isError: true, content: [{ type: 'text', text: 'Unknown tool' }] };

  const pack = await runConnectionCheck({ client, db });
  assert.deepEqual(pack.missingTools, ['querySleepHrv']);
  const failed = pack.samples.filter(sample => !sample.ok);
  assert.deepEqual(failed.map(sample => sample.tool), ['querySleepHrv']);
  assert.match(failed[0].error, /Unknown tool/);
  assert.equal(pack.samples.at(-1).tool, 'queryEvoLab', 'the calls after the failure still ran');
});

test('with no activity in the last week the check looks back a month, then skips the activity tools', async () => {
  const { client, db } = await connected();
  coros.state.toolResults.querySportRecords = { content: [{ type: 'text', text: 'Sport Records (0 records)' }] };

  const pack = await runConnectionCheck({ client, db });
  const records = coros.state.toolCalls.filter(call => call.name === 'querySportRecords');
  assert.equal(records.length, 2);
  assert.match(records[1].arguments.startDate, /^\d{8}$/);
  assert.equal(pack.foundActivity, false);
  assert.ok(!coros.state.toolCalls.some(call => call.name === 'queryActivitySummary'));
});

// ── Through the web app ─────────────────────────────────────────────────────

const PASSWORD = 'correct horse battery staple';

async function startSite(env = {}) {
  const app = createApp({
    env: {
      DASHBOARD_PASSWORD: PASSWORD, SESSION_SECRET: 's', TOKEN_KEY: 'k', APP_URL,
      COROS_MCP_URL: coros.mcpUrl, ...env,
    },
    db: createMemoryDb(),
    corosOptions: { auth: { trustUrl: () => true }, client: { minGapMs: 0 } },
  });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, { method = 'GET', cookie, body } = {}) => fetch(base + path, {
    method,
    redirect: 'manual',
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const login = await request('/api/login', { method: 'POST', body: { password: PASSWORD } });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { request, cookie, close: () => new Promise(resolve => server.close(resolve)) };
}

test('the Coros pages send a visitor with no session back to the sign-in screen', async () => {
  const site = await startSite();
  try {
    for (const path of ['/auth/coros/start', '/auth/coros/callback?code=x&state=y']) {
      const response = await site.request(path);
      assert.equal(response.status, 302);
      assert.equal(response.headers.get('location'), '/');
    }
    assert.ok(!coros.state.requests.length, 'nothing may be sent to Coros for a visitor with no session');
  } finally { await site.close(); }
});

test('connect, check, download the sample pack and disconnect, all through the web app', async () => {
  const site = await startSite();
  const { request, cookie } = site;
  try {
    const setup = async () => (await (await request('/api/setup', { cookie })).json()).coros;
    assert.equal((await setup()).state, 'disconnected');
    assert.equal((await request('/api/coros/sample-pack', { cookie })).status, 404);
    assert.equal((await request('/api/coros/check', { method: 'POST', cookie })).status, 409);

    // Connect
    const start = await request('/auth/coros/start', { cookie });
    assert.equal(start.status, 302);
    const back = coros.approve(start.headers.get('location'));
    const callback = await request(back.pathname + back.search, { cookie });
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('location'), '/#/settings');
    const status = await setup();
    assert.equal(status.state, 'connected');
    assert.equal(status.server, new URL(coros.base).host);

    // Check
    const check = await request('/api/coros/check', { method: 'POST', cookie });
    assert.equal(check.status, 200);
    const { check: summary } = await check.json();
    assert.equal(summary.toolsOffered, FAKE_TOOLS.length);
    assert.ok(summary.samples.length >= 12 && summary.samples.every(sample => sample.ok));
    assert.deepEqual((await (await request('/api/coros/check', { cookie })).json()).check, summary);

    // Sample pack
    const download = await request('/api/coros/sample-pack', { cookie });
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /^attachment; filename="coros-sample-pack-\d{4}-\d\d-\d\d\.samplepack\.json"$/);
    assert.equal(download.headers.get('cache-control'), 'no-store');
    const pack = await download.json();
    assert.match(pack.samples[0].result.content[0].text, /queryUserInfo sample/);

    // Disconnect
    const disconnect = await request('/api/coros/disconnect', { method: 'POST', cookie });
    assert.equal(disconnect.status, 200);
    assert.equal((await setup()).state, 'disconnected');
    assert.equal(coros.state.revoked.length, 1);
  } finally { await site.close(); }
});

test('a failed sign-in lands back on Settings with the reason shown there', async () => {
  const site = await startSite();
  try {
    const start = await site.request('/auth/coros/start', { cookie: site.cookie });
    const back = coros.approve(start.headers.get('location'), { deny: true });
    const callback = await site.request(back.pathname + back.search, { cookie: site.cookie });
    assert.equal(callback.headers.get('location'), '/#/settings');
    const { coros: status } = await (await site.request('/api/setup', { cookie: site.cookie })).json();
    assert.equal(status.state, 'disconnected');
    assert.match(status.message, /not granted/);
  } finally { await site.close(); }
});

test('without TOKEN_KEY the app says Coros is not configured and starts no sign-in', async () => {
  const site = await startSite({ TOKEN_KEY: '' });
  try {
    const { coros: status } = await (await site.request('/api/setup', { cookie: site.cookie })).json();
    assert.equal(status.state, 'not_configured');
    const start = await site.request('/auth/coros/start', { cookie: site.cookie });
    assert.equal(start.headers.get('location'), '/#/settings');
  } finally { await site.close(); }
});
