import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createSupabaseDb, supabaseUrlProblem } from '../src/db.js';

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

test('the Supabase dashboard address in place of the project URL is caught, with the value to use', async () => {
  const dashboard = 'https://supabase.com/dashboard/project/abcdefghijklmnop/settings/api';
  assert.match(supabaseUrlProblem(dashboard), /Set it to https:\/\/abcdefghijklmnop\.supabase\.co$/);
  assert.match(supabaseUrlProblem('https://supabase.com/dashboard'), /your-project-ref/);
  assert.match(supabaseUrlProblem('abcdefghijklmnop'), /not a web address/);
  assert.equal(supabaseUrlProblem('https://abcdefghijklmnop.supabase.co'), null);
  assert.equal(supabaseUrlProblem('https://db.example.org'), null, 'self-hosted and custom domains are allowed');

  const db = createDb({ SUPABASE_URL: dashboard, SUPABASE_SERVICE_KEY: 'k' });
  assert.equal(db.kind, 'unavailable');
  const check = await db.check();
  assert.equal(check.state, 'error');
  assert.match(check.message, /abcdefghijklmnop\.supabase\.co/);
  await assert.rejects(db.getSetting('x'), /dashboard address/);
  await assert.rejects(db.updateConnection({}), /dashboard address/);
});

test('a web page or a very long reply from Supabase is summarised, not passed on whole', async () => {
  const page = '<!DOCTYPE html><html><body>' + 'x'.repeat(50_000) + '</body></html>';
  const html = await createSupabaseDb(fakeClient({ error: { message: page } })).check();
  assert.equal(html.state, 'error');
  assert.match(html.message, /web page instead of data/);
  assert.ok(html.message.length < 300);

  const long = await createSupabaseDb(fakeClient({ error: { message: 'y'.repeat(5000) } })).check();
  assert.ok(long.message.length < 400);

  const reading = createSupabaseDb({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ error: { message: page } }) }) }) }),
  });
  await assert.rejects(reading.getSetting('x'), err => /web page instead of data/.test(err.message) && err.message.length < 400);
});
