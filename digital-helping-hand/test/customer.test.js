import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { start, walk, PNG, PDF } from './helpers.js';

let t;
before(async () => { t = await start(); });
after(() => t.stop());

describe('sending a request', () => {
  test('public pages load', async () => {
    for (const p of ['/', '/ask', '/privacy', '/terms', '/support', '/lost-link', '/healthz', '/robots.txt', '/static/site.css']) assert.equal((await t.get(p)).status, 200, p);
    assert.match(await (await t.get('/')).text(), /Tell me what you need, and I’ll help\./);
  });

  test('a request with files is stored, confirmed and emailed', async () => {
    const r = await t.ask({}, [['holiday photo.png', PNG]]);
    assert.equal(r.status, 303);
    const page = await (await t.get(r.headers.get('location'))).text();
    const row = t.db.prepare('SELECT * FROM requests ORDER BY id DESC').get();
    assert.match(row.ref, /^DHH-[A-Z2-9]{7}$/);
    assert.ok(page.includes(row.ref) && page.includes('nomsa@example.com'));
    assert.equal(row.status, 'received');
    assert.ok(row.consent_at);
    const mails = await t.emails();
    const mine = mails.find((m) => m.name.includes('received') && m.text.includes(row.ref));
    assert.match(mine.text, /To: nomsa@example\.com/);
    assert.ok(mine.text.includes(`http://site.test${r.headers.get('location').replace('/received', '')}`));
    assert.ok(mails.some((m) => m.name.includes('admin_new') && m.text.includes('To: shaun@example.com') && !m.text.includes('/r/')));
  });

  test('a question without files is accepted', async () => { assert.equal((await t.ask({ type: 'writing' })).status, 303); });

  test('mistakes are explained, and nothing typed or uploaded is lost', async () => {
    const before = t.db.prepare('SELECT COUNT(*) n FROM requests').get().n;
    const r = await t.ask({ email: 'nomsa@', consent: '', name: '', preferredDate: '2001-01-01' }, [['photo.png', PNG]]);
    assert.equal(r.status, 422);
    const html = await r.text();
    for (const s of ['email address doesn’t look complete', 'Please enter your name', 'Please tick the box', 'today or a later date', 'Please brighten this photo.', 'photo.png']) assert.ok(html.includes(s), s);
    const draft = /name="draft" value="([\w-]{43})"/.exec(html)[1];
    assert.equal(t.db.prepare('SELECT COUNT(*) n FROM requests').get().n, before);
    const { id } = await t.create({ draft });
    assert.deepEqual(t.requests.files(id).map((f) => f.name), ['photo.png']);
  });

  test('sending twice makes one request', async () => {
    const formToken = t.oldForm();
    const a = await t.ask({ formToken, description: 'Only once please' });
    const b = await t.ask({ formToken, description: 'Only once please' });
    assert.equal(a.headers.get('location'), b.headers.get('location'));
    const c = await t.ask({ formToken, description: 'A different request' });
    assert.notEqual(a.headers.get('location'), c.headers.get('location'));
  });

  test('automatic spam is stopped', async () => {
    assert.equal((await t.ask({ website: 'http://spam' })).status, 422);
    assert.equal((await t.ask({ formToken: t.signer.formToken() })).status, 422);
    assert.equal((await t.ask({ formToken: 'made-up' })).status, 422);
  });

  test('text from visitors is never treated as code', async () => {
    const { link } = await t.create({ description: '<script>alert(1)</script>', name: '<b>Eve</b>' });
    const html = await (await t.get(link)).text();
    assert.ok(!html.includes('<script>alert') && !html.includes('<b>Eve'));
  });
});

describe('uploads', () => {
  const refuse = async (name, data, why) => { const r = await t.upload(name, data); assert.equal(r.status, 422, name); assert.match((await r.json()).error, why); };
  test('programs and disguised files are refused', async () => {
    await refuse('setup.exe', Buffer.from('MZ....'), /can’t accept/);
    await refuse('page.html', Buffer.from('<script>'), /can’t accept/);
    await refuse('drawing.svg', Buffer.from('<svg/>'), /can’t accept/);
    await refuse('photo.jpg', Buffer.from('MZ\x90\0 pretending'), /computer program/);
    await refuse('notes.txt', Buffer.from('#!/bin/sh\nrm -rf /'), /computer program/);
    await refuse('letter.pdf', Buffer.from('this is not a pdf'), /doesn’t seem to be a working/);
    await refuse('photo.pdf.exe', PDF, /can’t accept/);
    await refuse('empty.txt', Buffer.alloc(0), /empty/);
    for (let i = 0; i < 50 && walk(t.uploads.tmpDir).length; i++) await new Promise((r) => setTimeout(r, 20)); // removed just after replying
    assert.equal(walk(t.uploads.tmpDir).length, 0, 'refused files are not kept');
  });

  test('file names are made safe, and stored names cannot be guessed', async () => {
    const r = await t.upload('../../etc/evil\u202Egnp.png', PNG);
    const { file, draft } = await r.json();
    assert.equal(file.name, 'evilgnp.png');
    const stored = t.db.prepare('SELECT stored FROM files WHERE id = ?').get(file.id).stored;
    assert.match(stored, /^[0-9a-f]{2}\/[0-9a-f-]{36}$/);
    assert.ok(draft);
    const again = await (await t.upload('Foto – São Paulo.png', PNG)).json();
    assert.equal(again.file.name, 'Foto – São Paulo.png');
  });

  test('only the owner of a draft can list or remove its files', async () => {
    const { file, draft } = await (await t.upload('a.png', PNG)).json();
    const h = { 'X-Form-Token': t.oldForm() };
    assert.deepEqual((await (await t.get('/api/uploads', h)).json()).files, []);
    await fetch(`${t.url}/api/uploads/${file.id}`, { method: 'DELETE', headers: h });
    assert.ok(t.db.prepare('SELECT 1 FROM files WHERE id = ?').get(file.id));
    assert.equal((await (await t.get('/api/uploads', { ...h, 'X-Draft': draft })).json()).files.length, 1);
    await fetch(`${t.url}/api/uploads/${file.id}`, { method: 'DELETE', headers: { ...h, 'X-Draft': draft } });
    assert.ok(!t.db.prepare('SELECT 1 FROM files WHERE id = ?').get(file.id));
  });

  test('uploading needs a real form or an admin session', async () => {
    assert.equal((await t.upload('a.png', PNG, { 'X-Form-Token': 'x' })).status, 403);
    assert.equal((await t.upload('a.png', PNG, { 'X-Scope': 'admin' })).status, 403);
  });

  test('size and number limits apply', async () => {
    const old = t.settings.get('uploads');
    t.settings.set('uploads', { maxFileMb: 1, maxTotalMb: 1, maxFiles: 2 });
    const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024 + 10)]);
    const r = await t.upload('big.png', big);
    assert.equal(r.status, 413);
    assert.match((await r.json()).error, /up to 1 MB/);
    const a = await (await t.upload('1.png', PNG)).json();
    assert.equal((await t.upload('2.png', PNG, { 'X-Draft': a.draft })).status, 201);
    const third = await t.upload('3.png', PNG, { 'X-Draft': a.draft });
    assert.match((await third.json()).error, /up to 2 files/);
    const half = Buffer.concat([PNG, Buffer.alloc(600 * 1024)]);
    const b = await (await t.upload('h1.png', half)).json();
    assert.match((await (await t.upload('h2.png', half, { 'X-Draft': b.draft })).json()).error, /all files together/);
    t.settings.set('uploads', old);
  });
});

describe('private access', () => {
  test('pages and files need the right link', async () => {
    const a = await t.create({}, [['mine.png', PNG]]);
    const b = await t.create({ name: 'Someone Else' });
    const file = t.requests.files(a.id)[0];
    const page = await t.get(a.link);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('x-robots-tag'), /noindex/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal((await t.get(`/r/${'A'.repeat(43)}`)).status, 404);
    assert.equal((await t.get(`/r/${a.id}`)).status, 404);
    assert.equal((await t.get(`${b.link}/files/${file.id}`)).status, 404, 'another customer cannot open it');
    assert.equal((await t.get(`/download/${file.id}`)).status, 404);
    for (const p of [`/files/${file.stored}`, `/data/files/${file.stored}`, `/static/../data/files/${file.stored}`, '/static/%2e%2e/.env']) assert.equal((await t.get(p)).status, 404, p);

    const hop = await t.get(`${a.link}/files/${file.id}`);
    assert.equal(hop.status, 302);
    const dl = await t.get(hop.headers.get('location'));
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get('content-disposition'), /^attachment; filename="?mine\.png"?/);
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await dl.arrayBuffer()), PNG);
  });

  test('download links expire and cannot be altered', async () => {
    const a = await t.create({}, [['mine.png', PNG]]);
    const file = t.requests.files(a.id)[0];
    const r = t.requests.byId(a.id);
    const old = t.signer.signDownload(file.id, r.link_nonce, -1);
    assert.equal((await t.get(`/download/${file.id}?exp=${old.exp}&sig=${old.sig}`)).status, 410);
    assert.equal((await t.get(`/download/${file.id}?exp=${old.exp + 9999}&sig=${old.sig}`)).status, 404);
  });

  test('the database holds no private links', async () => {
    const { link, id } = await t.create();
    const token = link.split('/').pop();
    assert.ok(!JSON.stringify(t.db.prepare('SELECT * FROM requests WHERE id = ?').get(id)).includes(token));
    assert.ok(!JSON.stringify(t.db.prepare('SELECT * FROM outbox').all()).includes(token));
  });

  test('a lost link is only sent to the right person, with the same answer for everyone', async () => {
    const { ref, link } = await t.create({ email: 'lost@example.com' });
    const n = async () => (await t.emails()).filter((m) => m.name.includes('-link')).length;
    const before = await n();
    const wrong = await (await t.post('/lost-link', { ref, email: 'other@example.com' })).text();
    assert.equal(await n(), before);
    const right = await (await t.post('/lost-link', { ref: ref.toLowerCase(), email: 'LOST@example.com' })).text();
    assert.equal(wrong, right);
    const sent = (await t.emails()).filter((m) => m.name.includes('-link'));
    assert.equal(sent.length, before + 1);
    assert.ok(sent.at(-1).text.includes(link));
    await t.post('/lost-link', { ref, email: 'lost@example.com' });
    assert.equal(await n(), before + 1, 'not sent again straight away');
  });
});

test('too many tries are slowed down with a clear message', async () => {
  const s = await start({ rates: { lost: [2, 3600000] } });
  try {
    for (let i = 0; i < 2; i++) await s.post('/lost-link', { ref: 'X', email: 'a@example.com' });
    const r = await s.post('/lost-link', { ref: 'X', email: 'a@example.com' });
    assert.equal(r.status, 429);
    assert.match(await r.text(), /Nothing is wrong with your device/);
  } finally { await s.stop(); }
});
