import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { createSigner, hashPassword } from '../src/security.js';

export const PASSWORD = 'correct horse battery';
const hash = await hashPassword(PASSWORD, 1024); // a quick setting, for tests only

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
export const PDF = Buffer.from('%PDF-1.4\n% finished work\n%%EOF');

export async function start({ env = {}, rates } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helping-hand-'));
  const secret = 'test-secret-'.repeat(4);
  const config = loadConfig({ DATA_DIR: dir, APP_SECRET: secret, ADMIN_EMAIL: 'shaun@example.com', ADMIN_PASSWORD_HASH: hash, BASE_URL: 'http://site.test', ...env });
  const errors = [];
  const high = Object.fromEntries(['submit', 'upload', 'page', 'write', 'lost', 'login'].map((k) => [k, [10000, 60000]]));
  const ctx = createApp(config, { rates: { ...high, ...rates }, logger: { error: (...a) => errors.push(a.join(' ')) } });
  const server = await new Promise((res) => { const s = ctx.app.listen(0, '127.0.0.1', () => res(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const signer = createSigner(secret);
  const t = {
    ...ctx, dir, url, errors, signer,
    get: (p, headers = {}) => fetch(url + p, { redirect: 'manual', headers }),
    post(p, fields = {}, { files = [], headers = {}, multipart = files.length > 0 } = {}) {
      let body;
      if (multipart) {
        body = new FormData();
        for (const [k, v] of Object.entries(fields)) body.append(k, v);
        for (const [name, data] of files) body.append('files', new Blob([data]), name);
      } else body = new URLSearchParams(fields);
      return fetch(url + p, { method: 'POST', redirect: 'manual', body, headers });
    },
    oldForm: () => signer.formToken(Date.now() - 60000),
    async upload(name, data, extra = {}) {
      const body = new FormData(); body.append('files', new Blob([data]), name);
      return fetch(`${url}/api/uploads`, { method: 'POST', body, headers: { 'X-Form-Token': t.oldForm(), ...extra } });
    },
    ask: (over = {}, files = []) => t.post('/ask', { type: 'photo', description: 'Please brighten this photo.', name: 'Nomsa Dlamini', email: 'nomsa@example.com', consent: 'yes', formToken: t.oldForm(), ...over }, { files, multipart: true }),
    async create(over, files) {
      const r = await t.ask(over, files);
      if (r.status !== 303) throw new Error(`Could not create: ${r.status} ${await r.text()}`);
      const link = r.headers.get('location').replace('/received', '');
      const row = ctx.db.prepare('SELECT * FROM requests ORDER BY id DESC LIMIT 1').get();
      return { link, id: row.id, ref: row.ref };
    },
    async login(fields = {}) {
      const r = await t.post('/admin/login', { email: 'shaun@example.com', password: PASSWORD, formToken: t.oldForm(), ...fields });
      const cookie = r.headers.get('set-cookie')?.split(';')[0];
      if (!cookie) return { status: r.status };
      const csrf = ctx.db.prepare('SELECT csrf FROM admin_sessions ORDER BY rowid DESC LIMIT 1').get().csrf;
      return {
        status: r.status, cookie, csrf, setCookie: r.headers.get('set-cookie'),
        get: (p) => t.get(p, { cookie }),
        post: (p, f = {}, o = {}) => t.post(p, { csrf, ...f }, { ...o, headers: { cookie } }),
      };
    },
    emails: async () => { await ctx.mail.flush(); const d = path.join(dir, 'email-preview'); return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => n.endsWith('.txt')).sort().map((n) => ({ name: n, text: fs.readFileSync(path.join(d, n), 'utf8') })) : []; },
    async stop() { await ctx.mail.flush(); server.closeAllConnections(); await new Promise((r) => server.close(r)); ctx.db.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
  return t;
}
export const walk = (d) => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
