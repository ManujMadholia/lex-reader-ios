// Lex Reader document tools in the LiquidText manner, shared by the iPad and Windows apps:
//  - drag selected text straight off the page onto the workspace
//  - a line from the selected workspace card to its passage in the PDF
//  - collapse the PDF: pinch it vertically to fold away what lies between the fingers, or collapse it to just the highlights
//  - comments in the margin, with leader lines to their highlights
// Everything app-specific comes in through ctx.

export function setupLiquid(ctx) {
  const { S, $, viewer, esc } = ctx;
  const WS = () => ctx.WS();
  const container = $('#viewerContainer'), wrap = $('#viewerWrap'), svg = $('#lxLinks');
  const NS = 'http://www.w3.org/2000/svg';
  const tap = matchMedia('(pointer: coarse)').matches ? 'tap' : 'click', Tap = tap[0].toUpperCase() + tap.slice(1);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const groupOf = a => (a.group ? S.annots.filter(x => x.group === a.group) : [a]);
  const refit = () => { const v = viewer.currentScaleValue; if (S.doc && /auto|page/.test(String(v))) viewer.currentScaleValue = v; };

  let raf = 0;
  const redraw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawMargin(); drawLinks(); }); };

  // =============== drag selected text off the page ===============
  // The browser's own text drag (mouse, or press-and-hold on iPad) carries the selection; dropping it on the workspace makes
  // the highlight and its card there. The selection is kept as a Range because the drop may come after it was cleared.
  let dragRange = null;
  const dropZone = document.createElement('div'); dropZone.id = 'lxDropZone'; dropZone.className = 'hidden';
  dropZone.innerHTML = '<b>Drop here</b><span>to put it on the workspace</span>'; document.body.appendChild(dropZone);
  container.addEventListener('dragstart', e => {
    const sel = getSelection();
    if (!S.doc || sel.isCollapsed || !container.contains(sel.anchorNode)) return;
    dragRange = sel.getRangeAt(0).cloneRange();
    try { e.dataTransfer.setData('text/plain', sel.toString()); e.dataTransfer.effectAllowed = 'copy'; } catch {}
    ctx.hidePop();
    document.body.classList.add('lxDragging');
    // opening the workspace now would re-render the pages under the drag, so offer a drop zone instead
    if (!WS().isOn()) dropZone.classList.remove('hidden');
  });
  const endDrag = () => { dragRange = null; document.body.classList.remove('lxDragging'); dropZone.classList.add('hidden'); dropZone.classList.remove('over'); $('#wsCanvas').classList.remove('dropping'); };
  container.addEventListener('dragend', () => setTimeout(endDrag, 50));
  function takeDrop(e) {
    const r = dragRange; endDrag();
    if (!r || r.collapsed || !container.contains(r.startContainer)) { ctx.status('The selection changed while dragging. Select the text again.'); return null; }
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    return ctx.createFromSelection(S.color);
  }
  for (const [el, onOver] of [[$('#workspace'), () => $('#wsCanvas').classList.add('dropping')], [dropZone, () => dropZone.classList.add('over')]]) {
    el.addEventListener('dragover', e => { if (!dragRange) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; onOver(); });
    el.addEventListener('dragleave', e => { if (!el.contains(e.relatedTarget)) { $('#wsCanvas').classList.remove('dropping'); dropZone.classList.remove('over'); } });
    el.addEventListener('drop', e => {
      if (!dragRange) return;
      e.preventDefault(); e.stopPropagation();
      const a = takeDrop(e);
      if (a) WS().addExcerpt(a, el === dropZone ? null : [e.clientX, e.clientY]);
    });
  }

  // =============== link line: selected card ⇢ its passage ===============
  function curve(x1, y1, x2, y2) {
    const k = Math.max(40, Math.abs(x2 - x1) / 2);
    return `M${x1},${y1} C${x1 + k},${y1} ${x2 - k},${y2} ${x2},${y2}`;
  }
  function drawLinks() {
    let html = '';
    const w = WS(), id = w?.selected?.();
    const n = id && w.noteById(id), l = n?.links?.[0];
    const cr = id && w.cardRect(id);
    if (l?.annotation && cr && S.doc && !F.on) {
      const vr = container.getBoundingClientRect(), wr = w.canvasRect();
      const visible = cr.right > wr.left && cr.left < wr.right && cr.bottom > wr.top && cr.top < wr.bottom;
      // the card's end: the edge facing the PDF (left in side-by-side, top when the workspace is below)
      const below = wr.top >= vr.bottom - 2;
      let cx, cy;
      if (below) { cx = clamp(cr.left + Math.min(cr.width / 2, 60), wr.left + 8, wr.right - 8); cy = clamp(cr.top, wr.top + 4, wr.bottom - 8); }
      else { cx = clamp(cr.left, wr.left + 4, wr.right - 8); cy = clamp(cr.top + Math.min(cr.height / 2, 36), wr.top + 8, wr.bottom - 8); }
      const a = S.annots.find(x => x.id === l.annotation);
      const els = a ? groupOf(a).flatMap(x => [...document.querySelectorAll(`.hl[data-id="${x.id}"]`)]) : [];
      const rects = els.map(e => e.getBoundingClientRect()).filter(r => r.bottom > vr.top && r.top < vr.bottom && r.right > vr.left && r.left < vr.right);
      if (visible && rects.length) {
        // outline the passage and draw the line from its nearest end
        for (const r of rects) html += `<rect class="lxBox" x="${r.left - 2}" y="${r.top - 1}" width="${r.width + 4}" height="${r.height + 2}" rx="3"/>`;
        // side by side: leave from the passage's right end; workspace below: from its left end, out into the page margin and down
        const t = below ? rects[0] : rects.reduce((m, r) => (r.right > m.right ? r : m), rects[0]);
        const px = below ? Math.max(t.left - 3, vr.left + 4) : Math.min(t.right + 2, vr.right - 4), py = t.top + t.height / 2;
        const d = below ? `M${px},${py} C${px - 70},${py + 40} ${cx},${cy - 120} ${cx},${cy}` : curve(px, py, cx, cy);
        html += `<path class="lxLink" d="${d}"/><circle class="lxEnd" cx="${px}" cy="${py}" r="3.5"/><circle class="lxEnd" cx="${cx}" cy="${cy}" r="3.5"/>`;
      } else if (visible) {
        // the passage is not on screen: point to the edge of the PDF it is beyond, with its page
        const here = a && ctx.isOpenDoc(l.doc);
        let ex = vr.right - 6, ey = vr.top + vr.height / 2, label = '';
        if (here && a) {
          const pv = ctx.pageViewOf(a.page), pr = pv?.div?.getBoundingClientRect();
          const above = pr ? pr.top + pr.height * 0.4 < vr.top : a.page < viewer.currentPageNumber;
          ey = above ? vr.top + 26 : vr.bottom - 26; label = `p. ${a.page} ${above ? '↑' : '↓'}`;
        } else label = l.page ? `${ctx.docName(l.doc) || 'Other PDF'} · p. ${l.page}` : (ctx.docName(l.doc) || 'Other PDF');
        if (below) { ex = vr.left + vr.width / 2; ey = vr.bottom - 6; }
        const d = below ? `M${ex},${ey} C${ex},${ey + 50} ${cx},${cy - 50} ${cx},${cy}` : curve(ex, ey, cx, cy);
        html += `<path class="lxLink far" d="${d}"/><circle class="lxEnd" cx="${cx}" cy="${cy}" r="3.5"/>`;
        html += `<foreignObject x="${below ? ex - 80 : ex - 170}" y="${ey - 14}" width="${below ? 160 : 166}" height="28"><div xmlns="http://www.w3.org/1999/xhtml" class="lxTag${below ? ' mid' : ''}">${esc(label)}</div></foreignObject>`;
      }
    }
    linksG.innerHTML = html;
  }
  const leadG = document.createElementNS(NS, 'g'), linksG = document.createElementNS(NS, 'g');
  leadG.setAttribute('clip-path', 'url(#lxClip)');
  svg.innerHTML = '<defs><clipPath id="lxClip"><rect id="lxClipR" x="0" y="0" width="0" height="0"/></clipPath></defs>';
  svg.append(leadG, linksG);
  container.addEventListener('scroll', redraw, { passive: true });
  addEventListener('resize', redraw);

  // =============== comments in the margin ===============
  const mcol = $('#marginCol');
  const marginOn = () => S.settings?.marginNotes === true; // off unless chosen: in the margin, notes sit beside their page, far apart in a long book
  const commented = () => { const seen = new Set(); return S.annots.filter(a => a.note && ctx.listed(a) && !(a.group && seen.has(a.group)) && (seen.add(a.group || a.id), true)); };
  function marginWanted() { return !!S.doc && marginOn() && !F.on && commented().length > 0; }
  function syncMargin() {
    const want = marginWanted(), shown = !mcol.classList.contains('hidden');
    if (want !== shown) { mcol.classList.toggle('hidden', !want); wrap.classList.toggle('withMargin', want); if (!want) mcol.innerHTML = ''; setTimeout(refit, 0); }
    $('#marginState').textContent = marginOn() ? 'On' : 'Off';
    return want;
  }
  function drawMargin() {
    if (!syncMargin()) { leadG.innerHTML = ''; return; }
    const vr = container.getBoundingClientRect(), mr = mcol.getBoundingClientRect();
    const r0 = $('#lxClipR'); r0.setAttribute('x', vr.left); r0.setAttribute('y', vr.top); r0.setAttribute('width', mr.right - vr.left); r0.setAttribute('height', vr.height);
    const items = [];
    for (const a of commented()) {
      const els = groupOf(a).flatMap(x => [...document.querySelectorAll(`.hl[data-id="${x.id}"]`)]); if (!els.length) continue;
      const r = els[0].getBoundingClientRect();
      if (r.bottom < vr.top - 300 || r.top > vr.bottom + 300) continue;
      items.push({ a, r, page: els[0].closest('.page')?.getBoundingClientRect() });
    }
    items.sort((x, y) => x.r.top - y.r.top);
    const keep = new Set(items.map(i => i.a.id));
    mcol.querySelectorAll('.mbub').forEach(b => { if (!keep.has(b.dataset.id)) b.remove(); });
    for (const it of items) {
      let b = mcol.querySelector(`.mbub[data-id="${it.a.id}"]`);
      const txt = it.a.note;
      if (!b) { b = document.createElement('div'); b.className = 'mbub'; b.dataset.id = it.a.id; mcol.appendChild(b); }
      if (b.dataset.txt !== txt || b.dataset.c !== it.a.color) { b.dataset.txt = txt; b.dataset.c = it.a.color; b.style.setProperty('--c', it.a.color); b.innerHTML = `<div class="mbt">${esc(txt)}</div>`; }
      it.el = b; it.h = b.offsetHeight;
    }
    // stack: each bubble as close to its highlight as the ones above allow
    let y = -Infinity, html = '';
    for (const it of items) {
      const want = it.r.top - mr.top - 4;
      const top = Math.max(want, y + 8); y = top + it.h;
      it.el.style.transform = `translateY(${Math.round(top)}px)`;
      const py = it.r.top + it.r.height / 2, by = mr.top + top + Math.min(14, it.h / 2), pr = it.page ? it.page.right : it.r.right;
      html += `<path class="lxLead" d="M${it.r.right + 1},${py} L${pr + 4},${py} C${pr + 22},${py} ${mr.left - 18},${by} ${mr.left + 6},${by}"/><circle class="lxDot" cx="${it.r.right + 1}" cy="${py}" r="2.5" style="fill:${it.a.color}"/>`;
    }
    leadG.innerHTML = html;
  }
  mcol.addEventListener('click', e => {
    const b = e.target.closest('.mbub'); if (!b) return;
    const a = S.annots.find(x => x.id === b.dataset.id); if (a) ctx.showAnnotPop(a);
  });
  // a wheel or swipe on the margin scrolls the PDF
  mcol.addEventListener('wheel', e => { container.scrollTop += e.deltaY; container.scrollLeft += e.deltaX; e.preventDefault(); }, { passive: false });
  $('#btnMargin').onclick = () => {
    const v = !marginOn(); S.settings.marginNotes = v; ctx.api.settingsSet({ marginNotes: v });
    ctx.status(v ? (commented().length ? 'Comments shown in the margin' : 'Comments will show in the margin once a highlight has a note') : 'Margin comments hidden');
    redraw();
  };

  // =============== collapse (fold the document) ===============
  // A fold hides the part of the document between two positions. Positions count pages from 0: 3.25 = a quarter of the way down page 4.
  const F = { on: false, folds: [], io: null };
  const fv = $('#foldView'), fscroll = $('#foldScroll'), fcol = $('#foldCol'), hint = $('#foldHint');
  const N = () => S.doc?.numPages || 0;
  function mergeFolds(fs) {
    const s = fs.map(f => [Math.max(0, Math.min(f[0], f[1])), Math.min(N(), Math.max(f[0], f[1]))]).filter(f => f[1] - f[0] > 0.004).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const f of s) { const l = out[out.length - 1]; if (l && f[0] <= l[1] + 0.002) l[1] = Math.max(l[1], f[1]); else out.push(f.slice()); }
    return out;
  }
  // screen y over the normal view → position
  function posAtView(y) {
    for (let i = 0; i < viewer.pagesCount; i++) {
      const r = viewer.getPageView(i)?.div?.getBoundingClientRect(); if (!r) continue;
      if (y < r.top) return i;
      if (y <= r.bottom) return i + (y - r.top) / r.height;
    }
    return N();
  }
  // screen y over the collapsed view → position
  function posAtFold(y) {
    let last = 0;
    for (const el of fcol.children) {
      const r = el.getBoundingClientRect();
      if (el.classList.contains('fstrip')) {
        const p0 = +el.dataset.p - 1 + +el.dataset.f0, p1 = +el.dataset.p - 1 + +el.dataset.f1;
        if (y < r.top) return p0;
        if (y <= r.bottom) return p0 + (y - r.top) / r.height * (p1 - p0);
        last = p1;
      } else if (y <= r.bottom && y >= r.top) return +el.dataset.a;
    }
    return last;
  }
  const pageSize = new Map();
  async function sizeOf(n) {
    if (!pageSize.has(n)) { const page = await S.doc.getPage(n); const vp = page.getViewport({ scale: 1, rotation: viewer.pagesRotation }); pageSize.set(n, { w: vp.width, h: vp.height }); }
    return pageSize.get(n);
  }
  // rendered page images, a few kept
  const imgs = new Map();
  function pageImage(n, w) {
    const key = n + ':' + w + ':' + viewer.pagesRotation;
    if (imgs.has(key)) { const v = imgs.get(key); imgs.delete(key); imgs.set(key, v); return v; }
    const pr = (async () => {
      const page = await S.doc.getPage(n);
      const vp1 = page.getViewport({ scale: 1, rotation: viewer.pagesRotation });
      const vp = page.getViewport({ scale: w / vp1.width, rotation: viewer.pagesRotation });
      const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      await page.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp }).promise;
      return { c, vp };
    })();
    imgs.set(key, pr);
    while (imgs.size > 14) imgs.delete(imgs.keys().next().value);
    return pr;
  }
  async function paintStrip(el) {
    if (el.dataset.painted) return; el.dataset.painted = '1';
    const n = +el.dataset.p, f0 = +el.dataset.f0, f1 = +el.dataset.f1;
    const cv = el.querySelector('canvas'), dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.round(cv.clientWidth * dpr);
    try {
      const { c, vp } = await pageImage(n, w);
      cv.width = c.width; cv.height = Math.max(1, Math.round((f1 - f0) * c.height));
      const g = cv.getContext('2d');
      g.drawImage(c, 0, Math.round(f0 * c.height), c.width, cv.height, 0, 0, cv.width, cv.height);
      g.globalCompositeOperation = 'multiply'; g.globalAlpha = 0.55;
      for (const a of S.annots.filter(x => x.page === n && ctx.listed(x))) {
        g.fillStyle = a.color;
        for (const r of a.rects) {
          const p = [...vp.convertToViewportPoint(r[0], r[1]), ...vp.convertToViewportPoint(r[2], r[3])];
          g.fillRect(Math.min(p[0], p[2]), Math.min(p[1], p[3]) - f0 * c.height, Math.abs(p[2] - p[0]), Math.abs(p[3] - p[1]));
        }
      }
      g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
      ctx.MN?.()?.paint(g, vp, n, f0 * c.height, (await S.doc.getPage(n)).view);
    } catch (e) { delete el.dataset.painted; }
  }
  function foldLabel(a, b) {
    const pa = Math.floor(a) + 1, pb = Math.min(N(), Math.ceil(b));
    if (b - a < 1 && pa === pb) return `p. ${pa} · part folded`;
    const pages = b - a;
    return pa === pb ? `p. ${pa}` : `pp. ${pa}–${pb} · ${pages >= 1.5 ? Math.round(pages) + ' pages' : 'about a page'} folded`;
  }
  async function build(keepPos, atY) {
    const folds = F.folds = mergeFolds(F.folds);
    const total = N();
    const width = Math.min(fscroll.clientWidth - 28, 920);
    const ranges = []; let cur = 0;
    for (const [a, b] of folds) { if (a > cur) ranges.push([cur, a]); cur = Math.max(cur, b); }
    if (cur < total) ranges.push([cur, total]);
    const parts = [];
    let prevEnd = 0;
    for (const [a, b] of ranges) {
      if (a > prevEnd + 0.002) parts.push({ fold: [prevEnd, a] });
      for (let p = Math.floor(a); p < Math.ceil(b); p++) {
        const f0 = Math.max(a, p) - p, f1 = Math.min(b, p + 1) - p;
        if (f1 - f0 > 0.003) parts.push({ p: p + 1, f0, f1 });
      }
      prevEnd = b;
    }
    if (prevEnd < total - 0.002) parts.push({ fold: [prevEnd, total] });
    const sizes = await Promise.all(parts.filter(x => x.p).map(x => sizeOf(x.p)));
    let si = 0, html = '';
    for (const x of parts) {
      if (x.fold) { html += `<div class="ffold" data-a="${x.fold[0]}" data-b="${x.fold[1]}" title="${Tap} to unfold"><span>${foldLabel(...x.fold)}</span></div>`; continue; }
      const s = sizes[si++], h = Math.max(4, Math.round((x.f1 - x.f0) * width * s.h / s.w));
      const edge = (x.f0 > 0.002 ? ' cutTop' : '') + (x.f1 < 0.998 ? ' cutBot' : '');
      html += `<div class="fstrip${edge}" data-p="${x.p}" data-f0="${x.f0}" data-f1="${x.f1}" style="width:${width}px;height:${h}px"><canvas style="width:${width}px;height:${h}px"></canvas>${x.f0 < 0.002 ? `<span class="fpg">p. ${x.p}</span>` : ''}</div>`;
    }
    fcol.innerHTML = html;
    $('#foldInfo').textContent = folds.length ? `${folds.length} fold${folds.length === 1 ? '' : 's'} · ${tap} a fold to open it, ${tap} the text to read it in place` : '';
    F.io?.disconnect();
    F.io = new IntersectionObserver(es => es.forEach(e => e.isIntersecting && paintStrip(e.target)), { root: fscroll, rootMargin: '900px 0px' });
    fcol.querySelectorAll('.fstrip').forEach(el => F.io.observe(el));
    if (keepPos != null) scrollFoldTo(keepPos, atY);
  }
  function yInFold(pos) {
    for (const el of fcol.children) {
      if (el.classList.contains('ffold')) { if (pos >= +el.dataset.a && pos <= +el.dataset.b) return el.offsetTop + el.offsetHeight / 2; continue; }
      const p0 = +el.dataset.p - 1 + +el.dataset.f0, p1 = +el.dataset.p - 1 + +el.dataset.f1;
      if (pos <= p1) return el.offsetTop + Math.max(0, (pos - p0) / (p1 - p0)) * el.offsetHeight;
    }
    return fcol.scrollHeight;
  }
  function scrollFoldTo(pos, atY) { const r = fscroll.getBoundingClientRect(); fscroll.scrollTop = yInFold(pos) - ((atY ?? r.top + r.height / 3) - r.top); }
  async function openFold(keepPos, atY) {
    if (!S.doc) return;
    ctx.hidePop();
    const first = !F.on;
    F.on = true; fv.classList.remove('hidden'); wrap.classList.add('folded'); $('#btnCollapse').classList.add('on');
    if (first) fv.classList.add('enter');
    await build(keepPos, atY);
    if (first) requestAnimationFrame(() => fv.classList.remove('enter'));
    redraw();
  }
  function closeFold(pos, atY) {
    F.on = false; F.folds = []; F.io?.disconnect();
    fv.classList.add('hidden'); wrap.classList.remove('folded'); $('#btnCollapse').classList.remove('on'); fcol.innerHTML = '';
    if (pos != null) {
      const i = Math.min(N() - 1, Math.floor(pos)), pv = viewer.getPageView(i);
      if (pv?.div) { const r = pv.div.getBoundingClientRect(); container.scrollTop += r.top + (pos - i) * r.height - (atY ?? container.getBoundingClientRect().top + 60); }
    }
    redraw();
  }
  // collapse to highlights: keep a little space around each highlight, fold the rest
  async function collapseToHighlights() {
    const hs = S.annots.filter(a => ctx.listed(a));
    if (!hs.length) { ctx.status('Highlight something first: collapsing keeps just your highlights.'); return; }
    const keep = [];
    for (const a of hs) {
      const s = await sizeOf(a.page);
      const ys = a.rects.flatMap(r => [r[1], r[3]]);
      const box = a.mn && ctx.MN?.()?.layout(a.page, (await S.doc.getPage(a.page)).view).find(x => x.a === a)?.box; if (box) ys.push(box[1], box[3]); // its note in the notes column stays whole
      // PDF y runs up from the bottom; rotation is ignored here (rare in practice)
      const top = 1 - Math.max(...ys) / s.h, bot = 1 - Math.min(...ys) / s.h;
      keep.push([a.page - 1 + Math.max(0, top - 0.018), a.page - 1 + Math.min(1, bot + 0.018)]);
    }
    const k = mergeFolds(keep), folds = []; let cur = 0;
    for (const [a, b] of k) { if (a > cur) folds.push([cur, a]); cur = b; }
    if (cur < N()) folds.push([cur, N()]);
    const midY = container.getBoundingClientRect().top + 80;
    F.folds = folds;
    await openFold(posAtView(midY), null);
    fscroll.scrollTop = 0;
    ctx.status(`Collapsed to ${hs.length} highlight${hs.length === 1 ? '' : 's'}. ${Tap} a fold to open it${tap === 'tap' ? ', or pinch outwards to expand' : ''}.`);
  }
  $('#btnCollapse').onclick = () => (F.on ? closeFold(posAtFold(fscroll.getBoundingClientRect().top + 80), null) : collapseToHighlights());
  $('#foldAll').onclick = () => closeFold(posAtFold(fscroll.getBoundingClientRect().top + 80), null);
  fcol.addEventListener('click', e => {
    const fold = e.target.closest('.ffold');
    if (fold) { // open just this fold, keeping it where it is on screen
      const a = +fold.dataset.a, b = +fold.dataset.b, y = fold.getBoundingClientRect().top;
      F.folds = F.folds.filter(f => !(f[0] >= a - 1e-6 && f[1] <= b + 1e-6));
      if (!F.folds.length) { closeFold(a, y); return; }
      build(a, y); return;
    }
    const strip = e.target.closest('.fstrip'); if (!strip) return;
    const pos = posAtFold(e.clientY);
    closeFold(pos, e.clientY);
  });

  // ---- the pinch: two fingers one above the other ----
  // Pinching in folds the document between the fingers; spreading them over a collapsed view opens the folds between them.
  // Any other two-finger pinch is left to the normal zoom.
  let fp = null;
  const ys = t => [...t].slice(0, 2).map(x => [x.clientX, x.clientY]);
  wrap.addEventListener('touchstart', e => {
    if (!S.doc || e.touches.length !== 2) { if (e.touches.length > 2) fp = null; return; }
    const [p, q] = ys(e.touches), dy = Math.abs(p[1] - q[1]), dx = Math.abs(p[0] - q[0]);
    fp = { y0: Math.min(p[1], q[1]), y1: Math.max(p[1], q[1]), d0: dy, vertical: dy > 70 && dx < dy * 0.6, act: null };
  }, { passive: true, capture: true });
  wrap.addEventListener('touchmove', e => {
    if (!fp?.vertical || e.touches.length !== 2) return;
    const [p, q] = ys(e.touches), d = Math.abs(p[1] - q[1]), top = Math.min(p[1], q[1]), bot = Math.max(p[1], q[1]);
    if (!fp.act) { if (d < fp.d0 * 0.85) fp.act = 'fold'; else if (F.on && d > fp.d0 * 1.15) fp.act = 'open'; }
    e.preventDefault();
    if (!fp.act) return;
    fp.top = top; fp.bot = bot; fp.ratio = d / fp.d0;
    const wr = wrap.getBoundingClientRect();
    hint.classList.remove('hidden'); hint.classList.toggle('open', fp.act === 'open');
    hint.style.top = (top - wr.top) + 'px'; hint.style.height = Math.max(2, bot - top) + 'px';
    hint.innerHTML = `<span>${fp.act === 'fold' ? (fp.ratio < 0.55 ? 'Release to fold' : 'Pinch to fold') : 'Release to open'}</span>`;
  }, { passive: false, capture: true });
  const endPinch = e => {
    if (!fp) return;
    if (e.touches.length >= 2) return;
    const f = fp; fp = null; hint.classList.add('hidden');
    if (!f.vertical || !f.act) return;
    if (f.act === 'fold' && f.ratio < 0.55) {
      const a = F.on ? posAtFold(f.y0) : posAtView(f.y0), b = F.on ? posAtFold(f.y1) : posAtView(f.y1);
      F.folds.push([a, b]);
      openFold(a, (f.top + f.bot) / 2);
    } else if (f.act === 'open' && F.on) {
      const a = posAtFold(f.top), b = posAtFold(f.bot);
      const before = F.folds.length;
      F.folds = F.folds.filter(x => x[1] < a - 1e-6 || x[0] > b + 1e-6);
      if (F.folds.length === before || f.ratio > 2.2) F.folds = [];
      if (!F.folds.length) closeFold(a, f.top); else build(a, f.top);
    }
  };
  wrap.addEventListener('touchend', endPinch, { capture: true });
  wrap.addEventListener('touchcancel', endPinch, { capture: true });
  // Safari's own pinch-zoom gestures: hold them back while a vertical pinch is folding
  for (const t of ['gesturestart', 'gesturechange', 'gestureend']) wrap.addEventListener(t, e => { if (fp?.vertical || F.on) { e.stopPropagation(); e.preventDefault(); } }, { capture: true, passive: false });
  // with a mouse: Alt + drag down the page folds away the part dragged over (the pinch's stand-in)
  let ad = null;
  wrap.addEventListener('pointerdown', e => {
    if (!e.altKey || e.pointerType === 'touch' || !S.doc || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation(); getSelection().removeAllRanges();
    ad = { y0: e.clientY, inFold: F.on }; wrap.setPointerCapture(e.pointerId);
  }, { capture: true });
  wrap.addEventListener('pointermove', e => {
    if (!ad) return;
    const top = Math.min(ad.y0, e.clientY), bot = Math.max(ad.y0, e.clientY), wr = wrap.getBoundingClientRect();
    hint.classList.remove('hidden', 'open'); hint.style.top = (top - wr.top) + 'px'; hint.style.height = (bot - top) + 'px';
    hint.innerHTML = '<span>Release to fold</span>';
  }, { capture: true });
  wrap.addEventListener('pointerup', e => {
    if (!ad) return;
    const a0 = ad.y0; ad = null; hint.classList.add('hidden');
    const y0 = Math.min(a0, e.clientY), y1 = Math.max(a0, e.clientY); if (y1 - y0 < 24) return;
    const a = F.on ? posAtFold(y0) : posAtView(y0), b = F.on ? posAtFold(y1) : posAtView(y1);
    F.folds.push([a, b]); openFold(a, y0);
  }, { capture: true });
  // with a mouse or trackpad: Ctrl/⌘ + wheel up over a collapsed view opens all folds
  fscroll.addEventListener('wheel', e => { if ((e.ctrlKey || e.metaKey) && e.deltaY < 0) { e.preventDefault(); closeFold(posAtFold(e.clientY), e.clientY); } }, { passive: false });

  return {
    redraw,
    docChanged() { closeFold(); pageSize.clear(); imgs.clear(); redraw(); },
    annotsChanged() { redraw(); if (F.on) { fcol.querySelectorAll('.fstrip').forEach(el => delete el.dataset.painted); F.io?.disconnect(); fcol.querySelectorAll('.fstrip').forEach(el => F.io.observe(el)); } },
    isFolded: () => F.on,
    collapseToHighlights, closeFold: () => closeFold(),
    // for tests
    _fold: (a, b) => { F.folds.push([a, b]); return openFold(a); },
  };
}
