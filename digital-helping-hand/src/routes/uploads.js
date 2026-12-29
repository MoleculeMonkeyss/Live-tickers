import express from 'express';
import { UserError } from '../util.js';
import { safeEqual } from '../security.js';

// Files are sent one at a time as soon as they are chosen, so people see
// progress for each. They stay in a private "draft" until the form is sent.
export function uploadRoutes({ app, uploads, signer, limit }) {
  const r = express.Router();
  const DAYS2 = 2 * 864e5;

  const access = (req, res, next) => {
    req.scope = req.get('X-Scope') === 'admin' ? 'admin' : 'public';
    if (req.scope === 'admin') {
      const s = app.locals.adminSession(req);
      if (!s || !safeEqual(req.get('X-CSRF') || '', s.csrf)) return next(new UserError('Please sign in again, then add your files.', 403));
    } else {
      const form = signer.checkForm(req.get('X-Form-Token'));
      if (!form.ok || form.ageMs > DAYS2) return next(new UserError('This page has been open for a long time. Please refresh it, then choose your files again.', 403));
    }
    next();
  };

  r.post('/api/uploads', limit.upload, access, (req, res, next) => uploads.receive(req.scope)(req, res, next), (req, res) => {
    if (!req.files?.length && !req.rejected.length) throw new UserError('No file arrived. Please try again.');
    const draft = uploads.openDraft(req.get('X-Draft'), req.scope);
    const { kept, rejected } = uploads.store(req, draft);
    if (rejected.length) throw new UserError(`“${rejected[0].name}” ${rejected[0].reason}`, 422);
    res.status(201).json({ draft: draft.token, file: kept[0] });
  });
  r.get('/api/uploads', limit.page, access, (req, res) => res.json({ files: uploads.draftFiles(uploads.getDraft(req.get('X-Draft'), req.scope)) }));
  r.delete('/api/uploads/:id', limit.page, access, (req, res) => {
    const draft = uploads.getDraft(req.get('X-Draft'), req.scope);
    const file = draft && uploads.draftFiles(draft).find((x) => x.id === req.params.id);
    if (file) uploads.removeFile({ id: file.id, stored: `${file.id.slice(0, 2)}/${file.id}` });
    res.status(204).end();
  });
  return r;
}
