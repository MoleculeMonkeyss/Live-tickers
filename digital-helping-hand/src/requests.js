import { now } from './db.js';
import { makeRef, randomToken, sha256 } from './security.js';
import { FINISHED } from './util.js';

export function createRequests({ db, config, signer, uploads }) {
  const byId = (id) => db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(id) || 0);
  const linkFor = (r) => `${config.baseUrl}/r/${signer.linkToken(r.link_nonce)}`;

  function byToken(token) {
    if (!/^[\w-]{43}$/.test(token || '')) return undefined;
    return db.prepare('SELECT * FROM requests WHERE link_hash = ? AND link_active = 1').get(sha256(token));
  }

  const newLink = () => { const nonce = randomToken(24); return { nonce, hash: sha256(signer.linkToken(nonce)) }; };

  const create = db.transaction((input, draft) => {
    const t = now();
    const link = newLink();
    let ref;
    do ref = makeRef(); while (db.prepare('SELECT 1 FROM requests WHERE ref = ?').get(ref));
    const { lastInsertRowid } = db.prepare(`INSERT INTO requests
      (ref, type, description, preferred_date, name, email, consent_at, created_at, activity_at, customer_activity_at, link_nonce, link_hash, form_nonce)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(ref, input.type, input.description, input.preferredDate || null, input.name, input.email, t, t, t, t, link.nonce, link.hash, input.formNonce || null);
    uploads.attach(draft, lastInsertRowid, 'original');
    return byId(lastInsertRowid);
  });

  function setStatus(id, status) {
    const r = byId(id);
    if (!r || r.status === status) return false;
    const finished = FINISHED.includes(status) ? (FINISHED.includes(r.status) && r.finished_at) || now() : null;
    db.prepare('UPDATE requests SET status = ?, finished_at = ?, activity_at = ? WHERE id = ?').run(status, finished, now(), id);
    return true;
  }

  const addMessage = db.transaction((id, author, kind, body, draft) => {
    const t = now();
    const { lastInsertRowid } = db.prepare('INSERT INTO messages (request_id, author, kind, body, created_at) VALUES (?, ?, ?, ?, ?)').run(id, author, kind, body, t);
    uploads.attach(draft, id, author === 'admin' ? 'completed' : 'reply', lastInsertRowid);
    touch(id, author);
    return Number(lastInsertRowid);
  });

  function touch(id, author) {
    const t = now();
    db.prepare('UPDATE requests SET activity_at = ? WHERE id = ?').run(t, id);
    if (author === 'customer') db.prepare('UPDATE requests SET customer_activity_at = ? WHERE id = ?').run(t, id);
  }

  function replaceLink(id) {
    const link = newLink();
    db.prepare('UPDATE requests SET link_nonce = ?, link_hash = ?, link_active = 1 WHERE id = ?').run(link.nonce, link.hash, id);
  }
  const setLinkActive = (id, on) => db.prepare('UPDATE requests SET link_active = ? WHERE id = ?').run(on ? 1 : 0, id);

  const files = (id, ...kinds) =>
    db.prepare(`SELECT * FROM files WHERE request_id = ?${kinds.length ? ` AND kind IN (${kinds.map(() => '?')})` : ''} ORDER BY created_at, rowid`).all(id, ...kinds);
  const messages = (id) => db.prepare('SELECT * FROM messages WHERE request_id = ? ORDER BY id').all(id);
  const payments = (id) => db.prepare('SELECT * FROM payments WHERE request_id = ? ORDER BY id DESC').all(id);
  const feedback = (id) => db.prepare('SELECT * FROM feedback WHERE request_id = ?').get(id);

  const log = (ref, what, reason) => db.prepare('INSERT INTO deletions (ref, what, reason, at) VALUES (?, ?, ?, ?)').run(ref, what, reason, now());
  function deleteFiles(r, list, reason) {
    if (!list.length) return;
    for (const f of list) uploads.removeFile(f);
    db.prepare('UPDATE requests SET files_deleted_at = ? WHERE id = ?').run(now(), r.id);
    log(r.ref, `${list.length} file(s)`, reason);
  }
  function remove(r, reason) {
    for (const f of files(r.id)) uploads.removeFile(f);
    db.prepare('DELETE FROM requests WHERE id = ?').run(r.id);
    log(r.ref, 'whole request', reason);
  }

  return { byId, byToken, linkFor, create, setStatus, addMessage, touch, replaceLink, setLinkActive, files, messages, payments, feedback, deleteFiles, remove };
}
