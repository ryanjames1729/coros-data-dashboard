// Sign-in to Coros (OAuth 2.0 with PKCE) and safe keeping of the tokens.
//
// Follows the COROS MCP developer guide:
//   - discover the sign-in settings from the server instead of hard-coding them
//   - register this app as a public client (no client secret)
//   - authorization code flow with PKCE (S256) and the offline_access scope
//   - tokens encrypted at rest; one refresh at a time; both tokens replaced together
//   - if the refresh token stops working, ask the user to connect again
//
// The individual OAuth steps come from the official MCP client library. This file decides
// when to run them and where the results are kept.

import crypto from 'node:crypto';
import {
  discoverOAuthServerInfo,
  registerClient,
  startAuthorization,
  exchangeAuthorization,
  refreshAuthorization,
  OAuthError,
} from '@modelcontextprotocol/client';

export const DEFAULT_MCP_URL = 'https://mcp.coros.com/mcp';
export const SCOPES = 'openid offline_access mcp.tools';
export const CLIENT_NAME = 'Training dashboard';
export const CALLBACK_PATH = '/auth/coros/callback';

const PENDING_MINUTES = 15;                     // how long a started sign-in stays valid
const REFRESH_WHEN_LEFT_MS = 3 * 86_400_000;    // refresh once the access token has under 3 days left

export class NotConnectedError extends Error {
  constructor(message = 'Coros is not connected.') {
    super(message);
    this.code = 'not_connected';
  }
}

// Only ever talk to Coros's own hosts over HTTPS, whatever a discovery document says.
const isCorosUrl = url => {
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' && (hostname === 'coros.com' || hostname.endsWith('.coros.com'));
};

export function createCorosAuth({
  db,
  vault,
  appUrl = '',
  mcpUrl = DEFAULT_MCP_URL,
  fetchFn = fetch,
  now = Date.now,
  trustUrl = isCorosUrl,
} = {}) {
  const missing = [!vault && 'TOKEN_KEY', !appUrl && 'APP_URL'].filter(Boolean);
  const configured = missing.length === 0;
  const redirectUri = appUrl.replace(/\/+$/, '') + CALLBACK_PATH;

  function requireConfigured() {
    if (!configured) {
      throw new NotConnectedError(
        `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not set on the server, so Coros cannot be connected yet.`);
    }
  }

  // ── Discovery ───────────────────────────────────────────────────────────────
  // mcp.coros.com answers with the regional server for the caller (for example
  // mcpus.coros.com). That regional address is the one used from then on.

  const discovered = new Map();   // start URL -> { at, server }

  async function discover(startUrl) {
    const cached = discovered.get(startUrl);
    if (cached && now() - cached.at < 3_600_000) return cached.server;

    const info = await discoverOAuthServerInfo(startUrl, { fetchFn });
    const metadata = info.authorizationServerMetadata;
    const resource = info.resourceMetadata?.resource || startUrl;
    if (!metadata?.authorization_endpoint || !metadata?.token_endpoint) {
      throw new Error('Coros did not publish its sign-in settings. Try again later.');
    }
    for (const url of [resource, info.authorizationServerUrl, metadata.authorization_endpoint,
      metadata.token_endpoint, metadata.registration_endpoint, metadata.revocation_endpoint]) {
      if (url && !trustUrl(url)) throw new Error(`Refusing to use a sign-in address outside Coros: ${new URL(url).host}`);
    }
    const server = { resource, authorizationServerUrl: info.authorizationServerUrl, metadata };
    discovered.set(startUrl, { at: now(), server });
    return server;
  }

  // ── Stored state ────────────────────────────────────────────────────────────

  async function load() {
    const row = await db.getConnection();
    if (!row) return { row: null, client: null, tokens: null, pending: null };
    return {
      row,
      client: vault.open(row.client_enc),
      tokens: vault.open(row.tokens_enc),
      pending: vault.open(row.pending_enc),
    };
  }

  function tokensFromResponse(response, previous) {
    const lifetimeMs = (Number(response.expires_in) || 30 * 86_400) * 1000;
    return {
      access_token: response.access_token,
      // Coros issues a new refresh token on every refresh. Keep the old one only if a
      // response ever omits it, as the OAuth standard allows.
      refresh_token: response.refresh_token || previous?.refresh_token,
      scope: response.scope || previous?.scope || SCOPES,
      expires_at: now() + lifetimeMs,
    };
  }

  async function saveTokens(tokens, extra = {}) {
    await db.updateConnection({
      tokens_enc: vault.seal(tokens),
      token_expires_at: new Date(tokens.expires_at).toISOString(),
      last_error: null,
      ...extra,
    });
  }

  // ── Sign-in ─────────────────────────────────────────────────────────────────

  // Step 1: returns the Coros address to send the browser to.
  async function begin() {
    requireConfigured();
    const { row, client: storedClient } = await load();
    const server = await discover(row?.mcp_url || mcpUrl);

    // Reuse the registered client unless the callback address or the server changed.
    let client = storedClient;
    const reusable = client && client.redirect_uri === redirectUri
      && client.authorization_server === server.authorizationServerUrl;
    if (!reusable) {
      const registered = await registerClient(server.authorizationServerUrl, {
        metadata: server.metadata,
        fetchFn,
        clientMetadata: {
          client_name: CLIENT_NAME,
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          scope: SCOPES,
          token_endpoint_auth_method: 'none',
        },
      });
      client = {
        client_id: registered.client_id,
        redirect_uri: redirectUri,
        authorization_server: server.authorizationServerUrl,
      };
    }

    const state = crypto.randomBytes(32).toString('base64url');
    const { authorizationUrl, codeVerifier } = await startAuthorization(server.authorizationServerUrl, {
      metadata: server.metadata,
      clientInformation: { client_id: client.client_id },
      redirectUrl: redirectUri,
      scope: SCOPES,
      state,
      resource: server.resource,
      skipOfflineAccessConsentPrompt: true,
    });

    await db.updateConnection({
      client_enc: vault.seal(client),
      pending_enc: vault.seal({ state, codeVerifier, resource: server.resource, startedAt: now() }),
    });
    return authorizationUrl.toString();
  }

  // Step 2: Coros sends the browser back with a code. Swap it for tokens.
  async function finish({ code, state, iss, error, errorDescription } = {}) {
    requireConfigured();
    const { client, pending } = await load();

    // A started sign-in can be finished once, whatever happens next.
    await db.updateConnection({ pending_enc: null });

    try {
      if (!pending || !client) throw new Error('No Coros sign-in was in progress. Start again from Settings.');
      if (now() - pending.startedAt > PENDING_MINUTES * 60_000) {
        throw new Error('That Coros sign-in took too long and expired. Start again from Settings.');
      }
      const sameState = typeof state === 'string' && state.length === pending.state.length
        && crypto.timingSafeEqual(Buffer.from(state), Buffer.from(pending.state));
      if (!sameState) throw new Error('The reply from Coros did not match the sign-in that was started. Start again from Settings.');
      if (error) {
        throw new Error(error === 'access_denied'
          ? 'Access was not granted on the Coros page, so nothing was connected.'
          : `Coros reported a problem with the sign-in: ${errorDescription || error}`);
      }
      if (!code) throw new Error('Coros did not send a sign-in code. Start again from Settings.');

      const server = await discover(pending.resource);
      const response = await exchangeAuthorization(server.authorizationServerUrl, {
        metadata: server.metadata,
        clientInformation: { client_id: client.client_id },
        authorizationCode: code,
        iss,
        codeVerifier: pending.codeVerifier,
        redirectUri,
        resource: server.resource,
        fetchFn,
      });
      if (!response.refresh_token) {
        throw new Error('Coros did not issue a refresh token, so the connection would not last. Nothing was connected.');
      }

      await saveTokens(tokensFromResponse(response), {
        mcp_url: server.resource,
        auth_server_url: server.authorizationServerUrl,
        connected_at: new Date(now()).toISOString(),
      });
    } catch (err) {
      await db.updateConnection({ last_error: err.message });
      throw err;
    }
  }

  // ── Tokens ──────────────────────────────────────────────────────────────────

  let refreshing = null;   // only one refresh request at a time

  function refresh(rejectedToken) {
    if (!refreshing) {
      refreshing = doRefresh(rejectedToken).finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  // With a rejectedToken, refreshes because Coros turned that token down. Without one,
  // refreshes only if the stored token is close to expiring.
  async function doRefresh(rejectedToken) {
    const { row, client, tokens } = await load();
    if (!tokens || !client) throw new NotConnectedError();

    // Another request may already have refreshed while this one waited its turn.
    const alreadyReplaced = rejectedToken && tokens.access_token !== rejectedToken;
    const stillFresh = !rejectedToken && tokens.expires_at - now() > REFRESH_WHEN_LEFT_MS;
    if (alreadyReplaced || stillFresh) return tokens.access_token;

    const server = await discover(row.mcp_url);
    let response;
    try {
      response = await refreshAuthorization(server.authorizationServerUrl, {
        metadata: server.metadata,
        clientInformation: { client_id: client.client_id },
        refreshToken: tokens.refresh_token,
        resource: server.resource,
        fetchFn,
      });
    } catch (err) {
      // invalid_grant means the refresh token is no longer accepted: only signing in again
      // fixes it. Anything else (a timeout, a server error) leaves the tokens in place.
      if (OAuthError.isInstance(err) && ['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(err.code)) {
        // Unless another copy of the server refreshed first (two run side by side for a moment
        // during a deploy). Its tokens are good: use them, and leave them stored.
        const latest = (await load()).tokens;
        if (latest && latest.refresh_token !== tokens.refresh_token) return latest.access_token;
        await db.updateConnection({
          tokens_enc: null,
          token_expires_at: null,
          last_error: 'The Coros sign-in has lapsed. Connect Coros again from Settings.',
        });
        throw new NotConnectedError('The Coros sign-in has lapsed. Connect Coros again from Settings.');
      }
      throw err;
    }

    const next = tokensFromResponse(response, tokens);
    await saveTokens(next);
    return next.access_token;
  }

  // The access token to use right now, refreshed first if it is close to expiring.
  async function getAccessToken() {
    requireConfigured();
    const { tokens } = await load();
    if (!tokens) throw new NotConnectedError();
    if (tokens.expires_at - now() > REFRESH_WHEN_LEFT_MS) return tokens.access_token;
    return refresh();
  }

  // Coros rejected this access token: get a new one, whatever its expiry says. If the
  // stored token is already a different one, that is returned without another refresh.
  async function forceRefresh(rejectedToken) {
    if (!rejectedToken) throw new Error('forceRefresh needs the token that was rejected.');
    return refresh(rejectedToken);
  }

  async function getMcpUrl() {
    const row = await db.getConnection();
    if (!row?.mcp_url) throw new NotConnectedError();
    return row.mcp_url;
  }

  // ── Disconnect ──────────────────────────────────────────────────────────────

  async function disconnect() {
    requireConfigured();
    const { row, client, tokens } = await load();
    if (tokens?.refresh_token && client && row?.mcp_url) {
      try {
        const { metadata } = await discover(row.mcp_url);
        if (metadata.revocation_endpoint) {
          await fetchFn(metadata.revocation_endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              token: tokens.refresh_token,
              token_type_hint: 'refresh_token',
              client_id: client.client_id,
            }),
          });
        }
      } catch { /* the local tokens are deleted either way */ }
    }
    await db.updateConnection({
      tokens_enc: null, pending_enc: null, token_expires_at: null, connected_at: null, last_error: null,
    });
  }

  // ── Status for the Settings screen ──────────────────────────────────────────

  async function status() {
    if (!configured) {
      return {
        state: 'not_configured',
        message: `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not set on the server.`,
      };
    }
    let row;
    try {
      row = await db.getConnection();
      if (row?.tokens_enc) vault.open(row.tokens_enc);
    } catch (err) {
      return { state: 'error', message: err.message };
    }
    if (row?.tokens_enc) {
      return {
        state: 'connected',
        message: 'Connected.',
        connectedAt: row.connected_at,
        server: new URL(row.mcp_url).host,
      };
    }
    // "lapsed": it was connected and Coros stopped accepting the sign-in, as opposed to never
    // connected or disconnected on purpose (which clears connected_at).
    return { state: 'disconnected', message: row?.last_error || 'Not connected yet.', lapsed: Boolean(row?.connected_at) };
  }

  return { configured, redirectUri, begin, finish, getAccessToken, forceRefresh, getMcpUrl, disconnect, status };
}
