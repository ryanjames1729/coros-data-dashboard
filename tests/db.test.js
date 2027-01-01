import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createMemoryDb, createSupabaseDb, supabaseUrlProblem } from '../src/db.js';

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

// ── Activities and daily values, through a small stand-in for Supabase ──────
//
// It keeps rows in memory and understands the handful of query steps the app uses. Like
// Supabase, a bulk upsert writes every column named in ANY of its rows to ALL of them, so a
// row lacking a column would have it blanked: the test below checks the app prevents that.

function memorySupabase() {
  const tables = { activities: [], daily_metrics: [], raw_responses: [], settings: [] };
  const keys = { activities: 'label_id', daily_metrics: 'day', raw_responses: 'id', settings: 'key' };
  const log = [];

  const from = table => {
    const q = { table, action: 'select', filters: [], orders: [], rows: null, limitTo: null, window: null, single: false, returning: false };
    const test = row => q.filters.every(filter => filter(row));
    const api = {
      select() { if (q.action !== 'select') q.returning = true; return api; },
      insert(row) { q.action = 'insert'; q.rows = [row]; return api; },
      upsert(rows) { q.action = 'upsert'; q.rows = Array.isArray(rows) ? rows : [rows]; return api; },
      update(patch) { q.action = 'update'; q.patch = patch; return api; },
      delete() { q.action = 'delete'; return api; },
      eq(column, value) { q.filters.push(row => row[column] === value); return api; },
      in(column, values) { q.filters.push(row => values.includes(row[column])); return api; },
      is(column, value) { q.filters.push(row => (row[column] ?? null) === value); return api; },
      lt(column, value) { q.filters.push(row => row[column] < value); return api; },
      gte(column, value) { q.filters.push(row => row[column] >= value); return api; },
      lte(column, value) { q.filters.push(row => row[column] <= value); return api; },
      not(column, operator, value) {
        assert.equal(operator, 'in');
        const list = value.slice(1, -1).split(',').map(item => item.replace(/^"|"$/g, ''));
        q.filters.push(row => !list.includes(row[column]));
        return api;
      },
      order(column, { ascending = true } = {}) { q.orders.push([column, ascending]); return api; },
      limit(count) { q.limitTo = count; return api; },
      range(first, last) { q.window = [first, last]; return api; },
      maybeSingle() { q.single = true; return api; },
      then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
    };

    function run() {
      const rows = tables[table];
      const key = keys[table];
      log.push({ table, action: q.action, count: q.rows ? q.rows.length : undefined });
      if (q.action === 'insert') {
        rows.push({ id: rows.length + 1, fetched_at: new Date().toISOString(), ...structuredClone(q.rows[0]) });
        return { data: null, error: null };
      }
      if (q.action === 'upsert') {
        const columns = [...new Set(q.rows.flatMap(Object.keys))];
        for (const incoming of q.rows) {
          const full = Object.fromEntries(columns.map(column => [column, incoming[column] ?? null]));
          const existing = rows.find(row => row[key] === incoming[key]);
          if (existing) Object.assign(existing, full);
          else rows.push(table === 'activities' ? { summary_tries: 0, summary_at: null, ...full } : full);
        }
        return { data: null, error: null };
      }
      if (q.action === 'update') {
        rows.filter(test).forEach(row => Object.assign(row, q.patch));
        return { data: null, error: null };
      }
      if (q.action === 'delete') {
        const gone = rows.filter(test);
        tables[table] = rows.filter(row => !gone.includes(row));
        return { data: q.returning ? gone : null, error: null };
      }
      let found = rows.filter(test);
      for (const [column, ascending] of [...q.orders].reverse()) {
        found = [...found].sort((a, b) => (a[column] === b[column] ? 0 : (a[column] < b[column] ? -1 : 1)) * (ascending ? 1 : -1));
      }
      if (q.window) found = found.slice(q.window[0], q.window[1] + 1);
      if (q.limitTo !== null) found = found.slice(0, q.limitTo);
      return { data: q.single ? (found[0] ?? null) : structuredClone(found), error: null };
    }
    return api;
  };
  return { from, tables: () => tables, log };
}

const activity = (id, day, extra = {}) => ({
  label_id: id, sport_type: 100, sport_name: 'Outdoor Run', local_date: day, start_ts: 1, end_ts: 2,
  duration_s: 1800, distance_m: 5000, avg_hr: 140, calories: 300, location: 'Riverside Run', ...extra,
});

for (const [kind, make] of [['memory', () => createMemoryDb()], ['Supabase', () => createSupabaseDb(memorySupabase())]]) {
  test(`${kind}: saving the same activities twice adds them once, and says how many were new`, async () => {
    const db = make();
    assert.deepEqual(await db.upsertActivities([activity('11', '2030-03-01'), activity('12', '2030-03-02')]), { added: 2 });
    assert.deepEqual(await db.upsertActivities([activity('12', '2030-03-02'), activity('13', '2030-03-03')]), { added: 1 });
    assert.equal((await db.stats()).activities.total, 3);
  });

  test(`${kind}: refreshing an activity from the list keeps the summary already fetched`, async () => {
    const db = make();
    await db.upsertActivities([activity('11', '2030-03-01')]);
    await db.saveActivitySummary('11', { training_load: 88, summary: { 'Training Load': '88' } });
    await db.upsertActivities([activity('11', '2030-03-01', { calories: 333 })]);
    assert.deepEqual(await db.activitiesNeedingSummary(10), []);
    assert.equal((await db.stats()).activities.withSummary, 1);
  });

  test(`${kind}: activities waiting for a summary come newest first, and give up after repeated failures`, async () => {
    const db = make();
    await db.upsertActivities([
      activity('11', '2030-03-01'), activity('12', '2030-03-05', { start_ts: 10 }),
      activity('13', '2030-03-05', { start_ts: 20 }), activity('14', '2030-03-03'),
    ]);
    assert.deepEqual((await db.activitiesNeedingSummary(3)).map(row => row.label_id), ['13', '12', '14']);
    for (let tries = 0; tries < 3; tries += 1) await db.noteSummaryFailure('13');
    assert.deepEqual((await db.activitiesNeedingSummary(3)).map(row => row.label_id), ['12', '14', '11']);
  });

  test(`${kind}: removing deleted activities touches only the days asked about`, async () => {
    const db = make();
    await db.upsertActivities([
      activity('11', '2030-02-27'), activity('12', '2030-03-01'), activity('13', '2030-03-02'), activity('14', '2030-03-08'),
    ]);
    assert.equal(await db.removeActivitiesMissing('2030-03-01', '2030-03-07', ['12']), 1);
    assert.equal(await db.removeActivitiesMissing('2030-03-01', '2030-03-07', ['12']), 0);
    assert.equal((await db.stats()).activities.total, 3);
    assert.equal(await db.removeActivitiesMissing('2030-03-08', '2030-03-08', []), 1, 'an empty day clears that day');
    assert.equal((await db.stats()).activities.total, 2);
  });

  test(`${kind}: daily values from different sources fill one row without blanking each other`, async () => {
    const db = make();
    await db.upsertDaily([{ day: '2030-03-01', steps: 9000, hr_min: 47 }, { day: '2030-03-02', steps: 4000, hr_min: 49 }]);
    await db.upsertDaily([{ day: '2030-03-01', hrv_avg: 61 }]);
    // Rows with different columns in one go: the resting heart rate exists for one day only.
    await db.upsertDaily([{ day: '2030-03-02', resting_hr: 52 }, { day: '2030-03-01', recovery_pct: 90 }]);

    const rows = kind === 'memory' ? [...db.daily.values()] : null;
    const stats = await db.stats();
    assert.deepEqual(stats.daily, { days: 2, firstDay: '2030-03-01', lastDay: '2030-03-02' });
    if (rows) {
      assert.deepEqual(rows.find(row => row.day === '2030-03-01'),
        { day: '2030-03-01', steps: 9000, hr_min: 47, hrv_avg: 61, recovery_pct: 90 });
    }
  });

  test(`${kind}: daily values are listed oldest first, from a given day on`, async () => {
    const db = make();
    await db.upsertDaily([{ day: '2030-03-03', hrv_avg: 58 }, { day: '2030-03-01', hrv_avg: 61 }, { day: '2030-03-02', test_rhr: 50 }]);
    assert.deepEqual((await db.listDaily()).map(row => row.day), ['2030-03-01', '2030-03-02', '2030-03-03']);
    const later = await db.listDaily({ from: '2030-03-02' });
    assert.deepEqual(later.map(row => row.day), ['2030-03-02', '2030-03-03']);
    assert.equal(later[0].test_rhr, 50);
    assert.equal(later[1].hrv_avg, 58);
  });

  test(`${kind}: activities are listed oldest first, from a given day on`, async () => {
    const db = make();
    await db.upsertActivities([
      activity('13', '2030-03-05', { start_ts: 20 }), activity('11', '2030-03-01'),
      activity('12', '2030-03-05', { start_ts: 10 }), activity('14', '2030-02-20'),
    ]);
    assert.deepEqual((await db.listActivities()).map(row => row.label_id), ['14', '11', '12', '13']);
    assert.deepEqual((await db.listActivities({ from: '2030-03-01' })).map(row => row.label_id), ['11', '12', '13']);
    const [first] = await db.listActivities();
    assert.deepEqual([first.local_date, first.sport_type, first.duration_s], ['2030-02-20', 100, 1800]);
  });

  test(`${kind}: counts for Settings are grouped by month, newest first`, async () => {
    const db = make();
    await db.upsertActivities([
      activity('11', '2030-01-30'), activity('12', '2030-03-01'), activity('13', '2030-03-02'), activity('14', '2029-12-31'),
    ]);
    const { activities } = await db.stats();
    assert.deepEqual(activities.byMonth, [
      { month: '2030-03', count: 2 }, { month: '2030-01', count: 1 }, { month: '2029-12', count: 1 },
    ]);
    assert.deepEqual([activities.firstDay, activities.lastDay], ['2029-12-31', '2030-03-02']);
  });
}

test('Supabase: a mixed batch of daily values is sent in separate requests so no column is blanked', async () => {
  const supabase = memorySupabase();
  const db = createSupabaseDb(supabase);
  await db.upsertDaily([{ day: '2030-03-01', steps: 9000 }, { day: '2030-03-02', steps: 4000 }]);
  await db.upsertDaily([{ day: '2030-03-02', resting_hr: 52 }, { day: '2030-03-01', recovery_pct: 90 }]);

  const rows = supabase.tables().daily_metrics;
  assert.equal(rows.find(row => row.day === '2030-03-01').steps, 9000);
  assert.equal(rows.find(row => row.day === '2030-03-01').recovery_pct, 90);
  assert.equal(rows.find(row => row.day === '2030-03-02').steps, 4000);
  assert.equal(rows.find(row => row.day === '2030-03-02').resting_hr, 52);
  assert.equal(supabase.log.filter(entry => entry.action === 'upsert').length, 3);
});

test('Supabase: counting more activities than one page holds reads every page', async () => {
  const supabase = memorySupabase();
  const db = createSupabaseDb(supabase);
  const many = Array.from({ length: 2300 }, (_, index) => activity(String(100000 + index), '2030-03-01'));
  for (let from = 0; from < many.length; from += 500) await db.upsertActivities(many.slice(from, from + 500));
  assert.equal((await db.stats()).activities.total, 2300);
});

test('Supabase: tidying old responses removes routine ones only', async () => {
  const supabase = memorySupabase();
  const db = createSupabaseDb(supabase);
  await db.saveRawResponse({ tool: 'queryEvoLab', args: {}, body: {} });
  await db.saveRawResponse({ tool: 'querySportRecords', args: {}, body: {}, keep: true });
  const future = new Date(Date.now() + 60_000).toISOString();
  assert.equal(await db.pruneRawResponses(new Date(Date.now() - 60_000).toISOString()), 0);
  assert.equal(await db.pruneRawResponses(future), 1);
  assert.deepEqual(supabase.tables().raw_responses.map(row => row.tool), ['querySportRecords']);
});

// ── What the Supabase version asks for ──────────────────────────────────────

// A stand-in that takes any chain of query calls, notes them, and answers when awaited.
function recordingClient(answer) {
  const calls = [];
  const chain = table => {
    const query = new Proxy({}, {
      get(target, name) {
        if (name === 'then') return (resolve, reject) => Promise.resolve(answer(table, calls)).then(resolve, reject);
        return (...args) => { calls.push([table, name, ...args]); return query; };
      },
    });
    return query;
  };
  return { calls, from: chain };
}

test('daily rows come back with the thresholds the zones are worked out from', async () => {
  const client = recordingClient(() => ({ data: [], error: null }));
  await createSupabaseDb(client).listDaily({ from: '2030-01-01' });
  const [, , columns] = client.calls.find(call => call[1] === 'select');
  for (const column of ['threshold_hr', 'threshold_pace_s', 'hrv_avg', 'load_ratio']) assert.ok(columns.split(', ').includes(column), column);
});

test('run summaries are read for the named sports only, and only where one is stored', async () => {
  const client = recordingClient(() => ({ data: [{ label_id: '1', summary: { lines: [] } }], error: null }));
  const rows = await createSupabaseDb(client).listSummaries({ from: '2030-01-01', sportTypes: [100, 102] });
  assert.deepEqual(rows, [{ label_id: '1', summary: { lines: [] } }]);
  assert.deepEqual(client.calls.find(call => call[1] === 'in'), ['activities', 'in', 'sport_type', [100, 102]]);
  assert.deepEqual(client.calls.find(call => call[1] === 'gte'), ['activities', 'gte', 'local_date', '2030-01-01']);
});

test('a database without the recovery columns yet reads as nothing to show and nothing to fetch', async () => {
  for (const code of ['42703', 'PGRST204']) {
    const db = createSupabaseDb(recordingClient(() => ({ data: null, error: { code, message: 'column activities.recovery does not exist' } })));
    assert.deepEqual(await db.listRecoveries({ from: '2030-01-01' }), []);
    assert.deepEqual(await db.activitiesNeedingDetail(5, '2030-01-01'), []);
    assert.equal(await db.noteDetailFailure('123'), undefined);
  }
  const broken = createSupabaseDb(recordingClient(() => ({ data: null, error: { code: '500', message: 'down' } })));
  await assert.rejects(broken.listRecoveries({ from: '2030-01-01' }), /recovery readings/);
});

test('the stand-in database keeps recovery readings and counts failed tries', async () => {
  const db = createMemoryDb();
  await db.upsertActivities([
    { label_id: '1', sport_type: 100, local_date: '2030-01-05', start_ts: 5 },
    { label_id: '2', sport_type: 100, local_date: '2030-01-06', start_ts: 6 },
    { label_id: '3', sport_type: 200, local_date: '2029-10-01', start_ts: 1 },
  ]);
  assert.deepEqual((await db.activitiesNeedingDetail(5, '2030-01-01')).map(row => row.label_id), ['2', '1'], 'newest first, from the day given');
  await db.saveActivityDetail('2', { recovery: { startHr: 150, oneMinHr: 120, twoMinHr: 110, samples: [150, 149] } });
  await db.saveActivityDetail('1', { recovery: null });
  assert.deepEqual(await db.activitiesNeedingDetail(5, '2030-01-01'), []);
  assert.deepEqual((await db.listRecoveries({ from: '2029-01-01' })).map(row => [row.label_id, row.recovery.startHr]), [['2', 150]]);
  for (let turn = 0; turn < 3; turn += 1) await db.noteDetailFailure('3');
  assert.deepEqual(await db.activitiesNeedingDetail(5, '2029-01-01'), [], 'left alone after three tries');
});

// ── Time in zone ────────────────────────────────────────────────────────────

test('Supabase: the activity list asks for the zone columns, and reads without the ones the database lacks', async () => {
  const row = { label_id: '1', hr_zone_s: [60, 0, 0, 0, 0, 0], zone_read: { verdict: 'agree' } };
  const withColumns = recordingClient(() => ({ data: [row], error: null }));
  assert.deepEqual(await createSupabaseDb(withColumns).listActivities({ from: '2030-01-01' }), [row]);
  const asked = withColumns.calls.find(call => call[1] === 'select')[2].split(', ');
  for (const column of ['hr_zone_s', 'zone_read']) assert.ok(asked.includes(column), column);

  const selectsOf = client => client.calls.filter(call => call[1] === 'select').map(call => call[2].split(', '));
  for (const code of ['42703', 'PGRST204']) {
    // A database with time in zone but not yet the lap-by-lap reading: one refusal, then the list without zone_read.
    const older = recordingClient((table, calls) => {
      const selects = calls.filter(call => call[1] === 'select');
      return selects[selects.length - 1][2].includes('zone_read')
        ? { data: null, error: { code, message: 'column activities.zone_read does not exist' } }
        : { data: [{ label_id: '1', hr_zone_s: [60, 0, 0, 0, 0, 0] }], error: null };
    });
    const olderDb = createSupabaseDb(older);
    assert.deepEqual(await olderDb.listActivities({ from: '2030-01-01' }), [{ label_id: '1', hr_zone_s: [60, 0, 0, 0, 0, 0] }]);
    assert.equal(selectsOf(older).length, 2);
    assert.ok(selectsOf(older)[1].includes('hr_zone_s') && !selectsOf(older)[1].includes('zone_read'));
    await olderDb.listActivities({ from: '2030-01-01' });
    assert.equal(selectsOf(older).length, 3, 'the missing column is not asked for again straight away');
    assert.ok(!selectsOf(older)[2].includes('zone_read'));

    // A database with neither: two refusals, then the list as it was before either column.
    const oldest = recordingClient((table, calls) => {
      const selects = calls.filter(call => call[1] === 'select');
      return selects[selects.length - 1][2].includes('hr_zone_s')
        ? { data: null, error: { code, message: 'column activities.hr_zone_s does not exist' } }
        : { data: [{ label_id: '1' }], error: null };
    });
    const oldestDb = createSupabaseDb(oldest);
    assert.deepEqual(await oldestDb.listActivities({ from: '2030-01-01' }), [{ label_id: '1' }]);
    assert.equal(selectsOf(oldest).length, 3);
    await oldestDb.listActivities({ from: '2030-01-01' });
    assert.equal(selectsOf(oldest).length, 4, 'neither missing column is asked for again straight away');
    assert.ok(!selectsOf(oldest)[3].includes('hr_zone_s') && !selectsOf(oldest)[3].includes('zone_read'));
  }

  const broken = createSupabaseDb(recordingClient(() => ({ data: null, error: { code: '500', message: 'down' } })));
  await assert.rejects(broken.listActivities(), /read activities: down/);
});

test('Supabase: a run\'s zone reading is saved with its time in zone, or left out where the column is missing', async () => {
  const read = { verdict: 'pace_higher', sameShare: 0.3, paceHigherShare: 0.7, hrHigherShare: 0, paceZone: 3, hrZone: 2, paceAt: 3.4, hrAt: 2.6 };
  const saving = recordingClient(() => ({ data: null, error: null }));
  await createSupabaseDb(saving).saveActivityZones('9', [10, 20, 30, 0, 0, 0], read);
  const updates = saving.calls.filter(call => call[1] === 'update');
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0][2].zone_read, read);
  assert.deepEqual(updates[0][2].hr_zone_s, [10, 20, 30, 0, 0, 0]);

  // Not a run, or laps that could not be read: the column is cleared, not left as it was.
  const clearing = recordingClient(() => ({ data: null, error: null }));
  await createSupabaseDb(clearing).saveActivityZones('9', [10, 20, 30, 0, 0, 0]);
  assert.equal(clearing.calls.find(call => call[1] === 'update')[2].zone_read, null);

  for (const code of ['42703', 'PGRST204']) {
    // The update that names zone_read is refused; the time in zone is still saved without it.
    const older = recordingClient((table, calls) => {
      const last = calls.filter(call => call[1] === 'update').pop();
      return last && 'zone_read' in last[2]
        ? { data: null, error: { code, message: 'column activities.zone_read does not exist' } }
        : { data: null, error: null };
    });
    await createSupabaseDb(older).saveActivityZones('9', [10, 20, 30, 0, 0, 0], read);
    const tries = older.calls.filter(call => call[1] === 'update').map(call => call[2]);
    assert.equal(tries.length, 2);
    assert.equal('zone_read' in tries[1], false);
    assert.deepEqual(tries[1].hr_zone_s, [10, 20, 30, 0, 0, 0]);
  }
  const broken = createSupabaseDb(recordingClient(() => ({ data: null, error: { code: '500', message: 'down' } })));
  await assert.rejects(broken.saveActivityZones('9', [10, 20, 30, 0, 0, 0], read), /save time in zone: down/);
});

test('Supabase: a database without the zone columns has nothing to work out and keeps nothing', async () => {
  for (const code of ['42703', 'PGRST204']) {
    const db = createSupabaseDb(recordingClient(() => ({ data: null, error: { code, message: 'column activities.zones_at does not exist' } })));
    assert.deepEqual(await db.activitiesNeedingZones(5), []);
    assert.equal(await db.saveActivityZones('1', [0, 0, 0, 0, 0, 0]), undefined);
    assert.equal(await db.noteLapsFailure('1'), 0);
  }
  const client = recordingClient(() => ({ data: [], error: null }));
  await createSupabaseDb(client).activitiesNeedingZones(5);
  assert.deepEqual(client.calls.filter(call => ['is', 'lt', 'limit'].includes(call[1])),
    [['activities', 'is', 'zones_at', null], ['activities', 'lt', 'laps_tries', 3], ['activities', 'limit', 5]]);
  const columns = client.calls.find(call => call[1] === 'select')[2].split(', ');
  for (const column of ['label_id', 'sport_type', 'local_date', 'duration_s', 'distance_m', 'avg_hr']) assert.ok(columns.includes(column), column);

  const saving = recordingClient(() => ({ data: null, error: null }));
  await createSupabaseDb(saving).saveActivityZones('9', [10, 20, 30, 0, 0, 0]);
  const [, , patch] = saving.calls.find(call => call[1] === 'update');
  assert.deepEqual(patch.hr_zone_s, [10, 20, 30, 0, 0, 0]);
  assert.ok(patch.zones_at);
});

test('the stand-in database keeps time in zone, newest first, and counts failed lap fetches', async () => {
  const db = createMemoryDb();
  await db.upsertActivities([
    { label_id: '1', sport_type: 100, local_date: '2030-01-05', start_ts: 5, duration_s: 1800, avg_hr: 140 },
    { label_id: '2', sport_type: 100, local_date: '2030-01-06', start_ts: 6, duration_s: 3600, avg_hr: 150 },
    { label_id: '3', sport_type: 200, local_date: '2029-02-01', start_ts: 1, duration_s: 900, avg_hr: null },
  ]);
  assert.deepEqual((await db.activitiesNeedingZones(2)).map(row => row.label_id), ['2', '1']);
  assert.deepEqual(Object.keys((await db.activitiesNeedingZones(1))[0]).sort(), ['avg_hr', 'distance_m', 'duration_s', 'label_id', 'local_date', 'sport_type']);
  await db.saveActivityZones('2', [0, 3600, 0, 0, 0, 0]);
  await db.saveActivityZones('1', null);
  assert.deepEqual((await db.activitiesNeedingZones(5)).map(row => row.label_id), ['3'], 'a workout with nothing to count is still done');
  assert.deepEqual((await db.listActivities()).map(row => [row.label_id, row.hr_zone_s]), [['3', null], ['1', null], ['2', [0, 3600, 0, 0, 0, 0]]]);
  assert.deepEqual([await db.noteLapsFailure('3'), await db.noteLapsFailure('3'), await db.noteLapsFailure('3')], [1, 2, 3]);
  assert.deepEqual(await db.activitiesNeedingZones(5), []);
  // Syncing the same workout again keeps what was worked out.
  await db.upsertActivities([{ label_id: '2', sport_type: 100, local_date: '2030-01-06', start_ts: 6, duration_s: 3600, avg_hr: 150 }]);
  assert.deepEqual((await db.getActivity('2')).hr_zone_s, [0, 3600, 0, 0, 0, 0]);
  // A run's lap-by-lap reading is kept beside it and comes back in the list.
  assert.equal((await db.getActivity('2')).zone_read, null);
  await db.saveActivityZones('2', [0, 3600, 0, 0, 0, 0], { verdict: 'agree', sameShare: 1 });
  assert.deepEqual((await db.listActivities()).find(row => row.label_id === '2').zone_read, { verdict: 'agree', sameShare: 1 });
});

// ── Planned workouts ────────────────────────────────────────────────────────

test('the stand-in database keeps plans in day order and gives each its own id', async () => {
  const db = createMemoryDb();
  const later = await db.addPlan({ day: '2030-02-02', sport: 'run', distance_m: 5000, zone: 2, extra: 'dropped' });
  const sooner = await db.addPlan({ day: '2030-02-01', sport: 'climb', duration_s: 3600 });
  assert.deepEqual(later, { id: 1, day: '2030-02-02', sport: 'run', distance_m: 5000, duration_s: null, zone: 2 });
  assert.deepEqual((await db.listPlans()).map(plan => plan.id), [sooner.id, later.id]);
  assert.deepEqual((await db.listPlans({ from: '2030-02-02', to: '2030-02-02' })).map(plan => plan.id), [later.id]);
  assert.deepEqual(await db.updatePlan(later.id, { day: '2030-02-03', sport: 'bike', duration_s: 1800 }),
    { id: later.id, day: '2030-02-03', sport: 'bike', distance_m: null, duration_s: 1800, zone: null });
  assert.equal(await db.updatePlan(99, { day: '2030-02-03', sport: 'bike', duration_s: 1800 }), null);
  assert.equal(await db.getPlan(99), null);
  assert.deepEqual([await db.deletePlan(sooner.id), await db.deletePlan(sooner.id)], [true, false]);
  assert.equal((await db.addPlan({ day: '2030-02-01', sport: 'run', distance_m: 1000 })).id, 3, 'an id is never used twice');
});

test('Supabase: plans are read and written through their own table, by named columns', async () => {
  const stored = { id: 7, day: '2030-02-02', sport: 'run', distance_m: 5000, duration_s: null, zone: 2 };
  const client = recordingClient(() => ({ data: [stored], error: null }));
  const db = createSupabaseDb(client);
  assert.deepEqual(await db.listPlans({ from: '2030-02-01', to: '2030-02-28' }), [stored]);
  assert.ok(client.calls.every(call => call[0] === 'planned_workouts'));
  assert.equal(client.calls.find(call => call[1] === 'select')[2], 'id, day, sport, distance_m, duration_s, zone');
  assert.deepEqual(client.calls.filter(call => ['gte', 'lte'].includes(call[1])).map(call => call.slice(1)), [['gte', 'day', '2030-02-01'], ['lte', 'day', '2030-02-28']]);

  const writer = recordingClient(() => ({ data: stored, error: null }));
  await createSupabaseDb(writer).addPlan({ ...stored, id: 99, note: 'dropped' });
  assert.deepEqual(writer.calls.find(call => call[1] === 'insert')[2], { day: '2030-02-02', sport: 'run', distance_m: 5000, duration_s: null, zone: 2 });
  await createSupabaseDb(writer).updatePlan(7, stored);
  assert.deepEqual(writer.calls.filter(call => call[1] === 'eq').at(-1), ['planned_workouts', 'eq', 'id', 7]);

  const remover = recordingClient(() => ({ data: [{ id: 7 }], error: null }));
  assert.equal(await createSupabaseDb(remover).deletePlan(7), true);
  assert.equal(await createSupabaseDb(recordingClient(() => ({ data: [], error: null }))).deletePlan(7), false);
});

test('Supabase: without the plans table there are no plans, and saving one says to run the schema', async () => {
  for (const code of ['42P01', 'PGRST205']) {
    const db = createSupabaseDb(recordingClient(() => ({ data: null, error: { code, message: 'relation "planned_workouts" does not exist' } })));
    assert.deepEqual(await db.listPlans(), []);
    await assert.rejects(db.addPlan({ day: '2030-02-02', sport: 'run', distance_m: 5000 }), err => err.code === 'needs_schema' && /schema\.sql/.test(err.message));
    await assert.rejects(db.deletePlan(1), err => err.code === 'needs_schema');
    assert.equal((await db.check()).state, 'needs_schema');
  }
  const broken = createSupabaseDb(recordingClient(() => ({ data: null, error: { code: '500', message: 'down' } })));
  await assert.rejects(broken.listPlans(), /down/);
});
