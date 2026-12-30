// Lex Reader home: your projects as a grid with New project (LiquidText style). Shown at start when no PDF is open,
// and from the grid button in the toolbar. Shared by the iPad and Windows apps; the platform supplies the project list.

export function setupHome(ctx) {
  const { $, esc } = ctx;
  const el = $('#home');
  const H = { on: false };
  const ago = iso => {
    if (!iso) return '';
    const d = (Date.now() - new Date(iso)) / 864e5;
    if (d < 1 / 24) return 'just now';
    if (d < 1) return Math.round(d * 24) + ' h ago';
    if (d < 2) return 'yesterday';
    if (d < 30) return Math.round(d) + ' days ago';
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  };
  // a calm colour per project, from its name
  const hue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  const cover = name => `linear-gradient(140deg, hsl(${hue(name)} 45% 88%), hsl(${(hue(name) + 40) % 360} 40% 80%))`;
  const initials = t => t.split(/\s+/).filter(w => /^[\p{L}\p{N}]/u.test(w)).slice(0, 2).map(w => w[0].toUpperCase()).join('');

  async function render() {
    let list = [];
    try { list = await ctx.list(); } catch {}
    const recent = (ctx.recent?.() || []).slice(0, 6);
    const tiles = list.map(p => {
      const t = ctx.bookTitle(p.name);
      return `<div class="ptw"><button class="pmore" data-m="${esc(p.key)}" title="Rename, delete…" aria-label="Project actions">•••</button><button class="ptile${p.current ? ' cur' : ''}" data-key="${esc(p.key)}" title="${esc(p.name)}">
        <div class="pcover" style="background:${cover(t)}"><span>${esc(initials(t))}</span></div>
        <div class="pname">${esc(t)}</div>
        <div class="pmeta">${p.missing ? 'File not found' : `${p.documents ?? '?'} PDF${p.documents === 1 ? '' : 's'} · ${p.notes ?? 0} note${p.notes === 1 ? '' : 's'}`}${p.updated ? ` · ${ago(p.updated)}` : ''}</div></button></div>`;
    }).join('');
    el.innerHTML = `<div class="hwrap">
      <div class="hhead"><h1>Projects</h1><span class="grow"></span>
        ${ctx.hasDoc() ? '<button class="hback" data-h="back">Back to the PDF</button>' : ''}
        <button data-h="pdf">Open a PDF…</button>${ctx.openDrive ? '<button data-h="drive">Google Drive…</button>' : ''}<button class="accent" data-h="new">+ New project</button></div>
      ${list.length ? `<div class="pgrid"><button class="ptile pnew" data-h="new"><div class="pcover"><span>+</span></div><div class="pname">New project</div><div class="pmeta">From PDFs or a folder</div></button>${tiles}</div>`
        : `<div class="hempty"><div class="hicon">＋</div><h2>Create your first project</h2>
           <p>A project keeps one or more PDFs together with your highlights, excerpts, notes and mind map, like a LiquidText project or a MarginNote notebook.</p>
           <div class="row"><button class="accent" data-h="files">Choose PDFs…</button><button data-h="folder">Use a folder of PDFs…</button>${ctx.openDrive ? '<button data-h="fromdrive">From Google Drive…</button>' : ''}</div></div>`}
      ${recent.length ? `<h3>Recent PDFs</h3><div class="hrecent">${recent.map(r => `<button data-path="${esc(r.path)}" title="${esc(r.path)}">${esc(ctx.bookTitle(r.name))}</button>`).join('')}</div>` : ''}
      <div class="hfoot muted small">${esc(ctx.tips || '')}</div>
      ${ctx.version ? `<div class="hver muted small">Lex Reader ${esc(ctx.version)}</div>` : ''}</div>`;
  }
  async function pickNew() {
    const r = await ctx.modal(`<div style="min-width:min(420px,86vw)"><b>New project</b>
      <p class="muted small">Start it from PDFs you pick, or from a folder: every PDF in the folder joins the project.</p>
      <div class="row"><button id="hnFiles" class="primary">Choose PDFs…</button><button id="hnFolder">Use a folder…</button>${ctx.openDrive ? '<button id="hnDrive">Google Drive…</button>' : ''}<span class="grow"></span><button id="hnC">Cancel</button></div></div>`,
      (m, done) => { m.querySelector('#hnFiles').onclick = () => done('files'); m.querySelector('#hnFolder').onclick = () => done('folder'); m.querySelector('#hnDrive')?.addEventListener('click', () => done('drive')); m.querySelector('#hnC').onclick = () => done(null); });
    if (r) { await ctx.create(r); }
  }
  el.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.m) { e.stopPropagation(); menu(b); return; }
    if (b.dataset.key) { hide(); await ctx.open(b.dataset.key); return; }
    if (b.dataset.path) { hide(); ctx.openRecent(b.dataset.path); return; }
    const h = b.dataset.h;
    if (h === 'back') hide();
    if (h === 'pdf') ctx.openPdf();
    if (h === 'drive') ctx.openDrive();
    if (h === 'fromdrive') ctx.create('drive');
    if (h === 'new') pickNew();
    if (h === 'files' || h === 'folder') ctx.create(h);
  });
  // a project's own menu: open, rename, remove from the list, delete (the PDFs and their highlights are never touched)
  async function menu(btn) {
    document.querySelector('.hmenu')?.remove();
    const key = btn.dataset.m, list = await ctx.list(), p = list.find(x => x.key === key); if (!p) return;
    const m = document.createElement('div'); m.className = 'menu hmenu';
    m.innerHTML = `<button data-x="open">Open</button><button data-x="rename">Rename…</button>
      ${ctx.forget ? '<button data-x="forget">Remove from this list</button>' : ''}<div class="msep"></div><button data-x="del" class="danger">Delete project…</button>`;
    document.body.appendChild(m);
    const r = btn.getBoundingClientRect(), w = m.offsetWidth;
    m.style.top = Math.min(innerHeight - m.offsetHeight - 8, r.bottom + 4) + 'px'; m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
    const close = () => { m.remove(); removeEventListener('pointerdown', away, true); };
    const away = ev => { if (!m.contains(ev.target)) close(); };
    setTimeout(() => addEventListener('pointerdown', away, true), 0);
    m.onclick = async ev => {
      const x = ev.target.closest('button')?.dataset.x; if (!x) return; close();
      const t = ctx.bookTitle(p.name);
      if (x === 'open') { hide(); await ctx.open(key); }
      if (x === 'rename') {
        const n = await ctx.modal(`<div style="min-width:min(380px,86vw)"><b>Rename project</b><input id="hrName" type="text" value="${esc(p.name)}" style="width:100%;margin:10px 0"><div class="row"><span class="grow"></span><button id="hrC">Cancel</button><button id="hrOk" class="primary">Rename</button></div></div>`,
          (el, done) => { const i = el.querySelector('#hrName'); i.focus(); i.select(); el.querySelector('#hrOk').onclick = () => done(i.value.trim()); el.querySelector('#hrC').onclick = () => done(null); i.onkeydown = e => { if (e.key === 'Enter') done(i.value.trim()); if (e.key === 'Escape') done(null); }; });
        if (n && n !== p.name) { await ctx.rename(key, n); render(); }
      }
      if (x === 'forget') { await ctx.forget(key); render(); }
      if (x === 'del') {
        const ok = await ctx.modal(`<div style="max-width:440px"><b>Delete “${esc(t)}”?</b>
          <p class="muted small">${esc(ctx.deleteNote || 'Its canvas, outline, mind map and project notes are deleted.')} Your PDFs and their highlights are not touched.</p>
          <div class="row"><span class="grow"></span><button id="hdC">Cancel</button><button id="hdOk" class="danger">Delete</button></div></div>`,
          (el, done) => { el.querySelector('#hdOk').onclick = () => done(true); el.querySelector('#hdC').onclick = () => done(false); });
        if (ok) { await ctx.remove(key); render(); }
      }
    };
  }
  function show() { H.on = true; el.style.top = ($('#toolbar')?.getBoundingClientRect().bottom || 52) + 'px'; el.classList.remove('hidden'); document.body.classList.add('home-on'); render(); }
  function hide() { H.on = false; el.classList.add('hidden'); document.body.classList.remove('home-on'); }
  return { show, hide, render: () => H.on && render(), isOn: () => H.on };
}
