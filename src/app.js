import express from 'express';
import { fileURLToPath } from 'node:url';
import { createAuth, cookies } from './auth.js';
import { getSettings } from './db.js';
import { adminRoutes } from './admin.js';
import { publicRoutes } from './public.js';

export function createApp(db, { password, tick, fetchText } = {}) {
  const app = express();
  const auth = createAuth(getSettings(db).secret, password);
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
  app.set('query parser', 'simple');
  app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' }); next(); });
  app.get('/healthz', (req, res) => res.send('ok'));
  app.use('/static', express.static(fileURLToPath(new URL('../public', import.meta.url)), { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: false, limit: '2mb', parameterLimit: 5000 }));
  app.use('/admin', adminRoutes(db, { auth, tick, fetchText }));
  app.use(publicRoutes(db, { isAdmin: (req) => auth.valid(cookies(req).admin) }));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(err);
    res.status(err.status ?? 500).type('text').send('Something went wrong. Please try again.');
  });
  return app;
}
