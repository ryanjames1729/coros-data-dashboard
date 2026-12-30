// Storage. Supabase in production; a throwaway in-memory stand-in when it is not configured,
// so the app still starts and Settings can say what is missing.
//
// The Supabase key used here is the secret (service role) key. It never leaves the server.
//
// Both versions offer the same functions:
//   check()                      is storage reachable and set up?
//   getSetting(key)              a saved value, or null
//   setSetting(key, value)
//   getConnection()              the one Coros connection row, or null
//   updateConnection(patch)      create or change that row; only the given columns change
//   saveRawResponse(row)         keep a Coros response exactly as received

import { createClient } from '@supabase/supabase-js';

export function createDb(env = process.env) {
  const url = (env.SUPABASE_URL || '').trim();
  const key = (env.SUPABASE_SERVICE_KEY || '').trim();
  if (!url || !key) return createMemoryDb();

  const problem = supabaseUrlProblem(url);
  if (problem) return createUnavailableDb(problem);

  return createSupabaseDb(createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }));
}

// Catches the common mix-up of pasting the Supabase dashboard address instead of the
// project URL. Returns what to fix, or null if the address looks like a project URL.
export function supabaseUrlProblem(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return 'SUPABASE_URL is not a web address. It should look like https://your-project-ref.supabase.co';
  }
  const dashboard = url.hostname === 'supabase.com' || url.hostname === 'app.supabase.com';
  if (dashboard) {
    const ref = url.pathname.match(/\/project\/([a-z0-9]+)/i);
    return 'SUPABASE_URL is the Supabase dashboard address, not the project URL. Set it to '
      + (ref ? `https://${ref[1]}.supabase.co` : 'https://your-project-ref.supabase.co (the ref is in the dashboard address after /project/)');
  }
  return null;
}

// Keeps a Supabase reply from flooding the logs or the screen. A web page in place of data
// means the address is wrong.
function describe(message = '') {
  const text = String(message);
  if (/<!doctype|<html|<body/i.test(text)) {
    return 'Supabase sent back a web page instead of data. Check that SUPABASE_URL is the project URL '
      + '(https://your-project-ref.supabase.co), not the dashboard address.';
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

// Storage that is configured wrongly: says why, and refuses to pretend to save anything.
export function createUnavailableDb(message) {
  const fail = async () => { throw new Error(message); };
  return {
    kind: 'unavailable',
    async check() { return { state: 'error', message }; },
    getSetting: fail,
    setSetting: fail,
    getConnection: fail,
    updateConnection: fail,
    saveRawResponse: fail,
  };
}

export function createMemoryDb() {
  const settings = new Map();
  let connection = null;
  const rawResponses = [];

  return {
    kind: 'memory',
    rawResponses,   // read by tests

    async check() {
      return {
        state: 'not_configured',
        message: 'SUPABASE_URL and SUPABASE_SERVICE_KEY are not set, so nothing is being saved.',
      };
    },

    async getSetting(key) {
      return settings.has(key) ? structuredClone(settings.get(key)) : null;
    },
    async setSetting(key, value) {
      settings.set(key, structuredClone(value));
    },

    async getConnection() {
      return connection ? { ...connection } : null;
    },
    async updateConnection(patch) {
      connection = { id: 1, ...connection, ...patch, updated_at: new Date().toISOString() };
    },

    async saveRawResponse({ tool, args = {}, isError = false, body }) {
      rawResponses.push(structuredClone({ tool, args, is_error: isError, body, fetched_at: new Date().toISOString() }));
    },
  };
}

export function createSupabaseDb(client) {
  // Supabase reports failures in the reply instead of throwing; turn them into errors.
  const done = ({ data, error }, what) => {
    if (error) throw new Error(`Supabase could not ${what}: ${describe(error.message)}`);
    return data;
  };

  return {
    kind: 'supabase',

    // Confirms the project is reachable and the tables from supabase/schema.sql exist.
    async check() {
      try {
        for (const [table, column] of [['settings', 'key'], ['coros_connection', 'id'], ['raw_responses', 'id']]) {
          const { error } = await client.from(table).select(column).limit(1);
          if (!error) continue;
          if (error.code === '42P01' || error.code === 'PGRST205') {
            return {
              state: 'needs_schema',
              message: `Connected, but the ${table} table is missing. Run supabase/schema.sql in the Supabase SQL editor.`,
            };
          }
          return { state: 'error', message: `Supabase answered with an error: ${describe(error.message)}` };
        }
        return { state: 'connected', message: 'Connected.' };
      } catch (err) {
        return { state: 'error', message: `Could not reach Supabase: ${describe(err.message)}` };
      }
    },

    async getSetting(key) {
      const row = done(await client.from('settings').select('value').eq('key', key).maybeSingle(), 'read a setting');
      return row ? row.value : null;
    },
    async setSetting(key, value) {
      done(await client.from('settings')
        .upsert({ key, value, updated_at: new Date().toISOString() }), 'save a setting');
    },

    async getConnection() {
      return done(await client.from('coros_connection').select('*').eq('id', 1).maybeSingle(),
        'read the Coros connection');
    },
    async updateConnection(patch) {
      done(await client.from('coros_connection')
        .upsert({ id: 1, ...patch, updated_at: new Date().toISOString() }), 'save the Coros connection');
    },

    async saveRawResponse({ tool, args = {}, isError = false, body }) {
      done(await client.from('raw_responses').insert({ tool, args, is_error: isError, body }),
        'save a Coros response');
    },
  };
}
