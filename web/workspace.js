// Lex Reader workspace: the PDF beside an infinite canvas (split view).
// Cards are the project's notes (lex-project/1, see PROJECTS.md) with a `card` position; an excerpt card keeps the
// usual links[0] = { doc, page, annotation, quote }, so it jumps back to its highlight. Connections: project.workspace.edges.
// Shared by the Windows and iPad apps: everything platform-specific comes in through ctx.

import { setupTree } from './mindmap.js';
import { setupReview } from './review.js';
import { setupNotes } from './notes.js';
const CARD_W = 260;
const GPAD = 18, GHEAD = 30; // group frame padding and title height
const ZMIN = 0.2, ZMAX = 2.5;

export function setupWorkspace(ctx) {
  const { S, $, esc, newId, now, status, COLORS } = ctx;
  const canvas = $('#wsCanvas'), plane = $('#wsPlane'), cardsEl = $('#wsCards'), edgesEl = $('#wsEdges'), bar = $('#wsCardBar');
  if (matchMedia('(pointer: coarse)').matches) document.body.classList.add('ws-touch');
  document.body.classList.add('dev-' + ctx.device);
  const W = { on: false, view: { x: 60, y: 40, z: 1 }, sel: null, selEdge: null, selGroup: null, editing: null };
  const groupsEl = $('#wsGroups');

  // ---------- model ----------
  const proj = () => ctx.project();
  const wsData = () => { const p = proj(); if (!p) return null; p.workspace ||= {}; p.workspace.edges ||= []; p.workspace.groups ||= []; return p.workspace; };
  const cardNotes = () => (proj()?.notes || []).filter(n => n.card);
  const noteById = id => proj()?.notes.find(n => n.id === id);
  const quoteOf = n => n.links?.find(l => l.quote)?.quote || n.quote || '';
  const docOf = l => l && proj()?.documents.find(d => d.id === l.doc);
  const linkedTo = id => (wsData()?.edges || []).map(e => e.from === id ? e.to : e.to === id ? e.from : null).filter(Boolean).map(noteById).filter(x => x?.card);
  const cardFor = annotId => cardNotes().find(n => n.links?.some(l => l.annotation === annotId));
  function changed() { proj().updated = now(); ctx.saveProject(); }

  // ---------- #tags (MarginNote habit): written in a card's text, shown as chips, used to filter ----------
  const TAG = /(^|\s)#([\p{L}\p{N}_\-\/]+)/gu;
  const tagsOf = n => [...(n.text || '').matchAll(TAG)].map(m => m[2].toLowerCase());
  const fmtText = t => esc(t).replace(TAG, '$1<span class="tag">#$2</span>');
  const tagMatch = n => !W.tag || tagsOf(n).includes(W.tag);
  function renderTagPick() {
    const sel = $('#wsTag'); if (!sel) return;
    const all = [...new Set((proj()?.notes || []).flatMap(tagsOf))].sort();
    if (W.tag && !all.includes(W.tag)) W.tag = null;
    sel.classList.toggle('hidden', !all.length);
    sel.innerHTML = `<option value="">All tags</option>` + all.map(t => `<option value="${esc(t)}"${t === W.tag ? ' selected' : ''}>#${esc(t)}</option>`).join('');
  }

  // ---------- tapping a card, node or row shows its passage when that PDF is open (MarginNote / LiquidText habit) ----------
  function peek(n) {
    const l = n?.links?.[0]; if (!l?.annotation) return;
    const d = docOf(l), loc = d && ctx.locOf(d);
    if (!loc || !ctx.samePath(loc, S.path)) return;
    const a = S.annots.find(x => x.id === l.annotation); if (!a) return;
    const el = document.querySelector(`.hl[data-id="${a.id}"]`), vr = $('#viewerContainer').getBoundingClientRect();
    const r = el?.getBoundingClientRect();
    if (r && r.top > vr.top + 20 && r.bottom < vr.bottom - 20) { document.querySelectorAll(`.hl[data-id="${a.id}"]`).forEach(h => { h.classList.remove('flash'); void h.offsetWidth; h.classList.add('flash'); }); return; }
    ctx.goToAnnot(a);
  }

  // ---------- chapters: the PDF's table of contents, so excerpts file under their chapter in the outline and map ----------
  const chap = { doc: null, list: null };
  async function chapterList() {
    if (chap.doc === S.doc) return chap.list;
    chap.doc = S.doc; chap.list = [];
    try {
      let items = (await S.doc.getOutline()) || [];
      // a book whose contents has one or two top entries ("Front matter", "Body") is read one level down
      if (items.length < 3 && items.some(i => (i.items || []).length >= 3)) items = items.flatMap(i => i.items || []);
      for (const it of items) {
        try {
          let dest = it.dest; if (typeof dest === 'string') dest = await S.doc.getDestination(dest);
          if (!Array.isArray(dest)) continue;
          const idx = typeof dest[0] === 'object' ? await S.doc.getPageIndex(dest[0]) : dest[0];
          if (Number.isInteger(idx)) chap.list.push({ title: (it.title || '').replace(/\s+/g, ' ').trim(), page: idx + 1 });
        } catch {}
      }
      chap.list.sort((a, b) => a.page - b.page);
    } catch {}
    return chap.list;
  }
  async function chapterNoteFor(d, page) {
    if (S.settings.chapterMap === false) return null;
    const list = await chapterList(); const c = list.filter(x => x.page <= page).pop(); if (!c || !c.title) return null;
    const p = proj(); let n = p.notes.find(x => x.chapter && x.chapter.doc === d.id && x.chapter.title === c.title);
    if (!n) {
      n = { id: newId(), text: c.title, color: '#c5cae9', created: now(), modified: now(), links: [{ doc: d.id, page: c.page }], chapter: { doc: d.id, title: c.title, page: c.page }, tree: { parent: null, o: c.page } };
      p.notes.push(n);
    }
    return n;
  }

  // a workspace needs a project with the open PDF in it; the app makes one named after the book if needed (LiquidText works the same way)
  const ensureProject = () => ctx.ensureProject();

  // ---------- view ----------
  function applyView() {
    const v = W.view;
    plane.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.z})`;
    canvas.style.backgroundPosition = `${v.x}px ${v.y}px`;
    canvas.style.backgroundSize = `${24 * v.z}px ${24 * v.z}px`;
    $('#wsZoom').textContent = Math.round(v.z * 100) + '%';
    placeCardBar(); ctx.onView?.();
  }
  const saveView = ctx.debounce(() => { const ws = wsData(); if (ws) { (ws.views ||= {})[ctx.device] = { ...W.view }; changed(); } }, 1200);
  function toPlane(cx, cy) { const r = canvas.getBoundingClientRect(); return [(cx - r.left - W.view.x) / W.view.z, (cy - r.top - W.view.y) / W.view.z]; }
  function zoomAt(f, cx, cy) {
    const r = canvas.getBoundingClientRect(); const v = W.view;
    const z = Math.min(ZMAX, Math.max(ZMIN, v.z * f)); const px = cx - r.left, py = cy - r.top;
    v.x = px - (px - v.x) * z / v.z; v.y = py - (py - v.y) * z / v.z; v.z = z;
    applyView(); saveView();
  }
  function fitAll() {
    const ns = cardNotes(); if (!ns.length) { W.view = { x: 60, y: 40, z: 1 }; applyView(); return; }
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const n of ns) { const el = cardEl(n.id); const h = el ? el.offsetHeight : 120; x1 = Math.min(x1, n.card.x); y1 = Math.min(y1, n.card.y); x2 = Math.max(x2, n.card.x + (n.card.w || CARD_W)); y2 = Math.max(y2, n.card.y + h); }
    const r = canvas.getBoundingClientRect(), pad = 40;
    const z = Math.min(1.2, Math.max(ZMIN, Math.min((r.width - pad * 2) / (x2 - x1), (r.height - pad * 2) / (y2 - y1))));
    W.view = { z, x: (r.width - (x2 - x1) * z) / 2 - x1 * z, y: (r.height - (y2 - y1) * z) / 2 - y1 * z };
    applyView(); saveView();
  }
  function reveal(n, flash = true) {
    const el = cardEl(n.id); if (!el) return;
    const r = canvas.getBoundingClientRect(), v = W.view;
    const cx = (n.card.x + el.offsetWidth / 2) * v.z + v.x, cy = (n.card.y + el.offsetHeight / 2) * v.z + v.y;
    if (cx < 30 || cx > r.width - 30 || cy < 30 || cy > r.height - 30) { v.x += r.width / 2 - cx; v.y += r.height / 2 - cy; applyView(); }
    if (flash) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
  }

  // ---------- render ----------
  const cardEl = id => cardsEl.querySelector(`.wcard[data-id="${id}"]`);
  function cardHtml(n) {
    if (n.card.kind === 'heading') return `<div class="wcard heading${W.sel === n.id ? ' sel' : ''}${W.born === n.id ? ' born' : ''}" data-id="${n.id}" style="left:${n.card.x}px;top:${n.card.y}px;width:${n.card.w || 420}px;--c:${n.color || COLORS[0]}"><div class="wtext${n.text ? '' : ' empty'}">${n.text ? esc(n.text) : 'Heading'}</div><span class="wport" title="Drag onto another card to connect"></span></div>`;
    const l = n.links?.[0], d = docOf(l), q = quoteOf(n);
    const one = (proj()?.documents.length || 0) <= 1, name = d ? ctx.bookTitle(d.name) : 'PDF';
    const src = l ? `<div class="wsrc" title="${esc(d ? d.name : '')} · go to the page">${one && l.page ? `p. ${l.page}` : esc(name) + (l.page ? ` · p. ${l.page}` : '')}</div>` : '';
    return `<div class="wcard${q ? ' excerpt' : ' memo'}${tagMatch(n) ? '' : ' dim'}${W.sel === n.id ? ' sel' : ''}${W.born === n.id ? ' born' : ''}${W.docked === n.id ? ' docked' : ''}" data-id="${n.id}" style="left:${n.card.x}px;top:${n.card.y}px;width:${n.card.w || CARD_W}px;--c:${n.color || COLORS[0]}">
      ${src}${q ? `<div class="wquote">${esc(q)}</div>` : ''}
      <div class="wtext${n.text ? '' : ' empty'}">${n.text ? fmtText(n.text) : (q ? 'Add a comment…' : 'Write a note…')}</div>${n.review ? '<span class="wrev" title="In the review deck">↻</span>' : ''}
      <span class="wport" title="Drag onto another card to connect"></span></div>`;
  }
  function render() {
    if (!W.on) return;
    TREE.render(); if (W.mode === 'notes') NOTES.render();
    const ns = cardNotes();
    $('#wsTitle').textContent = proj() ? ctx.bookTitle(proj().name) : (S.info ? ctx.bookTitle(S.info.name) : 'Notes'); $('#wsTitle').title = proj()?.name || '';
    $('#wsSub').textContent = proj() ? `${ns.length} card${ns.length === 1 ? '' : 's'} · ${proj().documents.length} PDF${proj().documents.length === 1 ? '' : 's'}` : '';
    $('#wsEmpty').classList.toggle('hidden', ns.length > 0);
    renderTagPick(); REV.badge();
    cardsEl.innerHTML = ns.map(cardHtml).join('');
    W.born = W.docked = null;
    drawEdges();
    placeCardBar();
  }
  function anchor(a, b) {
    // a point on card a's border facing card b
    const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
    const dx = bx - ax, dy = by - ay;
    if (Math.abs(dx) * a.h > Math.abs(dy) * a.w) return { x: dx > 0 ? a.x + a.w : a.x, y: ay, hx: Math.sign(dx), hy: 0 };
    return { x: ax, y: dy > 0 ? a.y + a.h : a.y, hx: 0, hy: Math.sign(dy) };
  }
  const boxOf = id => { const n = noteById(id), el = cardEl(id); return n && el ? { x: n.card.x, y: n.card.y, w: el.offsetWidth, h: el.offsetHeight } : null; };
  function curve(p, q) {
    const k = Math.max(40, Math.hypot(q.x - p.x, q.y - p.y) / 3);
    return `M${p.x},${p.y} C${p.x + p.hx * k},${p.y + p.hy * k} ${q.x + q.hx * k},${q.y + q.hy * k} ${q.x},${q.y}`;
  }
  // ---------- groups: a frame around cards dropped onto each other (card.g = group id) ----------
  const members = gid => cardNotes().filter(n => n.card.g === gid);
  function groupBox(gid, except) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const n of members(gid)) { if (n.id === except) continue; const b = boxOf(n.id); if (!b) continue; x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h); }
    return x1 === Infinity ? null : { x: x1 - GPAD, y: y1 - GPAD - GHEAD, w: x2 - x1 + GPAD * 2, h: y2 - y1 + GPAD * 2 + GHEAD };
  }
  function drawGroups() {
    const ws = wsData(); if (!ws) { groupsEl.innerHTML = ''; return; }
    groupsEl.innerHTML = ws.groups.map(gr => { const b = groupBox(gr.id, W.dragging); return b ? `<div class="wgroup${W.selGroup === gr.id ? ' sel' : ''}" data-group="${gr.id}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"><div class="wghead">${esc(gr.title || 'Group')}</div></div>` : ''; }).join('');
  }
  function tidyGroups() {
    // a group needs two cards; a lone card leaves it
    const ws = wsData(); if (!ws) return;
    ws.groups = ws.groups.filter(gr => { const m = members(gr.id); if (m.length < 2) { m.forEach(n => delete n.card.g); return false; } return true; });
  }
  function dropInto(n, ev) {
    // after a card is moved: drop on a card or frame = join that group; dragged out of its frame = leave it
    const ws = wsData();
    const under = document.elementsFromPoint(ev.clientX, ev.clientY);
    const other = under.map(el => el.closest?.('.wcard')).find(el => el && el.dataset.id !== n.id);
    const frame = under.map(el => el.closest?.('.wgroup')).find(Boolean);
    if (other) {
      // dropped on a card: the two are linked and it docks under that card (LiquidText style); it joins that card's group if any
      const t = noteById(other.dataset.id);
      if (!ws.edges.some(x => (x.from === n.id && x.to === t.id) || (x.to === n.id && x.from === t.id))) ws.edges.push({ id: newId(), from: t.id, to: n.id, created: now() });
      if (t.card.g) n.card.g = t.card.g; else delete n.card.g;
      const tb = boxOf(t.id); n.card.x = t.card.x; n.card.y = Math.round(t.card.y + (tb ? tb.h : 100) + 28);
      // push down cards it now overlaps in the same column
      let y = n.card.y + (boxOf(n.id)?.h || 100) + 20;
      for (const o of cardNotes().filter(o => o !== n && o !== t && Math.abs(o.card.x - n.card.x) < 60 && o.card.y >= t.card.y + 1 && o.card.y < y).sort((a, b) => a.card.y - b.card.y)) {
        o.card.y = Math.round(y); y += (boxOf(o.id)?.h || 100) + 20;
      }
      W.docked = n.id;
      return true;
    }
    if (frame) { n.card.g = frame.dataset.group; return true; }
    if (n.card.g) {
      const b = groupBox(n.card.g, n.id), c = boxOf(n.id);
      if (b && c && !(c.x + c.w / 2 > b.x && c.x + c.w / 2 < b.x + b.w && c.y + c.h / 2 > b.y && c.y + c.h / 2 < b.y + b.h)) delete n.card.g;
    }
    return false;
  }

  function drawEdges(temp) {
    drawGroups();
    const ws = wsData(); if (!ws) { edgesEl.innerHTML = ''; return; }
    let html = '';
    for (const e of ws.edges) {
      const a = boxOf(e.from), b = boxOf(e.to); if (!a || !b) continue;
      const d = curve(anchor(a, b), anchor(b, a));
      html += `<path class="wedge${W.selEdge === e.id ? ' sel' : ''}" d="${d}"/><path class="whit" data-edge="${e.id}" d="${d}"/>`;
    }
    if (temp) html += `<path class="wedge temp" d="${temp}"/>`;
    edgesEl.innerHTML = html;
    ctx.onView?.();
  }

  // the small bar over the selected card (colour, delete) or edge (delete)
  function placeCardBar() {
    if (W.selEdge) {
      const path = edgesEl.querySelector(`[data-edge="${W.selEdge}"]`);
      if (!path) return bar.classList.add('hidden');
      const len = path.getTotalLength(), m = path.getPointAtLength(len / 2);
      bar.innerHTML = '<button data-b="unlink">Remove link</button>';
      bar.classList.remove('hidden');
      bar.style.left = (m.x * W.view.z + W.view.x - bar.offsetWidth / 2) + 'px'; bar.style.top = (m.y * W.view.z + W.view.y - 46) + 'px';
      return;
    }
    if (W.selGroup) {
      const b = groupBox(W.selGroup); if (!b) return bar.classList.add('hidden');
      bar.innerHTML = '<button data-b="rename">Rename</button><button data-b="ungroup">Ungroup</button>';
      bar.classList.remove('hidden');
      bar.style.left = Math.max(6, Math.min(b.x * W.view.z + W.view.x, canvas.clientWidth - bar.offsetWidth - 6)) + 'px'; bar.style.top = Math.max(6, b.y * W.view.z + W.view.y - 50) + 'px';
      return;
    }
    const n = W.sel && noteById(W.sel); const el = n && cardEl(n.id);
    if (!el || W.editing) return bar.classList.add('hidden');
    const l = n.links?.[0];
    bar.innerHTML = COLORS.map(c => `<span class="swatch${c === n.color ? ' sel' : ''}" data-color="${c}" style="background:${c}"></span>`).join('') +
      (l ? '<button data-b="go">Go to page</button>' : '') + '<button data-b="edit">Edit</button>' + `<button data-b="review" title="${n.review ? 'Take it out of the review deck' : 'Add it to the review deck'}">${n.review ? '✓ Review' : '+ Review'}</button>` +
      (!n.card.g && linkedTo(n.id).length ? '<button data-b="group" title="Put this card and the cards linked to it in a frame">Group</button>' : '') + '<button data-b="del" class="danger">Delete</button>';
    bar.classList.remove('hidden');
    const x = n.card.x * W.view.z + W.view.x, y = n.card.y * W.view.z + W.view.y;
    bar.style.left = Math.max(6, Math.min(x, canvas.clientWidth - bar.offsetWidth - 6)) + 'px'; bar.style.top = Math.max(6, y - 50) + 'px';
  }
  bar.addEventListener('pointerdown', e => e.stopPropagation());
  bar.addEventListener('click', e => {
    if (W.selEdge && e.target.dataset.b === 'unlink') { const ws = wsData(); ws.edges = ws.edges.filter(x => x.id !== W.selEdge); W.selEdge = null; changed(); render(); return; }
    if (W.selGroup) {
      const ws = wsData(), gr = ws.groups.find(x => x.id === W.selGroup); if (!gr) return;
      if (e.target.dataset.b === 'ungroup') { members(gr.id).forEach(n => delete n.card.g); ws.groups = ws.groups.filter(x => x !== gr); W.selGroup = null; changed(); render(); }
      if (e.target.dataset.b === 'rename') renameGroup(gr);
      return;
    }
    const n = noteById(W.sel); if (!n) return;
    const sw = e.target.closest('.swatch');
    if (sw) { n.color = sw.dataset.color; n.modified = now(); changed(); render(); return; }
    const b = e.target.dataset.b;
    if (b === 'go') goToSource(n);
    if (b === 'review') { toggleReview(n); render(); return; }
    if (b === 'group') {
      const ws = wsData(), gr = { id: newId(), title: 'Group', created: now() }; ws.groups.push(gr);
      [n, ...linkedTo(n.id)].forEach(x => { if (!x.card.g) x.card.g = gr.id; }); tidyGroups(); changed(); render(); return;
    }
    if (b === 'edit') editCard(n);
    if (b === 'del') {
      proj().notes = proj().notes.filter(x => x !== n);
      const ws = wsData(); ws.edges = ws.edges.filter(x => x.from !== n.id && x.to !== n.id);
      W.sel = null; tidyGroups(); changed(); render(); ctx.notesChanged?.();
    }
  });

  function renameGroup(gr) {
    const head = groupsEl.querySelector(`[data-group="${gr.id}"] .wghead`); if (!head) return;
    const inp = document.createElement('input'); inp.type = 'text'; inp.value = gr.title || ''; inp.className = 'wgname';
    head.replaceChildren(inp); bar.classList.add('hidden'); W.editing = gr.id; inp.focus(); inp.select();
    const done = () => { W.editing = null; const v = inp.value.trim(); if (v && v !== gr.title) { gr.title = v; changed(); } render(); };
    inp.addEventListener('blur', done);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') inp.blur(); });
    inp.addEventListener('pointerdown', e => e.stopPropagation());
  }
  function select(id) { W.sel = id; W.selEdge = null; W.selGroup = null; cardsEl.querySelectorAll('.wcard').forEach(c => c.classList.toggle('sel', c.dataset.id === id)); drawEdges(); placeCardBar(); ctx.onSelect?.(id); }
  function editCard(n) {
    const el = cardEl(n.id); if (!el) return;
    const t = el.querySelector('.wtext');
    const ta = document.createElement('textarea'); ta.className = 'wedit'; ta.value = n.text || ''; ta.placeholder = n.card?.kind === 'heading' ? 'Heading' : quoteOf(n) ? 'Add a comment…' : 'Write a note…';
    t.replaceWith(ta); W.editing = n.id; placeCardBar();
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; drawEdges(); };
    ta.addEventListener('input', fit); fit();
    ta.focus();
    ta.addEventListener('blur', () => {
      W.editing = null;
      const v = ta.value.trim();
      if (v !== (n.text || '')) { n.text = v; n.modified = now(); changed(); ctx.notesChanged?.(); syncAnnot(n); }
      render();
    });
    ta.addEventListener('keydown', e => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) ta.blur(); });
  }

  // ---------- cards from the PDF ----------
  function freeSpot() {
    // below the newest card that is in view, else the top-left of the view
    const r = canvas.getBoundingClientRect(); const [vx, vy] = toPlane(r.left + 40, r.top + 40); const [vx2, vy2] = toPlane(r.right - 40, r.bottom - 40);
    const inView = cardNotes().filter(n => n.card.x < vx2 && n.card.x + (n.card.w || CARD_W) > vx && n.card.y < vy2 && n.card.y > vy - 400)
      .sort((a, b) => (b.created || '').localeCompare(a.created || ''));
    const last = inView[0];
    if (last) { const el = cardEl(last.id); const y = last.card.y + (el ? el.offsetHeight : 120) + 18; if (y < vy2 - 60) return [last.card.x, y]; return [last.card.x + (last.card.w || CARD_W) + 30, vy]; }
    return [vx, vy];
  }
  // put a highlight on the canvas (at a screen point when it was dropped there); returns the card's note
  async function addExcerpt(a, at) {
    if (!a) return null;
    const p = await ensureProject(); if (!p) return null;
    const existing = cardFor(a.id);
    if (existing) { if (!W.on || W.mode === 'notes') show(true, lastMode()); reveal(existing); select(existing.id); if (TREE.mode() !== 'canvas') TREE.select(existing.id); return existing; }
    const d = ctx.currentDoc();
    if (!d) return null;
    if (!W.on || W.mode === 'notes') await show(true, lastMode());
    const [x, y] = at ? toPlane(at[0], at[1]).map((v, i) => v - (i ? 20 : CARD_W / 2)) : freeSpot();
    const n = { id: newId(), text: '', color: a.color, created: now(), modified: now(),
      links: [{ doc: d.id, page: a.page, annotation: a.id, quote: (a.text || '').slice(0, 2000) }], card: { x: Math.round(x), y: Math.round(y), w: CARD_W } };
    if (a.note) n.text = a.note;
    const parent = TREE.parentForNew();
    if (parent) n.tree = { parent, o: p.notes.filter(x => x.tree?.parent === parent).length };
    else { const c = await chapterNoteFor(d, a.page); if (c) n.links[0].chapter = c.id; }
    p.notes.push(n); changed(); W.born = n.id; render(); select(n.id); reveal(n, false);
    if (TREE.mode() !== 'canvas') TREE.select(n.id);
    ctx.redrawAll(); ctx.notesChanged?.();
    return n;
  }
  function newNote(extra) {
    const p = proj(); if (!p) return null;
    const n = { id: newId(), text: '', color: S.color || COLORS[0], created: now(), modified: now(), links: [], ...extra };
    p.notes.push(n); changed(); ctx.notesChanged?.();
    return n;
  }
  function toggleReview(n) { if (n.review) delete n.review; else n.review = { due: now(), ivl: 0, ease: 2.5, reps: 0, lapses: 0 }; n.modified = now(); changed(); REV.badge(); }
  const TREE = setupTree({ ...ctx, newNote: e => newNote(e), goToSource: n => goToSource(n), saveProject: ctx.saveProject, peek, fmtText, tagMatch, toggleReview });
  // a card's comment is also its highlight's note, so the Notes list, the PDF and the Markdown note agree
  function syncAnnot(n) { const id = n.links?.[0]?.annotation, a = id && S.annots.find(x => x.id === id); if (a && (a.note || '') !== (n.text || '')) ctx.setAnnotNote?.(a, n.text || ''); }
  // the other way round: a note written on the page (margin note, highlight popup) shows on its card
  function noteFromAnnot(id, v) {
    const n = proj()?.notes.find(x => x.links?.[0]?.annotation === id); if (!n || (n.text || '') === v) return;
    n.text = v; n.modified = now(); changed(); if (W.on) render();
  }
  // a new card goes below the lowest card on the canvas (used when the canvas is not on screen)
  function placeCard(n) {
    const ns = cardNotes(); let x = 60, y = 40;
    if (ns.length) { const low = ns.reduce((m, c) => (c.card.y > m.card.y ? c : m)); const el = cardEl(low.id); x = low.card.x; y = low.card.y + (el?.offsetHeight || 140) + 24; }
    n.card = { x: Math.round(x), y: Math.round(y), w: CARD_W };
  }
  async function toCanvas(it) {
    const p = await ensureProject(); if (!p) return null;
    if (it.n) { if (!it.n.card) { placeCard(it.n); changed(); } return it.n; }
    const a = it.a, d = ctx.currentDoc(); if (!d) return null;
    const n = { id: newId(), text: a.note || '', color: a.color, created: now(), modified: now(), links: [{ doc: d.id, page: a.page, annotation: a.id, quote: (a.text || '').slice(0, 2000) }] };
    const c = await chapterNoteFor(d, a.page); if (c) n.links[0].chapter = c.id;
    placeCard(n); p.notes.push(n); changed(); ctx.redrawAll(); return n;
  }
  const NOTES = setupNotes({ ...ctx, fmtText, changed, renderCanvas: () => render(), goToSource: n => goToSource(n), ensureProject, placeCard, addExcerptOrCard: toCanvas,
    showOnCanvas: async n => { await setMode('canvas'); render(); reveal(n); select(n.id); } });
  const REV = setupReview({ ...ctx, goToSource: n => goToSource(n), changed, fmtText, tagsOf });
  function addNoteAt(x, y, kind) {
    const p = proj(); if (!p) { status('Open a PDF or a project first.'); return; }
    const n = { id: newId(), text: '', color: S.color || COLORS[0], created: now(), modified: now(), links: [], card: { x: Math.round(x), y: Math.round(y), w: kind === 'heading' ? 420 : CARD_W } };
    if (kind) n.card.kind = kind;
    p.notes.push(n); changed(); W.born = n.id; render(); select(n.id); editCard(n);
  }
  async function goToSource(n) {
    const l = n.links?.[0]; if (!l) return;
    const d = docOf(l); const loc = d && ctx.locOf(d);
    if (!loc) { status('That PDF is not on this device yet.'); return; }
    if (!ctx.samePath(loc, S.path)) await ctx.openFile(loc, { page: l.page });
    const a = l.annotation && S.annots.find(x => x.id === l.annotation);
    if (a) setTimeout(() => ctx.goToAnnot(a), 300); else if (l.page) ctx.viewer.currentPageNumber = l.page;
  }

  // ---------- drag a highlight or selection out of the PDF onto the canvas ----------
  // `make` creates (or returns) the highlight; a tap puts it on the canvas, a drag drops it where the finger lifts.
  const ghost = document.createElement('div'); ghost.id = 'wsGhost'; ghost.className = 'hidden'; document.body.appendChild(ghost);
  function dragSource(btn, make, label) {
    btn.addEventListener('pointerdown', e => {
      if (e.button > 0) return;
      e.preventDefault(); e.stopPropagation();
      const start = [e.clientX, e.clientY]; let dragging = false;
      const annot = make(); // make the highlight now: on touch screens the text selection may not survive the drag
      if (!annot) { status('Select some text first'); return; }
      btn.setPointerCapture?.(e.pointerId);
      const move = ev => {
        if (!dragging && Math.hypot(ev.clientX - start[0], ev.clientY - start[1]) > 8) {
          dragging = true; if (!W.on || W.mode === 'notes') show(true, lastMode());
          ghost.textContent = (label || '').slice(0, 140) || 'Excerpt'; ghost.classList.remove('hidden');
          document.body.classList.add('wsDragging');
        }
        if (dragging) { ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px'; canvas.classList.toggle('dropping', overCanvas(ev)); }
      };
      const up = ev => {
        btn.removeEventListener('pointermove', move); btn.removeEventListener('pointerup', up); btn.removeEventListener('pointercancel', up);
        ghost.classList.add('hidden'); document.body.classList.remove('wsDragging'); canvas.classList.remove('dropping');
        if (ev.type === 'pointercancel') return;
        if (!dragging || overCanvas(ev)) { addExcerpt(annot, dragging ? [ev.clientX, ev.clientY] : null); }
        ctx.hidePop();
      };
      btn.addEventListener('pointermove', move); btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up);
    });
    btn.addEventListener('click', e => e.preventDefault());
  }
  function overCanvas(ev) { if (!W.on) return false; const r = canvas.getBoundingClientRect(); return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom; }

  // ---------- canvas gestures: pan, pinch, move cards, connect, double-tap ----------
  const ptrs = new Map(); let g = null, lastTap = null;
  canvas.addEventListener('pointerdown', e => {
    if (e.target.closest('textarea')) return;
    canvas.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 2) {
      // pinch: cancel whatever one finger started
      const [a, b] = [...ptrs.values()];
      g = { kind: 'pinch', d: Math.hypot(a[0] - b[0], a[1] - b[1]), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], z: W.view.z, x: W.view.x, y: W.view.y };
      drawEdges(); return;
    }
    const card = e.target.closest('.wcard');
    if (e.target.closest('.wport') && card) { g = { kind: 'link', from: card.dataset.id }; return; }
    if (card) { const n = noteById(card.dataset.id); g = { kind: 'card', n, el: card, start: [e.clientX, e.clientY], orig: [n.card.x, n.card.y], moved: false, onSrc: !!e.target.closest('.wsrc'), onText: !!e.target.closest('.wtext') }; return; }
    const frame = e.target.closest('.wgroup');
    if (frame && e.target.closest('.wghead')) {
      const ms = members(frame.dataset.group);
      g = { kind: 'group', gid: frame.dataset.group, ms, orig: ms.map(n => [n.card.x, n.card.y]), start: [e.clientX, e.clientY], moved: false }; return;
    }
    g = { kind: 'pan', start: [e.clientX, e.clientY], orig: [W.view.x, W.view.y], moved: false, edge: e.target.closest('[data-edge]')?.dataset.edge };
  });
  canvas.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId) || !g) return;
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (g.kind === 'pinch') {
      if (ptrs.size < 2) return;
      const [a, b] = [...ptrs.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]); const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const r = canvas.getBoundingClientRect(); const z = Math.min(ZMAX, Math.max(ZMIN, g.z * d / g.d));
      const px = g.m[0] - r.left, py = g.m[1] - r.top;
      W.view = { z, x: px - (px - g.x) * z / g.z + (m[0] - g.m[0]), y: py - (py - g.y) * z / g.z + (m[1] - g.m[1]) };
      applyView(); return;
    }
    if (g.kind === 'pan') {
      const dx = e.clientX - g.start[0], dy = e.clientY - g.start[1];
      if (!g.moved && Math.hypot(dx, dy) < 4) return;
      g.moved = true; W.view.x = g.orig[0] + dx; W.view.y = g.orig[1] + dy; applyView(); return;
    }
    if (g.kind === 'card') {
      const dx = (e.clientX - g.start[0]) / W.view.z, dy = (e.clientY - g.start[1]) / W.view.z;
      if (!g.moved && Math.hypot(dx, dy) * W.view.z < 5) return;
      if (!g.moved) { g.moved = true; W.dragging = g.n.id; g.el.classList.add('lifted'); bar.classList.add('hidden'); }
      g.n.card.x = Math.round(g.orig[0] + dx); g.n.card.y = Math.round(g.orig[1] + dy);
      g.el.style.left = g.n.card.x + 'px'; g.el.style.top = g.n.card.y + 'px'; drawEdges(); return;
    }
    if (g.kind === 'group') {
      const dx = (e.clientX - g.start[0]) / W.view.z, dy = (e.clientY - g.start[1]) / W.view.z;
      if (!g.moved && Math.hypot(dx, dy) * W.view.z < 5) return;
      g.moved = true; bar.classList.add('hidden');
      g.ms.forEach((n, i) => { n.card.x = Math.round(g.orig[i][0] + dx); n.card.y = Math.round(g.orig[i][1] + dy); const el = cardEl(n.id); if (el) { el.style.left = n.card.x + 'px'; el.style.top = n.card.y + 'px'; } });
      drawEdges(); return;
    }
    if (g.kind === 'link') {
      const a = boxOf(g.from); if (!a) return;
      const [x, y] = toPlane(e.clientX, e.clientY);
      const p = anchor(a, { x, y, w: 0, h: 0 }); drawEdges(curve(p, { x, y, hx: 0, hy: 0 }));
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.wcard');
      cardsEl.querySelectorAll('.wcard.target').forEach(c => c !== over && c.classList.remove('target'));
      if (over && over.dataset.id !== g.from) over.classList.add('target');
    }
  });
  const endPtr = e => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    if (!g) return;
    if (g.kind === 'pinch') { if (ptrs.size === 0) { g = null; saveView(); } return; }
    const cur = g; g = null;
    W.dragging = null;
    if (e.type === 'pointercancel') { render(); return; }
    if (cur.kind === 'pan') {
      if (cur.moved) { saveView(); return; }
      if (cur.edge) { W.sel = null; W.selGroup = null; W.selEdge = cur.edge; drawEdges(); placeCardBar(); return; }
      // tap on empty canvas: deselect; a second tap close by within 350 ms adds a note there
      const t = Date.now();
      if (lastTap && t - lastTap.t < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) { lastTap = null; const [x, y] = toPlane(e.clientX, e.clientY); addNoteAt(x - CARD_W / 2, y - 20); return; }
      lastTap = { t, x: e.clientX, y: e.clientY };
      W.sel = null; W.selEdge = null; W.selGroup = null; drawEdges(); placeCardBar(); cardsEl.querySelectorAll('.wcard.sel').forEach(c => c.classList.remove('sel'));
      return;
    }
    if (cur.kind === 'group') {
      if (cur.moved) { changed(); placeCardBar(); return; }
      W.sel = null; W.selEdge = null; W.selGroup = cur.gid; cardsEl.querySelectorAll('.wcard.sel').forEach(c => c.classList.remove('sel')); drawEdges(); placeCardBar();
      return;
    }
    if (cur.kind === 'card') {
      cur.el.classList.remove('lifted');
      if (cur.moved) { W.dragging = null; cur.el.style.pointerEvents = 'none'; dropInto(cur.n, e); cur.el.style.pointerEvents = ''; tidyGroups(); cur.n.modified = now(); changed(); render(); return; }
      if (cur.onSrc) { goToSource(cur.n); select(cur.n.id); return; }
      if (cur.onText && W.sel === cur.n.id) { editCard(cur.n); return; }
      select(cur.n.id); peek(cur.n);
      return;
    }
    if (cur.kind === 'link') {
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.wcard');
      cardsEl.querySelectorAll('.wcard.target').forEach(c => c.classList.remove('target'));
      const ws = wsData();
      if (over && over.dataset.id !== cur.from && !ws.edges.some(x => (x.from === cur.from && x.to === over.dataset.id) || (x.to === cur.from && x.from === over.dataset.id))) {
        ws.edges.push({ id: newId(), from: cur.from, to: over.dataset.id, created: now() }); changed();
      }
      drawEdges();
    }
  };
  canvas.addEventListener('pointerup', endPtr);
  canvas.addEventListener('pointercancel', endPtr);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY / 200), e.clientX, e.clientY);
    else { W.view.x -= e.deltaX; W.view.y -= e.deltaY; applyView(); saveView(); }
  }, { passive: false });
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) canvas.addEventListener(t, e => e.preventDefault(), { passive: false });

  // ---------- left pane width (navigation) ----------
  const side = $('#sidebar'), ss = $('#sideSplitter');
  const applySide = () => { const w = S.settings.sideW; if (w) side.style.width = w + 'px'; };
  if (ss) {
    ss.addEventListener('pointerdown', e => {
      e.preventDefault(); ss.setPointerCapture(e.pointerId); ss.classList.add('active');
      const left = side.getBoundingClientRect().left;
      const move = ev => { S.settings.sideW = Math.round(Math.min(520, Math.max(180, ev.clientX - left))); applySide(); };
      const up = () => { ss.removeEventListener('pointermove', move); ss.removeEventListener('pointerup', up); ss.classList.remove('active'); applySplit(); ctx.api.settingsSet({ sideW: S.settings.sideW }); refitPdf(); ctx.onView?.(); };
      ss.addEventListener('pointermove', move); ss.addEventListener('pointerup', up);
    });
    ss.addEventListener('dblclick', () => { S.settings.sideW = 280; applySide(); ctx.api.settingsSet({ sideW: 280 }); refitPdf(); });
    setTimeout(applySide, 0);
  }

  // ---------- split view ----------
  const splitter = $('#splitter');
  function applySplit() {
    const f = Math.min(0.75, Math.max(0.25, S.settings.wsSplit || 0.5));
    // a share of the room left of the navigation pane (so the third pane keeps its size when the left pane opens)
    const vw = $('#viewerWrap'), main = $('#main').getBoundingClientRect();
    if (!W.on) { vw.style.flex = ''; return; }
    if (getComputedStyle($('#main')).flexDirection === 'column') { vw.style.flex = `0 0 ${f * 100}%`; return; }
    vw.style.flex = `0 0 ${Math.round((main.right - vw.getBoundingClientRect().left - 12) * f)}px`;
  }
  function refitPdf() { const v = ctx.viewer.currentScaleValue; if (S.doc && /auto|page/.test(String(v))) ctx.viewer.currentScaleValue = v; }
  splitter.addEventListener('pointerdown', e => {
    e.preventDefault(); splitter.setPointerCapture(e.pointerId); splitter.classList.add('active');
    const main = $('#main').getBoundingClientRect(), left = $('#viewerWrap').getBoundingClientRect().left;
    const vertical = getComputedStyle($('#main')).flexDirection === 'column';
    const move = ev => {
      const f = vertical ? (ev.clientY - main.top) / main.height : (ev.clientX - left) / (main.right - left);
      S.settings.wsSplit = Math.min(0.75, Math.max(0.25, f)); applySplit();
    };
    const up = () => { splitter.removeEventListener('pointermove', move); splitter.removeEventListener('pointerup', up); splitter.classList.remove('active'); ctx.api.settingsSet({ wsSplit: S.settings.wsSplit }); refitPdf(); drawEdges(); };
    splitter.addEventListener('pointermove', move); splitter.addEventListener('pointerup', up);
  });
  splitter.addEventListener('dblclick', () => { S.settings.wsSplit = 0.5; applySplit(); refitPdf(); ctx.api.settingsSet({ wsSplit: 0.5 }); });

  // the third pane: Notes (this PDF's highlights and notes), Canvas, Outline, Mind map, Review
  async function show(on, mode) {
    const m = mode || S.settings.wsMode || 'notes';
    if (on && m !== 'notes' && !proj() && !(await ensureProject())) { status('Open a PDF first: the workspace sits beside it.'); return; }
    W.on = on;
    document.body.classList.toggle('ws-on', on);
    $('#workspace').classList.toggle('hidden', !on); splitter.classList.toggle('hidden', !on);
    $('#btnWorkspace').classList.toggle('on', on);
    if (on) { const v = wsData()?.views?.[ctx.device]; if (v) W.view = { ...v }; }
    applySplit(); applyView();
    if (on) await setMode(m); else { render(); notesPane(false); }
    ctx.api.settingsSet({ workspace: on });
    setTimeout(refitPdf, 30);
    if (on && v0() && cardNotes().length) setTimeout(fitAll, 60);
  }
  const v0 = () => !wsData()?.views?.[ctx.device];
  const lastMode = () => S.settings.wsLastMode || 'canvas';
  $('#btnWorkspace').onclick = () => (W.on && W.mode !== 'notes' ? show(false) : show(true, lastMode()));
  function notesPane(on) {
    const np = $('#notesPanel');
    np.classList.add('hidden'); // the old panel is replaced by the shared notes list (notes.js)
    NOTES.show(on);
    $('#btnNotes').classList.toggle('on', on && W.on);
    $('#btnWorkspace').classList.toggle('on', W.on && !on);
  }
  $('#wsFit').onclick = () => (TREE.mode() === 'map' ? TREE.fit() : fitAll());
  async function setMode(m) {
    if (m !== 'notes' && !proj() && !(await ensureProject())) { status('Open a PDF first.'); return; }
    W.mode = m; if (m !== 'notes') { S.settings.wsLastMode = m; ctx.api.settingsSet({ wsLastMode: m }); }
    TREE.setMode(m === 'review' || m === 'notes' ? 'canvas' : m); REV.show(m === 'review'); notesPane(m === 'notes');
    $('#wsBar').classList.toggle('notesMode', m === 'notes');
    canvas.classList.toggle('hidden', m !== 'canvas');
    document.querySelectorAll('#wsModes button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
    $('#wsFit').classList.toggle('hidden', m === 'outline' || m === 'review');
    $('#wsAddNote').classList.toggle('hidden', m === 'review'); $('#wsAddHead').classList.toggle('hidden', m === 'review');
    $('#wsZoom').classList.toggle('hidden', m !== 'canvas');
    ctx.api.settingsSet({ wsMode: m }); S.settings.wsMode = m;
    if (m === 'canvas') render();
    if (m === 'review' || m === 'notes') canvas.classList.add('hidden');
    render();
  }
  $('#wsTag').onchange = e => { W.tag = e.target.value || null; render(); TREE.render(); };
  document.querySelectorAll('#wsModes button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
  $('#wsAddHead').onclick = () => {
    // a heading goes above the cards in view (or at the top of an empty view)
    if (TREE.mode() !== 'canvas') setMode('canvas');
    const r = canvas.getBoundingClientRect(); let [x, y] = toPlane(r.left + 40, r.top + 40);
    const [, vy2] = toPlane(r.right, r.bottom - 40);
    const near = cardNotes().filter(n => n.card.y < vy2 && n.card.y > y - 600);
    if (near.length) { x = Math.min(...near.map(n => n.card.x)); y = Math.min(...near.map(n => n.card.y)) - 80; }
    addNoteAt(x, y, 'heading'); const n = noteById(W.sel); if (n) reveal(n, false);
  };
  $('#wsAddNote').onclick = () => {
    if (TREE.mode() !== 'canvas') { const parent = TREE.parentForNew(); const n = newNote(parent ? { tree: { parent, o: 1e6 } } : {}); TREE.select(n.id); return; } const r = canvas.getBoundingClientRect(); const [x, y] = toPlane(r.left + r.width / 2, r.top + r.height / 3); addNoteAt(x - CARD_W / 2, y); };
  addEventListener('resize', ctx.debounce(() => { applySplit(); refitPdf(); if (W.on) { drawEdges(); placeCardBar(); } }, 200));

  return {
    show, render, addExcerpt, noteFromAnnot, renderNotes: () => NOTES.render(), markNotes: n => NOTES.markCurrent(n), mode: () => (W.on ? W.mode : null), applySide: () => applySide(), applySplit: () => applySplit(), dragSource, reveal: id => { const n = noteById(id); if (n) { if (!W.on || W.mode === 'notes') show(true, lastMode()); if (TREE.mode() !== 'canvas') { TREE.select(n.id); return; } reveal(n); select(n.id); } },
    // the selected card, mind-map node or outline row, for the line to its passage
    cardFor: id => cardFor(id), isOn: () => W.on, selected: () => (!W.on ? null : TREE.mode() === 'canvas' ? W.sel : TREE.selected()),
    cardRect: id => { if (!W.on) return null; const el = TREE.mode() === 'canvas' ? cardEl(id) : TREE.elFor(id); return el ? el.getBoundingClientRect() : null; },
    noteById: id => noteById(id), canvasRect: () => (TREE.mode() === 'canvas' ? canvas : TREE.hostEl()).getBoundingClientRect(),
    projectChanged() { if (W.on) { const v = wsData()?.views?.[ctx.device]; if (v) W.view = { ...v }; applyView(); render(); } },
  };
}
