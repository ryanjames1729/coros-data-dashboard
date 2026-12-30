// Training dashboard server.
//
//   GET  /healthz       → liveness check for Render and the sync job; no sign-in needed
//   POST /api/login     → exchanges the dashboard password for a session cookie
//   POST /api/logout    → ends the session
//   GET  /api/me        → 200 when signed in
//   GET  /api/setup     → what is configured so far (database, Coros)
//
// Every /api route except login and logout needs a signed session cookie.

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './src/auth.js';
import { createDb } from './src/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp({ env = process.env, db = createDb(env), now = Date.now } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);   // Render terminates HTTPS in front of the app

  const auth = createAuth({
    password: env.DASHBOARD_PASSWORD,
    sessionSecret: env.SESSION_SECRET,
    now,
  });

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  app.use('/api', express.json({ limit: '100kb' }), (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.post('/api/login', auth.login);
  app.post('/api/logout', auth.logout);
  app.use('/api', auth.requireSession);

  app.get('/api/me', (req, res) => res.json({ ok: true }));

  app.get('/api/setup', async (req, res) => {
    res.json({
      ok: true,
      database: await db.check(),
      coros: { state: 'not_built', message: 'The Coros connection is not built yet.' },
    });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, code: 'not_found', error: 'No such address.' });
  });

  // The page shell holds no training data, so it is served without a session.
  // Everything it shows comes from /api.
  app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders: res => res.set('Cache-Control', 'no-cache'),
  }));

  app.use((req, res) => res.status(404).type('text').send('Not found'));

  app.use((err, req, res, next) => {   // eslint-disable-line no-unused-vars
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    const error = status === 500 ? 'Something went wrong on the server.' : 'That request could not be read.';
    if (req.path.startsWith('/api')) return res.status(status).json({ ok: false, code: 'error', error });
    res.status(status).type('text').send(error);
  });

  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const db = createDb();
  createApp({ db }).listen(port, () => {
    console.log(`Training dashboard listening on port ${port}`);
    if (!process.env.DASHBOARD_PASSWORD || !process.env.SESSION_SECRET) {
      console.warn('DASHBOARD_PASSWORD and SESSION_SECRET must both be set before anyone can sign in.');
    }
    if (db.kind === 'memory') {
      console.warn('SUPABASE_URL and SUPABASE_SERVICE_KEY are not set. Nothing will be saved.');
    }
  });
}
