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
//   pruneRawResponses(before)    drop routine responses older than `before`; history ones stay
//
//   upsertActivities(rows)       add or refresh activities from the Coros list → { added }
//   removeActivitiesMissing(start, end, keepIds)   drop activities Coros no longer lists
//   activitiesNeedingSummary(n)  newest activities whose summary has not been fetched
//   saveActivitySummary(id, patch) / noteSummaryFailure(id)
//   listActivities({ from })     stored activities from that day on, oldest first
//   getActivity(id)              one activity with everything stored about it, or null
//   getLaps(id) / saveLaps(id, data)   an activity's lap response, kept whole
//   saveActivityDetail(id, { recovery })   the recovery heart rate after a workout (null: none)
//   getSummaries(ids)            [{ label_id, summary }] for those activities
//   listSummaries({ from, sportTypes })  [{ label_id, summary }] for those sports from that day on
//   listRecoveries({ from })     [{ label_id, recovery }] for activities with a recovery reading
//   activitiesNeedingDetail(n, from)  newest activities from that day on not yet asked about
//   noteDetailFailure(id)        counts a failed attempt, so one bad answer is not asked for ever
//   (the last three answer with nothing while the database lacks the recovery columns)
//   activitiesNeedingZones(n)    newest activities whose time in heart-rate zone is not worked out
//   saveActivityZones(id, zones, read)  seconds in each zone ([×6], or null for nothing to count), and for a
//                                a run its lap-by-lap zone reading (or null)
//   noteLapsFailure(id)          counts a failed lap fetch → how many so far
//   (these three, and hr_zone_s in listActivities, do nothing while the database lacks the zone columns)
//   listPlans({ from, to })      planned workouts, in day order: { id, day, sport, distance_m, duration_s, zone }
//   getPlan(id) / addPlan(plan) / updatePlan(id, plan) / deletePlan(id)
//   (without the planned_workouts table the list is empty and a write fails with code needs_schema)
//   upsertDaily(rows)            add or refresh per-day values; only the given columns change
//   listDaily({ from })          stored per-day values from that day on, oldest first
//   stats()                      counts for the Settings screen
//
// Dates are text in YYYY-MM-DD form, in the Coros account's own time zone.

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
    pruneRawResponses: fail,
    upsertActivities: fail,
    removeActivitiesMissing: fail,
    activitiesNeedingSummary: fail,
    saveActivitySummary: fail,
    noteSummaryFailure: fail,
    listActivities: fail,
    getActivity: fail,
    getLaps: fail,
    saveLaps: fail,
    saveActivityDetail: fail,
    getSummaries: fail,
    listSummaries: fail,
    listRecoveries: fail,
    activitiesNeedingDetail: fail,
    noteDetailFailure: fail,
    activitiesNeedingZones: fail,
    saveActivityZones: fail,
    noteLapsFailure: fail,
    listPlans: fail,
    getPlan: fail,
    addPlan: fail,
    updatePlan: fail,
    deletePlan: fail,
    upsertDaily: fail,
    listDaily: fail,
    stats: fail,
  };
}

export function createMemoryDb() {
  const settings = new Map();
  let connection = null;
  const rawResponses = [];
  const activities = new Map();   // label_id -> row
  const laps = new Map();         // label_id -> lap response
  const daily = new Map();        // day -> row
  const plans = new Map();        // id -> planned workout
  let nextPlanId = 1;

  return {
    kind: 'memory',
    rawResponses, activities, daily,   // read by tests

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

    async saveRawResponse({ tool, args = {}, isError = false, body, keep = false }) {
      rawResponses.push(structuredClone({
        tool, args, is_error: isError, body, keep, fetched_at: new Date().toISOString(),
      }));
    },
    async pruneRawResponses(before) {
      const kept = rawResponses.filter(row => row.keep || row.fetched_at >= before);
      const removed = rawResponses.length - kept.length;
      rawResponses.splice(0, rawResponses.length, ...kept);
      return removed;
    },

    async upsertActivities(rows) {
      let added = 0;
      for (const row of rows) {
        if (!activities.has(row.label_id)) added += 1;
        activities.set(row.label_id, {
          summary_tries: 0, summary_at: null, recovery: null, detail_at: null, detail_tries: 0,
          hr_zone_s: null, zones_at: null, laps_tries: 0, zone_read: null,
          ...activities.get(row.label_id), ...row,
        });
      }
      return { added };
    },
    async removeActivitiesMissing(start, end, keepIds) {
      let removed = 0;
      for (const [id, row] of activities) {
        if (row.local_date >= start && row.local_date <= end && !keepIds.includes(id)) {
          activities.delete(id);
          laps.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    async activitiesNeedingSummary(limit) {
      return [...activities.values()]
        .filter(row => !row.summary_at && row.summary_tries < MAX_SUMMARY_TRIES)
        .sort(newestFirst).slice(0, limit)
        .map(({ label_id, sport_type }) => ({ label_id, sport_type }));
    },
    async saveActivitySummary(labelId, patch) {
      const row = activities.get(labelId);
      if (row) Object.assign(row, patch, { summary_at: new Date().toISOString() });
    },
    async noteSummaryFailure(labelId) {
      const row = activities.get(labelId);
      if (row) row.summary_tries += 1;
    },

    async listActivities({ from = '0000-00-00' } = {}) {
      return [...activities.values()].filter(row => row.local_date >= from)
        .sort((a, b) => -newestFirst(a, b)).map(row => ({ ...row }));
    },

    async getActivity(labelId) {
      return activities.has(labelId) ? structuredClone(activities.get(labelId)) : null;
    },
    async getLaps(labelId) {
      return laps.has(labelId) ? structuredClone(laps.get(labelId)) : null;
    },
    async saveLaps(labelId, data) {
      laps.set(labelId, structuredClone(data));
    },
    async saveActivityDetail(labelId, { recovery }) {
      const row = activities.get(labelId);
      if (row) Object.assign(row, { recovery: recovery ? structuredClone(recovery) : null, detail_at: new Date().toISOString() });
    },
    async getSummaries(ids) {
      return ids.filter(id => activities.has(id))
        .map(id => ({ label_id: id, summary: structuredClone(activities.get(id).summary ?? null) }));
    },
    async listSummaries({ from = '0000-00-00', sportTypes }) {
      return [...activities.values()]
        .filter(row => row.local_date >= from && sportTypes.includes(row.sport_type) && row.summary)
        .map(row => ({ label_id: row.label_id, summary: structuredClone(row.summary) }));
    },
    async listRecoveries({ from = '0000-00-00' } = {}) {
      return [...activities.values()].filter(row => row.local_date >= from && row.recovery)
        .map(row => ({ label_id: row.label_id, recovery: structuredClone(row.recovery) }));
    },
    async activitiesNeedingDetail(limit, from) {
      return [...activities.values()]
        .filter(row => !row.detail_at && row.detail_tries < MAX_DETAIL_TRIES && row.local_date >= from)
        .sort(newestFirst).slice(0, limit)
        .map(({ label_id, sport_type }) => ({ label_id, sport_type }));
    },
    async noteDetailFailure(labelId) {
      const row = activities.get(labelId);
      if (row) row.detail_tries += 1;
    },
    async listPlans({ from = '0001-01-01', to = '9999-12-31' } = {}) {
      return [...plans.values()].filter(plan => plan.day >= from && plan.day <= to)
        .sort((a, b) => (a.day === b.day ? a.id - b.id : (a.day < b.day ? -1 : 1))).map(plan => ({ ...plan }));
    },
    async getPlan(id) {
      return plans.has(id) ? { ...plans.get(id) } : null;
    },
    async addPlan(plan) {
      const row = { id: nextPlanId, ...pickPlan(plan) };
      nextPlanId += 1;
      plans.set(row.id, row);
      return { ...row };
    },
    async updatePlan(id, plan) {
      if (!plans.has(id)) return null;
      plans.set(id, { id, ...pickPlan(plan) });
      return { ...plans.get(id) };
    },
    async deletePlan(id) {
      return plans.delete(id);
    },
    async activitiesNeedingZones(limit) {
      return [...activities.values()]
        .filter(row => !row.zones_at && row.laps_tries < MAX_LAPS_TRIES)
        .sort(newestFirst).slice(0, limit)
        .map(({ label_id, sport_type, local_date, duration_s, distance_m, avg_hr }) => ({ label_id, sport_type, local_date, duration_s, distance_m, avg_hr }));
    },
    async saveActivityZones(labelId, zones, read = null) {
      const row = activities.get(labelId);
      if (row) Object.assign(row, { hr_zone_s: zones ? [...zones] : null, zone_read: read ? { ...read } : null, zones_at: new Date().toISOString() });
    },
    async noteLapsFailure(labelId) {
      const row = activities.get(labelId);
      if (!row) return 0;
      row.laps_tries += 1;
      return row.laps_tries;
    },

    async upsertDaily(rows) {
      for (const row of rows) daily.set(row.day, { ...daily.get(row.day), ...row });
    },
    async listDaily({ from = '0000-00-00' } = {}) {
      return [...daily.values()].filter(row => row.day >= from)
        .sort((a, b) => (a.day < b.day ? -1 : 1)).map(row => ({ ...row }));
    },

    async stats() {
      return summarizeStats([...activities.values()], [...daily.keys()].sort());
    },
  };
}

// An activity's summary is asked for at most this many times before it is left alone.
export const MAX_SUMMARY_TRIES = 3;
export const MAX_DETAIL_TRIES = 3;
export const MAX_LAPS_TRIES = 3;
const ZONE_COLUMNS_RECHECK_MS = 10 * 60_000;
const MISSING_TABLE = ['42P01', 'PGRST205'];     // Postgres's and the API's codes for "no such table"
const PLAN_COLUMNS = 'id, day, sport, distance_m, duration_s, zone';
const pickPlan = ({ day, sport, distance_m = null, duration_s = null, zone = null }) => ({ day, sport, distance_m, duration_s, zone });
const MISSING_COLUMN = ['42703', 'PGRST204'];   // Postgres's and the API's codes for "no such column"

const newestFirst = (a, b) => (a.local_date === b.local_date
  ? (b.start_ts || 0) - (a.start_ts || 0)
  : (a.local_date < b.local_date ? 1 : -1));

function summarizeStats(activityRows, sortedDays) {
  const months = new Map();
  let first = null;
  let last = null;
  let withSummary = 0;
  for (const row of activityRows) {
    const month = row.local_date.slice(0, 7);
    months.set(month, (months.get(month) || 0) + 1);
    if (!first || row.local_date < first) first = row.local_date;
    if (!last || row.local_date > last) last = row.local_date;
    if (row.summary_at) withSummary += 1;
  }
  return {
    activities: {
      total: activityRows.length,
      withSummary,
      firstDay: first,
      lastDay: last,
      byMonth: [...months].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([month, count]) => ({ month, count })),
    },
    daily: {
      days: sortedDays.length,
      firstDay: sortedDays[0] || null,
      lastDay: sortedDays[sortedDays.length - 1] || null,
    },
  };
}

// Rows sent to Supabase in one request must all carry the same columns, or the columns a row
// lacks would be overwritten with nothing. Group them by the columns they carry.
function byColumns(rows) {
  const groups = new Map();
  for (const row of rows) {
    const signature = Object.keys(row).sort().join(',');
    if (!groups.has(signature)) groups.set(signature, []);
    groups.get(signature).push(row);
  }
  return [...groups.values()];
}

export function createSupabaseDb(client) {
  // Supabase reports failures in the reply instead of throwing; turn them into errors.
  const done = ({ data, error }, what) => {
    if (error) throw Object.assign(new Error(`Supabase could not ${what}: ${describe(error.message)}`), { code: error.code });
    return data;
  };

  let zoneColumnsMissing = 0;       // how many of the newest zone columns this database lacks
  let zoneColumnsRecheckAt = 0;
  const planDone = (reply, what) => {
    if (reply.error && MISSING_TABLE.includes(reply.error.code)) {
      throw Object.assign(new Error('The planned_workouts table is missing. Run supabase/schema.sql in the Supabase SQL editor.'), { code: 'needs_schema' });
    }
    return done(reply, what);
  };

  // Supabase returns at most 1,000 rows per request, so longer lists are read in pages.
  const everyRow = async (table, columns, orderBy, narrow = query => query) => {
    const rows = [];
    for (let from = 0; ; from += 1000) {
      let query = narrow(client.from(table).select(columns));
      for (const column of orderBy) query = query.order(column);
      const page = done(await query.range(from, from + 999), `read ${table}`);
      rows.push(...page);
      if (page.length < 1000) return rows;
    }
  };

  return {
    kind: 'supabase',

    // Confirms the project is reachable and the tables from supabase/schema.sql exist.
    async check() {
      try {
        const tables = [
          ['settings', 'key'], ['coros_connection', 'id'], ['raw_responses', 'keep'],
          ['activities', 'label_id'], ['daily_metrics', 'day'], ['activity_laps', 'label_id'],
          ['planned_workouts', 'id'],
        ];
        for (const [table, column] of tables) {
          const { error } = await client.from(table).select(column).limit(1);
          if (!error) continue;
          // Missing table, or a column added by a later version of the schema.
          if (['42P01', 'PGRST205', '42703', 'PGRST204'].includes(error.code)) {
            return {
              state: 'needs_schema',
              message: `Connected, but the ${table} table is missing or out of date. `
                + 'Run supabase/schema.sql in the Supabase SQL editor.',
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

    async saveRawResponse({ tool, args = {}, isError = false, body, keep = false }) {
      done(await client.from('raw_responses').insert({ tool, args, is_error: isError, body, keep }),
        'save a Coros response');
    },
    async pruneRawResponses(before) {
      const rows = done(await client.from('raw_responses').delete()
        .eq('keep', false).lt('fetched_at', before).select('id'), 'tidy old Coros responses');
      return rows ? rows.length : 0;
    },

    async upsertActivities(rows) {
      if (rows.length === 0) return { added: 0 };
      const ids = rows.map(row => row.label_id);
      const known = done(await client.from('activities').select('label_id').in('label_id', ids),
        'read activities');
      const stamped = rows.map(row => ({ ...row, updated_at: new Date().toISOString() }));
      for (const group of byColumns(stamped)) {
        done(await client.from('activities').upsert(group, { onConflict: 'label_id' }), 'save activities');
      }
      return { added: ids.length - known.length };
    },
    async removeActivitiesMissing(start, end, keepIds) {
      let query = client.from('activities').delete().gte('local_date', start).lte('local_date', end);
      const safeIds = keepIds.filter(id => /^\d+$/.test(id));
      if (safeIds.length > 0) query = query.not('label_id', 'in', `(${safeIds.map(id => `"${id}"`).join(',')})`);
      const rows = done(await query.select('label_id'), 'remove deleted activities');
      return rows ? rows.length : 0;
    },
    async activitiesNeedingSummary(limit) {
      return done(await client.from('activities').select('label_id, sport_type')
        .is('summary_at', null).lt('summary_tries', MAX_SUMMARY_TRIES)
        .order('local_date', { ascending: false }).order('start_ts', { ascending: false })
        .limit(limit), 'read activities');
    },
    async saveActivitySummary(labelId, patch) {
      const now = new Date().toISOString();
      done(await client.from('activities').update({ ...patch, summary_at: now, updated_at: now })
        .eq('label_id', labelId), 'save an activity summary');
    },
    async noteSummaryFailure(labelId) {
      const row = done(await client.from('activities').select('summary_tries').eq('label_id', labelId).maybeSingle(),
        'read an activity');
      if (!row) return;
      done(await client.from('activities').update({ summary_tries: row.summary_tries + 1 })
        .eq('label_id', labelId), 'save an activity');
    },

    async upsertDaily(rows) {
      const stamped = rows.map(row => ({ ...row, updated_at: new Date().toISOString() }));
      for (const group of byColumns(stamped)) {
        done(await client.from('daily_metrics').upsert(group, { onConflict: 'day' }), 'save daily values');
      }
    },

    // The zone columns are asked for too. A database that has not had them added yet answers
    // "no such column"; the list is then read with the ones it has (first without zone_read,
    // then without either), and the fuller list is tried again later, not on every screen.
    async listActivities({ from = '0001-01-01' } = {}) {
      const columns = 'label_id, sport_type, sport_name, local_date, start_ts, duration_s, distance_m, avg_hr, calories, location, '
        + 'training_load, elev_gain_m';
      const lists = [`${columns}, hr_zone_s, zone_read`, `${columns}, hr_zone_s`, columns];
      if (Date.now() >= zoneColumnsRecheckAt) zoneColumnsMissing = 0;
      for (let skip = zoneColumnsMissing; ; skip += 1) {
        try {
          return await everyRow('activities', lists[skip], ['local_date', 'start_ts', 'label_id'], query => query.gte('local_date', from));
        } catch (err) {
          if (!MISSING_COLUMN.includes(err.code) || skip === lists.length - 1) throw err;
          zoneColumnsMissing = skip + 1;
          zoneColumnsRecheckAt = Date.now() + ZONE_COLUMNS_RECHECK_MS;
        }
      }
    },

    async getActivity(labelId) {
      return done(await client.from('activities').select('*').eq('label_id', labelId).maybeSingle(), 'read an activity');
    },
    async getLaps(labelId) {
      const row = done(await client.from('activity_laps').select('data').eq('label_id', labelId).maybeSingle(),
        'read laps');
      return row ? row.data : null;
    },
    async saveLaps(labelId, data) {
      done(await client.from('activity_laps')
        .upsert({ label_id: labelId, data, fetched_at: new Date().toISOString() }, { onConflict: 'label_id' }), 'save laps');
    },
    async saveActivityDetail(labelId, { recovery }) {
      const now = new Date().toISOString();
      done(await client.from('activities').update({ recovery: recovery ?? null, detail_at: now, updated_at: now })
        .eq('label_id', labelId), 'save a recovery reading');
    },
    async getSummaries(ids) {
      const safeIds = ids.filter(id => /^\d+$/.test(id));
      if (safeIds.length === 0) return [];
      return done(await client.from('activities').select('label_id, summary').in('label_id', safeIds), 'read activity summaries');
    },
    async listSummaries({ from = '0001-01-01', sportTypes }) {
      return everyRow('activities', 'label_id, summary', ['local_date', 'label_id'],
        query => query.gte('local_date', from).in('sport_type', sportTypes).not('summary', 'is', null));
    },
    // The next three use the recovery columns. A database that has not had them added yet
    // answers "no such column"; that is read as "nothing yet", never as a failure.
    async listRecoveries({ from = '0001-01-01' } = {}) {
      const rows = [];
      for (let start = 0; ; start += 1000) {
        const { data, error } = await client.from('activities').select('label_id, recovery')
          .gte('local_date', from).not('recovery', 'is', null).order('local_date').order('label_id').range(start, start + 999);
        if (error && MISSING_COLUMN.includes(error.code)) return [];
        done({ data, error }, 'read recovery readings');
        rows.push(...data);
        if (data.length < 1000) return rows;
      }
    },
    async activitiesNeedingDetail(limit, from) {
      const { data, error } = await client.from('activities').select('label_id, sport_type')
        .is('detail_at', null).lt('detail_tries', MAX_DETAIL_TRIES).gte('local_date', from)
        .order('local_date', { ascending: false }).order('start_ts', { ascending: false }).limit(limit);
      if (error && MISSING_COLUMN.includes(error.code)) return [];
      return done({ data, error }, 'read activities');
    },
    // Planned workouts have a table of their own. Until it exists there are simply no plans,
    // and saving one says what to do.
    async listPlans({ from = '0001-01-01', to = '9999-12-31' } = {}) {
      try {
        return await everyRow('planned_workouts', PLAN_COLUMNS, ['day', 'id'], query => query.gte('day', from).lte('day', to));
      } catch (err) {
        if (MISSING_TABLE.includes(err.code)) return [];
        throw err;
      }
    },
    async getPlan(id) {
      return planDone(await client.from('planned_workouts').select(PLAN_COLUMNS).eq('id', id).maybeSingle(), 'read a plan');
    },
    async addPlan(plan) {
      return planDone(await client.from('planned_workouts').insert(pickPlan(plan)).select(PLAN_COLUMNS).single(), 'save a plan');
    },
    async updatePlan(id, plan) {
      return planDone(await client.from('planned_workouts')
        .update({ ...pickPlan(plan), updated_at: new Date().toISOString() }).eq('id', id).select(PLAN_COLUMNS).maybeSingle(), 'save a plan');
    },
    async deletePlan(id) {
      const rows = planDone(await client.from('planned_workouts').delete().eq('id', id).select('id'), 'delete a plan');
      return Array.isArray(rows) && rows.length > 0;
    },
    async activitiesNeedingZones(limit) {
      const { data, error } = await client.from('activities').select('label_id, sport_type, local_date, duration_s, distance_m, avg_hr')
        .is('zones_at', null).lt('laps_tries', MAX_LAPS_TRIES)
        .order('local_date', { ascending: false }).order('start_ts', { ascending: false }).limit(limit);
      if (error && MISSING_COLUMN.includes(error.code)) return [];
      return done({ data, error }, 'read activities');
    },
    async saveActivityZones(labelId, zones, read = null) {
      const now = new Date().toISOString();
      const patch = { hr_zone_s: zones ?? null, zones_at: now, updated_at: now };
      let { error } = await client.from('activities').update({ ...patch, zone_read: read ?? null }).eq('label_id', labelId);
      // A database with the time-in-zone columns but not yet the reading's: keep what it can hold.
      if (error && MISSING_COLUMN.includes(error.code)) ({ error } = await client.from('activities').update(patch).eq('label_id', labelId));
      if (error && MISSING_COLUMN.includes(error.code)) return;
      done({ data: null, error }, 'save time in zone');
    },
    async noteLapsFailure(labelId) {
      const { data, error } = await client.from('activities').select('laps_tries').eq('label_id', labelId).maybeSingle();
      if (error && MISSING_COLUMN.includes(error.code)) return 0;
      const row = done({ data, error }, 'read an activity');
      if (!row) return 0;
      done(await client.from('activities').update({ laps_tries: row.laps_tries + 1 }).eq('label_id', labelId), 'save an activity');
      return row.laps_tries + 1;
    },
    async noteDetailFailure(labelId) {
      const { data, error } = await client.from('activities').select('detail_tries').eq('label_id', labelId).maybeSingle();
      if (error && MISSING_COLUMN.includes(error.code)) return;
      const row = done({ data, error }, 'read an activity');
      if (!row) return;
      done(await client.from('activities').update({ detail_tries: row.detail_tries + 1 }).eq('label_id', labelId), 'save an activity');
    },

    async listDaily({ from = '0001-01-01' } = {}) {
      return everyRow('daily_metrics',
        'day, hrv_avg, test_rhr, sleep_asleep_min, sleep_total_min, stress_avg, load_7d, load_6w, load_ratio, threshold_hr, threshold_pace_s',
        ['day'], query => query.gte('day', from));
    },

    async stats() {
      const activityRows = await everyRow('activities', 'label_id, local_date, summary_at', ['label_id']);
      const days = await everyRow('daily_metrics', 'day', ['day']);
      return summarizeStats(activityRows, days.map(row => row.day));
    },
  };
}
