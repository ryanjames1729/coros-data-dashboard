import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createSupabaseDb } from '../src/db.js';

// A stand-in for the Supabase client that answers the one query check() makes.
const fakeClient = answer => ({
  from: () => ({ select: () => ({ limit: async () => (typeof answer === 'function' ? answer() : answer) }) }),
});

test('check reports connected when the settings table answers', async () => {
  const db = createSupabaseDb(fakeClient({ data: [], error: null }));
  assert.equal((await db.check()).state, 'connected');
});

test('check asks for the schema when the tables are missing', async () => {
  for (const code of ['42P01', 'PGRST205']) {
    const result = await createSupabaseDb(fakeClient({ error: { code, message: 'no table' } })).check();
    assert.equal(result.state, 'needs_schema');
    assert.match(result.message, /supabase\/schema\.sql/);
  }
});

test('check reports other Supabase errors and network failures without throwing', async () => {
  const refused = await createSupabaseDb(fakeClient({ error: { code: '401', message: 'Invalid API key' } })).check();
  assert.equal(refused.state, 'error');
  const down = await createSupabaseDb(fakeClient(() => { throw new Error('fetch failed'); })).check();
  assert.equal(down.state, 'error');
  assert.match(down.message, /fetch failed/);
});

test('without Supabase settings the app falls back to the stand-in that saves nothing', async () => {
  const db = createDb({});
  assert.equal(db.kind, 'memory');
  assert.equal((await db.check()).state, 'not_configured');
  assert.equal(createDb({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_KEY: 'k' }).kind, 'supabase');
});
