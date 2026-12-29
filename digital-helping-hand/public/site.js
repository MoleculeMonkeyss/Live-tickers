// Small helpers used on every page. Everything still works if this file doesn't load.
(() => {
  // Move attention to the confirmation or error message after a page loads.
  const message = document.querySelector('[data-focus]');
  if (message) { message.focus({ preventScroll: true }); message.scrollIntoView({ block: 'center' }); }

  if (document.querySelector('[data-clear-saved]')) { try { sessionStorage.removeItem('ask'); } catch { /* storage is off */ } }

  // Copy buttons
  document.querySelectorAll('[data-copy]').forEach((el) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button quiet small copy';
    button.textContent = 'Copy';
    button.setAttribute('aria-label', `Copy ${el.textContent}`);
    const live = document.createElement('span');
    live.className = 'sr'; live.setAttribute('role', 'status');
    button.addEventListener('click', async () => {
      let ok = true;
      try { await navigator.clipboard.writeText(el.textContent.trim()); } catch {
        const range = document.createRange(); range.selectNodeContents(el);
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
        ok = document.execCommand('copy');
      }
      button.textContent = ok ? 'Copied' : 'Press and hold the text to copy it';
      live.textContent = ok ? 'Copied' : 'Couldn’t copy. Please select the text yourself.';
      setTimeout(() => { button.textContent = 'Copy'; live.textContent = ''; }, 3500);
    });
    el.after(button, live);
  });

  // Stop a second press while a form is being sent.
  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (e.defaultPrevented) return;
    if (form.dataset.sending) { e.preventDefault(); return; }
    form.dataset.sending = '1';
    const b = e.submitter || form.querySelector('button[data-busy]');
    if (b?.dataset.busy) { b.dataset.text = b.textContent; b.textContent = b.dataset.busy; b.setAttribute('aria-disabled', 'true'); }
  });
  // If someone comes back with the Back button, make the form usable again.
  addEventListener('pageshow', () => document.querySelectorAll('form[data-sending]').forEach((form) => {
    delete form.dataset.sending;
    form.querySelectorAll('[aria-disabled]').forEach((b) => { b.removeAttribute('aria-disabled'); if (b.dataset.text) b.textContent = b.dataset.text; });
  }));
})();
