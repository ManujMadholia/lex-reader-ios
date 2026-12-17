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
      return `<button class="ptile${p.current ? ' cur' : ''}" data-key="${esc(p.key)}" title="${esc(p.name)}">
        <div class="pcover" style="background:${cover(t)}"><span>${esc(initials(t))}</span></div>
        <div class="pname">${esc(t)}</div>
        <div class="pmeta">${p.missing ? 'File not found' : `${p.documents ?? '?'} PDF${p.documents === 1 ? '' : 's'} · ${p.notes ?? 0} note${p.notes === 1 ? '' : 's'}`}${p.updated ? ` · ${ago(p.updated)}` : ''}</div></button>`;
    }).join('');
    el.innerHTML = `<div class="hwrap">
      <div class="hhead"><h1>Projects</h1><span class="grow"></span>
        ${ctx.hasDoc() ? '<button class="hback" data-h="back">Back to the PDF</button>' : ''}
        <button data-h="pdf">Open a PDF…</button><button class="accent" data-h="new">+ New project</button></div>
      ${list.length ? `<div class="pgrid"><button class="ptile pnew" data-h="new"><div class="pcover"><span>+</span></div><div class="pname">New project</div><div class="pmeta">From PDFs or a folder</div></button>${tiles}</div>`
        : `<div class="hempty"><div class="hicon">＋</div><h2>Create your first project</h2>
           <p>A project keeps one or more PDFs together with your highlights, excerpts, notes and mind map, like a LiquidText project or a MarginNote notebook.</p>
           <div class="row"><button class="accent" data-h="files">Choose PDFs…</button><button data-h="folder">Use a folder of PDFs…</button></div></div>`}
      ${recent.length ? `<h3>Recent PDFs</h3><div class="hrecent">${recent.map(r => `<button data-path="${esc(r.path)}" title="${esc(r.path)}">${esc(ctx.bookTitle(r.name))}</button>`).join('')}</div>` : ''}
      <div class="hfoot muted small">${esc(ctx.tips || '')}</div></div>`;
  }
  async function pickNew() {
    const r = await ctx.modal(`<div style="min-width:min(420px,86vw)"><b>New project</b>
      <p class="muted small">Start it from PDFs you pick, or from a folder: every PDF in the folder joins the project.</p>
      <div class="row"><button id="hnFiles" class="primary">Choose PDFs…</button><button id="hnFolder">Use a folder…</button><span class="grow"></span><button id="hnC">Cancel</button></div></div>`,
      (m, done) => { m.querySelector('#hnFiles').onclick = () => done('files'); m.querySelector('#hnFolder').onclick = () => done('folder'); m.querySelector('#hnC').onclick = () => done(null); });
    if (r) { await ctx.create(r); }
  }
  el.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.key) { hide(); await ctx.open(b.dataset.key); return; }
    if (b.dataset.path) { hide(); ctx.openRecent(b.dataset.path); return; }
    const h = b.dataset.h;
    if (h === 'back') hide();
    if (h === 'pdf') ctx.openPdf();
    if (h === 'new') pickNew();
    if (h === 'files' || h === 'folder') ctx.create(h);
  });
  function show() { H.on = true; el.style.top = ($('#toolbar')?.getBoundingClientRect().bottom || 52) + 'px'; el.classList.remove('hidden'); document.body.classList.add('home-on'); render(); }
  function hide() { H.on = false; el.classList.add('hidden'); document.body.classList.remove('home-on'); }
  return { show, hide, render: () => H.on && render(), isOn: () => H.on };
}
