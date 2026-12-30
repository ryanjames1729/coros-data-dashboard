// Settings: what is set up, the Coros connection, and the connection check.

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
    card.append(
      failed && el('p', { className: 'error' }, coros.message),
      el('p', { className: 'muted' },
        'You sign in on Coros\'s own page. This app can then read your training data. '
        + 'It never changes anything in your Coros account.'),
      el('a', { className: 'button primary', href: '/auth/coros/start' }, 'Connect Coros'));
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

export async function settings({ signOut, rerender }) {
  const [setup, last] = await Promise.all([
    api('/api/setup'),
    api('/api/coros/check').catch(err => { if (err instanceof SignedOut) throw err; return { check: null }; }),
  ]);

  const setupCard = el('section', { className: 'card stack' },
    el('h2', {}, 'Setup'),
    el('ul', { className: 'checklist' },
      item('good', 'Password protection', 'On. This device stays signed in for 30 days.'),
      item(databaseTone[setup.database.state] || 'bad', 'Database', setup.database.message),
      item(corosTone[setup.coros.state] ?? 'bad', 'Coros', setup.coros.message)));

  const signOutButton = el('button', { className: 'button', type: 'button' }, 'Sign out');
  signOutButton.addEventListener('click', signOut);

  return [setupCard, corosCard(setup.coros, last.check, rerender), signOutButton];
}
