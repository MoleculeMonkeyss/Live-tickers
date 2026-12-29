import fs from 'node:fs';
import path from 'node:path';
import { now } from './db.js';

const DAY = 864e5;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

// When the files on a finished request are due to be deleted (or null).
export function filesDueOn(r, files, settings) {
  const s = settings.get('retention');
  if (!s.enabled || !r.finished_at || !files.length) return null;
  const from = Math.min(...files.map((f) => Math.max(Date.parse(f.created_at), Date.parse(r.finished_at))));
  return new Date(from + s.filesDays * DAY).toISOString();
}

export function createRetention({ db, settings, requests, uploads }) {
  function run() {
    const out = { files: 0, requests: 0, drafts: 0 };
    const s = settings.get('retention');
    if (s.enabled) {
      for (const r of db.prepare('SELECT * FROM requests WHERE finished_at < @c AND activity_at < @c').all({ c: ago(s.recordDays * DAY) })) { requests.remove(r, 'retention policy'); out.requests++; }
      for (const r of db.prepare('SELECT * FROM requests WHERE finished_at IS NULL AND activity_at < ?').all(ago(s.inactiveDays * DAY))) { requests.remove(r, 'no activity'); out.requests++; }
      const cut = ago(s.filesDays * DAY);
      for (const r of db.prepare('SELECT * FROM requests WHERE finished_at < ?').all(cut)) {
        const old = requests.files(r.id).filter((f) => f.created_at < cut);
        requests.deleteFiles(r, old, 'retention policy');
        out.files += old.length;
      }
    }
    // Files that were uploaded but never sent with a request.
    for (const d of db.prepare('SELECT * FROM drafts WHERE created_at < ?').all(ago(DAY))) {
      for (const f of db.prepare('SELECT * FROM files WHERE draft_id = ?').all(d.id)) uploads.removeFile(f);
      db.prepare('DELETE FROM drafts WHERE id = ?').run(d.id);
      out.drafts++;
    }
    db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(now());
    db.prepare("DELETE FROM outbox WHERE status IN ('sent','preview') AND created_at < ?").run(ago(90 * DAY));
    sweepDisk();
    return out;
  }

  // Remove anything left on disk by an interrupted upload.
  function sweepDisk() {
    const old = (p) => { try { return Date.now() - fs.statSync(p).mtimeMs > 6 * 36e5; } catch { return false; } };
    for (const n of fs.readdirSync(uploads.tmpDir)) { const p = path.join(uploads.tmpDir, n); if (old(p)) fs.rmSync(p, { force: true }); }
    const known = db.prepare('SELECT 1 FROM files WHERE stored = ?');
    for (const dir of fs.readdirSync(uploads.filesDir)) {
      for (const n of fs.readdirSync(path.join(uploads.filesDir, dir))) {
        const p = path.join(uploads.filesDir, dir, n);
        if (!known.get(`${dir}/${n}`) && old(p)) fs.rmSync(p, { force: true });
      }
    }
  }
  return { run };
}
