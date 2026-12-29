// Turns the request form into five small steps. Without this file it is one ordinary page.
(() => {
  const form = document.getElementById('ask');
  if (!form) return;
  const steps = [...form.querySelectorAll('[data-step]')];
  const nav = form.querySelector('.step-nav');
  const progress = form.querySelector('.progress');
  const summary = form.querySelector('[data-summary]');
  const uploader = form.querySelector('[data-uploader]').uploader;
  const el = (id) => document.getElementById(id);
  const type = () => form.querySelector('[name=type]:checked');
  let at = 0;

  form.classList.add('stepped'); nav.hidden = false; progress.hidden = false; summary.hidden = false;
  const pageTitle = document.title;

  function clearError(id) { el(`${id}-error`)?.remove(); el(id).removeAttribute('aria-invalid'); describe(id, false); }
  function describe(id, on) {
    const ids = (el(id).getAttribute('aria-describedby') || '').split(' ').filter((x) => x && x !== `${id}-error`);
    if (on) ids.push(`${id}-error`);
    if (ids.length) el(id).setAttribute('aria-describedby', ids.join(' ')); else el(id).removeAttribute('aria-describedby');
  }
  function showError(id, text) {
    clearError(id);
    const p = document.createElement('p'); p.className = 'error'; p.id = `${id}-error`; p.setAttribute('role', 'alert'); p.textContent = text;
    const t = el(id);
    if (id === 'type') t.querySelector('.choices').before(p); else if (id === 'consent') t.closest('.field').prepend(p); else t.before(p);
    if (id !== 'type') t.setAttribute('aria-invalid', 'true');
    describe(id, true);
    (id === 'type' ? t.querySelector('input') : t).focus();
  }

  const checks = [
    () => (type() ? null : ['type', 'Please choose the type of help you need.']),
    () => {
      if (el('description').value.trim().length < 5) return ['description', 'Please tell me what you would like me to do. A sentence or two is plenty.'];
      const d = el('preferredDate');
      if (d.validity.badInput || (d.value && d.value < d.min)) return ['preferredDate', 'Please choose today or a later date, or leave this empty.'];
      return null;
    },
    () => (uploader.busy() ? ['files', 'Your files are still being added. Please wait until they’ve finished.'] : null),
    () => {
      if (!el('name').value.trim()) return ['name', 'Please enter your name.'];
      const e = el('email').value.trim();
      if (!e) return ['email', 'Please enter your email address, so I can reply to you.'];
      if (!/^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(e)) return ['email', 'That email address doesn’t look complete. It should look like name@example.com.'];
      return null;
    },
    () => (el('consent').checked ? null : ['consent', 'Please tick the box to say I may use what you’ve sent to help with this request.']),
  ];
  const ids = [['type'], ['description', 'preferredDate'], ['files'], ['name', 'email'], ['consent']];
  function valid(i) {
    ids[i].forEach(clearError);
    const bad = checks[i]();
    if (bad) showError(...bad);
    return !bad;
  }

  function buildSummary() {
    const date = el('preferredDate').value;
    const files = uploader.names();
    const rows = [
      ['Type of help', type()?.closest('label').querySelector('strong').textContent || '', 0],
      ['What you’d like me to do', el('description').value.trim(), 1],
      ['When you’d like it by', date ? new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : 'No preference', 1],
      ['Files', (files.length ? files.join('\n') : 'No files') + (uploader.failed() ? '\nSome files couldn’t be added and won’t be sent.' : ''), 2],
      ['Your name', el('name').value.trim(), 3],
      ['Your email address', el('email').value.trim(), 3],
    ];
    const dl = document.createElement('dl'); dl.className = 'summary';
    for (const [k, v, step] of rows) {
      const div = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd'), act = document.createElement('dd'), b = document.createElement('button');
      dt.textContent = k; dd.textContent = v;
      b.type = 'button'; b.className = 'link-button'; b.textContent = 'Change'; b.setAttribute('aria-label', `Change: ${k}`); b.addEventListener('click', () => go(step));
      act.className = 'act'; act.append(b); div.append(dt, dd, act); dl.append(div);
    }
    const p = document.createElement('p'); p.textContent = 'Please check that everything looks right.';
    summary.replaceChildren(p, dl);
  }

  function show(i, focus = true) {
    at = i;
    steps.forEach((s, n) => { s.hidden = n !== i; });
    if (i === 4) buildSummary();
    progress.querySelector('[data-progress-text]').textContent = `Step ${i + 1} of 5: ${steps[i].dataset.step}`;
    progress.querySelector('.bar span').className = `w${i + 1}`;
    nav.querySelector('[data-back]').hidden = i === 0;
    nav.querySelector('[data-next]').hidden = i === 4;
    document.title = `Step ${i + 1} of 5: ${steps[i].dataset.step} | ${pageTitle}`;
    if (focus) { const h = steps[i].querySelector('h2'); h.tabIndex = -1; h.focus({ preventScroll: true }); progress.scrollIntoView({ block: 'start' }); }
  }
  // Each step is a history entry, so the phone's Back button goes to the previous step.
  function go(i) { if (i === at) return; history.pushState({ step: i }, '', `#step-${i + 1}`); show(i); }
  addEventListener('popstate', (e) => { if (e.state?.step !== undefined) show(e.state.step); });

  nav.querySelector('[data-next]').addEventListener('click', () => { if (valid(at)) go(at + 1); });
  nav.querySelector('[data-back]').addEventListener('click', () => go(at - 1));
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input:not([type=file])') && at < 4) { e.preventDefault(); if (valid(at)) go(at + 1); } });
  form.addEventListener('submit', (e) => {
    for (let i = 0; i < 5; i++) if (checks[i]()) { e.preventDefault(); e.stopPropagation(); go(i); valid(i); return; }
  });
  document.querySelectorAll('.notice.bad a[href^="#"]').forEach((a) => a.addEventListener('click', (e) => {
    const id = a.hash.slice(1), i = ids.findIndex((x) => x.includes(id));
    if (i >= 0) { e.preventDefault(); go(i); (id === 'type' ? el(id).querySelector('input') : el(id)).focus(); }
  }));

  // Keep what was typed if the page is refreshed. Stored only in this tab, and cleared after sending.
  const store = { get() { try { return JSON.parse(sessionStorage.getItem('ask')); } catch { return null; } }, set(v) { try { sessionStorage.setItem('ask', JSON.stringify(v)); } catch { /* storage is off */ } } };
  const save = () => store.set({ type: type()?.value, description: el('description').value, preferredDate: el('preferredDate').value, name: el('name').value, email: el('email').value, draft: form.elements.draft.value });
  const firstError = form.dataset.firstError;
  if (!firstError) {
    const s = store.get();
    if (s) {
      const chosen = !type() && form.querySelector(`[name=type][value="${CSS.escape(s.type || '')}"]`);
      if (chosen) chosen.checked = true;
      for (const k of ['description', 'preferredDate', 'name', 'email']) if (s[k]) el(k).value = s[k];
      if (s.draft) uploader.restore(s.draft);
    }
  }
  form.addEventListener('input', save);
  form.addEventListener('change', save);
  form.addEventListener('files-changed', save);

  const start = firstError ? (firstError === 'form' ? 4 : Math.max(0, ids.findIndex((x) => x.includes(firstError)))) : 0;
  history.replaceState({ step: start }, '', start ? `#step-${start + 1}` : location.pathname + location.search);
  show(start, false);
})();
