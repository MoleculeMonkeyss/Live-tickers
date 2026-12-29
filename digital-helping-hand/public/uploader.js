// Sends files one at a time as soon as they are chosen, showing progress for each.
(() => {
  const size = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1).replace('.0', '')} MB`);

  function setup(root) {
    const input = root.querySelector('input[type=file]');
    const draft = root.querySelector('input[name=draft]');
    const list = root.querySelector('.file-list');
    const drop = root.querySelector('.drop');
    const live = root.querySelector('[data-live]');
    const d = root.dataset;
    const accepted = new Set(d.accept.split(','));
    const queue = [];
    let active = null;
    root.classList.add('on');

    const say = (t) => { live.textContent = ''; setTimeout(() => { live.textContent = t; }, 50); };
    const headers = () => ({ 'X-Scope': d.scope, [d.scope === 'admin' ? 'X-CSRF' : 'X-Form-Token']: d.token, ...(draft.value ? { 'X-Draft': draft.value } : {}) });
    const changed = () => root.dispatchEvent(new CustomEvent('files-changed', { bubbles: true }));
    const rows = () => [...list.children];

    function button(text, name, kind, fn) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = `button ${kind}`; b.textContent = text; b.setAttribute('aria-label', `${text} ${name}`);
      b.addEventListener('click', fn);
      return b;
    }
    function row(name) {
      const li = document.createElement('li');
      const n = document.createElement('span'); n.className = 'file-name'; n.textContent = name;
      const s = document.createElement('span'); s.className = 'file-state';
      const a = document.createElement('div'); a.className = 'acts';
      li.append(n, s, a); list.append(li);
      return li;
    }
    const state = (li, t) => { li.querySelector('.file-state').textContent = t; };
    function acts(li, ...buttons) {
      let a = li.querySelector('.acts');
      if (!a) { a = document.createElement('div'); a.className = 'acts'; li.append(a); }
      a.replaceChildren(...buttons);
    }
    const nameOf = (li) => li.querySelector('.file-name').textContent;
    function discard(li) {
      const name = nameOf(li);
      li.remove(); say(`${name} removed`); input.focus(); changed();
    }
    const removeButton = (li) => button('Remove', nameOf(li), 'quiet', async () => {
      if (li.dataset.id) {
        try {
          const r = await fetch(`/api/uploads/${li.dataset.id}`, { method: 'DELETE', headers: headers() });
          if (!r.ok) throw new Error();
        } catch { state(li, 'Couldn’t remove this file. Please check your internet connection and try again.'); return say('Couldn’t remove the file. Please try again.'); }
      }
      discard(li);
    });

    function fail(li, message, file) {
      li.classList.add('failed'); li.querySelector('progress')?.remove(); delete li.dataset.busy;
      state(li, message);
      acts(li, ...(file ? [button('Try again', file.name, '', () => { li.classList.remove('failed'); wait(li, file); next(); })] : []), removeButton(li));
      say(`${nameOf(li)}. ${message}`); changed();
    }
    function wait(li, file) {
      li.dataset.busy = '1'; li.dataset.size = file.size; state(li, 'Waiting to be added…');
      const item = { li, file };
      acts(li, button('Cancel', file.name, 'quiet', () => { if (active?.item === item) active.xhr.abort(); else queue.splice(queue.indexOf(item), 1); discard(li); }));
      queue.push(item);
    }

    function next() {
      if (active || !queue.length) return;
      const item = queue.shift(); const { li, file } = item;
      const bar = document.createElement('progress'); bar.max = 100; bar.value = 0; bar.setAttribute('aria-label', `Adding ${file.name}`); li.append(bar);
      state(li, 'Adding… 0%');
      const xhr = new XMLHttpRequest(); active = { item, xhr };
      const finish = () => { active = null; bar.remove(); next(); };
      xhr.open('POST', '/api/uploads');
      for (const [k, v] of Object.entries(headers())) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) { const p = Math.floor((e.loaded / e.total) * 100); bar.value = p; state(li, p < 100 ? `Adding… ${p}% of ${size(file.size)}` : 'Checking the file…'); } };
      xhr.onload = () => {
        let r = {}; try { r = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
        if (xhr.status === 201) {
          draft.value = r.draft; li.dataset.id = r.file.id; delete li.dataset.busy;
          li.querySelector('.file-name').textContent = r.file.name;
          state(li, `Added, ${size(r.file.size)}`); acts(li, removeButton(li)); say(`${r.file.name} added`); changed();
        } else {
          const tryAgain = xhr.status >= 500 || xhr.status === 429 || !r.error;
          fail(li, r.error || 'This file couldn’t be added. Please try again.', tryAgain ? file : null);
        }
        finish();
      };
      xhr.onerror = () => { fail(li, 'The connection dropped. Please check your internet and try again.', file); finish(); };
      xhr.onabort = finish;
      const body = new FormData(); body.append('files', file, file.name); xhr.send(body);
    }

    function add(files) {
      for (const file of files) {
        const good = rows().filter((x) => !x.classList.contains('failed'));
        const total = good.reduce((n, x) => n + Number(x.dataset.size || 0), 0);
        const li = row(file.name);
        const ext = (/\.[a-z0-9]+$/i.exec(file.name)?.[0] || '').toLowerCase();
        if (!accepted.has(ext)) fail(li, ext ? `I can’t accept “${ext}” files here.` : 'This file has no file type at the end of its name, so I can’t accept it.');
        else if (file.size > d.maxMb * 1048576) fail(li, `This file is ${size(file.size)}. Each file can be up to ${d.maxMb} MB.`);
        else if (!file.size) fail(li, 'This file is empty. Please choose a different copy.');
        else if (good.length >= d.maxFiles) fail(li, `You can add up to ${d.maxFiles} files at a time.`);
        else if (Number(d.maxTotalMb) && total + file.size > d.maxTotalMb * 1048576) fail(li, `All files together can be up to ${d.maxTotalMb} MB.`);
        else wait(li, file);
      }
      changed(); next();
    }
    input.addEventListener('change', () => { const chosen = [...input.files]; input.value = ''; add(chosen); });
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); });
    // Missing the box shouldn't make the browser open the file and lose the page.
    for (const t of ['dragover', 'drop']) addEventListener(t, (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });

    rows().forEach((li) => acts(li, removeButton(li)));

    root.uploader = {
      busy: () => rows().some((x) => x.dataset.busy),
      names: () => rows().filter((x) => x.dataset.id).map(nameOf),
      failed: () => rows().some((x) => x.classList.contains('failed')),
      async restore(token) {
        draft.value = token;
        try {
          const r = await fetch('/api/uploads', { headers: headers() });
          const { files } = await r.json();
          for (const x of files) { const li = row(x.name); li.dataset.id = x.id; li.dataset.size = x.size; state(li, `Added, ${size(x.size)}`); acts(li, removeButton(li)); }
          changed();
        } catch { draft.value = ''; }
      },
    };
    root.closest('form').addEventListener('submit', (e) => {
      if (root.uploader.busy()) {
        e.preventDefault(); e.stopPropagation();
        let p = root.querySelector('.error.busy');
        if (!p) { p = document.createElement('p'); p.className = 'error busy'; p.setAttribute('role', 'alert'); root.append(p); }
        p.textContent = 'Your files are still being added. Please wait until they’ve finished, then try again.';
        root.scrollIntoView({ block: 'center' });
      }
    });
    root.addEventListener('files-changed', () => { if (!root.uploader?.busy()) root.querySelector('.error.busy')?.remove(); });
  }
  document.querySelectorAll('[data-uploader]').forEach(setup);
})();
