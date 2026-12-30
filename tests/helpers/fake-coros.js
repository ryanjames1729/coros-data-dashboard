// A stand-in for the Coros MCP server and its sign-in service, for tests.
//
// It follows what the real service was seen to do on 2026-12-30: an unauthenticated request
// gets a 401 that points at the resource metadata, which names the authorization server;
// clients register themselves; sign-in is the authorization code flow with PKCE (S256);
// every refresh issues a new refresh token and retires the old one.

import http from 'node:http';
import crypto from 'node:crypto';

export const FAKE_TOOLS = [
  'queryUserInfo', 'queryDevices', 'querySportRecords', 'queryActivitySummary', 'queryActivityDetail',
  'queryActivityLapData', 'queryCustomActivityLapData', 'queryDailyHealthData', 'querySleepOverview',
  'querySleepHrv', 'queryStressTimeSeries', 'queryEvoLab',
  // Tools the app must never call:
  'saveWeight', 'createTrainingPlan', 'updateTrainingPlan', 'createSingleWorkout', 'updateWorkoutDetails',
  'scheduleWorkout', 'createScheduledWorkout', 'updateScheduledWorkout', 'uploadActivityFile',
  'uploadRouteFile', 'submitFeedback', 'downloadActivityFitFiles',
];

const sha256 = text => crypto.createHash('sha256').update(text).digest('base64url');
const random = () => crypto.randomBytes(16).toString('hex');

export async function startFakeCoros({ accessTokenSeconds = 30 * 86_400 } = {}) {
  const state = {
    clients: new Map(),          // client_id -> { name, redirectUri }
    codes: new Map(),            // code -> { clientId, redirectUri, challenge, resource }
    accessTokens: new Set(),
    refreshTokens: new Set(),
    revoked: [],
    registrations: 0,
    refreshes: 0,
    toolCalls: [],               // { name, arguments }
    requests: [],                // "METHOD /path" for every request received
    failRefreshWith: null,       // e.g. { status: 400, body: { error: 'invalid_grant' } }
    refreshDelayMs: 0,
    browserAnswer: null,         // 'approve' or 'deny' makes GET /oauth2/authorize redirect back by itself
    missingTools: [],
    toolResults: {},             // name -> result object or (args) => result
    accessTokenSeconds,
  };

  let base;

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const readBody = req => new Promise(resolve => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => resolve(data));
  });

  function issueTokens() {
    const access = `access-${random()}`;
    const refresh = `refresh-${random()}`;
    state.accessTokens.add(access);
    state.refreshTokens.add(refresh);
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: 'Bearer',
      expires_in: state.accessTokenSeconds,
      scope: 'offline_access openid mcp.tools',
    };
  }

  function defaultToolResult(name, args) {
    if (name === 'querySportRecords') {
      return { content: [{ type: 'text', text:
        'Sport Records — 2026-12-23 to 2026-12-29 (1 records)\n\n1. Run(100) — 2026-12-28\n' +
        '   Duration: 0:45:10 | Distance: 8.02 km\n   labelId: 472819305566 | sportType: 100\n' +
        '   startTimestamp: 1798444800 | endTimestamp: 1798447510' }] };
    }
    if (name === 'queryActivityLapData') {
      return { content: [{ type: 'text', text: JSON.stringify({ lapGroups: [{ laps: [{ lapIndex: 1, distance: 100000 }] }] }) }] };
    }
    return { content: [{ type: 'text', text: `${name} sample for ${JSON.stringify(args)}` }] };
  }

  async function handleMcp(req, res) {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!state.accessTokens.has(token)) {
      res.writeHead(401, {
        'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
      });
      return res.end();
    }
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }

    const message = JSON.parse(await readBody(req));
    if (message.id === undefined) { res.writeHead(202); return res.end(); }   // a notification

    const reply = result => json(res, 200, { jsonrpc: '2.0', id: message.id, result });
    switch (message.method) {
      case 'initialize':
        return reply({
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-coros', version: '0' },
        });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({
          tools: FAKE_TOOLS.filter(name => !state.missingTools.includes(name)).map(name => ({
            name, description: `Fake ${name}`, inputSchema: { type: 'object', properties: {} },
          })),
        });
      case 'tools/call': {
        const { name, arguments: args = {} } = message.params;
        state.toolCalls.push({ name, arguments: args });
        const custom = state.toolResults[name];
        return reply(typeof custom === 'function' ? custom(args) : custom || defaultToolResult(name, args));
      }
      default:
        return json(res, 200, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
    }
  }

  async function handleToken(req, res) {
    const form = new URLSearchParams(await readBody(req));

    if (form.get('grant_type') === 'authorization_code') {
      const grant = state.codes.get(form.get('code'));
      state.codes.delete(form.get('code'));   // a code works once
      const valid = grant
        && grant.clientId === form.get('client_id')
        && grant.redirectUri === form.get('redirect_uri')
        && grant.challenge === sha256(form.get('code_verifier') || '');
      if (!valid) return json(res, 400, { error: 'invalid_grant', error_description: 'bad code, client, redirect or verifier' });
      return json(res, 200, issueTokens());
    }

    if (form.get('grant_type') === 'refresh_token') {
      state.refreshes += 1;
      if (state.refreshDelayMs) await new Promise(resolve => setTimeout(resolve, state.refreshDelayMs));
      if (state.failRefreshWith) return json(res, state.failRefreshWith.status, state.failRefreshWith.body);
      const old = form.get('refresh_token');
      if (!state.refreshTokens.has(old) || !state.clients.has(form.get('client_id'))) {
        return json(res, 400, { error: 'invalid_grant', error_description: 'refresh token is not valid' });
      }
      state.refreshTokens.delete(old);   // rotation: the old refresh token stops working
      return json(res, 200, issueTokens());
    }

    json(res, 400, { error: 'unsupported_grant_type' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    state.requests.push(`${req.method} ${url.pathname}`);
    try {
      if (url.pathname === '/mcp') return await handleMcp(req, res);

      if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
        return json(res, 200, {
          resource: `${base}/mcp`,
          authorization_servers: [base],
          scopes_supported: ['openid', 'mcp.tools', 'offline_access'],
          bearer_methods_supported: ['header'],
        });
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return json(res, 200, {
          issuer: base,
          authorization_endpoint: `${base}/oauth2/authorize`,
          token_endpoint: `${base}/oauth2/token`,
          registration_endpoint: `${base}/connect/register`,
          revocation_endpoint: `${base}/oauth2/revoke`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          scopes_supported: ['openid', 'mcp.tools', 'offline_access'],
        });
      }
      if (url.pathname === '/connect/register' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        state.registrations += 1;
        const clientId = `client-${sha256(body.client_name + body.redirect_uris[0]).slice(0, 12)}`;
        state.clients.set(clientId, { name: body.client_name, redirectUri: body.redirect_uris[0] });
        return json(res, 201, { ...body, client_id: clientId, client_id_issued_at: 1 });
      }
      if (url.pathname === '/oauth2/authorize' && state.browserAnswer) {
        // For browser-driven runs: answer as the person would, straight away.
        const back = approve(url, { deny: state.browserAnswer === 'deny' });
        res.writeHead(302, { Location: back.toString() });
        return res.end();
      }
      if (url.pathname === '/oauth2/token' && req.method === 'POST') return await handleToken(req, res);
      if (url.pathname === '/oauth2/revoke' && req.method === 'POST') {
        const form = new URLSearchParams(await readBody(req));
        state.revoked.push(form.get('token'));
        state.refreshTokens.delete(form.get('token'));
        res.writeHead(200);
        return res.end();
      }
      res.writeHead(404);
      res.end();
    } catch (err) {
      json(res, 500, { error: 'server_error', error_description: err.message });
    }
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  // Plays the part of the person approving on the Coros sign-in page. Checks the request the
  // way the real page would and returns the address the browser would be sent back to.
  function approve(authorizationUrl, { deny = false } = {}) {
    const url = new URL(authorizationUrl);
    const q = url.searchParams;
    const client = state.clients.get(q.get('client_id'));
    const problems = [
      url.origin + url.pathname !== `${base}/oauth2/authorize` && 'wrong authorize address',
      !client && 'unknown client',
      client && client.redirectUri !== q.get('redirect_uri') && 'redirect address not registered',
      q.get('response_type') !== 'code' && 'response_type must be code',
      q.get('code_challenge_method') !== 'S256' && 'PKCE must use S256',
      !q.get('code_challenge') && 'missing PKCE challenge',
      !q.get('state') && 'missing state',
      !(q.get('scope') || '').split(' ').includes('offline_access') && 'offline_access not requested',
      q.get('resource') !== `${base}/mcp` && 'wrong resource',
    ].filter(Boolean);
    if (problems.length) throw new Error(`The sign-in request was not valid: ${problems.join(', ')}`);

    const back = new URL(q.get('redirect_uri'));
    back.searchParams.set('state', q.get('state'));
    if (deny) {
      back.searchParams.set('error', 'access_denied');
    } else {
      const code = `code-${random()}`;
      state.codes.set(code, {
        clientId: q.get('client_id'), redirectUri: q.get('redirect_uri'), challenge: q.get('code_challenge'),
      });
      back.searchParams.set('code', code);
    }
    return back;
  }

  return {
    base,
    mcpUrl: `${base}/mcp`,
    state,
    approve,
    expireAccessTokens: () => state.accessTokens.clear(),
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}
