import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { now } from './db.js';
import { sha256, randomToken } from './security.js';
import { PUBLIC_EXT, ADMIN_EXT, cleanName, extOf, checkContents } from './filetypes.js';
import { UserError } from './util.js';

const MB = 1024 ** 2;

export function createUploads({ db, config, settings }) {
  // Both folders live inside DATA_DIR, which is never served by the web server.
  const tmpDir = path.join(config.dataDir, 'tmp');
  const filesDir = path.join(config.dataDir, 'files');
  for (const d of [tmpDir, filesDir]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });

  const pathOf = (file) => path.join(filesDir, file.stored);
  const limits = () => {
    const u = settings.get('uploads');
    return { maxFileMb: Math.min(u.maxFileMb, config.hardMaxFileMb), maxTotalMb: u.maxTotalMb, maxFiles: u.maxFiles };
  };

  // Reads a form that may contain files. Accepted files land in a temporary
  // folder and are thrown away when the response ends unless store() keeps them.
  const receive = (scope) => (req, res, next) => {
    const l = limits();
    const maxBytes = l.maxFileMb * MB;
    const incoming = Number(req.headers['content-length']) || 0;
    const used = db.prepare('SELECT COALESCE(SUM(size), 0) n FROM files').get().n;
    if (incoming > MB && used + incoming > config.maxStorageBytes) {
      return next(new UserError('There isn’t enough space for new files right now. Please try again later, or send your request without a file.', 503));
    }
    req.rejected = [];
    const allowed = scope === 'admin' ? ADMIN_EXT : PUBLIC_EXT;
    const parse = multer({
      storage: multer.diskStorage({ destination: tmpDir, filename: (_r, _f, cb) => cb(null, crypto.randomUUID()) }),
      defParamCharset: 'utf8',
      limits: { fileSize: maxBytes, files: scope === 'admin' ? 50 : l.maxFiles, fields: 50, fieldSize: 100 * 1024, parts: 120 },
      fileFilter: (_req, file, cb) => {
        const name = cleanName(file.originalname);
        const ext = extOf(name);
        if (!file.originalname) return cb(null, false);
        if (allowed.has(ext)) return cb(null, true);
        req.rejected.push({ name, reason: ext ? `is a “.${ext}” file, which I can’t accept here.` : 'has no file type at the end of its name (such as .jpg or .pdf), so I can’t accept it.' });
        cb(null, false);
      },
    }).array('files');
    res.on('close', () => { for (const f of Array.isArray(req.files) ? req.files : []) if (!f.kept) fs.rm(f.path, { force: true }, () => {}); });
    parse(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') return next(new UserError(`That file is too big. Each file can be up to ${l.maxFileMb} MB. If you’re not sure how to make it smaller, send your request without it and I’ll suggest a way.`, 413));
      if (err.code === 'LIMIT_FILE_COUNT') return next(new UserError(`Please send no more than ${l.maxFiles} files at a time.`, 413));
      if (err instanceof multer.MulterError) return next(new UserError('Something in that form couldn’t be read. Please go back and try again.', 400));
      next(err);
    });
  };

  const getDraft = (token, scope) =>
    token ? db.prepare('SELECT * FROM drafts WHERE token_hash = ? AND scope = ?').get(sha256(String(token)), scope) : undefined;
  function openDraft(token, scope) {
    const found = getDraft(token, scope);
    if (found) return { ...found, token };
    const fresh = randomToken();
    const { lastInsertRowid } = db.prepare('INSERT INTO drafts (token_hash, scope, created_at) VALUES (?, ?, ?)').run(sha256(fresh), scope, now());
    return { id: Number(lastInsertRowid), scope, token: fresh };
  }
  const draftFiles = (draft) => (draft ? db.prepare('SELECT id, name, size FROM files WHERE draft_id = ? ORDER BY created_at, rowid').all(draft.id) : []);

  // Check each received file and move the good ones into private storage.
  function store(req, draft) {
    const l = limits();
    const rejected = [...(req.rejected || [])];
    const kept = [];
    for (const f of req.files || []) {
      const name = cleanName(f.originalname);
      const ext = extOf(name);
      const head = Buffer.alloc(4096);
      const fd = fs.openSync(f.path, 'r');
      const read = fs.readSync(fd, head, 0, 4096, 0);
      fs.closeSync(fd);
      let reason = checkContents(ext, head.subarray(0, read));
      if (!reason && draft.scope === 'public') {
        const t = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(size), 0) size FROM files WHERE draft_id = ?').get(draft.id);
        if (t.n >= l.maxFiles) reason = `couldn’t be added, because you can send up to ${l.maxFiles} files at a time.`;
        else if (t.size + f.size > l.maxTotalMb * MB) reason = `couldn’t be added, because all files together can be up to ${l.maxTotalMb} MB.`;
      }
      if (reason) { rejected.push({ name, reason }); continue; }
      const id = crypto.randomUUID();
      const stored = `${id.slice(0, 2)}/${id}`; // random name, no extension: cannot be guessed or run
      fs.mkdirSync(path.join(filesDir, id.slice(0, 2)), { recursive: true, mode: 0o700 });
      fs.renameSync(f.path, path.join(filesDir, stored));
      f.kept = true;
      db.prepare("INSERT INTO files (id, draft_id, kind, name, stored, ext, size, created_at) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?)")
        .run(id, draft.id, name, stored, ext, f.size, now());
      kept.push({ id, name, size: f.size });
    }
    return { kept, rejected };
  }

  // Everything chosen in a form: files uploaded one by one beforehand, plus any sent with the form itself.
  function collect(req, scope) {
    const existing = getDraft(req.body?.draft, scope);
    if (!existing && !(req.files || []).length) return { draft: null, files: [], rejected: req.rejected || [] };
    const draft = existing ? { ...existing, token: req.body.draft } : openDraft(null, scope);
    const { rejected } = store(req, draft);
    return { draft, files: draftFiles(draft), rejected };
  }

  function attach(draft, requestId, kind, messageId = null) {
    if (!draft) return;
    db.prepare('UPDATE files SET request_id = ?, message_id = ?, kind = ?, draft_id = NULL WHERE draft_id = ?').run(requestId, messageId, kind, draft.id);
    db.prepare('DELETE FROM drafts WHERE id = ?').run(draft.id);
  }

  function removeFile(file) {
    db.prepare('DELETE FROM files WHERE id = ?').run(file.id);
    fs.rmSync(pathOf(file), { force: true });
  }

  return { receive, limits, getDraft, openDraft, draftFiles, store, collect, attach, removeFile, pathOf, tmpDir, filesDir };
}
