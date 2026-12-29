import express from 'express';
import QRCode from 'qrcode';
import yazl from 'yazl';
import { now } from '../db.js';
import { randomToken, sha256, safeEqual, checkPassword, checkTotp } from '../security.js';
import { UserError, STATUSES, TYPES, METHODS, RATINGS, oneLine, multiLine, parseMoney, csvCell, dayBoundary, isEmail } from '../util.js';
import { validPaypalUrl, activeDonationMethods } from '../settings.js';
import { NETWORKS, checkAddress } from '../wallets.js';
import { sendFile } from './customer.js';

const SESSION_HOURS = 12;
const PER_PAGE = 25;

export function adminRoutes({ app, db, config, settings, signer, uploads, requests, retention, mail, limit, f }) {
  const r = express.Router();
  const cookieName = config.production ? '__Host-session' : 'session';
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.production, path: '/' };
  // Changing the password or 2FA secret signs out every existing session.
  const credential = sha256(`${config.adminEmail}|${config.adminPasswordHash}|${config.adminTotpSecret}`);

  const cookie = (req) => (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  const session = (req) => {
    const token = cookie(req);
    return token && db.prepare('SELECT * FROM admin_sessions WHERE hash = ? AND credential = ? AND expires_at > ?').get(sha256(token), credential, now());
  };
  app.locals.adminSession = session;

  r.use((_req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); res.locals.noindex = true; next(); });

  const loginPage = (res, error = '', email = '') => res.render('admin/login', { error, email, twoFactor: Boolean(config.adminTotpSecret), formToken: signer.formToken() });
  r.get('/login', (req, res) => (session(req) ? res.redirect('/admin') : loginPage(res)));
  r.post('/login', limit.login, async (req, res) => {
    const { email = '', password = '', code = '' } = req.body;
    const fresh = signer.checkForm(req.body.formToken);
    if (!fresh.ok || fresh.ageMs > 864e5) { res.status(403); return loginPage(res, 'This page had expired. Please sign in again.', email); }
    const okPassword = await checkPassword(password, config.adminPasswordHash);
    const okEmail = safeEqual(String(email).trim().toLowerCase(), config.adminEmail);
    let ok = okPassword && okEmail;
    if (ok && config.adminTotpSecret) {
      const last = Number(db.prepare("SELECT value FROM settings WHERE key = 'totp_last'").get()?.value || 0);
      const step = checkTotp(config.adminTotpSecret, code, last);
      if (step) settings.set('totp_last', step); else ok = false;
    }
    if (!ok) { res.status(401); return loginPage(res, `Those details don’t match. Please check ${config.adminTotpSecret ? 'your email, password and 6-digit code' : 'your email and password'} and try again.`, email); }
    const token = randomToken();
    db.prepare('INSERT INTO admin_sessions VALUES (?, ?, ?, ?)').run(sha256(token), randomToken(), credential, new Date(Date.now() + SESSION_HOURS * 36e5).toISOString());
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: SESSION_HOURS * 36e5 });
    res.redirect(303, '/admin');
  });

  r.use((req, res, next) => {
    req.session = session(req);
    if (!req.session) {
      if (req.method === 'GET') return res.redirect(303, '/admin/login');
      return next(new UserError('You’ve been signed out. Please sign in again.', 401));
    }
    res.locals.admin = { csrf: req.session.csrf };
    res.locals.done = req.query.done;
    next();
  });
  // Every change must carry the secret from the page (protects against forged requests).
  const csrf = (req, _res, next) => next(safeEqual(req.body?.csrf || '', req.session.csrf) ? undefined : new UserError('That page had expired. Please go back, refresh it and try again.', 403));

  r.post('/logout', csrf, (req, res) => {
    db.prepare('DELETE FROM admin_sessions WHERE hash = ?').run(req.session.hash);
    res.clearCookie(cookieName, cookieOptions);
    res.redirect(303, '/admin/login');
  });

  // ---- Request list ----
  function filters(q) {
    const where = ['1=1'], args = [];
    const text = oneLine(q.q, 100);
    if (text) {
      where.push("(ref LIKE ? ESCAPE '!' OR name LIKE ? ESCAPE '!' OR email LIKE ? ESCAPE '!' OR description LIKE ? ESCAPE '!')");
      args.push(...Array(4).fill(`%${text.replace(/[!%_]/g, '!$&')}%`));
    }
    if (Object.hasOwn(STATUSES, q.status || '')) { where.push('status = ?'); args.push(q.status); }
    const from = dayBoundary(q.from, config.timeZone), to = dayBoundary(q.to, config.timeZone, true);
    if (from) { where.push('created_at >= ?'); args.push(from); }
    if (to) { where.push('created_at < ?'); args.push(to); }
    const values = { q: text, status: Object.hasOwn(STATUSES, q.status || '') ? q.status : '', from: from ? q.from : '', to: to ? q.to : '' };
    return { sql: where.join(' AND '), args, values, query: new URLSearchParams(Object.entries(values).filter(([, v]) => v)).toString() };
  }

  function setupList() {
    const s = settings.all();
    const active = activeDonationMethods(settings, db);
    const missing = [];
    if (mail.mode !== 'smtp') missing.push([mail.mode === 'preview' ? 'Email isn’t connected yet. Emails are being saved in the data/email-preview folder instead of being sent.' : 'Email isn’t connected yet. Customers are not receiving their links. Emails are waiting and will go out once it is set up.', null]);
    if (!config.adminTotpSecret) missing.push(['Turn on two-step sign-in for this dashboard (recommended). See the admin guide.', null]);
    if (!s.business.email) missing.push(['Add your public contact email.', '/admin/settings']);
    if (!s.legal.responsibleParty || !s.legal.address || !s.legal.hosting || !s.legal.toolsUsed) missing.push(['Fill in the details for your privacy page.', '/admin/settings#legal']);
    if (!s.legal.reviewed) missing.push(['Read and approve the privacy and terms pages. They show a “draft” notice until you do.', '/admin/settings#legal']);
    const d = s.donations;
    if (d.enabled && !active.any) missing.push(['Donations are on, but no method is fully set up, so nothing is shown.', '/admin/donations']);
    return missing;
  }

  r.get('/', (req, res) => {
    const flt = filters(req.query);
    const total = db.prepare(`SELECT COUNT(*) n FROM requests WHERE ${flt.sql}`).get(...flt.args).n;
    const pages = Math.max(1, Math.ceil(total / PER_PAGE));
    const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
    const rows = db.prepare(`SELECT *, (admin_seen_at IS NULL OR customer_activity_at > admin_seen_at) AS fresh,
      (SELECT COUNT(*) FROM files WHERE request_id = requests.id AND kind IN ('original','reply')) AS file_count
      FROM requests WHERE ${flt.sql} ORDER BY fresh DESC, created_at DESC LIMIT ? OFFSET ?`).all(...flt.args, PER_PAGE, (page - 1) * PER_PAGE);
    const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM requests GROUP BY status').all().map((x) => [x.status, x.n]));
    const failed = db.prepare("SELECT o.id, o.template, o.last_error, r.ref, r.id AS rid FROM outbox o LEFT JOIN requests r ON r.id = o.request_id WHERE o.status = 'failed' ORDER BY o.id DESC LIMIT 20").all();
    res.render('admin/list', { rows, total, page, pages, counts, values: flt.values, query: flt.query, setup: setupList(), failed });
  });

  r.get('/export.csv', (req, res) => {
    const flt = filters(req.query);
    const rows = db.prepare(`SELECT * FROM requests WHERE ${flt.sql} ORDER BY created_at DESC`).all(...flt.args);
    const head = ['Reference', 'Sent on', 'Status', 'Type of help', 'Name', 'Email', 'Preferred date', 'Request', 'Files from customer', 'Completed files', 'Finished on', 'Confirmed donations', 'Agreed price', 'Price paid', 'Rating', 'Feedback'];
    const lines = rows.map((x) => {
      const files = requests.files(x.id);
      const fb = requests.feedback(x.id);
      const gifts = requests.payments(x.id).filter((p) => p.status === 'confirmed').map((p) => (p.amount_cents ? f.money(p.amount_cents, p.currency) : `${p.currency} (no amount)`)).join('; ');
      return [x.ref, f.dateTime(x.created_at), STATUSES[x.status].label, TYPES[x.type].label, x.name, x.email, x.preferred_date, x.description,
        files.filter((y) => ['original', 'reply'].includes(y.kind)).length, files.filter((y) => y.kind === 'completed').length, f.dateTime(x.finished_at), gifts,
        x.price_cents ? f.money(x.price_cents, x.price_currency) : '', x.price_cents ? (x.price_paid_at ? 'Yes' : 'No') : '', fb ? RATINGS[fb.rating] : '', fb?.comment];
    });
    res.attachment(`requests-${f.localDay()}.csv`).type('text/csv; charset=utf-8').send(`\ufeff${[head, ...lines].map((l) => l.map(csvCell).join(',')).join('\r\n')}\r\n`);
  });

  r.post('/emails/:id/retry', csrf, (req, res) => { mail.retry(Number(req.params.id)); mail.flush(); res.redirect(303, '/admin?done=retry'); });

  // ---- One request ----
  r.param('id', (req, _res, next, id) => {
    if (!req.path.startsWith('/requests/')) return next();
    req.request = requests.byId(id);
    next(req.request ? undefined : new UserError('That request doesn’t exist. It may have been deleted.', 404, 'Request not found'));
  });
  const back = (req, res, done, hash = '') => res.redirect(303, `/admin/requests/${req.request.id}?done=${done}${hash}`);

  const showRequest = (req, res, extra = {}) => {
    const q = req.request;
    res.render('admin/request', {
      r: q, files: requests.files(q.id), messages: requests.messages(q.id), payments: requests.payments(q.id), feedback: requests.feedback(q.id),
      notes: db.prepare('SELECT * FROM notes WHERE request_id = ? ORDER BY id DESC').all(q.id),
      emails: db.prepare('SELECT template, status, created_at, sent_at, last_error FROM outbox WHERE request_id = ? ORDER BY id DESC LIMIT 15').all(q.id),
      link: q.link_active ? requests.linkFor(q) : null, mailMode: mail.mode, errors: {}, values: {}, draft: '', draftFiles: [], rejected: [], ...extra,
    });
  };
  r.get('/requests/:id', (req, res) => {
    db.prepare('UPDATE requests SET admin_seen_at = ? WHERE id = ?').run(now(), req.request.id);
    showRequest(req, res);
  });

  r.post('/requests/:id/message', csrf, (req, res) => {
    const body = multiLine(req.body.message).slice(0, 10000);
    if (!body) { res.status(422); return showRequest(req, res, { errors: { message: 'Please type a message first.' } }); }
    const kind = req.body.kind === 'question' ? 'question' : 'update';
    const messageId = requests.addMessage(req.request.id, 'admin', kind, body);
    if (kind === 'question') requests.setStatus(req.request.id, 'waiting');
    if (req.body.notify === 'yes') mail.queue(kind, req.request.id, { messageId });
    back(req, res, 'message', '#conversation');
  });

  r.post('/requests/:id/deliver', uploads.receive('admin'), csrf, (req, res) => {
    const q = req.request;
    const body = multiLine(req.body.message).slice(0, 10000);
    const { draft, files, rejected } = uploads.collect(req, 'admin');
    const errors = {};
    if (rejected.length) errors.deliver = 'Some files couldn’t be added. See the reasons below.';
    else if (!files.length && !body) errors.deliver = 'Please add a finished file or type a message for the customer.';
    if (errors.deliver) { res.status(422); return showRequest(req, res, { errors, rejected, draft: draft?.token || '', draftFiles: files, values: { deliver: body } }); }
    const complete = req.body.complete === 'yes';
    const messageId = requests.addMessage(q.id, 'admin', 'delivery', body, draft);
    if (complete) requests.setStatus(q.id, 'completed');
    if (req.body.notify === 'yes') mail.queue(complete ? 'completed' : 'update', q.id, { messageId });
    back(req, res, complete ? 'delivered' : 'shared', '#conversation');
  });

  r.post('/requests/:id/status', csrf, (req, res) => {
    const { status } = req.body;
    if (!Object.hasOwn(STATUSES, status || '')) throw new UserError('Please choose a status from the list.');
    if (requests.setStatus(req.request.id, status) && req.body.notify === 'yes') mail.queue(status === 'completed' ? 'completed' : 'status', req.request.id, { status });
    back(req, res, 'status');
  });

  r.post('/requests/:id/notes', csrf, (req, res) => {
    const body = multiLine(req.body.note).slice(0, 10000);
    if (body) db.prepare('INSERT INTO notes (request_id, body, created_at) VALUES (?, ?, ?)').run(req.request.id, body, now());
    back(req, res, 'note', '#notes');
  });
  r.post('/requests/:id/notes/:note/delete', csrf, (req, res) => {
    db.prepare('DELETE FROM notes WHERE id = ? AND request_id = ?').run(Number(req.params.note), req.request.id);
    back(req, res, 'note-deleted', '#notes');
  });

  r.post('/requests/:id/link', csrf, (req, res) => {
    const id = req.request.id;
    if (req.body.action === 'send') { if (!req.request.link_active) throw new UserError('The private link is turned off. Make a new one first.', 409); mail.queue('link', id); return back(req, res, 'link-sent', '#link'); }
    if (req.body.action === 'off') { requests.setLinkActive(id, false); return back(req, res, 'link-off', '#link'); }
    if (req.body.action === 'replace') { requests.replaceLink(id); mail.queue('link', id); return back(req, res, 'link-new', '#link'); }
    throw new UserError('Please choose what to do with the link.');
  });

  r.post('/requests/:id/payments', csrf, (req, res) => {
    const cents = parseMoney(req.body.amount);
    const currency = oneLine(req.body.currency, 10).toUpperCase();
    if (!cents || !/^[A-Z0-9]{2,10}$/.test(currency) || !METHODS[req.body.method]) { res.status(422); return showRequest(req, res, { errors: { payment: 'Please enter an amount such as 150, a currency such as ZAR, and a method.' } }); }
    db.prepare("INSERT INTO payments (request_id, method, amount_cents, currency, note, status, source, created_at, decided_at) VALUES (?, ?, ?, ?, ?, 'confirmed', 'admin', ?, ?)")
      .run(req.request.id, req.body.method, cents, currency, oneLine(req.body.note, 300) || null, now(), now());
    back(req, res, 'payment', '#payments');
  });
  r.post('/requests/:id/payments/:payment', csrf, (req, res) => {
    const status = req.body.status;
    if (!['confirmed', 'not_received', 'unverified'].includes(status)) throw new UserError('Please choose a payment status.');
    db.prepare('UPDATE payments SET status = ?, decided_at = ? WHERE id = ? AND request_id = ?').run(status, status === 'unverified' ? null : now(), Number(req.params.payment), req.request.id);
    back(req, res, 'payment', '#payments');
  });
  r.post('/requests/:id/price', csrf, (req, res) => {
    if (!settings.get('pricing').enabled) throw new UserError('Paid services are turned off in Settings.', 409);
    const cents = parseMoney(req.body.amount);
    const currency = oneLine(req.body.currency, 3).toUpperCase() || settings.get('donations').currency;
    if (Number.isNaN(cents) || !/^[A-Z]{3}$/.test(currency)) { res.status(422); return showRequest(req, res, { errors: { price: 'Please enter an amount such as 250 and a currency such as ZAR, or leave the amount empty to remove the price.' } }); }
    const paid = cents && req.body.paid === 'yes' ? req.request.price_paid_at || now() : null;
    db.prepare('UPDATE requests SET price_cents = ?, price_currency = ?, price_note = ?, price_paid_at = ? WHERE id = ?').run(cents, cents ? currency : null, cents ? multiLine(req.body.note).slice(0, 1000) : null, paid, req.request.id);
    back(req, res, 'price', '#payments');
  });

  r.get('/requests/:id/files/:file', (req, res) => {
    const file = requests.files(req.request.id).find((x) => x.id === req.params.file);
    if (!file) throw new UserError('That file no longer exists.', 404, 'File not found');
    sendFile(res, uploads, file);
  });
  r.post('/requests/:id/files/:file/delete', csrf, (req, res) => {
    const file = requests.files(req.request.id).find((x) => x.id === req.params.file);
    if (file) uploads.removeFile(file);
    back(req, res, 'file-deleted', '#files');
  });
  r.get('/requests/:id/all.zip', (req, res, next) => {
    const list = requests.files(req.request.id);
    if (!list.length) throw new UserError('There are no files on this request.', 404, 'No files');
    const zip = new yazl.ZipFile();
    const used = new Set();
    const folder = { original: 'from-customer', reply: 'from-customer', completed: 'completed', proof: 'proof-of-payment' };
    for (const x of list) {
      let name = `${folder[x.kind]}/${x.name}`;
      for (let i = 2; used.has(name.toLowerCase()); i++) name = `${folder[x.kind]}/(${i}) ${x.name}`;
      used.add(name.toLowerCase());
      zip.addFile(uploads.pathOf(x), name, { compress: false, mtime: new Date(x.created_at) });
    }
    zip.on('error', next);
    zip.end();
    res.attachment(`${req.request.ref}.zip`);
    zip.outputStream.on('error', next).pipe(res);
  });
  r.post('/requests/:id/delete', csrf, (req, res) => {
    if (req.body.sure !== 'yes') { res.status(422); return showRequest(req, res, { errors: { delete: 'Nothing was deleted. Please tick the box to confirm first.' } }); }
    if (req.body.what === 'files') { requests.deleteFiles(req.request, requests.files(req.request.id), 'deleted by admin'); return back(req, res, 'files-deleted'); }
    requests.remove(req.request, 'deleted by admin');
    res.redirect(303, '/admin?done=deleted');
  });

  // ---- Services ----
  const listServices = () => db.prepare('SELECT * FROM services ORDER BY sort, id').all();
  const showServices = (res, error = '') => res.render('admin/services', { services: listServices(), error });
  r.get('/services', (_req, res) => showServices(res));
  r.post('/services{/:service}', csrf, (req, res) => {
    const id = Number(req.params.service) || null;
    if (id && req.body.action === 'delete') { db.prepare('DELETE FROM services WHERE id = ?').run(id); return res.redirect(303, '/admin/services?done=saved'); }
    const title = oneLine(req.body.title, 80), description = oneLine(req.body.description, 400);
    if (!title || !description) { res.status(422); return showServices(res, 'Please fill in both a name and a description.'); }
    const args = [title, description, Math.trunc(Number(req.body.sort)) || 0, req.body.visible === 'yes' ? 1 : 0];
    if (id) db.prepare('UPDATE services SET title = ?, description = ?, sort = ?, visible = ? WHERE id = ?').run(...args, id);
    else db.prepare('INSERT INTO services (title, description, sort, visible) VALUES (?, ?, ?, ?)').run(...args);
    res.redirect(303, '/admin/services?done=saved');
  });

  // ---- Settings ----
  const showSettings = (res, extra = {}) => res.render('admin/settings', { s: settings.all(), hardMax: config.hardMaxFileMb, mailMode: mail.mode, notifyEmail: config.notifyEmail, errors: [], ...extra });
  r.get('/settings', (_req, res) => showSettings(res));
  r.post('/settings', csrf, (req, res) => {
    const b = req.body, errors = [];
    const whole = (key, label, min, max) => { const n = Number(b[key]); if (!Number.isInteger(n) || n < min || n > max) errors.push(`${label} must be a whole number from ${min} to ${max}.`); return n; };
    const s = {
      business: { name: oneLine(b.name, 80), ownerName: oneLine(b.ownerName, 60), email: oneLine(b.email, 254), phone: oneLine(b.phone, 40), whatsapp: oneLine(b.whatsapp, 40), hours: oneLine(b.hours, 200), area: oneLine(b.area, 100) },
      legal: { responsibleParty: oneLine(b.responsibleParty, 150), address: oneLine(b.address, 300), toolsUsed: multiLine(b.toolsUsed).slice(0, 2000), hosting: oneLine(b.hosting, 300), reviewed: b.reviewed === 'yes' },
      uploads: { maxFileMb: whole('maxFileMb', 'Largest single file', 1, config.hardMaxFileMb), maxTotalMb: whole('maxTotalMb', 'Largest total', 1, 10240), maxFiles: whole('maxFiles', 'Number of files', 1, 50) },
      retention: { enabled: b.retentionEnabled === 'yes', filesDays: whole('filesDays', 'Days to keep files', 1, 3650), recordDays: whole('recordDays', 'Days to keep records', 1, 3650), inactiveDays: whole('inactiveDays', 'Days before an inactive request is deleted', 14, 3650) },
      pricing: { enabled: b.pricingEnabled === 'yes' },
    };
    if (!s.business.name || !s.business.ownerName) errors.push('Please enter your business name and your own name.');
    if (s.business.email && !isEmail(s.business.email)) errors.push('The contact email doesn’t look complete.');
    if (s.uploads.maxTotalMb < s.uploads.maxFileMb) errors.push('The largest total must be at least as big as the largest single file.');
    if (s.retention.recordDays < s.retention.filesDays) errors.push('Records must be kept for at least as long as files.');
    if (s.legal.reviewed && (!s.legal.responsibleParty || !s.legal.address)) errors.push('Please fill in the responsible person and address before you mark the privacy and terms pages as reviewed.');
    if (errors.length) { res.status(422); return showSettings(res, { errors, s: { ...settings.all(), ...s } }); }
    for (const [k, v] of Object.entries(s)) settings.set(k, v);
    res.redirect(303, '/admin/settings?done=saved');
  });
  r.post('/settings/test-email', csrf, (_req, res) => { mail.queue('test'); res.redirect(303, '/admin/settings?done=test'); });
  r.post('/settings/cleanup', csrf, (_req, res) => { const n = retention.run(); res.redirect(303, `/admin/settings?done=cleanup&files=${n.files}&requests=${n.requests}#retention`); });

  // ---- Donations ----
  const showDonations = async (res, extra = {}) => {
    const wallets = await Promise.all(db.prepare('SELECT * FROM wallets ORDER BY id').all().map(async (w) => ({ ...w, qr: await QRCode.toString(w.address, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' }) })));
    res.render('admin/donations', { d: settings.get('donations'), active: activeDonationMethods(settings, db), wallets, networks: Object.keys(NETWORKS), errors: [], wallet: {}, ...extra });
  };
  r.get('/donations', (_req, res) => showDonations(res));
  r.post('/donations', csrf, async (req, res) => {
    const b = req.body, errors = [];
    const d = {
      enabled: b.enabled === 'yes', intro: multiLine(b.intro).slice(0, 1000), currency: oneLine(b.currency, 3).toUpperCase(),
      paypal: { enabled: b.paypalEnabled === 'yes', url: oneLine(b.paypalUrl, 500), currency: oneLine(b.paypalCurrency, 3).toUpperCase() },
      eft: {
        enabled: b.eftEnabled === 'yes', accountHolder: oneLine(b.accountHolder, 100), bank: oneLine(b.bank, 60), accountNumber: oneLine(b.accountNumber, 30).replace(/[^\d ]/g, ''),
        branchCode: oneLine(b.branchCode, 12).replace(/\D/g, ''), accountType: oneLine(b.accountType, 40), swift: oneLine(b.swift, 11).toUpperCase(), showPublicly: b.eftPublic === 'yes',
      },
      crypto: { enabled: b.cryptoEnabled === 'yes' },
    };
    if (!/^[A-Z]{3}$/.test(d.currency)) errors.push('The main currency must be a three-letter code, such as ZAR.');
    if (d.paypal.url && !validPaypalUrl(d.paypal.url)) errors.push('The PayPal link must start with https:// and be on paypal.com or paypal.me.');
    if (d.paypal.currency && !/^[A-Z]{3}$/.test(d.paypal.currency)) errors.push('The PayPal currency must be a three-letter code, such as USD.');
    if (d.paypal.enabled && (!d.paypal.url || !d.paypal.currency)) errors.push('To show PayPal, please add both the link and its currency.');
    if (d.eft.enabled && !(d.eft.accountHolder && d.eft.bank && d.eft.accountNumber && d.eft.branchCode)) errors.push('To show EFT, please fill in the account holder, bank, account number and branch code.');
    if (errors.length) { res.status(422); return showDonations(res, { errors, d }); }
    settings.set('donations', d);
    res.redirect(303, '/admin/donations?done=saved');
  });
  r.post('/donations/wallets{/:wallet}', csrf, async (req, res) => {
    const id = Number(req.params.wallet) || null;
    if (id) {
      if (req.body.action === 'delete') db.prepare('DELETE FROM wallets WHERE id = ?').run(id);
      if (req.body.action === 'toggle') db.prepare('UPDATE wallets SET enabled = 1 - enabled WHERE id = ?').run(id);
      return res.redirect(303, '/admin/donations?done=saved#crypto');
    }
    const w = { asset: oneLine(req.body.asset, 10).toUpperCase(), network: String(req.body.network || ''), address: oneLine(req.body.address, 500), memo: oneLine(req.body.memo, 100) };
    const error = !/^[A-Z0-9]{2,10}$/.test(w.asset) ? 'Please enter the short name of the coin, such as BTC or USDT.' : checkAddress(w.network, w.address);
    if (error) { res.status(422); return showDonations(res, { errors: [error], wallet: { ...w, address: '' } }); }
    db.prepare('INSERT INTO wallets (asset, network, address, memo) VALUES (?, ?, ?, ?)').run(w.asset, w.network, w.address, w.memo);
    res.redirect(303, '/admin/donations?done=saved#crypto');
  });
  return r;
}
