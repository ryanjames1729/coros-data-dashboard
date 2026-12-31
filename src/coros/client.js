// The only file that talks to Coros for data.
//
// Three rules it enforces on every call:
//   1. Read-only. A tool that is not on the list below is refused before anything is sent.
//      The Coros sign-in grants write access too (there is no read-only scope), so this
//      list is what keeps the app from changing anything in the account.
//   2. Polite. Calls are spaced out, as the COROS developer guide asks.
//   3. Nothing is thrown away. Every response is saved exactly as received, so it can be
//      parsed again if Coros changes a format.

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

export const READ_ONLY_TOOLS = Object.freeze([
  'queryUserInfo',
  'queryDevices',
  'querySportRecords',
  'queryActivitySummary',
  'queryActivityDetail',
  'queryActivityLapData',
  'queryCustomActivityLapData',
  'queryDailyHealthData',
  'querySleepOverview',
  'querySleepHrv',
  'queryStressTimeSeries',
  'queryEvoLab',
]);

const allowed = new Set(READ_ONLY_TOOLS);

export class ToolNotAllowedError extends Error {
  constructor(tool) {
    super(`"${tool}" is not on this app's list of read-only Coros tools, so it was not called.`);
    this.code = 'tool_not_allowed';
  }
}

export class CorosToolError extends Error {
  constructor(tool, message) {
    super(`Coros reported a problem with ${tool}: ${message}`);
    this.code = 'coros_tool_error';
  }
}

// The text Coros sent back, whatever the mix of content blocks.
export const textOf = result => (result?.content || [])
  .filter(block => block.type === 'text').map(block => block.text).join('\n');

// Coros's activity list gives each workout's start coordinates, which is often home. Nothing
// here uses them, so they are taken out of a response before it is stored.
export function withoutCoordinates(result) {
  return JSON.parse(JSON.stringify(result ?? null).replace(/(Start Coordinates:)[^\\"]*/gi, '$1 not stored'));
}

export function createCorosClient({
  auth,
  db,
  fetchFn = fetch,
  minGapMs = 1000,
  now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  let lastCallAt = 0;

  async function pace() {
    const wait = lastCallAt + minGapMs - now();
    if (wait > 0) await sleep(wait);
    lastCallAt = now();
  }

  // Opens a connection for a batch of calls. Always close() it afterwards.
  async function open() {
    const url = await auth.getMcpUrl();
    let tokenInUse;
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      fetch: fetchFn,
      authProvider: {
        token: async () => (tokenInUse = await auth.getAccessToken()),
        // Coros answered 401: refresh once. The library then retries the request once.
        onUnauthorized: async () => { await auth.forceRefresh(tokenInUse); },
      },
    });
    const client = new Client({ name: 'training-dashboard', version: '1.0.0' });
    await client.connect(transport);

    return {
      async listTools() {
        const tools = [];
        let cursor;
        do {
          await pace();
          const page = await client.listTools(cursor ? { cursor } : undefined);
          tools.push(...page.tools);
          cursor = page.nextCursor;
        } while (cursor);
        return tools;
      },

      // `keep` marks a response that is kept for good (the one-off history load); routine
      // hourly responses are tidied away after a couple of weeks.
      async callTool(name, args = {}, { keep = false } = {}) {
        if (!allowed.has(name)) throw new ToolNotAllowedError(name);
        await pace();
        const result = await client.callTool({ name, arguments: args });
        await db.saveRawResponse({ tool: name, args, isError: Boolean(result.isError), body: withoutCoordinates(result), keep });
        if (result.isError) throw new CorosToolError(name, textOf(result) || 'no details given');
        return result;
      },

      async close() {
        try { await client.close(); } catch { /* nothing useful to do if closing fails */ }
      },
    };
  }

  // Runs `work` with an open connection and closes it whatever happens.
  async function withSession(work) {
    const session = await open();
    try {
      return await work(session);
    } finally {
      await session.close();
    }
  }

  return { open, withSession };
}
