// Lex Reader notes list: the "Notes" tab of the third pane. Shared by the Windows and iPad apps.
// It shows the same notes as the canvas, outline and mind map (the project's notes), plus the open PDF's highlights
// that are not on the canvas yet. A highlight and its excerpt card are one item, and its comment is one text, so
// whatever is edited here shows on the canvas and the other way round.

export function setupNotes(ctx) {
  const { S, $, esc, now, newId, COLORS } = ctx;
  const host = document.createElement('div'); host.id = 'wsNotes'; host.className = 'hidden';
  $('#workspace').appendChild(host);
  const N = { on: false, scope: 'pdf', filter: '', open: new Set() };

  const proj = () => ctx.project();
  const docOf = l => l && proj()?.documents.find(d => d.id === l.doc);
  const quoteOf = n => n.links?.find(l => l.quote)?.quote || n.quote || '';
  const annotOf = n => { const id = n.links?.[0]?.annotation; return id ? S.annots.find(a => a.id === id) : null; };
  const yOf = a => -(a?.rects?.[0]?.[3] ?? 0); // PDF y grows upwards: higher on the page sorts first
  const pdfOrigin = a => (a.origin || (a.imported ? 'pdf' : 'app')) === 'pdf';

  // the list: one entry per note (with its highlight, when it has one) and one per highlight that has no note yet
  function items() {
    const p = proj(), cur = ctx.currentDoc(), out = [], seen = new Set();
    for (const n of p?.notes || []) {
      if (n.chapter || n.card?.kind === 'heading') continue;
      const l = n.links?.[0], a = annotOf(n);
      if (l?.annotation) seen.add(l.annotation);
      out.push({ n, a, doc: l?.doc || null, page: l?.page || 0, y: a ? yOf(a) : 0, t: n.created || '' });
    }
    const groups = new Set();
    for (const a of S.annots) {
      if (seen.has(a.id) || !ctx.listed(a)) continue;
      if (a.group) { if (groups.has(a.group)) continue; groups.add(a.group); }
      out.push({ a, doc: cur?.id || null, page: a.page, y: yOf(a), t: a.created || '' });
    }
    const order = new Map((p?.documents || []).map((d, i) => [d.id, i]));
    const docRank = x => (x.doc == null ? 1e6 : x.doc === cur?.id ? -1 : order.get(x.doc) ?? 1e5);
    return out.sort((x, y) => docRank(x) - docRank(y) || (x.page || 1e9) - (y.page || 1e9) || x.y - y.y || x.t.localeCompare(y.t));
  }
  const textOf = it => it.n ? (it.n.text || (it.a?.note || '')) : (it.a.note || '');
  const quoteText = it => it.n ? quoteOf(it.n) || it.a?.text || '' : it.a.text || '';
  const colorOf = it => it.n?.color || it.a?.color || COLORS[0];
  const keyOf = it => it.n ? 'n:' + it.n.id : 'a:' + it.a.id;

  function render() {
    if (!N.on) return;
    if (host.contains(document.activeElement) && document.activeElement.matches('textarea')) return; // don't wipe a note being typed
    const p = proj(), cur = ctx.currentDoc(), many = (p?.documents.length || 0) > 1;
    if (!many) N.scope = 'pdf';
    const f = N.filter.toLowerCase();
    let list = items();
    if (N.scope === 'pdf') list = list.filter(it => it.doc == null || !cur || it.doc === cur.id);
    if (f) list = list.filter(it => (quoteText(it) + ' ' + textOf(it)).toLowerCase().includes(f));
    const hiddenPdf = S.settings.showPdfHighlights ? 0 : S.annots.filter(pdfOrigin).length;
    const repoBtn = $('#btnOpenRepo'); const showRepo = repoBtn && !repoBtn.classList.contains('hidden');
    let html = `<div class="nhead">
        <div class="nrow"><b>Notes</b><span class="muted">${list.length || ''}</span><span class="grow"></span>
          <button data-a="new" class="primary">+ Note</button>
          ${showRepo ? `<button data-a="repo">${esc(repoBtn.textContent)}</button>` : ''}<button data-a="export" title="Save as a Markdown file">Export</button></div>
        <div class="nrow">${many ? `<div class="segs"><button data-s="pdf" class="${N.scope === 'pdf' ? 'on' : ''}">This PDF</button><button data-s="all" class="${N.scope === 'all' ? 'on' : ''}">All PDFs</button></div>` : ''}
          <input class="nfilter" type="search" placeholder="Filter notes…" value="${esc(N.filter)}" autocomplete="off"></div>
        ${hiddenPdf || S.settings.showPdfHighlights ? `<label class="small muted nincl"><input type="checkbox" data-a="incl" ${S.settings.showPdfHighlights ? 'checked' : ''}> Include the PDF's earlier highlights${hiddenPdf ? ` (${hiddenPdf})` : ''}</label>` : ''}
      </div><div class="nlist">`;
    if (!list.length) html += `<p class="nempty muted">${f ? 'No notes match.' : S.doc ? (ctx.device === 'ios' ? 'Press and hold a word, then tap a colour to highlight it. Highlights, excerpts and notes all show here, in page order.' : 'Select text and press H to highlight or N to add a note. Highlights, excerpts and notes all show here, in page order.') : 'Open a PDF to start taking notes.'}</p>`;
    let lastDoc;
    for (const it of list) {
      if (N.scope === 'all' && it.doc !== lastDoc) {
        lastDoc = it.doc; const d = docOf({ doc: it.doc });
        html += `<div class="ndoc">${esc(d ? ctx.bookTitle(d.name) : 'Notes without a page')}</div>`;
      }
      const q = quoteText(it), t = textOf(it), k = keyOf(it), onCanvas = !!it.n?.card;
      const d = docOf({ doc: it.doc }), here = !it.doc || it.doc === cur?.id;
      const where = it.page ? (here || !d ? `p. ${it.page}` : `${esc(ctx.bookTitle(d.name))} · p. ${it.page}`) : '';
      html += `<div class="nitem${q ? '' : ' memo'}${onCanvas ? '' : ' off'}" data-k="${k}" style="--c:${colorOf(it)}">
        ${q ? `<div class="nquote${N.open.has(k) ? ' open' : ''}">${esc(q)}</div>` : ''}
        <div class="ntext${t ? '' : ' empty'}">${t ? ctx.fmtText(t) : q ? 'Add a comment…' : 'Write a note…'}</div>
        <div class="nfoot">${where ? `<button data-a="go" class="npage">${where}</button>` : ''}<span class="grow"></span>
          ${onCanvas ? `<button data-a="canvas" title="Show it on the canvas">On canvas</button>` : `<button data-a="tocanvas" title="Put it on the canvas as a card">+ Canvas</button>`}
          <button data-a="del" title="Delete">Delete</button></div></div>`;
    }
    host.innerHTML = html + '</div>';
    const fi = host.querySelector('.nfilter');
    fi.oninput = () => { N.filter = fi.value; const pos = fi.selectionStart; render(); const g = host.querySelector('.nfilter'); g.focus(); g.setSelectionRange(pos, pos); };
    markCurrent(ctx.viewer.currentPageNumber, false);
  }

  const find = k => items().find(it => keyOf(it) === k);
  host.addEventListener('click', async e => {
    const b = e.target.closest('button, input[type=checkbox]'), item = e.target.closest('.nitem');
    if (b?.dataset.s) { N.scope = b.dataset.s; render(); return; }
    const a = b?.dataset.a;
    if (a === 'new') return newNote();
    if (a === 'export') return $('#btnExport')?.click();
    if (a === 'repo') return $('#btnOpenRepo')?.click();
    if (a === 'incl') { const c = $('#showPdfHl'); if (c) { c.checked = e.target.checked; c.dispatchEvent(new Event('change')); } render(); return; }
    if (!item) return;
    const it = find(item.dataset.k); if (!it) return;
    if (a === 'del') return remove(it);
    if (a === 'tocanvas') { const n = await ctx.addExcerptOrCard(it); if (n) render(); return; }
    if (a === 'canvas') return ctx.showOnCanvas(it.n);
    if (a === 'go') return go(it);
    if (e.target.closest('.ntext')) return edit(item, it);
    if (e.target.closest('.nquote')) { const k = item.dataset.k; N.open.has(k) ? N.open.delete(k) : N.open.add(k); e.target.closest('.nquote').classList.toggle('open'); }
    go(it);
  });
  function go(it) {
    host.querySelectorAll('.nitem.active').forEach(x => x.classList.remove('active'));
    host.querySelector(`.nitem[data-k="${keyOf(it)}"]`)?.classList.add('active');
    if (it.n) ctx.goToSource(it.n); else ctx.goToAnnot(it.a);
  }
  function edit(item, it) {
    const el = item.querySelector('.ntext');
    const ta = document.createElement('textarea'); ta.className = 'nedit'; ta.value = textOf(it);
    ta.placeholder = quoteText(it) ? 'Add a comment…' : 'Write a note…';
    el.replaceWith(ta);
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    ta.addEventListener('input', fit); fit(); ta.focus();
    ta.addEventListener('keydown', e => { if (e.key === 'Escape') { ta.value = textOf(it); ta.blur(); } if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ta.blur(); });
    ta.addEventListener('blur', () => { const v = ta.value.trim(); ta.blur(); setTimeout(() => { setText(it, v); render(); }, 0); });
  }
  // one comment per item: a note's text, mirrored into its highlight's note so the PDF and the Markdown note agree
  function setText(it, v) {
    if (it.n) {
      if (v !== (it.n.text || '')) { it.n.text = v; it.n.modified = now(); ctx.changed(); ctx.renderCanvas(); }
      if (it.a && v !== (it.a.note || '')) ctx.setAnnotNote(it.a, v);
    } else if (v !== (it.a.note || '')) ctx.setAnnotNote(it.a, v);
  }
  function remove(it) {
    const p = proj();
    if (it.n && p) {
      p.notes = p.notes.filter(x => x !== it.n);
      const ws = p.workspace; if (ws?.edges) ws.edges = ws.edges.filter(x => x.from !== it.n.id && x.to !== it.n.id);
      p.notes.forEach(x => { if (x.tree?.parent === it.n.id) x.tree.parent = it.n.tree?.parent || null; });
      ctx.changed(); ctx.renderCanvas();
    }
    if (it.a) ctx.deleteAnnot(it.a); // a highlight's card goes with it, and the other way round
    render();
  }
  async function newNote() {
    const p = await ctx.ensureProject(); if (!p) { ctx.status('Open a PDF first.'); return; }
    const d = ctx.currentDoc();
    const n = { id: newId(), text: '', color: S.color || COLORS[0], created: now(), modified: now(), links: d ? [{ doc: d.id, page: ctx.viewer.currentPageNumber }] : [] };
    ctx.placeCard(n); p.notes.push(n); ctx.changed(); ctx.renderCanvas();
    render();
    const el = host.querySelector(`.nitem[data-k="n:${n.id}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); edit(el, find('n:' + n.id)); }
  }
  // the page you are reading is marked in the list, and the list follows it
  function markCurrent(page, scroll = true) {
    if (!N.on) return;
    const its = [...host.querySelectorAll('.nitem')];
    const list = items(); let first = null;
    its.forEach(el => { const it = list.find(x => keyOf(x) === el.dataset.k); const on = !!it && it.page === page && (!it.doc || it.doc === ctx.currentDoc()?.id); el.classList.toggle('current', on); if (on && !first) first = el; });
    if (scroll && first && !host.matches(':hover') && !host.contains(document.activeElement)) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  return {
    show(on) { N.on = on; host.classList.toggle('hidden', !on); if (on) render(); },
    render, markCurrent, isOn: () => N.on,
  };
}
