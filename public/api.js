// Shared helpers for every screen: calling the server and building page elements.

export class SignedOut extends Error {}

// Calls the server. A 401 means the session ended: the app shell shows the sign-in screen.
export async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await response.json(); } catch { /* an empty or non-JSON reply */ }
  if (response.status === 401 && path !== '/api/login') {
    window.dispatchEvent(new Event('signed-out'));
    throw new SignedOut();
  }
  if (!response.ok) throw new Error((data && data.error) || `The server answered with an error (${response.status}).`);
  return data;
}

// el('p', { className: 'muted' }, 'text', childNode, …). Empty children are skipped.
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

export const formatDate = iso => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
