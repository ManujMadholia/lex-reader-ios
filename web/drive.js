// Google Drive inside Lex Reader (iPad): sign in, browse folders, open PDFs, and upload saves back to the same Drive file.
// The native side (LexDrive.swift) holds the sign-in and the files; this is the browser dialog and the upload state in the footer.

const CLOUD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18.5a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17 9.6a4.5 4.5 0 0 1 .3 8.9z"/></svg>';

export function setupDrive(ctx) {
  const { $, esc, S, modal, alertBox, busy, status, api } = ctx;
  const mb = n => (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
  let st = { signedIn: false, clientId: '', email: '', pending: [], cacheBytes: 0 };
  const refresh = async () => { try { st = await api.driveStatus(); } catch {} return st; };
  const isDrive = id => String(id || '').startsWith('g:');

  // ---------- sign-in ----------
  async function signIn() {
    await refresh();
    const r = await modal(`<div class="gd gdSetup"><b>Connect Google Drive</b>
      <p class="muted small">Lex Reader signs in with a Google client ID of your own, made once at console.cloud.google.com (application type iOS). It then works directly with Google, with nothing in between.</p>
      <label class="small" for="gdCid">Client ID</label>
      <input id="gdCid" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="….apps.googleusercontent.com" value="${esc(st.clientId || S.settings.driveClientId || '')}">
      <div id="gdErr" class="gdErr small"></div>
      <div class="row"><button id="gdNo">Cancel</button><button id="gdGo" class="primary">Sign in with Google</button></div></div>`,
    (el, done) => {
      const i = el.querySelector('#gdCid'), go = el.querySelector('#gdGo'), err = el.querySelector('#gdErr');
      el.querySelector('#gdNo').onclick = () => done(false);
      go.onclick = async () => {
        err.textContent = ''; go.disabled = true;
        try {
          const id = i.value.trim(), res = await api.driveSignIn(id);
          if (res.cancelled) return;
          api.settingsSet({ driveClientId: id }); S.settings.driveClientId = id;
          done(true);
        } catch (e) { err.textContent = e.message; } finally { go.disabled = false; }
      };
    });
    await refresh();
    if (r) { status(`Connected to Google Drive${st.email ? ' as ' + st.email : ''}`); syncAll(); }
    return r;
  }

  // ---------- browser ----------
  // Resolves to a list of { id, name } (one PDF, or several with pick), or [] when closed.
  let last = [{ view: 'root', name: 'My Drive' }];
  const quote = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  const KINDS = "(mimeType='application/vnd.google-apps.folder' or mimeType='application/pdf' or mimeType='application/vnd.google-apps.shortcut') and trashed=false";
  const PDFS = "mimeType='application/pdf' and trashed=false";
  function query(at) {
    if (at.view === 'search') return { q: `name contains ${quote(at.text)} and ${KINDS}` };
    if (at.view === 'recent') return { q: PDFS, orderBy: 'viewedByMeTime desc', single: true };
    if (at.view === 'shared') return { q: `sharedWithMe=true and ${KINDS}` };
    return { q: `${quote(at.id || 'root')} in parents and ${KINDS}` };
  }
  async function browse({ pick = false } = {}) {
    await refresh();
    if (!st.signedIn && !(await signIn())) return [];
    const chosen = new Map();
    const res = await modal(`<div class="gd">
      <div class="gdHead"><b>Google Drive</b><span class="muted small">${esc(st.email || '')}</span><span class="grow"></span><button id="gdMore" title="Account and downloaded copies">•••</button><button id="gdClose">Close</button></div>
      <div class="gdTabs segs"><button data-v="root">My Drive</button><button data-v="shared">Shared with me</button><button data-v="recent">Recent</button></div>
      <input id="gdFind" type="search" placeholder="Search Drive by file name" autocomplete="off">
      <div id="gdPath" class="gdPath small"></div>
      <div id="gdAcct" class="gdAcct hidden small"></div>
      <div id="gdList" class="blist gdList"></div>
      ${pick ? '<div class="row"><button id="gdAll">Select all PDFs here</button><span class="grow"></span><button id="gdAdd" class="primary" disabled>Add</button></div>' : ''}</div>`,
    (el, done) => {
      const list = el.querySelector('#gdList'), find = el.querySelector('#gdFind'), acct = el.querySelector('#gdAcct');
      let trail = last, run = 0, items = [];
      const close = v => { run++; done(v); };
      const picked = () => { const b = el.querySelector('#gdAdd'); if (b) { b.disabled = !chosen.size; b.textContent = chosen.size ? `Add ${chosen.size} PDF${chosen.size === 1 ? '' : 's'}` : 'Add'; } };
      const row = f => `<a data-id="${esc(f.id)}" data-dir="${f.dir ? 1 : 0}" class="${chosen.has(f.id) ? 'on' : ''}"><span>${f.dir ? '📁 ' : pick ? '<i class="gdTick"></i>' : ''}${esc(f.name)}</span>${f.dir ? '' : `<small>${mb(f.size)}</small>`}</a>`;
      const go = t => { trail = t; if (t[t.length - 1].view !== 'search') { last = t; find.value = ''; } load(); };
      async function load() {
        const me = ++run, at = trail[trail.length - 1], q = query(at);
        items = [];
        el.querySelectorAll('.gdTabs button').forEach(b => b.classList.toggle('on', b.dataset.v === trail[0].view));
        el.querySelector('#gdPath').innerHTML = trail.map((t, i) => (i < trail.length - 1 ? `<a data-i="${i}">${esc(t.name)}</a>` : `<span>${esc(t.name)}</span>`)).join(' / ');
        list.innerHTML = '<p class="muted small">Loading…</p>';
        try {
          let next = null, first = true;
          do {
            const r = await api.driveList({ q: q.q, orderBy: q.orderBy, pageToken: next || undefined });
            if (me !== run) return;
            items.push(...r.items); next = q.single ? null : r.next;
            const html = r.items.map(row).join('');
            if (first) { list.innerHTML = html; list.scrollTop = 0; first = false; } else list.insertAdjacentHTML('beforeend', html);
          } while (next);
          if (!items.length) list.innerHTML = `<p class="muted small">${at.view === 'search' ? 'Nothing found.' : 'No folders or PDFs here.'}</p>`;
        } catch (e) {
          if (me !== run) return;
          list.innerHTML = `<p class="gdErr small">${esc(e.message)}</p><div class="row"><button data-a="${e.code === 'signin' ? 'signin' : 'retry'}">${e.code === 'signin' ? 'Sign in again' : 'Try again'}</button></div>`;
        }
      }
      list.onclick = e => {
        const act = e.target.closest('[data-a]')?.dataset.a;
        if (act === 'retry') return load();
        if (act === 'signin') return close('signin');
        const a = e.target.closest('a'); if (!a) return;
        const f = items.find(x => x.id === a.dataset.id); if (!f) return;
        if (f.dir) return go([...trail, { view: 'folder', id: f.id, name: f.name }]);
        if (!pick) return close([f]);
        if (chosen.has(f.id)) chosen.delete(f.id); else chosen.set(f.id, f);
        a.classList.toggle('on', chosen.has(f.id)); picked();
      };
      el.querySelector('#gdPath').onclick = e => { const i = e.target.dataset?.i; if (i != null) go(trail.slice(0, +i + 1)); };
      el.querySelectorAll('.gdTabs button').forEach(b => b.onclick = () => go([{ view: b.dataset.v, name: b.textContent }]));
      let t; find.oninput = () => { clearTimeout(t); t = setTimeout(() => { const text = find.value.trim(); if (text) go([{ view: 'search', name: `Search: ${text}`, text }]); else go(last); }, 350); };
      el.querySelector('#gdClose').onclick = () => close([]);
      el.querySelector('#gdAll')?.addEventListener('click', () => { items.filter(f => !f.dir).forEach(f => chosen.set(f.id, f)); list.querySelectorAll('a[data-dir="0"]').forEach(a => a.classList.add('on')); picked(); });
      el.querySelector('#gdAdd')?.addEventListener('click', () => close([...chosen.values()]));
      const drawAcct = () => {
        acct.innerHTML = `<span>${st.pending.length ? `${st.pending.length} PDF${st.pending.length === 1 ? '' : 's'} waiting to upload. ` : ''}Copies on this iPad: ${mb(st.cacheBytes)}</span><span class="grow"></span><button data-x="clear">Remove copies</button><button data-x="out">Sign out</button>`;
      };
      el.querySelector('#gdMore').onclick = async () => { acct.classList.toggle('hidden'); await refresh(); drawAcct(); };
      acct.onclick = async e => {
        const x = e.target.dataset?.x;
        if (x === 'clear') { st = await api.driveClear(S.path); drawAcct(); }
        if (x === 'out') { st = await api.driveSignOut(); close([]); status('Signed out of Google Drive'); }
      };
      go(trail);
    });
    if (res === 'signin') return (await signIn()) ? browse({ pick }) : [];
    return res.map(f => ({ id: 'g:' + f.id, name: f.name }));
  }

  // ---------- uploads ----------
  const states = {};       // doc id -> { state, message }
  const box = $('#driveState');
  function draw() {
    const id = S.path;
    if (!isDrive(id) || !states[id]) { box.classList.add('hidden'); return; }
    const { state, message } = states[id];
    const text = { uploading: 'Uploading to Drive…', done: 'Saved to Google Drive', offline: 'Waiting to upload to Drive · Try now', signin: 'Not uploaded · Sign in to Google', conflict: 'Not uploaded · Changed on Drive', readonly: 'Not uploaded · View-only on Drive', error: 'Not uploaded · Details' }[state];
    box.innerHTML = CLOUD + `<span>${esc(text)}</span>`; box.title = message || '';
    box.className = 'driveState ' + state;
  }
  box.onclick = async () => {
    const id = S.path, s = states[id]; if (!s) return;
    if (s.state === 'offline') api.driveSync(id);
    if (s.state === 'signin') signIn();
    if (s.state === 'conflict') resolve(id);
    if (s.state === 'readonly') alertBox('You can only view this file on Google Drive, so the PDF with your notes stays on this iPad. Your highlights and notes are also in the notes file.');
    if (s.state === 'error') { await alertBox(s.message || 'The upload failed.'); api.driveSync(id); }
  };
  async function syncAll() { await refresh(); st.pending.forEach(id => api.driveSync(id)); }

  // the file on Drive changed after this copy was downloaded (for example, saved from the PC)
  let asking = false;
  async function resolve(id) {
    if (asking || id !== S.path) return;
    asking = true;
    try {
      const ok = await modal(`<div style="max-width:460px"><b>This PDF was also changed on Google Drive</b>
        <p class="small">Nothing was overwritten. Lex Reader can fetch the version from Drive, write your highlights and notes from this iPad into it, and upload the result.</p>
        <p class="muted small">A highlight you deleted here may come back, because the Drive version still has it.</p>
        <div class="row"><button id="gcNo">Not now</button><button id="gcOk" class="primary">Combine both</button></div></div>`,
      (el, done) => { el.querySelector('#gcOk').onclick = () => done(true); el.querySelector('#gcNo').onclick = () => done(false); });
      if (ok && id === S.path) await ctx.combine(id);
    } finally { asking = false; }
  }

  api.onDrive(ev => {
    if (ev.type === 'progress') {
      busy(`Downloading from Google Drive… ${ev.total ? Math.min(100, Math.round(100 * ev.done / ev.total)) + '%' : mb(ev.done)}`);
      const c = $('#busyCancel'); c.classList.remove('hidden'); c.onclick = () => api.driveCancel(ev.id);
      return;
    }
    if (ev.type === 'opened') { // from fileInfo
      if (ev.note === 'offline') status('Opened the copy on this iPad: Google Drive can’t be reached');
      if (ev.note === 'signin') states[ev.id] = { state: 'signin' };
      else if (ev.readOnly) states[ev.id] = { state: 'readonly' };
      else if (!ev.pending) delete states[ev.id];
      setTimeout(draw, 0);
      return;
    }
    states[ev.id] = { state: ev.state, message: ev.message };
    draw();
    if (ev.state === 'conflict' && ev.id === S.path && $('#modal').classList.contains('hidden')) resolve(ev.id);
  });
  addEventListener('online', syncAll);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncAll(); });
  return { browse, signIn, syncAll, draw, refresh, isDrive, get status() { return st; } };
}
