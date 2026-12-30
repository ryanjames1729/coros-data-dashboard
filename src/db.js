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
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_KEY;
  if (!url || !key) return createMemoryDb();
  return createSupabaseDb(createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }));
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
    if (error) throw new Error(`Supabase could not ${what}: ${error.message}`);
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
          return { state: 'error', message: `Supabase answered with an error: ${error.message}` };
        }
        return { state: 'connected', message: 'Connected.' };
      } catch (err) {
        return { state: 'error', message: `Could not reach Supabase: ${err.message}` };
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
