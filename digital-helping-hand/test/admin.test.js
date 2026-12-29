import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { start, walk, PNG, PDF } from './helpers.js';
import { totp, base32Encode } from '../src/security.js';

let t, admin;
before(async () => { t = await start(); admin = await t.login(); });
after(() => t.stop());
const status = (id) => t.requests.byId(id).status;

describe('dashboard sign-in', () => {
  test('nothing opens without signing in', async () => {
    const { id } = await t.create({}, [['a.png', PNG]]);
    const file = t.requests.files(id)[0];
    for (const p of ['/admin', '/admin/export.csv', `/admin/requests/${id}`, `/admin/requests/${id}/all.zip`, `/admin/requests/${id}/files/${file.id}`, '/admin/settings', '/admin/donations', '/admin/services']) {
      const r = await t.get(p); assert.equal(r.status, 303, p); assert.equal(r.headers.get('location'), '/admin/login');
    }
    assert.equal((await t.post(`/admin/requests/${id}/delete`, { sure: 'yes', what: 'request' })).status, 401);
    assert.ok(t.requests.byId(id));
  });
  test('wrong details are refused and the cookie is protected', async () => {
    assert.equal((await t.login({ password: 'nope' })).status, 401);
    assert.equal((await t.login({ email: 'x@example.com' })).status, 401);
    assert.match(admin.setCookie, /HttpOnly/); assert.match(admin.setCookie, /SameSite=Lax/);
  });
  test('changes need the secret from the page', async () => {
    const { id } = await t.create();
    assert.equal((await admin.post(`/admin/requests/${id}/status`, { status: 'closed', csrf: 'wrong' })).status, 403);
    assert.equal((await admin.post(`/admin/requests/${id}/deliver`, { message: 'x', complete: 'yes', csrf: 'wrong' }, { files: [['a.pdf', PDF]] })).status, 403);
    assert.equal(status(id), 'received');
  });
  test('repeated wrong passwords are blocked', async () => {
    const s = await start({ rates: { login: [3, 900000] } });
    try { for (let i = 0; i < 3; i++) assert.equal((await s.login({ password: 'x' })).status, 401); assert.equal((await s.login()).status, 429); } finally { await s.stop(); }
  });
  test('two-step sign-in works, and a code works only once', async () => {
    assert.equal(totp(base32Encode(Buffer.from('12345678901234567890')), 1), '287082'); // RFC 6238 example
    const secret = base32Encode(Buffer.from('a-20-byte-secret-key'));
    const s = await start({ env: { ADMIN_TOTP_SECRET: secret } });
    try {
      assert.equal((await s.login()).status, 401);
      const code = totp(secret, Math.floor(Date.now() / 30000));
      assert.equal((await s.login({ code })).status, 303);
      assert.equal((await s.login({ code })).status, 401);
    } finally { await s.stop(); }
  });
  test('signing out ends the session', async () => {
    const a = await t.login();
    await a.post('/admin/logout');
    assert.equal((await a.get('/admin')).status, 303);
  });
  test('production refuses to start with missing secrets', async () => {
    await assert.rejects(start({ env: { NODE_ENV: 'production' } }), /BASE_URL must start with https/);
    await assert.rejects(start({ env: { APP_SECRET: 'short' } }), /APP_SECRET/);
  });
});

describe('from question to delivery', () => {
  test('the whole journey', async () => {
    const c = await t.create({ name: 'Pieter' }, [['old.png', PNG]]);
    const url = `/admin/requests/${c.id}`;
    assert.match(await (await admin.get(url)).text(), /Please brighten this photo/);

    await admin.post(`${url}/notes`, { note: 'SECRET-NOTE check the scan' });
    await admin.post(`${url}/message`, { message: 'Which corner is it?', kind: 'question', notify: 'yes' });
    assert.equal(status(c.id), 'waiting');
    let page = await (await t.get(c.link)).text();
    assert.ok(page.includes('Which corner is it?') && page.includes('Waiting for Your Reply'));
    assert.ok(!page.includes('SECRET-NOTE'), 'internal notes stay internal');
    assert.ok((await t.emails()).some((m) => m.name.includes('question') && m.text.includes('Which corner is it?') && m.text.includes(c.link)));

    assert.equal((await t.post(`${c.link}/reply`, { message: '' }, { multipart: true })).status, 422);
    assert.equal((await t.post(`${c.link}/reply`, { message: 'Top left' }, { files: [['corner.png', PNG]] })).status, 303);
    assert.equal(status(c.id), 'under_review');
    assert.ok((await t.emails()).some((m) => m.name.includes('admin_reply')));
    assert.match(await (await admin.get(url)).text(), /corner\.png/);

    // Uploaded but not yet delivered: the customer must not see it.
    const up = await (await t.upload('fixed.pdf', PDF, { 'X-Scope': 'admin', 'X-CSRF': admin.csrf, cookie: admin.cookie })).json();
    assert.ok(!(await (await t.get(c.link)).text()).includes('fixed.pdf'));
    assert.equal((await t.post(`${c.link}/feedback`, { rating: 5 })).status, 409);

    const r = await admin.post(`${url}/deliver`, { message: 'All done, Pieter.', complete: 'yes', notify: 'yes', draft: up.draft }, { multipart: true });
    assert.equal(r.status, 303);
    assert.equal(status(c.id), 'completed');
    page = await (await t.get(c.link)).text();
    assert.ok(page.includes('fixed.pdf') && page.includes('All done, Pieter.') && page.includes('Your finished work'));
    const ready = (await t.emails()).find((m) => m.name.includes('completed') && m.text.includes(c.link));
    assert.match(ready.text, /files will be deleted from this website on/);

    // Downloading does not depend on any donation.
    const hop = await t.get(`${c.link}/files/${up.file.id}`);
    assert.deepEqual(Buffer.from(await (await t.get(hop.headers.get('location'))).arrayBuffer()), PDF);

    assert.equal((await t.post(`${c.link}/feedback`, { rating: 5, comment: 'Lovely' })).status, 303);
    assert.match(await (await admin.get(url)).text(), /Lovely/);

    const zip = await admin.get(`${url}/all.zip`);
    const names = Buffer.from(await zip.arrayBuffer()).toString('latin1');
    for (const n of ['from-customer/old.png', 'from-customer/corner.png', 'completed/fixed.pdf']) assert.ok(names.includes(n), n);

    await admin.post(`${url}/status`, { status: 'closed' });
    assert.equal((await t.post(`${c.link}/reply`, { message: 'hi' }, { multipart: true })).status, 409);
  });

  test('customers cannot use a public upload as an admin delivery', async () => {
    const c = await t.create();
    const { draft } = await (await t.upload('x.png', PNG)).json();
    assert.equal((await admin.post(`/admin/requests/${c.id}/deliver`, { message: '', draft }, { multipart: true })).status, 422);
  });

  test('replacing or turning off the private link takes effect at once', async () => {
    const c = await t.create({}, [['a.png', PNG]]);
    const file = t.requests.files(c.id)[0];
    const signed = (await t.get(`${c.link}/files/${file.id}`)).headers.get('location');
    assert.equal((await t.get(signed)).status, 200);
    await admin.post(`/admin/requests/${c.id}/link`, { action: 'replace' });
    assert.equal((await t.get(c.link)).status, 404);
    assert.equal((await t.get(signed)).status, 404, 'old download links stop too');
    const link = new URL(t.requests.linkFor(t.requests.byId(c.id))).pathname;
    assert.equal((await t.get(link)).status, 200);
    await admin.post(`/admin/requests/${c.id}/link`, { action: 'off' });
    assert.equal((await t.get(link)).status, 404);
  });
});

describe('finding and exporting', () => {
  test('search, status and date filters', async () => {
    const c = await t.create({ name: 'Unusual Zanele', description: '100% cotton_label' });
    const shows = async (q) => (await (await admin.get(`/admin?${q}`)).text()).includes(c.ref);
    assert.ok(await shows('q=zanele')); assert.ok(await shows(`q=${c.ref}`)); assert.ok(await shows('q=100%25'));
    assert.ok(!(await shows('q=zanele&status=closed')));
    const today = t.f.localDay();
    assert.ok(await shows(`q=zanele&from=${today}&to=${today}`));
    assert.ok(!(await shows('q=zanele&to=2020-01-01')));
  });
  test('CSV is safe to open and has no secrets', async () => {
    const c = await t.create({ name: '=HYPERLINK("http://bad")', description: 'csv, "quotes"\nand lines' });
    await admin.post(`/admin/requests/${c.id}/notes`, { note: 'PRIVATE-NOTE' });
    const csv = await (await admin.get('/admin/export.csv')).text();
    assert.ok(csv.includes(`"'=HYPERLINK(""http://bad"")"`) && csv.includes('"csv, ""quotes""\nand lines"'));
    const r = t.requests.byId(c.id);
    for (const bad of [c.link.split('/').pop(), r.link_nonce, r.link_hash, r.form_nonce, 'PRIVATE-NOTE']) assert.ok(!csv.includes(bad));
  });
});

describe('donations and payments', () => {
  const save = (f) => admin.post('/admin/donations', { intro: 'Thanks', currency: 'ZAR', ...f });
  const EFT = { enabled: 'yes', eftEnabled: 'yes', accountHolder: 'TEST HOLDER', bank: 'Test Bank', accountNumber: '000 000 000', branchCode: '000000' };

  test('nothing shows until it is set up', async () => {
    const c = await t.create();
    assert.ok(!(await (await t.get(c.link)).text()).includes('id="support"'));
    assert.equal((await save({ enabled: 'yes', eftEnabled: 'yes' })).status, 422);
    for (const paypalUrl of ['https://paypal.com.evil.example/x', 'http://paypal.me/x', 'javascript:alert(1)', 'https://user@paypal.me/x']) assert.equal((await save({ enabled: 'yes', paypalEnabled: 'yes', paypalUrl, paypalCurrency: 'USD' })).status, 422, paypalUrl);
    assert.equal((await t.post(`${c.link}/donation`, { method: 'eft' }, { multipart: true })).status, 409);
  });

  test('only configured methods show, with a payment reference for the request', async () => {
    assert.equal((await save(EFT)).status, 303);
    const c = await t.create();
    const page = await (await t.get(c.link)).text();
    assert.ok(page.includes('TEST HOLDER') && page.includes(`data-copy>${c.ref}`));
    assert.ok(!page.includes('Donate with PayPal') && !page.includes('cryptocurrency'));
    assert.ok(!(await (await t.get('/support')).text()).includes('TEST HOLDER'), 'bank details are not public by default');
  });

  test('a customer’s report is never proof of payment', async () => {
    const c = await t.create();
    const r = await t.post(`${c.link}/donation`, { method: 'eft', amount: 'R1 250,50', status: 'confirmed' }, { files: [['proof.png', PNG]] });
    assert.equal(r.status, 303);
    const p = t.requests.payments(c.id)[0];
    assert.deepEqual([p.status, p.amount_cents, p.currency, p.source], ['unverified', 125050, 'ZAR', 'customer']);
    assert.ok(p.proof_file_id);
    let page = await (await t.get(c.link)).text();
    assert.ok(page.includes('Waiting for me to confirm') && !page.includes('Received, thank you'));
    assert.ok((await t.emails()).some((m) => m.name.includes('admin_payment') && m.text.includes('NOT been confirmed')));
    assert.equal(status(c.id), 'received', 'donations do not change the request');

    assert.equal((await t.post(`/admin/requests/${c.id}/payments/${p.id}`, { status: 'confirmed' })).status, 401);
    await admin.post(`/admin/requests/${c.id}/payments/${p.id}`, { status: 'confirmed' });
    page = await (await t.get(c.link)).text();
    assert.ok(page.includes('Received, thank you'));
    assert.match(await (await admin.get('/admin/export.csv')).text(), /R1\u00a0250\.50/);
    assert.equal((await t.post(`${c.link}/donation`, { method: 'eft', amount: 'lots' }, { multipart: true })).status, 422);
  });

  test('crypto accepts public addresses only', async () => {
    const add = (f) => admin.post('/admin/donations/wallets', { asset: 'BTC', network: 'Bitcoin', ...f });
    const well = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'; // the famous first Bitcoin address, used only as a format check
    assert.match(await (await add({ address: 'abandon ability able about above absent absorb abstract absurd abuse access accident' })).text(), /recovery \(seed\) phrase/);
    assert.match(await (await add({ address: 'a'.repeat(64) })).text(), /private key/);
    assert.equal((await add({ address: well.replace('fNa', 'fNb') })).status, 422, 'typing mistakes are caught');
    assert.equal((await add({ address: well, network: 'Ethereum' })).status, 422);
    assert.equal((await add({ address: well })).status, 303);
    await save({ ...EFT, cryptoEnabled: 'yes' });
    const c = await t.create();
    const page = await (await t.get(c.link)).text();
    assert.ok(page.includes(well) && page.includes('only on the Bitcoin network') && page.includes('<svg'));
    const wallet = t.db.prepare('SELECT id FROM wallets').get().id;
    await t.post(`${c.link}/donation`, { method: 'crypto', wallet }, { multipart: true });
    assert.equal(t.requests.payments(c.id)[0].status, 'unverified');
  });

  test('agreed prices are separate and optional', async () => {
    const c = await t.create();
    assert.equal((await admin.post(`/admin/requests/${c.id}/price`, { amount: '250', currency: 'ZAR' })).status, 409);
    t.settings.set('pricing', { enabled: true });
    await admin.post(`/admin/requests/${c.id}/price`, { amount: '250', currency: 'ZAR', note: 'Editing' });
    const page = await (await t.get(c.link)).text();
    assert.ok(page.includes('Agreed price') && page.includes('R250.00') && page.includes('not yet received'));
    t.settings.set('pricing', { enabled: false });
  });
});

describe('deleting', () => {
  const back = (id, days) => {
    const at = new Date(Date.now() - days * 864e5).toISOString();
    t.db.prepare('UPDATE requests SET finished_at = CASE WHEN finished_at IS NULL THEN NULL ELSE @at END, activity_at = @at, created_at = @at WHERE id = @id').run({ at, id });
    t.db.prepare('UPDATE files SET created_at = ? WHERE request_id = ?').run(at, id);
  };
  const onDisk = (id) => t.requests.files(id).map((f) => t.uploads.pathOf(f));

  test('the retention policy removes files, then records', async () => {
    const recent = await t.create({}, [['a.png', PNG]]), old = await t.create({}, [['b.png', PNG]]), ancient = await t.create({}, [['c.png', PNG]]), open = await t.create({}, [['d.png', PNG]]), quiet = await t.create({}, [['e.png', PNG]]);
    for (const x of [recent, old, ancient]) t.requests.setStatus(x.id, 'completed');
    back(recent.id, 5); back(old.id, 40); back(ancient.id, 400); back(open.id, 40); back(quiet.id, 200);
    const gone = [...onDisk(old.id), ...onDisk(ancient.id), ...onDisk(quiet.id)], kept = [...onDisk(recent.id), ...onDisk(open.id)];
    t.retention.run();
    assert.ok(t.requests.byId(old.id) && !t.requests.byId(ancient.id) && !t.requests.byId(quiet.id));
    assert.ok(gone.every((p) => !fs.existsSync(p)) && kept.every((p) => fs.existsSync(p)));
    assert.match(await (await t.get(old.link)).text(), /have been deleted to protect your privacy/);
    const log = t.db.prepare('SELECT * FROM deletions WHERE ref = ?').get(ancient.ref);
    assert.deepEqual([log.what, log.reason], ['whole request', 'retention policy']);
  });

  test('files never sent are cleared after a day', async () => {
    const { file, draft } = await (await t.upload('never.png', PNG)).json();
    t.retention.run();
    assert.ok(t.db.prepare('SELECT 1 FROM files WHERE id = ?').get(file.id) && draft);
    t.db.prepare('UPDATE drafts SET created_at = ?').run(new Date(Date.now() - 2 * 864e5).toISOString());
    t.retention.run();
    assert.ok(!t.db.prepare('SELECT 1 FROM files WHERE id = ?').get(file.id));
  });

  test('deleting by hand needs confirmation and removes everything', async () => {
    const c = await t.create({}, [['a.png', PNG]]);
    const [p] = onDisk(c.id);
    assert.equal((await admin.post(`/admin/requests/${c.id}/delete`, { what: 'request' })).status, 422);
    assert.ok(fs.existsSync(p));
    assert.equal((await admin.post(`/admin/requests/${c.id}/delete`, { what: 'request', sure: 'yes' })).status, 303);
    assert.ok(!fs.existsSync(p) && !t.requests.byId(c.id));
    assert.equal((await t.get(c.link)).status, 404);
    assert.equal(walk(t.uploads.filesDir).length, t.db.prepare('SELECT COUNT(*) n FROM files').get().n);
  });
});

describe('settings and email', () => {
  const base = { name: 'New Name', ownerName: 'Shaun', maxFileMb: 100, maxTotalMb: 300, maxFiles: 10, retentionEnabled: 'yes', filesDays: 14, recordDays: 90, inactiveDays: 60 };
  test('changes appear on the website', async () => {
    assert.equal((await admin.post('/admin/settings', { ...base, filesDays: 0 })).status, 422);
    assert.equal((await admin.post('/admin/settings', base)).status, 303);
    await admin.post('/admin/services', { title: 'Slide shows', description: 'Make one', sort: 1, visible: 'yes' });
    const home = await (await t.get('/')).text();
    assert.ok(home.includes('New Name') && home.includes('Slide shows'));
    assert.match(await (await t.get('/privacy')).text(), /deleted 14 days after/);
  });
  test('live site without email set up keeps emails waiting and says so', async () => {
    const s = await start({ env: { NODE_ENV: 'production', BASE_URL: 'https://site.test' } });
    try {
      await s.create(); await s.mail.flush();
      assert.ok(s.db.prepare('SELECT status FROM outbox').all().every((x) => x.status === 'queued'));
      const a = await s.login();
      assert.match(a.setCookie, /^__Host-session=.*Secure/);
      assert.match(await (await a.get('/admin')).text(), /Customers are not receiving their links/);
    } finally { await s.stop(); }
  });
  test('emails are really handed to the mail server', async () => {
    const got = [];
    const smtp = net.createServer((c) => {
      let data = null;
      c.on('error', () => {});
      c.write('220 test\r\n');
      c.on('data', (b) => {
        for (const line of b.toString().split('\r\n')) {
          if (data !== null) { if (line === '.') { got.push(data); data = null; c.write('250 ok\r\n'); } else data += `${line}\n`; } else if (/^DATA/.test(line)) { data = ''; c.write('354 go\r\n'); } else if (/^QUIT/.test(line)) c.end('221 bye\r\n'); else if (line) c.write('250 ok\r\n');
        }
      });
    });
    await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
    const s = await start({ env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port), MAIL_FROM: 'a@example.com' } });
    try {
      await s.create(); await s.mail.flush();
      assert.deepEqual(s.db.prepare('SELECT status FROM outbox').all().map((x) => x.status), ['sent', 'sent']);
      assert.ok(got.some((m) => /^To: .*nomsa@example\.com/m.test(m)) && got.some((m) => /^To: shaun@example\.com/m.test(m)));
    } finally { await s.stop(); smtp.close(); }
  });
  test('an email that fails is kept and tried again', async () => {
    const s = await start({ env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', MAIL_FROM: 'a@example.com' } });
    try {
      await s.create(); await s.mail.flush();
      const m = s.db.prepare('SELECT * FROM outbox').get();
      assert.deepEqual([m.status, m.attempts], ['queued', 1]);
      assert.ok(m.next_at > new Date().toISOString() && m.last_error);
    } finally { await s.stop(); }
  });
  test('no unexpected errors were logged', () => assert.deepEqual(t.errors, []));
});
