// When an alert email is due, what it says, and how it is handed to the job that sends it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createDb } from '../src/db.js';
import { addDays } from '../src/metrics.js';
import { statusFor } from '../src/status.js';
import { createAlerts, composeAlert, composeTest, STALE_AFTER_MS, OUTBOX_LIMIT } from '../src/alerts.js';

const status = (level, day = '2030-06-30', extra = {}) => ({
  day, level, because: null,
  reasons: level === 'green' ? [] : [{ key: 'loadRatio', kind: 'load', state: level, text: 'Short-term load is 1.42 times your long-term load, above 1.3.' }],
  ...extra,
});

function setup() {
  const clock = { now: Date.parse('2030-06-30T12:00:00Z') };
  const db = createDb({});
  const alerts = createAlerts({ db, now: () => clock.now, appUrl: 'https://dashboard.example' });
  return { clock, db, alerts };
}

test('the email says what changed, why, and where to look', () => {
  const email = composeAlert({
    status: status('red', '2030-06-30', { because: 'Load is up and recovery is down at the same time.' }),
    previous: 'green', appUrl: 'https://dashboard.example',
  });
  assert.equal(email.subject, 'Training status: Red');
  assert.match(email.text, /^Your training status went from green to red on Sunday, June 30\./);
  assert.match(email.text, /Why:\n- Short-term load is 1\.42 times your long-term load, above 1\.3\./);
  assert.match(email.text, /Load is up and recovery is down at the same time\./);
  assert.match(email.text, /Open the dashboard: https:\/\/dashboard\.example/);
  assert.doesNotMatch(composeAlert({ status: status('yellow'), previous: 'green', appUrl: '' }).text, /Open the dashboard/);
  assert.equal(composeTest({ appUrl: '', at: Date.parse('2030-06-30T12:00:00Z') }).subject, 'Training dashboard: test email');
});

test('the email spells out the hard-zone reason, and what it means together with a high load', () => {
  // Four made-up hours in a week, two and a half of them in zone 3 and above, with the load ratio up.
  const days = [0, 1, 2, 3].map(back => addDays('2030-06-30', -back));
  const made = statusFor('2030-06-30', {
    activities: days.map((day, index) => ({ label_id: `r${index}`, sport_type: 100, local_date: day, duration_s: 3600, hr_zone_s: [0, 1350, 1500, 750, 0, 0] })),
    daily: days.map(day => ({ day, load_ratio: 1.4 })),
  });
  const email = composeAlert({ status: made, previous: 'green', appUrl: '' });
  assert.equal(email.subject, 'Training status: Red');
  assert.match(email.text, /- 62% of your workout time in the last 7 days was in zone 3 and above \(2h 30m of 4h 00m\), more than 50%\./);
  assert.match(email.text, /- Short-term load is 1\.40 times your long-term load, above 1\.3\./);
  assert.match(email.text, /\nLoad is up while most of your training is in the hard zones\.\n/);
});

test('a status that gets worse queues one email', async () => {
  const { alerts } = setup();
  assert.deepEqual(await alerts.record(status('green')), { level: 'green', previous: 'green', alerted: false });
  assert.deepEqual(await alerts.pending(), []);

  assert.deepEqual(await alerts.record(status('yellow')), { level: 'yellow', previous: 'green', alerted: true });
  const waiting = await alerts.pending();
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].subject, 'Training status: Yellow');
  assert.deepEqual(Object.keys(waiting[0]), ['id', 'subject', 'text']);
});

test('the same status again, or an improvement, queues nothing', async () => {
  const { alerts } = setup();
  await alerts.record(status('red', '2030-06-29'));
  assert.equal((await alerts.record(status('red', '2030-06-30'))).alerted, false);
  assert.equal((await alerts.record(status('yellow', '2030-06-30'))).alerted, false);
  assert.equal((await alerts.record(status('green', '2030-06-30'))).alerted, false);
  assert.equal((await alerts.pending()).length, 1, 'only the first red');
});

test('at most one email a day, and the next day counts afresh', async () => {
  const { alerts } = setup();
  assert.equal((await alerts.record(status('yellow'))).alerted, true);
  assert.equal((await alerts.record(status('red'))).alerted, false, 'worse again the same day: no second email');
  await alerts.record(status('green'));
  assert.equal((await alerts.record(status('yellow'))).alerted, false);
  assert.equal((await alerts.record(status('red', '2030-07-01'))).alerted, true);
  assert.deepEqual((await alerts.pending()).map(alert => alert.subject), ['Training status: Yellow', 'Training status: Red']);
});

test('a second worsening on the same day is emailed the next day if it still holds', async () => {
  const { alerts } = setup();
  assert.equal((await alerts.record(status('yellow'))).alerted, true);
  assert.equal((await alerts.record(status('red'))).alerted, false, 'held back by the once-a-day limit');
  const next = await alerts.record(status('red', '2030-07-01'));
  assert.deepEqual(next, { level: 'red', previous: 'red', alerted: true });
  const waiting = await alerts.pending();
  assert.match(waiting[1].text, /from yellow to red on Monday, July 1\./, 'it says what the last email said, not what was last seen');
  assert.equal((await alerts.record(status('red', '2030-07-02'))).alerted, false, 'and only once');

  const other = setup().alerts;
  await other.record(status('yellow'));
  await other.record(status('red'));
  assert.equal((await other.record(status('yellow', '2030-07-01'))).alerted, false, 'back to what was already emailed: nothing owed');
});

test('the very first status counts as coming from green', async () => {
  const { alerts } = setup();
  const result = await alerts.record(status('red'));
  assert.deepEqual(result, { level: 'red', previous: 'green', alerted: true });
  assert.match((await alerts.pending())[0].text, /from green to red/);
});

test('delivered emails leave the outbox and are remembered as the last one sent', async () => {
  const { alerts, clock } = setup();
  await alerts.record(status('yellow'));
  await alerts.queueTest();
  const [first, second] = await alerts.pending();
  assert.equal(second.subject, 'Training dashboard: test email');

  clock.now += 60_000;
  assert.deepEqual(await alerts.delivered([first.id]), { delivered: 1 });
  assert.deepEqual((await alerts.pending()).map(alert => alert.id), [second.id]);
  let summary = await alerts.summary();
  assert.equal(summary.waiting, 1);
  assert.deepEqual(summary.lastSent, { at: '2030-06-30T12:01:00.000Z', kind: 'status', level: 'yellow' });

  assert.deepEqual(await alerts.delivered([first.id, 999]), { delivered: 0 }, 'saying it twice changes nothing');
  await alerts.delivered([second.id]);
  summary = await alerts.summary();
  assert.equal(summary.waiting, 0);
  assert.equal(summary.lastSent.kind, 'test');
  assert.deepEqual(summary.changes, [{ at: '2030-06-30T12:00:00.000Z', day: '2030-06-30', from: 'green', to: 'yellow', alerted: true }]);
});

test('an email nobody collected for two days is dropped, and the outbox stays small', async () => {
  const { alerts, clock } = setup();
  await alerts.record(status('yellow'));
  clock.now += STALE_AFTER_MS - 1000;
  assert.equal((await alerts.pending()).length, 1);
  clock.now += 2000;
  assert.deepEqual(await alerts.pending(), []);

  for (let count = 0; count < OUTBOX_LIMIT + 3; count += 1) await alerts.queueTest();
  assert.equal((await alerts.pending()).length, OUTBOX_LIMIT);
});

test('changes made at the same moment do not overwrite each other', async () => {
  const { alerts } = setup();
  await Promise.all([alerts.queueTest(), alerts.queueTest(), alerts.record(status('yellow'))]);
  const waiting = await alerts.pending();
  assert.equal(waiting.length, 3);
  assert.equal(new Set(waiting.map(alert => alert.id)).size, 3);
});

// ── Routes ──────────────────────────────────────────────────────────────────

const ENV = {
  DASHBOARD_PASSWORD: 'made-up password', SESSION_SECRET: 'made-up secret that is long enough to use',
  CRON_SECRET: 'made-up secret for the hourly job', APP_URL: 'https://dashboard.example/',
};
const TODAY = '2030-06-30';

// Ten calm weeks, then a load ratio over the yellow line on the last day.
function madeUpWeeks() {
  const activities = [];
  const daily = [];
  for (let back = 69; back >= 0; back -= 1) {
    const day = addDays(TODAY, -back);
    if (back % 2 === 0) activities.push({ label_id: `made-up-${back}`, sport_type: 100, local_date: day, duration_s: 3600 });
    daily.push({ day, hrv_avg: 58 + (back % 5), test_rhr: 50 + (back % 3), sleep_asleep_min: 440, load_ratio: back === 0 ? 1.42 : 1.0 });
  }
  return { activities, daily };
}

async function site(t) {
  const db = createDb({});
  const { activities, daily } = madeUpWeeks();
  await db.upsertActivities(activities);
  await db.upsertDaily(daily);
  const app = createApp({ env: ENV, db, now: () => Date.parse(`${TODAY}T15:00:00Z`) });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ENV.DASHBOARD_PASSWORD }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const request = (path, { method = 'GET', headers = {}, body } = {}) => fetch(base + path, {
    method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { db, request, cookie, secret: { 'x-cron-secret': ENV.CRON_SECRET } };
}

test('the status addresses need a session and answer from what is stored', async t => {
  const { request, cookie } = await site(t);
  for (const path of ['/api/status', '/api/status/history']) assert.equal((await request(path)).status, 401);
  assert.equal((await request('/api/alerts/test', { method: 'POST' })).status, 401);
  assert.equal((await request('/api/status', { headers: { 'x-cron-secret': ENV.CRON_SECRET } })).status, 401,
    'the hourly job cannot read the status');

  const status = await (await request(`/api/status?today=${TODAY}`, { headers: { cookie } })).json();
  assert.equal(status.level, 'yellow');
  assert.equal(status.day, TODAY);
  assert.deepEqual(status.reasons.map(reason => reason.key), ['loadRatio']);
  assert.ok(status.checks.length >= 6);

  const history = await (await request(`/api/status/history?today=${TODAY}`, { headers: { cookie } })).json();
  assert.equal(history.weeks.length, 10);
  assert.equal(history.weeks[0].level, 'yellow', 'newest week first');
  assert.deepEqual(history.weeks[0].reasons, [{ key: 'loadRatio', name: 'Load ratio', days: 1, worst: 'yellow' }]);
  assert.deepEqual(history.totals, { green: 9, yellow: 1, red: 0 });
  assert.equal(history.intensityChanged, 0);
  assert.deepEqual(history.zoneWeeks, {}, 'no week has zone times in this made-up year');
  assert.deepEqual([history.hardZones.key, history.hardZones.state], ['intensity', 'unknown'], 'today\'s hard-zone check comes with it');
  assert.deepEqual(history.rules.intensity, { hardSharePct: 50, minMinutes: 90, days: 7 });
});

test('the status download holds the numbers and nothing that names a place or a workout', async t => {
  const { db, request, cookie } = await site(t);
  await db.upsertActivities([{
    label_id: 'made-up-id-777', sport_type: 104, sport_name: 'Hike', local_date: TODAY, start_ts: 1_900_000_000,
    duration_s: 2700, distance_m: 4000, avg_hr: 96, training_load: 18, location: 'Made-up Ridge', elev_gain_m: 120,
  }]);
  await db.saveActivityZones('made-up-id-777', [2400, 300, 0, 0, 0, 0]);
  assert.equal((await request('/api/status/export')).status, 401);
  const response = await request(`/api/status/export?today=${TODAY}`, { headers: { cookie } });
  assert.match(response.headers.get('content-disposition'), /attachment; filename="coros-status-data-2030-06-30\.samplepack\.json"/);
  const text = await response.text();
  assert.doesNotMatch(text, /made-up-id|Made-up Ridge|1900000000|label_id|location|start_ts/);
  const pack = JSON.parse(text);
  assert.deepEqual(pack.activities.find(row => row.sport_type === 104), {
    day: TODAY, group: 'trail', sport_type: 104, sport_name: 'Hike', duration_s: 2700, distance_m: 4000,
    avg_hr: 96, training_load: 18, elev_gain_m: 120, hr_zone_s: [2400, 300, 0, 0, 0, 0],
  });
  assert.equal(pack.daily.length, 70);
  assert.equal(pack.daily.at(-1).load_ratio, 1.42);
  assert.equal(pack.shown.weeks.length, 10);
  assert.equal(pack.rules.loadRatio.yellow, 1.3);
});

test('a test email waits in the outbox until the hourly job says it was sent', async t => {
  const { request, cookie, secret } = await site(t);
  const queued = await request('/api/alerts/test', { method: 'POST', headers: { cookie } });
  assert.equal(queued.status, 202);
  const answer = await queued.json();
  assert.equal(answer.waiting, 1);
  assert.equal(answer.collectedAt, null);

  assert.equal((await request('/api/alerts/outbox')).status, 401);
  assert.equal((await request('/api/alerts/outbox', { headers: { 'x-cron-secret': 'a wrong guess' } })).status, 401);
  assert.equal((await request('/api/alerts/delivered', { method: 'POST', body: { ids: [1] } })).status, 401);

  const { alerts } = await (await request('/api/alerts/outbox', { headers: secret })).json();
  assert.equal(alerts.length, 1);
  assert.deepEqual(Object.keys(alerts[0]).sort(), ['id', 'subject', 'text']);
  assert.match(alerts[0].text, /Open the dashboard: https:\/\/dashboard\.example\n|Open the dashboard: https:\/\/dashboard\.example$/);

  assert.equal((await request('/api/alerts/delivered', { method: 'POST', headers: secret, body: { ids: 'all' } })).status, 400);
  const done = await (await request('/api/alerts/delivered', { method: 'POST', headers: secret, body: { ids: [alerts[0].id] } })).json();
  assert.equal(done.delivered, 1);
  assert.deepEqual((await (await request('/api/alerts/outbox', { headers: secret })).json()).alerts, []);

  const setup = await (await request('/api/setup', { headers: { cookie } })).json();
  assert.equal(setup.alerts.collectedAt, `${TODAY}T15:00:00.000Z`, 'the job asking shows its mail settings are in place');
  assert.equal(setup.alerts.waiting, 0);
  assert.equal(setup.alerts.lastSent.kind, 'test');
});
