import express from 'express';
import QRCode from 'qrcode';
import { now } from '../db.js';
import { UserError, RATINGS, FINISHED, multiLine, parseMoney } from '../util.js';
import { MIME } from '../filetypes.js';
import { filesDueOn } from '../retention.js';
import { activeDonationMethods } from '../settings.js';

export const sendFile = (res, uploads, file) =>
  res.download(uploads.pathOf(file), file.name, {
    dotfiles: 'allow', cacheControl: false,
    headers: { 'Content-Type': MIME[file.ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Security-Policy': "default-src 'none'; sandbox" },
  });

export function customerRoutes({ db, config, settings, uploads, requests, signer, mail, limit }) {
  const r = express.Router();

  const load = (req, res, next) => {
    res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.locals.noindex = true;
    req.request = requests.byToken(req.params.token);
    if (!req.request) return next(new UserError('This private link isn’t active. It may have been replaced by a newer one, or the request may have been deleted. Please check your latest email from me.', 404, 'This link isn’t working'));
    res.locals.base = `/r/${req.params.token}`;
    next();
  };

  async function show(req, res, extra = {}) {
    const q = req.request;
    const completed = requests.files(q.id, 'completed');
    const wallets = await Promise.all(res.locals.donate.crypto.map(async (w) => ({
      ...w, qr: await QRCode.toString(w.address, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' }),
    })));
    res.render('request', {
      r: q, completed, originals: requests.files(q.id, 'original'), replies: requests.files(q.id, 'reply'), messages: requests.messages(q.id),
      payments: requests.payments(q.id), feedback: requests.feedback(q.id), wallets, due: filesDueOn(q, completed, settings),
      formToken: signer.formToken(), done: req.query.done, errors: {}, values: {}, rejected: [], files: [], draft: '', ...extra,
    });
  }

  r.get('/r/:token', limit.page, load, (req, res) => show(req, res));
  r.get('/r/:token/received', limit.page, load, (req, res) => res.render('received', { r: req.request, fileCount: requests.files(req.request.id).length }));

  r.post('/r/:token/reply', limit.write, load, uploads.receive('public'), async (req, res) => {
    const q = req.request;
    if (q.status === 'closed') throw new UserError('This request is closed. If you need more help, please start a new request.', 409);
    const body = multiLine(req.body?.message);
    const { draft, files, rejected } = uploads.collect(req, 'public');
    const errors = {};
    if (body.length > 5000) errors.message = 'That’s a little too long (up to 5,000 characters).';
    else if (!body && !files.length) errors.message = 'Please type a message or add a file, then press “Send my reply”.';
    if (rejected.length) errors.files = 'Some files couldn’t be added. The others are safely attached.';
    if (Object.keys(errors).length) { res.status(422); return show(req, res, { errors, rejected, files, draft: draft?.token || '', values: { message: body } }); }
    requests.addMessage(q.id, 'customer', 'reply', body, draft);
    if (q.status === 'waiting') requests.setStatus(q.id, 'under_review');
    mail.queue('admin_reply', q.id);
    res.redirect(303, `${res.locals.base}?done=reply#messages`);
  });

  r.post('/r/:token/feedback', limit.write, load, async (req, res) => {
    const q = req.request;
    if (!FINISHED.includes(q.status)) throw new UserError('You can leave feedback once your request is complete.', 409);
    const rating = Number(req.body.rating);
    const comment = multiLine(req.body.comment).slice(0, 2000);
    if (!RATINGS[rating]) { res.status(422); return show(req, res, { errors: { rating: 'Please choose how you feel about the work.' }, values: { comment } }); }
    db.prepare('INSERT INTO feedback VALUES (?, ?, ?, ?) ON CONFLICT(request_id) DO UPDATE SET rating = excluded.rating, comment = excluded.comment, created_at = excluded.created_at').run(q.id, rating, comment, now());
    requests.touch(q.id, 'customer');
    mail.queue('admin_feedback', q.id);
    res.redirect(303, `${res.locals.base}?done=feedback#feedback`);
  });

  // A customer telling Shaun about a donation only ever creates an UNVERIFIED record.
  r.post('/r/:token/donation', limit.write, load, uploads.receive('public'), async (req, res) => {
    const q = req.request;
    const active = activeDonationMethods(settings, db);
    const b = req.body || {};
    const wallet = b.method === 'crypto' && active.crypto.find((w) => String(w.id) === b.wallet);
    const currency = b.method === 'paypal' && active.paypal ? active.paypal.currency : b.method === 'eft' && active.eft ? settings.get('donations').currency : wallet ? wallet.asset : null;
    if (!currency) throw new UserError('That way of donating isn’t available at the moment.', 409);
    if (db.prepare("SELECT COUNT(*) n FROM payments WHERE request_id = ? AND status = 'unverified' AND source = 'customer'").get(q.id).n >= 5) throw new UserError('Thank you. I already have your earlier messages about this and will check them soon.', 409);
    const cents = wallet ? null : parseMoney(b.amount);
    if (Number.isNaN(cents)) { res.status(422); return show(req, res, { errors: { amount: 'Please type the amount as a number, like 100 or 100.50, or leave it empty.', method: b.method } }); }
    let proof = null;
    if (b.method === 'eft') {
      const { draft, files, rejected } = uploads.collect(req, 'public');
      if (rejected.length) { res.status(422); return show(req, res, { errors: { proof: `“${rejected[0].name}” ${rejected[0].reason}`, method: 'eft' } }); }
      proof = files[0]?.id || null;
      uploads.attach(draft, q.id, 'proof');
    }
    db.prepare("INSERT INTO payments (request_id, method, amount_cents, currency, note, proof_file_id, status, source, created_at) VALUES (?, ?, ?, ?, ?, ?, 'unverified', 'customer', ?)")
      .run(q.id, b.method, cents, currency, wallet ? `${wallet.asset} on ${wallet.network}` : null, proof, now());
    requests.touch(q.id, 'customer');
    mail.queue('admin_payment', q.id);
    res.redirect(303, `${res.locals.base}?done=donation#support`);
  });

  // The page links here; each click makes a fresh link that stops working after a few minutes.
  r.get('/r/:token/files/:id', limit.page, load, (req, res) => {
    const file = requests.files(req.request.id, 'original', 'reply', 'completed').find((x) => x.id === req.params.id);
    if (!file) throw new UserError('That file isn’t here any more. It may have been deleted to protect your privacy.', 404, 'File not found');
    const { exp, sig } = signer.signDownload(file.id, req.request.link_nonce, config.downloadLinkMinutes);
    res.redirect(302, `/download/${file.id}?exp=${exp}&sig=${sig}`);
  });
  r.get('/download/:id', limit.page, (req, res) => {
    res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    const file = db.prepare("SELECT f.*, r.link_nonce FROM files f JOIN requests r ON r.id = f.request_id WHERE f.id = ? AND r.link_active = 1 AND f.kind IN ('original','reply','completed')").get(req.params.id);
    const state = file ? signer.checkDownload(file.id, file.link_nonce, req.query.exp, req.query.sig) : 'invalid';
    if (state === 'expired') throw new UserError('For your privacy, download links only work for a short time. Please go back to your private page and press the download button again.', 410, 'This download link has expired');
    if (state !== 'ok') throw new UserError('This download link isn’t valid. Please open your private page from my email and press the download button there.', 404, 'This link isn’t working');
    sendFile(res, uploads, file);
  });
  return r;
}
