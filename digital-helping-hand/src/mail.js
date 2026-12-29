import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { now } from './db.js';
import { TYPES, STATUSES, formatters } from './util.js';
import { filesDueOn } from './retention.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const RETRY_MINUTES = [1, 5, 15, 60, 180, 720, 1440];

// Each template returns { admin?, subject, lines, quote?, button? }. Customer emails carry the private link.
const TEMPLATES = {
  received: (c) => ({
    subject: `I’ve got your request (${c.r.ref})`,
    lines: ['Thank you for getting in touch. Your request has arrived safely.', `Your reference number is ${c.r.ref}.`,
      'I’ll read through it and let you know what happens next, including how long it is likely to take.',
      'You can use your private page to see how things are going, send me a message or add a file. You don’t need an account or a password.'],
    after: ['Please keep this email. Anyone who has this link can open your request, so only share it with people you trust.'],
    button: 'Open my private page',
  }),
  link: (c) => ({
    subject: `The link to your request (${c.r.ref})`,
    lines: ['Here is the link to your private page.'],
    after: ['Anyone who has this link can open your request, so only share it with people you trust. If you didn’t ask for this email, you can ignore it.'],
    button: 'Open my private page',
  }),
  question: (c) => ({
    subject: `I have a question about your request (${c.r.ref})`,
    lines: ['I need a little more information before I carry on:'], quote: c.message?.body,
    after: ['Please use the button to answer me on your private page.'], button: 'Reply to my question',
  }),
  update: (c) => ({
    subject: `An update on your request (${c.r.ref})`,
    lines: ['Here is an update on your request:'], quote: c.message?.body, button: 'Open my private page',
  }),
  status: (c) => ({
    subject: `Your request is now “${STATUSES[c.p.status]?.label}” (${c.r.ref})`,
    lines: [STATUSES[c.p.status]?.text || ''], button: 'Open my private page',
  }),
  completed: (c) => ({
    subject: `Your work is ready (${c.r.ref})`,
    lines: ['Good news. Your request is complete.'], quote: c.message?.body,
    after: [c.hasFiles ? 'You can download your finished files from your private page. Please save them to your own device.' : 'You can read everything on your private page.',
      c.due ? `For your privacy, the files will be deleted from this website on ${c.due}.` : ''].filter(Boolean),
    button: c.hasFiles ? 'Get my finished work' : 'Open my private page',
  }),
  admin_new: (c) => ({
    admin: true, subject: `New request ${c.r.ref}: ${TYPES[c.r.type].label}`,
    lines: [`${c.r.name} has sent a new request.`, `Type of help: ${TYPES[c.r.type].label}`, `Files: ${c.fileCount}`, c.r.preferred_date ? `Hoping to have it by: ${c.f.plainDate(c.r.preferred_date)}` : 'No preferred date.'],
    button: 'Open in dashboard',
  }),
  admin_reply: (c) => ({ admin: true, subject: `${c.r.ref}: reply from ${c.r.name}`, lines: [`${c.r.name} has replied or added files.`], button: 'Open in dashboard' }),
  admin_payment: (c) => ({
    admin: true, subject: `${c.r.ref}: a donation was reported`,
    lines: [`${c.r.name} says they have sent a donation. This has NOT been confirmed.`, 'Please check your own bank, PayPal or wallet before you mark it as received.'], button: 'Open in dashboard',
  }),
  admin_feedback: (c) => ({ admin: true, subject: `${c.r.ref}: feedback from ${c.r.name}`, lines: [`${c.r.name} has left feedback.`], button: 'Open in dashboard' }),
  test: () => ({ admin: true, subject: 'Test email from your website', lines: ['If you can read this, your website can send email.'], button: 'Open dashboard' }),
};

export function createMail({ db, config, settings, requests, logger }) {
  const f = formatters(config.timeZone);
  const transport = config.smtp && nodemailer.createTransport({
    host: config.smtp.host, port: config.smtp.port, secure: config.smtp.secure, requireTLS: !config.smtp.secure && config.production,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    connectionTimeout: 20000, socketTimeout: 30000,
  });
  const mode = transport ? 'smtp' : config.production ? 'waiting' : 'preview';

  function render(row) {
    const biz = settings.get('business');
    const p = JSON.parse(row.params);
    const r = row.request_id && requests.byId(row.request_id);
    const message = p.messageId && db.prepare('SELECT * FROM messages WHERE id = ?').get(p.messageId);
    const done = r ? requests.files(r.id, 'completed') : [];
    const t = TEMPLATES[row.template]({ r, p, message, f, hasFiles: done.length > 0, fileCount: r ? requests.files(r.id).length : 0, due: r && f.date(filesDueOn(r, done, settings)) });
    const url = t.admin ? `${config.baseUrl}/admin${r ? `/requests/${r.id}` : ''}` : r.link_active ? requests.linkFor(r) : null;
    const hello = t.admin ? `Hello ${biz.ownerName},` : `Hello ${r.name},`;
    const sign = t.admin ? [] : ['Kind regards,', biz.ownerName, biz.name];
    const after = t.after || [];
    const text = [hello, ...t.lines, t.quote, url && `${t.button}:\n${url}`, ...after, sign.join('\n')].filter(Boolean).join('\n\n');
    const para = (s) => `<p style="margin:0 0 18px">${esc(s).replace(/\n/g, '<br>')}</p>`;
    const html = `<!doctype html><html lang="en"><body style="margin:0;background:#eef5f4;padding:24px 12px;font-family:Verdana,Arial,sans-serif;font-size:18px;line-height:1.6;color:#13292b">
<div style="max-width:600px;margin:0 auto;background:#fff;border-radius:12px;padding:32px 28px">
${para(hello)}${t.lines.map(para).join('')}
${t.quote ? `<div style="background:#eef5f4;border-radius:8px;padding:18px 20px;margin:0 0 22px">${esc(t.quote).replace(/\n/g, '<br>')}</div>` : ''}
${url ? `<p style="margin:26px 0"><a href="${esc(url)}" style="display:inline-block;background:#0b4f4a;color:#fff;text-decoration:none;font-weight:bold;padding:16px 26px;border-radius:10px">${esc(t.button)}</a></p><p style="margin:0 0 18px;font-size:15px;word-break:break-all">If the button doesn’t work, copy this link into your web browser:<br>${esc(url)}</p>` : ''}
${after.map(para).join('')}${sign.length ? para(sign.join('\n')) : ''}
</div></body></html>`;
    return {
      from: config.mailFrom || 'preview@localhost', to: t.admin ? config.notifyEmail : { name: r.name, address: r.email },
      replyTo: t.admin ? undefined : biz.email || config.notifyEmail, subject: t.subject, text, html,
      headers: { 'Auto-Submitted': 'auto-generated' },
    };
  }

  function queue(template, requestId = null, params = {}) {
    db.prepare('INSERT INTO outbox (request_id, template, params, next_at, created_at) VALUES (?, ?, ?, ?, ?)').run(requestId, template, JSON.stringify(params), now(), now());
    setImmediate(() => flush().catch((e) => logger.error('Email queue problem:', e.message)));
  }

  let running = null;
  function flush() { return (running ??= work().finally(() => { running = null; })); }
  async function work() {
    if (mode === 'waiting') return;
    for (;;) {
      const row = db.prepare("SELECT * FROM outbox WHERE status = 'queued' AND next_at <= ? ORDER BY id LIMIT 1").get(now());
      if (!row) return;
      try {
        const mail = render(row);
        if (mode === 'smtp') await transport.sendMail(mail);
        else {
          const dir = path.join(config.dataDir, 'email-preview');
          fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
          const to = mail.to.address || mail.to;
          fs.writeFileSync(path.join(dir, `${String(row.id).padStart(5, '0')}-${row.template}.txt`), `To: ${to}\nSubject: ${mail.subject}\n\n${mail.text}\n`);
          fs.writeFileSync(path.join(dir, `${String(row.id).padStart(5, '0')}-${row.template}.html`), mail.html);
        }
        db.prepare('UPDATE outbox SET status = ?, sent_at = ?, last_error = NULL WHERE id = ?').run(mode === 'smtp' ? 'sent' : 'preview', now(), row.id);
      } catch (e) {
        const wait = RETRY_MINUTES[row.attempts];
        logger.error(`Email ${row.id} (${row.template}) could not be sent: ${e.message}`);
        db.prepare('UPDATE outbox SET attempts = attempts + 1, status = ?, next_at = ?, last_error = ? WHERE id = ?')
          .run(wait ? 'queued' : 'failed', new Date(Date.now() + (wait || 0) * 6e4).toISOString(), String(e.message).slice(0, 300), row.id);
      }
    }
  }
  const retry = (id) => db.prepare("UPDATE outbox SET status = 'queued', attempts = 0, next_at = ? WHERE id = ? AND status = 'failed'").run(now(), id);
  return { queue, flush, mode, retry };
}
