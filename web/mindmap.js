// Lex Reader workspace, outline and mind map views (MarginNote style). Same cards as the canvas: the project's notes.
// Tree position lives on each note as `tree: { parent: "<note id>" | null, o: <order among siblings> }` (see PROJECTS.md).
// Notes without `tree` sit at the top level, oldest first.

export function setupTree(ctx) {
  const { S, $, esc, now, COLORS } = ctx;
  const outEl = $('#wsOutline'), mapEl = $('#wsMap'), mapPlane = $('#wsMapPlane'), mapLines = $('#wsMapLines'), mapNodes = $('#wsMapNodes'), bar = $('#wsTreeBar');
  const T = { mode: 'canvas', sel: null, editing: null, view: { x: 30, y: 30, z: 1 }, collapsed: new Set() };

  const proj = () => ctx.project();
  const notes = () => proj()?.notes || [];
  const byId = id => notes().find(n => n.id === id);
  const quoteOf = n => n.links?.find(l => l.quote)?.quote || n.quote || '';
  // A note's parent: its own tree position if it has one; otherwise the canvas decides (MarginNote / LiquidText habit, so the
  // map and the workspace agree): the older card it is linked to, else the first card of its group.
  let pm = null; // parent map, rebuilt when notes change
  function buildPm() {
    pm = new Map();
    const ns = notes(), ws = proj()?.workspace || {}, edges = ws.edges || [];
    for (const n of ns) if (n.tree && n.tree.parent && byId(n.tree.parent)) pm.set(n.id, n.tree.parent); else if (n.tree) pm.set(n.id, null);
    const older = (a, b) => (a.created || '') < (b.created || '') || ((a.created || '') === (b.created || '') && ns.indexOf(a) < ns.indexOf(b));
    const upHits = (from, target) => { for (let p = from, i = 0; p && i < 500; p = pm.get(p), i++) if (p === target) return true; return false; };
    for (const n of [...ns].sort((a, b) => (older(a, b) ? -1 : 1))) {
      if (pm.has(n.id) || !n.card) continue;
      let cand = null;
      const linked = edges.map(e => e.to === n.id ? e.from : e.from === n.id ? e.to : null).map(byId).filter(x => x?.card && older(x, n));
      if (linked.length) cand = linked.sort((a, b) => (older(a, b) ? -1 : 1))[0];
      if (!cand && n.card.g) { const head = ns.filter(x => x.card?.g === n.card.g).sort((a, b) => (older(a, b) ? -1 : 1))[0]; if (head && head !== n) cand = head; }
      // else the chapter of the book it came from (MarginNote's map by table of contents)
      if (!cand && n.links?.[0]?.chapter) { const c = byId(n.links[0].chapter); if (c && c !== n) cand = c; }
      pm.set(n.id, cand && !upHits(cand.id, n.id) ? cand.id : null);
    }
  }
  const parentOf = n => { if (!n) return null; if (!pm) buildPm(); return pm.get(n.id) ?? null; };
  function kids(pid) {
    return notes().filter(n => parentOf(n) === pid)
      .sort((a, b) => (a.tree?.o ?? 1e9) - (b.tree?.o ?? 1e9) || (a.created || '').localeCompare(b.created || ''));
  }
  const renumber = pid => kids(pid).forEach((n, i) => { n.tree = { parent: pid, o: i }; });
  const isAncestor = (a, b) => { for (let p = b; p; p = parentOf(byId(p))) if (p === a) return true; return false; }; // a is b or above b
  function changed() { pm = null; proj().updated = now(); ctx.saveProject(); ctx.notesChanged?.(); }
  function moveTo(n, pid, index) {
    if (pid && isAncestor(n.id, pid)) return false;
    const old = parentOf(n);
    const sib = kids(pid).filter(x => x !== n);
    sib.splice(index == null ? sib.length : Math.max(0, Math.min(index, sib.length)), 0, n);
    sib.forEach((x, i) => { x.tree = { parent: pid, o: i }; });
    if (old !== pid) {
      renumber(old);
      // keep the canvas in step: the link to the old parent goes, a link to the new parent comes
      const ws = proj().workspace ||= {}; ws.edges ||= [];
      const same = (e, a, b) => (e.from === a && e.to === b) || (e.from === b && e.to === a);
      if (old) ws.edges = ws.edges.filter(e => !same(e, old, n.id));
      const pn = pid && byId(pid);
      if (pn?.card && n.card && !ws.edges.some(e => same(e, pid, n.id))) ws.edges.push({ id: crypto.randomUUID(), from: pid, to: n.id, created: now() });
    }
    n.modified = now(); changed(); return true;
  }
  function label(n) {
    const q = quoteOf(n), t = n.text || '';
    return { q, t };
  }
  const fmt = t => ctx.fmtText ? ctx.fmtText(t) : esc(t);
  const dim = n => (ctx.tagMatch && !ctx.tagMatch(n) ? ' dim' : '');
  const srcOf = n => { const l = n.links?.[0]; if (!l) return ''; const d = proj()?.documents.find(x => x.id === l.doc); return (proj().documents.length <= 1 && l.page) ? `p. ${l.page}` : `${esc(d ? ctx.bookTitle(d.name) : 'PDF')}${l.page ? ` · p. ${l.page}` : ''}`; };

  // ---------- outline ----------
  function renderOutline() {
    const p = proj();
    if (!p) { outEl.innerHTML = ''; return; }
    const rows = [];
    const walk = (pid, depth) => { for (const n of kids(pid)) { rows.push([n, depth]); if (!T.collapsed.has(n.id)) walk(n.id, depth + 1); } };
    walk(null, 0);
    outEl.innerHTML = rows.length ? `<div class="olist">${rows.map(([n, d]) => {
      const { q, t } = label(n), has = kids(n.id).length;
      return `<div class="orow${T.sel === n.id ? ' sel' : ''}${dim(n)}${n.chapter ? ' ochap' : ''}" data-id="${n.id}" style="--d:${d};--c:${n.color || COLORS[0]}">
        <span class="otw">${has ? (T.collapsed.has(n.id) ? '▸' : '▾') : '•'}</span>
        <div class="obody">${q ? `<div class="oq">${esc(q)}</div>` : ''}${t || !q ? `<div class="ot${t ? '' : ' empty'}">${t ? fmt(t) : 'Empty note'}</div>` : ''}
        ${n.links?.[0] ? `<div class="osrc">${srcOf(n)}</div>` : ''}</div></div>`;
    }).join('')}</div>` : `<div class="tEmpty"><b>Outline</b><p>Every excerpt and note in this project appears here. Select one, then use the arrows to nest it under the card above.</p></div>`;
  }
  outEl.addEventListener('click', e => {
    const row = e.target.closest('.orow'); if (!row) { select(null); return; }
    const n = byId(row.dataset.id);
    if (e.target.closest('.otw') && kids(n.id).length) { T.collapsed.has(n.id) ? T.collapsed.delete(n.id) : T.collapsed.add(n.id); render(); return; }
    if (e.target.closest('.osrc')) { ctx.goToSource(n); }
    if (T.sel === n.id && e.target.closest('.ot, .oq')) { edit(n); return; }
    select(n.id); ctx.peek?.(n);
  });

  // ---------- mind map ----------
  const NW = 230, GX = 70, GY = 14;
  function renderMap() {
    const p = proj();
    if (!p) { mapNodes.innerHTML = ''; mapLines.innerHTML = ''; return; }
    // 1. draw nodes unpositioned to measure them, 2. lay out a left-to-right tree, 3. draw the branches
    const list = [];
    const walk = (pid, depth) => { for (const n of kids(pid)) { list.push([n, depth]); if (!T.collapsed.has(n.id)) walk(n.id, depth + 1); } };
    walk(null, 1);
    const title = ctx.bookTitle(p.name);
    mapNodes.innerHTML = `<div class="mnode mroot" data-id="" style="width:${NW}px" title="${esc(p.name)}">${esc(title.length > 90 ? title.slice(0, 88) + '…' : title)}</div>` + list.map(([n]) => {
      const { q, t } = label(n), k = kids(n.id).length;
      return `<div class="mnode${T.sel === n.id ? ' sel' : ''}${q ? ' mq' : ''}${dim(n)}${n.chapter ? ' mchap' : ''}" data-id="${n.id}" style="width:${NW}px;--c:${n.color || COLORS[0]}">
        ${t ? `<div class="mt">${fmt(t)}</div>` : ''}${q ? `<div class="mquote">${esc(q)}</div>` : ''}${!t && !q ? '<div class="mt empty">Empty note</div>' : ''}${n.links?.[0]?.page ? `<div class="mpg">p. ${n.links[0].page}</div>` : ''}
        ${k && T.collapsed.has(n.id) ? `<span class="mcount">+${k}</span>` : ''}</div>`;
    }).join('');
    const h = {}; mapNodes.querySelectorAll('.mnode').forEach(el => { h[el.dataset.id] = el.offsetHeight; });
    const pos = {}, colBottom = [];
    let cursor = 0;
    const place = (id, depth) => {
      const ch = id === '' || !T.collapsed.has(id) ? kids(id || null) : [];
      const x = depth * (NW + GX);
      let y;
      if (!ch.length) y = Math.max(cursor, colBottom[depth] ?? -Infinity);
      else { const mids = ch.map(c => place(c.id, depth + 1)); y = Math.max((mids[0] + mids[mids.length - 1]) / 2 - h[id] / 2, colBottom[depth] ?? -Infinity); }
      pos[id] = { x, y };
      colBottom[depth] = y + h[id] + GY; cursor = Math.max(cursor, y + h[id] + GY);
      return y + h[id] / 2;
    };
    place('', 0);
    mapNodes.querySelectorAll('.mnode').forEach(el => { const q = pos[el.dataset.id]; if (q) { el.style.left = q.x + 'px'; el.style.top = q.y + 'px'; } });
    let lines = '';
    for (const id of Object.keys(pos)) {
      if (id !== '' && T.collapsed.has(id)) continue;
      for (const c of kids(id || null)) {
        const a = pos[id], b = pos[c.id]; if (!a || !b) continue;
        const x1 = a.x + NW, y1 = a.y + h[id] / 2, x2 = b.x, y2 = b.y + h[c.id] / 2, k = GX / 2;
        lines += `<path d="M${x1},${y1} C${x1 + k},${y1} ${x2 - k},${y2} ${x2},${y2}" style="stroke:color-mix(in srgb, ${c.color || COLORS[0]} 55%, #6b7280)"/>`;
      }
    }
    mapLines.innerHTML = lines;
    applyView();
  }
  function applyView() { mapPlane.style.transform = `translate(${T.view.x}px, ${T.view.y}px) scale(${T.view.z})`; placeBar(); ctx.onView?.(); }
  outEl.addEventListener('scroll', () => ctx.onView?.(), { passive: true });

  // pan / pinch / drag a node onto another to re-parent it
  const ptrs = new Map(); let g = null;
  mapEl.addEventListener('pointerdown', e => {
    if (e.target.closest('textarea, #wsTreeBar')) return;
    mapEl.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; g = { kind: 'pinch', d: Math.hypot(a[0] - b[0], a[1] - b[1]), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], v: { ...T.view } }; return; }
    const node = e.target.closest('.mnode');
    g = node && node.dataset.id ? { kind: 'node', id: node.dataset.id, el: node, start: [e.clientX, e.clientY], moved: false }
      : { kind: 'pan', start: [e.clientX, e.clientY], v: { ...T.view }, moved: false, root: !!node };
  });
  mapEl.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId) || !g) return;
    ptrs.set(e.pointerId, [e.clientX, e.clientY]);
    if (g.kind === 'pinch') {
      if (ptrs.size < 2) return;
      const [a, b] = [...ptrs.values()], r = mapEl.getBoundingClientRect();
      const z = Math.min(2.5, Math.max(0.2, g.v.z * Math.hypot(a[0] - b[0], a[1] - b[1]) / g.d)), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const px = g.m[0] - r.left, py = g.m[1] - r.top;
      T.view = { z, x: px - (px - g.v.x) * z / g.v.z + m[0] - g.m[0], y: py - (py - g.v.y) * z / g.v.z + m[1] - g.m[1] }; applyView(); return;
    }
    const dx = e.clientX - g.start[0], dy = e.clientY - g.start[1];
    if (!g.moved && Math.hypot(dx, dy) < 6) return;
    g.moved = true;
    if (g.kind === 'pan') { T.view.x = g.v.x + dx; T.view.y = g.v.y + dy; applyView(); return; }
    g.el.classList.add('lifted'); g.el.style.transform = `translate(${dx / T.view.z}px, ${dy / T.view.z}px)`; bar.classList.add('hidden');
    g.el.style.pointerEvents = 'none';
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.mnode');
    mapNodes.querySelectorAll('.mnode.target').forEach(x => x !== over && x.classList.remove('target'));
    if (over && over !== g.el && !(over.dataset.id && isAncestor(g.id, over.dataset.id))) over.classList.add('target');
  });
  const end = e => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    if (!g) return;
    if (g.kind === 'pinch') { if (!ptrs.size) g = null; return; }
    const cur = g; g = null;
    if (cur.kind === 'pan') { if (!cur.moved) select(null); return; }
    const over = cur.moved && document.elementFromPoint(e.clientX, e.clientY)?.closest('.mnode');
    cur.el.style.pointerEvents = '';
    if (!cur.moved) { select(cur.id); ctx.peek?.(byId(cur.id)); return; }
    mapNodes.querySelectorAll('.mnode.target').forEach(x => x.classList.remove('target'));
    const n = byId(cur.id);
    if (over && over !== cur.el) {
      const pid = over.dataset.id || null;
      if (!moveTo(n, pid, null)) ctx.status('A card can’t go under one of its own children.');
      else if (pid) T.collapsed.delete(pid);
    }
    render();
  };
  mapEl.addEventListener('pointerup', end); mapEl.addEventListener('pointercancel', end);
  mapEl.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const r = mapEl.getBoundingClientRect(), f = Math.exp(-e.deltaY / 200), z = Math.min(2.5, Math.max(0.2, T.view.z * f)), px = e.clientX - r.left, py = e.clientY - r.top;
      T.view = { z, x: px - (px - T.view.x) * z / T.view.z, y: py - (py - T.view.y) * z / T.view.z };
    } else { T.view.x -= e.deltaX; T.view.y -= e.deltaY; }
    applyView();
  }, { passive: false });
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) mapEl.addEventListener(t, e => e.preventDefault(), { passive: false });

  // ---------- selection bar (both views) ----------
  function select(id) { T.sel = id; ctx.onView?.(); outEl.querySelectorAll('.orow').forEach(r => r.classList.toggle('sel', r.dataset.id === id)); mapNodes.querySelectorAll('.mnode').forEach(r => r.classList.toggle('sel', r.dataset.id === id)); placeBar(); }
  function placeBar() {
    const n = T.sel && byId(T.sel);
    const host = T.mode === 'outline' ? outEl : mapEl;
    const el = n && host.querySelector(`[data-id="${n.id}"]`);
    if (!el || T.editing || T.mode === 'canvas') { bar.classList.add('hidden'); return; }
    const pid = parentOf(n), sib = kids(pid), i = sib.indexOf(n);
    bar.innerHTML = `<button data-t="out" title="Move out one level" ${pid ? '' : 'disabled'}>←</button><button data-t="in" title="Nest under the card above" ${i > 0 ? '' : 'disabled'}>→</button>
      <button data-t="up" title="Move up" ${i > 0 ? '' : 'disabled'}>↑</button><button data-t="down" title="Move down" ${i < sib.length - 1 ? '' : 'disabled'}>↓</button>
      <button data-t="child">+ Child</button><button data-t="edit">Edit</button><button data-t="review" title="${n.review ? 'Take it out of the review deck' : 'Add it to the review deck'}">${n.review ? '✓ In review' : '+ Review'}</button>${n.links?.[0] ? '<button data-t="go">Go to page</button>' : ''}`;
    bar.classList.remove('hidden');
    // docked at the bottom of the workspace, so it never covers the cards
    const w = $('#workspace').getBoundingClientRect();
    bar.style.left = Math.max(6, (w.width - bar.offsetWidth) / 2) + 'px'; bar.style.top = 'auto'; bar.style.bottom = '14px';
  }
  bar.addEventListener('pointerdown', e => e.stopPropagation());
  bar.addEventListener('click', e => {
    const b = e.target.closest('button')?.dataset.t; const n = byId(T.sel); if (!b || !n) return;
    const pid = parentOf(n), sib = kids(pid), i = sib.indexOf(n);
    if (b === 'out') { const gp = parentOf(byId(pid)); const pi = kids(gp).indexOf(byId(pid)); moveTo(n, gp, pi + 1); }
    if (b === 'in' && i > 0) { moveTo(n, sib[i - 1].id, null); T.collapsed.delete(sib[i - 1].id); }
    if (b === 'up' && i > 0) moveTo(n, pid, i - 1);
    if (b === 'down') moveTo(n, pid, i + 1);
    if (b === 'child') { const c = ctx.newNote({ tree: { parent: n.id, o: kids(n.id).length } }); T.collapsed.delete(n.id); T.sel = c.id; render(); edit(c); return; }
    if (b === 'edit') { edit(n); return; }
    if (b === 'review') { ctx.toggleReview(n); placeBar(); return; }
    if (b === 'go') { ctx.goToSource(n); return; }
    render();
  });
  function edit(n) {
    const host = T.mode === 'outline' ? outEl : mapEl;
    const el = host.querySelector(`[data-id="${n.id}"]`); if (!el) return;
    const ta = document.createElement('textarea'); ta.className = 'tedit'; ta.value = n.text || ''; ta.placeholder = quoteOf(n) ? 'Add a comment…' : 'Write a note…';
    const slot = el.querySelector(T.mode === 'outline' ? '.obody' : '.mnode') || el;
    slot.appendChild(ta); el.querySelector('.ot, .mt')?.remove();
    T.editing = n.id; placeBar();
    ta.addEventListener('pointerdown', e => e.stopPropagation());
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    ta.addEventListener('input', fit); fit(); ta.focus();
    ta.addEventListener('blur', () => { T.editing = null; const v = ta.value.trim(); if (v !== (n.text || '')) { n.text = v; n.modified = now(); changed(); } render(); });
    ta.addEventListener('keydown', e => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) ta.blur(); });
  }

  function render() {
    pm = null;
    if (T.mode === 'outline') renderOutline();
    if (T.mode === 'map') renderMap();
    placeBar();
  }
  function fit() {
    if (T.mode !== 'map') return;
    const r = mapEl.getBoundingClientRect();
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    mapNodes.querySelectorAll('.mnode').forEach(el => { x1 = Math.min(x1, el.offsetLeft); y1 = Math.min(y1, el.offsetTop); x2 = Math.max(x2, el.offsetLeft + el.offsetWidth); y2 = Math.max(y2, el.offsetTop + el.offsetHeight); });
    if (x1 === Infinity) return;
    const z = Math.min(1, Math.max(0.5, Math.min((r.width - 60) / (x2 - x1), (r.height - 60) / (y2 - y1))));
    T.view = { z, x: 30 - x1 * z, y: Math.max(30, (r.height - (y2 - y1) * z) / 2) - y1 * z }; applyView();
  }
  return {
    setMode(m) { T.mode = m; outEl.classList.toggle('hidden', m !== 'outline'); mapEl.classList.toggle('hidden', m !== 'map'); render(); if (m === 'map') fit(); ctx.onView?.(); },
    render, fit, mode: () => T.mode, selected: () => T.sel,
    elFor: id => (T.mode === 'outline' ? outEl : mapEl).querySelector(`[data-id="${id}"]`), hostEl: () => (T.mode === 'outline' ? outEl : mapEl),
    // MarginNote habit: a new excerpt goes under the selected card
    parentForNew: () => (T.mode !== 'canvas' && T.sel && byId(T.sel)) ? T.sel : null,
    select(id) {
      T.sel = id; if (id) { for (let p = parentOf(byId(id)); p; p = parentOf(byId(p))) T.collapsed.delete(p); }
      render(); ctx.onView?.();
      // keep the selected node in view
      const host = T.mode === 'outline' ? outEl : T.mode === 'map' ? mapEl : null;
      const el = host && id && host.querySelector(`[data-id="${id}"]`); if (!el) return;
      if (T.mode === 'outline') { el.scrollIntoView({ block: 'nearest' }); return; }
      const r = el.getBoundingClientRect(), m = mapEl.getBoundingClientRect();
      if (r.left < m.left + 10 || r.right > m.right - 10 || r.top < m.top + 10 || r.bottom > m.bottom - 70) {
        T.view.x += (m.left + m.width / 2) - (r.left + r.width / 2); T.view.y += (m.top + m.height / 2) - (r.top + r.height / 2); applyView();
      }
    },
  };
}
