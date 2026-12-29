import express from 'express';
import { TYPES, isDate, isEmail, multiLine, oneLine } from '../util.js';

const HOURS48 = 48 * 36e5;

export function publicRoutes({ db, uploads, requests, signer, mail, limit, f }) {
  const r = express.Router();

  r.get('/', (_req, res) => res.render('home', { services: db.prepare('SELECT * FROM services WHERE visible = 1 ORDER BY sort, id').all() }));
  r.get('/privacy', (_req, res) => res.render('privacy'));
  r.get('/terms', (_req, res) => res.render('terms'));
  r.get('/support', (_req, res) => res.render('support'));
  r.get('/robots.txt', (_req, res) => res.type('text').send('User-agent: *\nDisallow: /admin\nDisallow: /r/\nDisallow: /download/\nDisallow: /api/\n'));

  const showForm = (res, data = {}) => res.render('ask', {
    values: {}, errors: {}, rejected: [], files: [], draft: '', formToken: signer.formToken(), today: f.localDay(), ...data,
  });
  r.get('/ask', (req, res) => showForm(res, { values: { type: TYPES[req.query.type] ? req.query.type : '' } }));

  r.post('/ask', limit.upload, limit.submit, uploads.receive('public'), (req, res) => {
    const b = req.body || {};
    const values = {
      type: b.type, description: multiLine(b.description), preferredDate: String(b.preferredDate || '').trim(),
      name: oneLine(b.name, 100), email: String(b.email || '').trim(), consent: b.consent === 'yes',
    };
    const errors = {};
    if (!Object.hasOwn(TYPES, String(values.type))) errors.type = 'Please choose the type of help you need.';
    if (values.description.length < 5) errors.description = 'Please tell me what you would like me to do. A sentence or two is plenty.';
    else if (values.description.length > 5000) errors.description = 'That’s a little too long for this box (up to 5,000 characters). You could put the details in a document and attach it.';
    if (values.preferredDate && (!isDate(values.preferredDate) || values.preferredDate < f.localDay())) errors.preferredDate = 'Please choose today or a later date, or leave this empty.';
    if (!values.name) errors.name = 'Please enter your name.';
    if (!values.email) errors.email = 'Please enter your email address, so I can reply to you.';
    else if (!isEmail(values.email)) errors.email = 'That email address doesn’t look complete. It should look like name@example.com.';
    if (!values.consent) errors.consent = 'Please tick the box to say I may use what you’ve sent to help with this request.';

    const { draft, files, rejected } = uploads.collect(req, 'public');
    if (rejected.length) errors.files = 'Some files couldn’t be added. The others are safely attached.';

    // Spam checks that need nothing from real visitors: a hidden box and a minimum time.
    const form = signer.checkForm(b.formToken);
    let formToken = b.formToken;
    if (!form.ok || form.ageMs > HOURS48) {
      errors.form = 'This page was open for a long time. What you typed is still here. Please press “Send my request” again.';
      formToken = signer.formToken();
    } else if (b.website || form.ageMs < 3000) {
      errors.form = 'Your request wasn’t sent because something looked automatic. What you typed is still here. Please check it and press “Send my request” again.';
    }

    if (Object.keys(errors).length) {
      res.status(422);
      return showForm(res, { values, errors, rejected, files, draft: draft?.token || '', formToken });
    }

    // Pressing "Send" twice must not create two requests.
    const twin = db.prepare('SELECT * FROM requests WHERE form_nonce = ?').get(form.nonce);
    if (twin && twin.email === values.email && twin.description === values.description) return res.redirect(303, `/r/${signer.linkToken(twin.link_nonce)}/received`);

    const request = requests.create({ ...values, formNonce: twin ? null : form.nonce }, draft);
    mail.queue('received', request.id);
    mail.queue('admin_new', request.id);
    res.redirect(303, `/r/${signer.linkToken(request.link_nonce)}/received`);
  });

  r.get('/lost-link', (_req, res) => res.render('lost-link', { done: false, errors: {}, values: {} }));
  r.post('/lost-link', limit.lost, (req, res) => {
    const values = { ref: oneLine(req.body.ref, 20).toUpperCase().replace(/\s/g, ''), email: String(req.body.email || '').trim() };
    const errors = {};
    if (!values.ref) errors.ref = 'Please enter your reference number.';
    if (!isEmail(values.email)) errors.email = 'Please enter the email address you used, like name@example.com.';
    if (Object.keys(errors).length) return res.status(422).render('lost-link', { done: false, errors, values });
    const found = db.prepare('SELECT * FROM requests WHERE ref = ? AND lower(email) = lower(?) AND link_active = 1').get(values.ref, values.email);
    const recent = found && db.prepare("SELECT 1 FROM outbox WHERE request_id = ? AND template = 'link' AND created_at > ?").get(found.id, new Date(Date.now() - 6e5).toISOString());
    if (found && !recent) mail.queue('link', found.id);
    // The same answer either way, so nobody can use this to discover who has asked for help.
    res.render('lost-link', { done: true, errors: {}, values });
  });
  return r;
}
