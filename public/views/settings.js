// Settings: what is set up, the Coros connection, the sync, and the connection check.

import { api, el, formatDate, SignedOut } from '../api.js';

const item = (tone, title, detail) => el('li', {},
  el('span', { className: `dot ${tone}` }),
  el('div', {}, el('strong', {}, title), el('span', { className: 'muted' }, detail)));

const databaseTone = { connected: 'good', not_configured: 'bad', needs_schema: 'warn', error: 'bad' };
const corosTone = { connected: 'good', disconnected: '', not_configured: 'warn', error: 'bad' };

function describeArgs(args) {
  const parts = Object.entries(args).filter(([key]) => !['labelId', 'sportType'].includes(key))
    .map(([key, value]) => `${key} ${value}`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

function checkResults(check) {
  if (!check) return null;
  const worked = check.samples.filter(sample => sample.ok).length;
  const list = el('ul', { className: 'checklist compact' }, check.samples.map(sample => item(
    sample.ok ? 'good' : 'bad',
    sample.tool + describeArgs(sample.args),
    sample.ok ? `${sample.format}, ${sample.length.toLocaleString()} characters` : sample.error)));

  return el('div', { className: 'stack' },
    el('p', {}, `Checked ${formatDate(check.createdAt)}. Coros offers ${check.toolsOffered} tools; `
      + `${worked} of ${check.samples.length} samples worked.`),
    check.missingTools.length > 0 && el('p', { className: 'error' },
      `Coros no longer offers: ${check.missingTools.join(', ')}.`),
    !check.foundActivity && el('p', { className: 'muted' },
      'No activity was found in the last 30 days, so the workout tools were not sampled.'),
    list,
    el('a', { className: 'button', href: '/api/coros/sample-pack', download: '' }, 'Download sample pack'),
    el('p', { className: 'muted small' },
      'The sample pack holds the full responses, including your own health data. Keep it private.'));
}

function corosCard(coros, lastCheck, rerender) {
  const card = el('section', { className: 'card stack' }, el('h2', {}, 'Coros'));

  if (coros.state === 'not_configured') {
    card.append(el('p', { className: 'muted' }, `${coros.message} Add it in Render, then reload this page.`));
    return card;
  }

  if (coros.state !== 'connected') {
    const failed = coros.state === 'error' || coros.message !== 'Not connected yet.';
    card.append(...[
      failed && el('p', { className: 'error' }, coros.message),
      el('p', { className: 'muted' },
        'You sign in on Coros\'s own page. This app can then read your training data. '
        + 'It never changes anything in your Coros account.'),
      el('a', { className: 'button primary', href: '/auth/coros/start' }, coros.lapsed ? 'Reconnect Coros' : 'Connect Coros'),
    ].filter(Boolean));
    return card;
  }

  const results = el('div', { className: 'stack' }, checkResults(lastCheck));
  const note = el('p', { className: 'error', role: 'alert', hidden: true });

  const runCheck = el('button', { className: 'button primary', type: 'button' }, 'Run connection check');
  runCheck.addEventListener('click', async () => {
    note.hidden = true;
    runCheck.disabled = true;
    runCheck.textContent = 'Checking… about 20 seconds';
    try {
      const { check } = await api('/api/coros/check', { method: 'POST' });
      results.replaceChildren(checkResults(check));
    } catch (err) {
      if (err instanceof SignedOut) return;
      note.textContent = err.message;
      note.hidden = false;
    } finally {
      runCheck.disabled = false;
      runCheck.textContent = 'Run connection check';
    }
  });

  const disconnect = el('button', { className: 'button quiet', type: 'button' }, 'Disconnect Coros');
  disconnect.addEventListener('click', async () => {
    if (!confirm('Disconnect Coros? The stored sign-in is deleted. Data already synced stays.')) return;
    disconnect.disabled = true;
    try {
      await api('/api/coros/disconnect', { method: 'POST' });
      rerender();
    } catch (err) {
      if (err instanceof SignedOut) return;
      note.textContent = err.message;
      note.hidden = false;
      disconnect.disabled = false;
    }
  });

  card.append(
    el('p', { className: 'muted' },
      `Connected ${coros.connectedAt ? formatDate(coros.connectedAt) : ''} through ${coros.server}. Read-only.`),
    runCheck, note, results, disconnect);
  return card;
}

// ── Weekly target ────────────────────────────────────────────────────────────

// Alert emails are sent by the hourly job on GitHub, so this card can only say what is
// waiting and what went; whether the mail settings are in place shows from the job collecting.
function alertsCard(first) {
  const body = el('div', { className: 'stack' });
  const note = el('p', { className: 'error', role: 'alert', hidden: true });
  const button = el('button', { className: 'button', type: 'button' }, 'Send test email');
  const kind = sent => (sent.kind === 'test' ? 'a test email' : `a ${sent.level} status alert`);

  const show = (alerts, justQueued = false) => {
    const lines = [];
    if (alerts.lastSent) lines.push(item('good', 'Last email sent', `${formatDate(alerts.lastSent.at)}: ${kind(alerts.lastSent)}.`));
    else if (alerts.collectedAt) lines.push(item('', 'No email sent yet', `The hourly job last looked for one ${formatDate(alerts.collectedAt)}.`));
    else {
      lines.push(item('warn', 'The hourly job has not collected an email yet',
        'It sends them once the SMTP_USERNAME, SMTP_PASSWORD and EMAIL_TO secrets are in the GitHub repository. '
        + 'The README has the steps.'));
    }
    if (alerts.waiting > 0) {
      lines.push(item('warn', `${alerts.waiting === 1 ? '1 email is' : `${alerts.waiting} emails are`} waiting`,
        'It goes out with the next hourly run, at 17 minutes past the hour. To send it now, open the repository on '
        + 'GitHub → Actions → Hourly Coros sync → Run workflow.'));
    }
    body.replaceChildren(...[
      el('ul', { className: 'checklist compact' }, lines),
      justQueued && el('p', { className: 'good' }, '✓ Test email queued.'),
      alerts.changes.length > 0 && el('details', {},
        el('summary', {}, 'Recent status changes'),
        el('ul', { className: 'counts' }, alerts.changes.map(change => el('li', {},
          el('span', {}, `${dayName(change.day)}: ${change.from} to ${change.to}`),
          el('span', { className: 'muted' }, change.alerted ? 'email queued' : 'no email'))))),
    ].filter(Boolean));
  };

  button.addEventListener('click', async () => {
    note.hidden = true;
    button.disabled = true;
    try {
      show(await api('/api/alerts/test', { method: 'POST' }), true);
    } catch (err) {
      if (err instanceof SignedOut) return;
      note.textContent = err.message;
      note.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
  show(first);

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Alert emails'),
    el('p', { className: 'muted' }, 'You get an email when your training status gets worse, at most once a day.'),
    body, button, note);
}

function targetCard(days) {
  const value = el('strong', { className: 'stepper-value', ariaLive: 'polite' }, String(days));
  const note = el('p', { className: 'error', role: 'alert', hidden: true });
  const less = el('button', { className: 'button nav', type: 'button', ariaLabel: 'One day fewer' }, '−');
  const more = el('button', { className: 'button nav', type: 'button', ariaLabel: 'One day more' }, '+');
  let current = days;

  const show = () => {
    value.textContent = String(current);
    less.disabled = current <= 1;
    more.disabled = current >= 7;
  };
  const change = async step => {
    note.hidden = true;
    less.disabled = true;
    more.disabled = true;
    try {
      current = (await api('/api/weekly-target', { method: 'PUT', body: { days: current + step } })).days;
    } catch (err) {
      if (err instanceof SignedOut) return;
      note.textContent = err.message;
      note.hidden = false;
    }
    show();
  };
  less.addEventListener('click', () => change(-1));
  more.addEventListener('click', () => change(1));
  show();

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Weekly target'),
    el('div', { className: 'stepper' }, less,
      el('p', {}, value, el('span', { className: 'muted' }, ' active days a week')), more),
    note,
    el('p', { className: 'muted small' },
      'A day is active when it has at least one activity. Weeks run Monday to Sunday. '
      + 'A change applies to past weeks as well.'));
}

// ── Cadence target ───────────────────────────────────────────────────────────

const CADENCE_START = 170;   // where the stepper starts when a target is first set

// The steps a minute to aim for, drawn as a line on the Insights cadence chart. None by default.
function cadenceCard({ spm, min, max }) {
  const body = el('div', { className: 'stack' });
  const note = el('p', { className: 'error', role: 'alert', hidden: true });
  let current = spm;
  let busy = false;

  const save = async next => {
    if (busy) return;
    busy = true;
    note.hidden = true;
    try {
      current = (await api('/api/cadence-target', { method: 'PUT', body: { spm: next } })).spm;
    } catch (err) {
      if (err instanceof SignedOut) return;
      note.textContent = err.message;
      note.hidden = false;
    } finally {
      busy = false;
    }
    show();
  };
  const button = (text, label, onClick, className = 'button nav') => {
    const node = el('button', { className, type: 'button', ariaLabel: label }, text);
    node.addEventListener('click', onClick);
    return node;
  };
  function show() {
    if (current === null) {
      body.replaceChildren(
        el('p', { className: 'muted' }, 'No target set.'),
        button('Set a target', 'Set a cadence target', () => save(CADENCE_START), 'button'));
      return;
    }
    const less = button('−', 'One step a minute fewer', () => save(current - 1));
    const more = button('+', 'One step a minute more', () => save(current + 1));
    less.disabled = current <= min;
    more.disabled = current >= max;
    body.replaceChildren(
      el('div', { className: 'stepper' }, less,
        el('p', {}, el('strong', { className: 'stepper-value' }, String(current)), el('span', { className: 'muted' }, ' steps a minute')), more),
      button('Remove the target', 'Remove the cadence target', () => save(null), 'button'));
  }
  show();

  return el('section', { className: 'card stack' },
    el('h2', {}, 'Cadence target'),
    body,
    note,
    el('p', { className: 'muted small' }, 'Drawn as a dashed line on the cadence chart on the Insights tab. It changes nothing else.'));
}

// ── Sync ─────────────────────────────────────────────────────────────────────

const monthName = month => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1))
  .toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });

const dayName = day => new Date(`${day}T00:00:00Z`)
  .toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

const datasetName = { activities: 'Activities', health: 'Daily health', sleep: 'Sleep', hrv: 'Overnight HRV' };

function syncDetails(status) {
  const { lastRun, history, stored, problems } = status;
  const parts = [];

  if (status.syncing) {
    const progress = status.progress;
    parts.push(el('p', { className: 'syncing', role: 'status' },
      progress ? `${progress.phase}… (${progress.calls} of at most ${progress.budget} Coros requests)` : 'Syncing…'));
  } else if (!lastRun) {
    parts.push(el('p', { className: 'muted' }, 'Not synced yet.'));
  } else if (lastRun.error) {
    parts.push(el('p', { className: 'error' }, `The last sync (${formatDate(lastRun.finishedAt)}) stopped early: ${lastRun.error.message}`));
    if (status.lastOkAt) parts.push(el('p', { className: 'muted' }, `Last complete sync: ${formatDate(status.lastOkAt)}.`));
  } else {
    const found = [
      lastRun.activitiesAdded > 0 && `${lastRun.activitiesAdded} new ${lastRun.activitiesAdded === 1 ? 'activity' : 'activities'}`,
      lastRun.activitiesRemoved > 0 && `${lastRun.activitiesRemoved} removed`,
    ].filter(Boolean).join(', ') || 'nothing new';
    parts.push(el('p', {}, `Last synced ${formatDate(lastRun.finishedAt)}: ${found}. `
      + `${lastRun.calls} Coros requests, ${lastRun.trigger === 'hourly' ? 'started by the hourly job' : 'started here'}.`));
  }

  if (lastRun && lastRun.warnings.length > 0) {
    parts.push(el('ul', { className: 'checklist compact' },
      lastRun.warnings.map(warning => item('warn', 'Something was skipped', warning))));
  }

  if (history.started && !history.done) {
    parts.push(el('div', { className: 'stack tight' },
      el('p', {}, `History: ${history.weeksDone} of ${history.weeksTotal} weeks loaded.`),
      el('progress', { max: history.weeksTotal, value: history.weeksDone }),
      el('p', { className: 'muted small' },
        'The rest loads by itself, a few weeks every hour. Tap Sync now to load the next few sooner.')));
  } else if (history.done) {
    const waiting = stored.activities.total - stored.activities.withSummary;
    parts.push(el('p', {}, waiting > 0
      ? `History: the last 12 months are loaded. Details for ${waiting} older ${waiting === 1 ? 'activity' : 'activities'} are still loading.`
      : 'History: the last 12 months are loaded.'));
  }
  if (history.started && (!history.trainingLoadYear || !history.recoveryYear)) {
    parts.push(el('p', { className: 'error' },
      'Coros did not return the full year of training load or recovery. Only recent days are stored for those.'));
  }

  if (problems.length > 0) {
    parts.push(el('div', { className: 'stack tight' },
      el('p', { className: 'error' }, `${problems.length} ${problems.length === 1 ? 'week' : 'weeks'} of history could not be read:`),
      el('ul', { className: 'checklist compact' }, problems.slice(0, 8).map(problem => item('bad',
        `${datasetName[problem.dataset] || problem.dataset}, ${dayName(problem.start)} to ${dayName(problem.end)}`,
        problem.message)))));
  }

  if (stored.activities.total > 0 || stored.daily.days > 0) {
    parts.push(
      el('h3', {}, 'Stored so far'),
      el('p', { className: 'muted small' },
        `${stored.activities.total} activities`
        + (stored.activities.firstDay ? ` from ${dayName(stored.activities.firstDay)} to ${dayName(stored.activities.lastDay)}` : '')
        + `. Daily health values for ${stored.daily.days} days.`),
      el('ul', { className: 'counts' }, stored.activities.byMonth.map(({ month, count }) =>
        el('li', {}, el('span', {}, monthName(month)), el('strong', {}, String(count))))),
      el('p', { className: 'muted small' }, 'Activities per month. Compare with the Coros app to confirm nothing is missing.'));
  }
  return parts;
}

function syncCard(connected, firstStatus) {
  const details = el('div', { className: 'stack' }, syncDetails(firstStatus));
  const note = el('p', { className: 'error', role: 'alert', hidden: true });
  const button = el('button', { className: 'button primary', type: 'button' }, 'Sync now');
  const card = el('section', { className: 'card stack' }, el('h2', {}, 'Sync'));

  const show = status => {
    details.replaceChildren(...syncDetails(status));
    button.disabled = status.syncing;
    button.textContent = status.syncing ? 'Syncing…' : 'Sync now';
  };

  // Watches a running sync until it finishes, or until this screen is left.
  let watching = false;
  async function watch() {
    if (watching) return;
    watching = true;
    try {
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        if (!card.isConnected) return;
        const status = await api('/api/sync-status');
        show(status);
        if (!status.syncing) return;
      }
    } catch (err) {
      if (err instanceof SignedOut) return;
      note.textContent = `Could not check on the sync: ${err.message}`;
      note.hidden = false;
      button.disabled = false;
      button.textContent = 'Sync now';
    } finally {
      watching = false;
    }
  }

  button.addEventListener('click', async () => {
    note.hidden = true;
    button.disabled = true;
    button.textContent = 'Syncing…';
    try {
      await api('/api/sync', { method: 'POST' });
    } catch (err) {
      if (err instanceof SignedOut) return;
      if (!/already running/.test(err.message)) {
        note.textContent = err.message;
        note.hidden = false;
        button.disabled = false;
        button.textContent = 'Sync now';
        return;
      }
    }
    watch();
  });

  card.append(
    el('p', { className: 'muted' }, connected
      ? 'Copies your Coros data here every hour. It only reads from Coros.'
      : 'Connect Coros above to start syncing.'),
    ...[connected && button, note, details].filter(Boolean));
  show(firstStatus);
  if (firstStatus.syncing) watch();
  return card;
}

export async function settings({ signOut, rerender }) {
  const quiet = fallback => err => { if (err instanceof SignedOut) throw err; return fallback; };
  const [setup, last, syncStatus, target, cadence] = await Promise.all([
    api('/api/setup'),
    api('/api/coros/check').catch(quiet({ check: null })),
    api('/api/sync-status').catch(quiet(null)),
    api('/api/weekly-target').catch(quiet(null)),
    api('/api/cadence-target').catch(quiet(null)),
  ]);

  const setupCard = el('section', { className: 'card stack' },
    el('h2', {}, 'Setup'),
    el('ul', { className: 'checklist' },
      item('good', 'Password protection', 'On. This device stays signed in for 30 days.'),
      item(databaseTone[setup.database.state] || 'bad', 'Database', setup.database.message),
      item(corosTone[setup.coros.state] ?? 'bad', 'Coros', setup.coros.message)));

  const signOutButton = el('button', { className: 'button', type: 'button' }, 'Sign out');
  signOutButton.addEventListener('click', signOut);

  return [
    setupCard,
    corosCard(setup.coros, last.check, rerender),
    syncStatus && syncCard(setup.coros.state === 'connected', syncStatus),
    target && targetCard(target.days),
    cadence && cadenceCard(cadence),
    setup.alerts && alertsCard(setup.alerts),
    signOutButton,
    setup.version && el('p', { className: 'muted small footnote' }, `Version ${setup.version}`),
  ].filter(Boolean);
}
