// Decides when an alert email is due, writes it, and keeps it until it has been delivered.
//
// The dashboard does not send email itself: Render's free web services cannot reach mail
// servers. Instead the hourly GitHub Action asks for what is waiting (GET /api/alerts/outbox),
// sends it through Gmail, and reports back (POST /api/alerts/delivered). See
// .github/scripts/send_alerts.py.
//
// An alert is due when the status is worse than the last one an email was about, or than
// green if it has improved since (green → yellow, green → red, yellow → red). At most one a
// day: a second worsening on the same day is emailed the next day if it still holds.
//
// Everything is kept in one settings entry:
//   { v, day, level, reasons, updatedAt, told, alertedDay, nextId,
//     outbox: [{ id, kind: 'status' | 'test', level, createdAt, subject, text }],
//     lastSent: { at, kind, level } | null,
//     collectedAt,                                 when the hourly job last asked for the outbox
//     log: [{ at, day, from, to, alerted }] }      level changes, newest last

import { rank } from './status.js';

export const ALERT_SETTING = 'status_state';
export const STALE_AFTER_MS = 48 * 3_600_000;   // an undelivered alert this old is dropped
export const OUTBOX_LIMIT = 5;
export const LOG_LIMIT = 50;

const LEVEL_WORDS = { green: 'Green', yellow: 'Yellow', red: 'Red' };
const longDay = day => new Date(`${day}T00:00:00Z`)
  .toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

// The email for a status that got worse. Plain text: it reads the same on a phone, in a
// notification and as a text message.
export function composeAlert({ status, previous, appUrl }) {
  const lines = [
    `Your training status went from ${previous} to ${status.level} on ${longDay(status.day)}.`,
    '',
    'Why:',
    ...status.reasons.map(reason => `- ${reason.text}`),
  ];
  if (status.because) lines.push('', status.because);
  if (appUrl) lines.push('', `Open the dashboard: ${appUrl}`);
  lines.push('', 'You get this email when your training status gets worse, at most once a day.');
  return { subject: `Training status: ${LEVEL_WORDS[status.level]}`, text: lines.join('\n') };
}

export function composeTest({ appUrl, at }) {
  const lines = [
    'This is a test from your training dashboard. If you are reading it, alert emails work.',
    '',
    `Asked for at ${new Date(at).toISOString().replace('T', ' ').slice(0, 16)} UTC.`,
  ];
  if (appUrl) lines.push('', `Open the dashboard: ${appUrl}`);
  return { subject: 'Training dashboard: test email', text: lines.join('\n') };
}

const emptyState = () => ({ v: 1, day: null, level: null, reasons: [], updatedAt: null, told: null, alertedDay: null, nextId: 1, outbox: [], lastSent: null, collectedAt: null, log: [] });

export function createAlerts({ db, now = Date.now, appUrl = '' }) {
  // One change at a time, so two requests cannot overwrite each other's copy.
  let queue = Promise.resolve();
  const change = work => {
    const result = queue.then(async () => {
      const state = { ...emptyState(), ...(await db.getSetting(ALERT_SETTING)) };
      const answer = await work(state);
      await db.setSetting(ALERT_SETTING, state);
      return answer;
    });
    queue = result.catch(() => {});
    return result;
  };
  const read = async () => ({ ...emptyState(), ...(await db.getSetting(ALERT_SETTING)) });

  const enqueue = (state, alert) => {
    state.outbox.push({ id: state.nextId, createdAt: new Date(now()).toISOString(), ...alert });
    state.nextId += 1;
    state.outbox = state.outbox.slice(-OUTBOX_LIMIT);
  };
  const fresh = state => state.outbox.filter(alert => now() - Date.parse(alert.createdAt) < STALE_AFTER_MS);

  return {
    // Notes the status after a sync and queues an email if it has got worse.
    //   -> { level, previous, alerted }
    record(status) {
      return change(state => {
        const previous = state.level || 'green';
        // "told" is the level the last email was about, lowered when the status improves. A
        // change held back by the once-a-day limit stays owed and goes out the next day.
        const told = state.told || 'green';
        const alerted = rank(status.level) > rank(told) && state.alertedDay !== status.day;
        if (alerted) {
          enqueue(state, { kind: 'status', level: status.level, ...composeAlert({ status, previous: told, appUrl }) });
          state.alertedDay = status.day;
          state.told = status.level;
        } else if (rank(status.level) < rank(told)) {
          state.told = status.level;
        }
        if (status.level !== previous) {
          state.log.push({ at: new Date(now()).toISOString(), day: status.day, from: previous, to: status.level, alerted });
          state.log = state.log.slice(-LOG_LIMIT);
        }
        Object.assign(state, {
          day: status.day, level: status.level, reasons: status.reasons.map(reason => reason.text),
          updatedAt: new Date(now()).toISOString(),
        });
        return { level: status.level, previous, alerted };
      });
    },

    queueTest() {
      return change(state => {
        enqueue(state, { kind: 'test', level: null, ...composeTest({ appUrl, at: now() }) });
        return { queued: true };
      });
    },

    // What is waiting to be sent. Alerts too old to be news are dropped here. The job only
    // asks once its mail settings are in place, so the time of asking shows that they are.
    pending({ collecting = false } = {}) {
      return change(state => {
        state.outbox = fresh(state);
        if (collecting) state.collectedAt = new Date(now()).toISOString();
        return state.outbox.map(({ id, subject, text }) => ({ id, subject, text }));
      });
    },

    // The job says which alerts it has sent.
    delivered(ids) {
      return change(state => {
        const sent = state.outbox.filter(alert => ids.includes(alert.id));
        state.outbox = state.outbox.filter(alert => !ids.includes(alert.id));
        if (sent.length > 0) {
          const last = sent[sent.length - 1];
          state.lastSent = { at: new Date(now()).toISOString(), kind: last.kind, level: last.level };
        }
        return { delivered: sent.length };
      });
    },

    // For the Settings screen.
    async summary() {
      const state = await read();
      return {
        waiting: fresh(state).length, lastSent: state.lastSent, collectedAt: state.collectedAt,
        changes: state.log.slice(-5).reverse(),
      };
    },
  };
}
