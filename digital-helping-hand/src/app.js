import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { openDb } from './db.js';
import { createSettings, activeDonationMethods } from './settings.js';
import { createSigner } from './security.js';
import { createUploads } from './uploads.js';
import { createRequests } from './requests.js';
import { createRetention } from './retention.js';
import { createMail } from './mail.js';
import { GROUPS, PUBLIC_EXT, ADMIN_EXT } from './filetypes.js';
import * as util from './util.js';
import { publicRoutes } from './routes/public.js';
import { uploadRoutes } from './routes/uploads.js';
import { customerRoutes } from './routes/customer.js';
import { adminRoutes } from './routes/admin.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN = 60 * 1000;

// Requests allowed per visitor. Generous, because many people on mobile data share one address.
const RATES = { submit: [20, 60 * MIN], upload: [200, 15 * MIN], page: [400, 15 * MIN], write: [60, 15 * MIN], lost: [5, 60 * MIN], login: [10, 15 * MIN] };

export function createApp(config, { logger = console, rates = {} } = {}) {
  const db = openDb(config.dataDir);
  const settings = createSettings(db);
  const signer = createSigner(config.appSecret);
  const uploads = createUploads({ db, config, settings });
  const requests = createRequests({ db, config, signer, uploads });
  const retention = createRetention({ db, settings, requests, uploads });
  const mail = createMail({ db, config, settings, requests, logger });

  const limit = Object.fromEntries(Object.entries({ ...RATES, ...rates }).map(([name, [max, windowMs]]) => [name, rateLimit({
    windowMs, limit: max, standardHeaders: 'draft-7', legacyHeaders: false,
    skipSuccessfulRequests: name === 'login', skipFailedRequests: name === 'submit',
    handler: (_req, _res, next) => next(new util.UserError(`That’s a lot of tries in a short time, so there’s a short pause to keep the site safe. Please wait ${windowMs > 30 * MIN ? 'about an hour' : 'about 15 minutes'} and try again. Nothing is wrong with your device.`, 429, 'Please wait a little while')),
  })]));

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('query parser', 'simple');
  app.set('views', path.join(root, 'views'));
  app.set('view engine', 'ejs');
  app.set('view cache', config.production);

  app.use(helmet({
    contentSecurityPolicy: { useDefaults: false, directives: {
      defaultSrc: ["'none'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'"],
      connectSrc: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"], baseUri: ["'none'"], manifestSrc: ["'self'"],
    } },
    referrerPolicy: { policy: 'no-referrer' }, // private links must never leak to other sites
    crossOriginEmbedderPolicy: false,
    strictTransportSecurity: config.production ? { maxAge: 31536000, includeSubDomains: false } : false,
  }));
  app.use('/static', express.static(path.join(root, 'public'), { maxAge: config.production ? '7d' : 0, index: false }));

  const version = crypto.createHash('sha1').update(['site.css', 'site.js', 'uploader.js', 'ask.js'].map((f) => fs.readFileSync(path.join(root, 'public', f))).join()).digest('hex').slice(0, 8);
  const f = util.formatters(config.timeZone);
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const all = settings.all();
    Object.assign(res.locals, {
      biz: all.business, legal: all.legal, pricing: all.pricing, f, util, v: version, path: req.path, admin: null, noindex: false,
      limits: uploads.limits(), GROUPS, accept: [...PUBLIC_EXT].map((e) => `.${e}`).join(','), adminAccept: [...ADMIN_EXT].map((e) => `.${e}`).join(','),
      donate: activeDonationMethods(settings, db), donations: all.donations, retention: all.retention, year: f.localDay().slice(0, 4),
    });
    next();
  });
  app.use(express.urlencoded({ extended: false, limit: '200kb' }));

  const ctx = { app, db, config, settings, signer, uploads, requests, retention, mail, limit, logger, f };
  app.get('/healthz', (_req, res) => { db.prepare('SELECT 1').get(); res.type('text').send('ok'); });
  app.get('/favicon.ico', (_req, res) => res.redirect(301, '/static/icon.svg'));
  app.use(uploadRoutes(ctx));
  app.use('/admin', adminRoutes(ctx));
  app.use(customerRoutes(ctx));
  app.use(publicRoutes(ctx));

  app.use((_req, _res, next) => next(new util.UserError('That page doesn’t exist, or the link is no longer active.', 404, 'We couldn’t find that page')));
  app.use((err, req, res, _next) => {
    if (res.headersSent) return res.destroy();
    const status = err.friendly ? err.status : err.status >= 400 && err.status < 500 ? err.status : 500;
    // Log the kind of problem, never the address: it may contain a private link.
    if (status >= 500 && !err.friendly) logger.error('Unexpected error:', err.stack || err);
    const message = err.friendly ? err.message : status === 500 ? 'Something went wrong on this website. It’s not something you did. Please try again in a few minutes.' : 'That request couldn’t be understood. Please go back and try again.';
    res.status(status);
    if (req.path.startsWith('/api/')) return res.json({ error: message });
    res.render('error', { title: err.title || (status === 500 ? 'Sorry, something went wrong' : 'There’s a small problem'), message, noindex: true });
  });
  return ctx;
}
