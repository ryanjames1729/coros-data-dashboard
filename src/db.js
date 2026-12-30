// Storage. Supabase in production; a throwaway in-memory stand-in when it is not configured,
// so the app still starts and Settings can say what is missing.
//
// The Supabase key used here is the secret (service role) key. It never leaves the server.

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
  return {
    kind: 'memory',
    async check() {
      return {
        state: 'not_configured',
        message: 'SUPABASE_URL and SUPABASE_SERVICE_KEY are not set, so nothing is being saved.',
      };
    },
  };
}

export function createSupabaseDb(client) {
  return {
    kind: 'supabase',

    // Confirms the project is reachable and the tables from supabase/schema.sql exist.
    async check() {
      try {
        const { error } = await client.from('settings').select('key').limit(1);
        if (!error) return { state: 'connected', message: 'Connected.' };
        if (error.code === '42P01' || error.code === 'PGRST205') {
          return {
            state: 'needs_schema',
            message: 'Connected, but the tables are missing. Run supabase/schema.sql in the Supabase SQL editor.',
          };
        }
        return { state: 'error', message: `Supabase answered with an error: ${error.message}` };
      } catch (err) {
        return { state: 'error', message: `Could not reach Supabase: ${err.message}` };
      }
    },
  };
}
