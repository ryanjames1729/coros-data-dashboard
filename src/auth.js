// Password sign-in for a single-user dashboard.
//
// The password lives only in the DASHBOARD_PASSWORD environment variable. A correct login
// sets an HttpOnly cookie signed with a key derived from SESSION_SECRET and the password,
// so changing either one signs every device out.

import crypto from 'node:crypto';

export const SESSION_COOKIE = 'training_session';
export const SESSION_DAYS = 30;
export const MAX_WRONG_ATTEMPTS = 8;
export const LOCKOUT_MINUTES = 15;

const DAY_MS = 86_400_000;

export function createAuth({ password = '', sessionSecret = '', cronSecret = '', now = Date.now } = {}) {
  const missing = [
    !password && 'DASHBOARD_PASSWORD',
    !sessionSecret && 'SESSION_SECRET',
  ].filter(Boolean);
  const configured = missing.length === 0;

  const sessionKey = crypto.createHash('sha256')
    .update(`training-dashboard-session:${sessionSecret}:${password}`).digest();

  // Compare through an HMAC so the comparison takes the same time whatever the input length.
  const digest = value => crypto.createHmac('sha256', sessionKey).update(String(value)).digest();
  const safeEqual = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

  const signSession = expires => `${expires}.${digest(`session:${expires}`).toString('base64url')}`;

  function hasSession(req) {
    if (!configured) return false;
    const match = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
    if (!match) return false;
    const expires = Number(match[1].split('.')[0]);
    return Number.isFinite(expires) && expires > now() && safeEqual(match[1], signSession(expires));
  }

  function setSessionCookie(req, res, value, maxAgeSeconds) {
    const secure = req.secure ? '; Secure' : '';
    res.set('Set-Cookie',
      `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`);
  }

  // Slow down password guessing: a fixed number of wrong attempts per address, then a wait.
  const attempts = new Map();   // address -> { wrong, lockedUntil }

  function forgetOldAttempts() {
    if (attempts.size < 1000) return;
    for (const [address, entry] of attempts) {
      if (entry.lockedUntil <= now()) attempts.delete(address);
    }
  }

  function notConfigured(res) {
    return res.status(503).json({
      ok: false,
      code: 'not_configured',
      error: `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not set on the server, so nobody can sign in yet.`,
    });
  }

  function login(req, res) {
    if (!configured) return notConfigured(res);

    const address = req.ip || 'unknown';
    const entry = attempts.get(address) || { wrong: 0, lockedUntil: 0 };

    if (entry.lockedUntil > now()) {
      const minutes = Math.ceil((entry.lockedUntil - now()) / 60_000);
      res.set('Retry-After', String(minutes * 60));
      return res.status(429).json({
        ok: false,
        code: 'locked',
        error: `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      });
    }

    const supplied = req.body && typeof req.body.password === 'string' ? req.body.password : '';
    if (!safeEqual(supplied, password)) {
      entry.wrong += 1;
      if (entry.wrong >= MAX_WRONG_ATTEMPTS) {
        entry.wrong = 0;
        entry.lockedUntil = now() + LOCKOUT_MINUTES * 60_000;
      }
      attempts.set(address, entry);
      forgetOldAttempts();
      return res.status(401).json({ ok: false, code: 'wrong_password', error: 'Incorrect password. Please try again.' });
    }

    attempts.delete(address);
    setSessionCookie(req, res, signSession(now() + SESSION_DAYS * DAY_MS), SESSION_DAYS * 86_400);
    res.json({ ok: true });
  }

  function logout(req, res) {
    setSessionCookie(req, res, '', 0);
    res.json({ ok: true });
  }

  function requireSession(req, res, next) {
    if (!configured) return notConfigured(res);
    if (hasSession(req)) return next();
    res.status(401).json({ ok: false, code: 'signed_out', error: 'Sign in to continue.' });
  }

  // The hourly job has no session. It sends CRON_SECRET in a header instead, and that opens
  // only the routes guarded with this function. With no CRON_SECRET set, nothing gets in.
  const hasCronSecret = req => {
    const sent = req.headers['x-cron-secret'];
    return Boolean(cronSecret) && typeof sent === 'string' && safeEqual(sent, cronSecret);
  };

  function requireSessionOrCron(req, res, next) {
    if (hasCronSecret(req)) {
      req.viaCron = true;
      return next();
    }
    requireSession(req, res, next);
  }

  return { configured, login, logout, requireSession, requireSessionOrCron, hasSession, signSession };
}
