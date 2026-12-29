// Lex Reader notes in the PDF's own notes column, shared by the iPad and Windows apps.
// Books prepared with a blank right side get their notes there: each note is a box beside its passage, joined to it by a thin
// line, and is saved as a standard PDF annotation (FreeText callout) next to the highlight, so the file stays an ordinary PDF.
// The layout uses fixed font metrics, so the iPad, Windows and the saved PDF all break lines and stack boxes the same way.
// Data: annotation.mn = { x, w, y?, open?, quote? } in PDF units (y = pinned top edge). Everything app-specific comes in through ctx.

// Helvetica widths for WinAnsi codes 32..255
const HW = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,0,556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500];
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const FS = 9, LH = 11.4, PAD = 5, BAR = 3, GAP = 5, EDGE = 12, FONT = 'Helvetica, Arial, "Liberation Sans", "Noto Sans Devanagari", "Nirmala UI", sans-serif';
const r2 = v => Math.round(v * 100) / 100;
// the WinAnsi code of a character, or -1 when Helvetica in a PDF cannot show it (₹, Devanagari…)
function code(ch) {
  const c = ch.codePointAt(0);
  if ((c >= 32 && c < 127) || (c >= 160 && c < 256)) return c;
  const i = CP1252.indexOf(ch); return i >= 0 && c > 255 ? 128 + i : -1;
}
const plain = s => { for (const ch of s) if (ch !== '\n' && code(ch) < 0) return false; return true; };
let mctx = null;
function width(s) {
  if (!plain(s)) { mctx ||= document.createElement('canvas').getContext('2d'); mctx.font = `100px ${FONT}`; return mctx.measureText(s).width / 100 * FS; }
  let w = 0; for (const ch of s) w += HW[code(ch) - 32] || 0; return w * FS / 1000;
}
function wrap(text, max) {
  const out = [];
  for (const para of String(text).replace(/\t/g, '  ').split(/\r\n?|\n/)) {
    let line = '';
    for (let word of para.split(/ +/)) {
      const t = line ? line + ' ' + word : word;
      if (width(t) <= max) { line = t; continue; }
      if (line) out.push(line);
      while (width(word) > max) { let k = word.length - 1; while (k > 1 && width(word.slice(0, k)) > max) k--; out.push(word.slice(0, k)); word = word.slice(k); }
      line = word;
    }
    out.push(line);
  }
  return out;
}
const ellipsis = (s, max) => { while (s && width(s + '…') > max) s = s.slice(0, -1); return s.trimEnd() + '…'; };
const mix = (hex, k) => [1, 3, 5].map(i => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return Math.round((v * k + 1 - k) * 1000) / 1000; });
const css = c => `rgb(${c.map(v => Math.round(v * 255)).join(',')})`;
const QUOTE_INK = [0.33, 0.33, 0.36], INK = [0.08, 0.08, 0.1], LINE = [0.45, 0.45, 0.5];

export const quoteLine = a => `“${(a.text || '').trim()}”`;
// the text the PDF annotation carries in full, whatever the box shows
export const contentsOf = a => [a.mn?.quote && a.text ? quoteLine(a) : '', a.note || ''].filter(Boolean).join('\n');

export function setupMargin(ctx) {
  const { S, $, esc, viewer, pdfjsLib } = ctx;
  const container = $('#viewerContainer');
  const M = { doc: null, col: null, colP: null, sel: null, hover: null, edit: null, drag: null, chap: null };
  const on = () => S.settings.notesColumn !== false;
  const el = (tag, cls, html) => { const d = document.createElement(tag); if (cls) d.className = cls; if (html != null) d.innerHTML = html; return d; };

  // =============== finding the notes column ===============
  // The column starts right of the longest text line, or right of a vertical rule if the page has one there.
  async function detect(doc) {
    const n = doc.numPages, want = Math.min(16, n), pages = [];
    for (let i = 0; i < want; i++) pages.push(1 + Math.floor((i + 0.5) * n / want));
    const seen = [];
    for (const p of [...new Set(pages)]) {
      const page = await doc.getPage(p); if (doc !== S.doc) return null;
      const v = page.view, W = v[2] - v[0];
      let right = 0, chars = 0;
      for (const it of (await page.getTextContent()).items) if (it.str?.trim()) { right = Math.max(right, it.transform[4] + it.width - v[0]); chars += it.str.length; }
      if (chars > 200) seen.push({ page, W, right });
    }
    if (!seen.length) return null;
    // one odd page (a wide table, a landscape sheet) must not hide the column of a whole book
    const W = seen.map(s => s.W).sort((a, b) => a - b)[seen.length >> 1];
    const same = seen.filter(s => Math.abs(s.W - W) < 2).sort((a, b) => a.right - b.right);
    const right = same[Math.floor((same.length - 1) * 0.9)].right, mid = same[same.length >> 1].right;
    if (W - right < 130) return null;
    // look at the blank side itself: a rule moves the start, anything else printed there means it is not blank
    let left = right + 14, busy = 0;
    const probe = same.filter(s => s.right <= mid + 1).slice(-3);
    for (const { page } of probe) {
      const vp = page.getViewport({ scale: 1, rotation: 0 }), c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const g = c.getContext('2d', { willReadFrequently: true });
      await page.render({ canvas: c, canvasContext: g, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.DISABLE }).promise;
      const x0 = Math.ceil(mid) + 2, w = c.width - x0, d = g.getImageData(x0, 0, w, c.height).data;
      let rule = 0; const cols = [];
      for (let x = 0; x < w; x++) {
        let dark = 0; for (let y = 0; y < c.height; y++) { const i = (y * w + x) * 4; if (d[i] + d[i + 1] + d[i + 2] < 720) dark++; }
        if (dark > c.height * 0.5 && x < w * 0.5) rule = x0 + x; else cols[x] = dark;
      }
      if (rule) left = rule + 9;
      const ink = cols.slice(Math.max(0, Math.round(left - x0))).reduce((p, q) => p + (q || 0), 0);
      if (ink > w * c.height * 0.01) busy++;
    }
    if (busy * 2 > probe.length || W - left < 110) return null;
    return { x: r2(left), w: r2(W - left - EDGE), pageW: W, knee: r2(left - 6) };
  }
  function column() {
    if (!S.doc) return Promise.resolve(null);
    if (M.doc !== S.doc) {
      const doc = M.doc = S.doc; M.col = null; M.path = S.path;
      M.colP = detect(doc).catch(() => null).then(c => { if (doc === S.doc) { M.col = c; label(); } return c; });
    }
    return M.colP;
  }
  // available right now for a new note (known column, switched on)
  const ready = () => on() && !!M.col && M.doc === S.doc;
  function label() { const s = $('#notesColState'); if (s) s.textContent = !on() ? 'Off' : S.doc && !M.col ? 'None in this PDF' : 'On'; }

  // =============== layout ===============
  const pageInfo = n => { const pv = viewer.getPageView(n - 1); const v = pv?.pdfPage?.view; return v ? { v, pv } : null; };
  const views = new Map(); // page boxes, so pages that are not on screen can be laid out for saving
  const notesOn = n => S.annots.filter(a => a.page === n && a.mn);
  // the end of the highlight the line leaves from: the line that reaches furthest right, nearest the top
  function anchor(a) {
    const max = Math.max(...a.rects.map(r => r[2]));
    const r = a.rects.filter(r => r[2] > max - 3).sort((p, q) => q[3] - p[3])[0];
    return [r[2], r[1]];
  }
  function blocks(a) {
    const inner = a.mn.w - PAD * 2 - BAR;
    return { inner, q: a.mn.quote && a.text ? wrap(quoteLine(a), inner) : [], t: a.note ? wrap(a.note, inner) : [] };
  }
  function take(b, open, cap) {
    let q = b.q, t = b.t, cut = false;
    if (!open && q.length + t.length > cap) {
      cut = true;
      const qn = t.length ? Math.max(cap > 2 ? 1 : 0, Math.min(q.length, Math.max(Math.floor(cap / 3), cap - t.length))) : cap;
      if (q.length > qn) q = q.slice(0, qn);
      const tn = Math.max(0, cap - q.length); if (t.length > tn) t = t.slice(0, tn);
      const last = t.length ? t : q; if (last.length) last[last.length - 1] = ellipsis(last[last.length - 1], b.inner);
      if (q.length && t.length && q.length < b.q.length) q[q.length - 1] = ellipsis(q[q.length - 1], b.inner);
    }
    return { lines: [...q.map(s => ({ s, q: true })), ...t.map(s => ({ s }))], cut };
  }
  // → [{ a, box:[x1,y1,x2,y2], lines, cut, line:[…6] }] in PDF units; boxes never overlap
  function layout(n, view = views.get(n) || pageInfo(n)?.v) {
    if (!view) return [];
    const top = view[3] - EDGE, bottom = view[1] + EDGE, room = top - bottom;
    const items = notesOn(n).map(a => { const [ax, ay] = anchor(a); return { a, ax, ay, b: blocks(a), want: a.mn.y ?? Math.max(...a.rects.map(r => r[3])) + 2 }; });
    items.sort((p, q) => q.want - p.want || (p.a.created || '').localeCompare(q.a.created || ''));
    // long notes are shortened to 8 lines, and to fewer when the column is crowded; an opened note keeps its full text if it can
    for (const [cap, openToo] of [[8], [6], [4], [3], [2], [2, true], [1, true]]) {
      let sum = -GAP;
      for (const it of items) {
        Object.assign(it, take(it.b, it.a.mn.open && !openToo, cap));
        it.h = PAD * 2 + Math.max(1, it.lines.length) * LH; sum += it.h + GAP;
      }
      if (sum <= room) break;
    }
    let y = top;
    for (const it of items) { it.y = Math.min(it.want, y); y = it.y - it.h - GAP; }
    let low = bottom;
    for (const it of [...items].reverse()) { if (it.y - it.h < low) it.y = low + it.h; low = it.y + GAP; }
    for (const it of items) {
      const x = it.a.mn.x;
      it.box = [x, it.y - it.h, x + it.a.mn.w, it.y].map(r2);
      const ey = it.y - Math.min(PAD + LH / 2, it.h / 2);
      it.line = [it.ax, it.ay - 0.6, Math.max(it.ax + 1, x - 14), it.ay - 0.6, x, ey].map(r2);
    }
    return items;
  }

  // =============== drawing on the page ===============
  const NS = 'http://www.w3.org/2000/svg';
  function draw(n) {
    const pv = viewer.getPageView(n - 1); if (!pv?.div || !pv.viewport) return;
    if (pv.pdfPage) views.set(n, pv.pdfPage.view);
    let svg = pv.div.querySelector(':scope > .mn-layer');
    const items = layout(n);
    if (!items.length) { svg?.remove(); return; }
    if (!svg) { svg = document.createElementNS(NS, 'svg'); svg.classList.add('mn-layer'); svg.dataset.page = n; pv.div.appendChild(svg); wire(svg); }
    const cw = pv.div.querySelector('.canvasWrapper');
    if (cw) Object.assign(svg.style, { left: cw.offsetLeft + 'px', top: cw.offsetTop + 'px', width: cw.offsetWidth + 'px', height: cw.offsetHeight + 'px' });
    const vp = pv.viewport.clone({ scale: 1 });
    svg.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`); svg.setAttribute('preserveAspectRatio', 'none');
    let html = '';
    for (const it of items) {
      const { a, box: b, line: l } = it, cls = `mn${M.sel === a.id ? ' sel' : ''}${M.edit?.id === a.id ? ' editing' : ''}`;
      const empty = !it.lines.length;
      html += `<g class="${cls}" data-id="${a.id}"><path class="mnLine" d="M${l[0]},${l[1]} L${l[2]},${l[3]} L${l[4]},${l[5]}"/><circle class="mnDot" cx="${l[0]}" cy="${l[1]}" r="1.7"/>
        <g class="mnBox"><rect x="${b[0]}" y="${b[1]}" width="${b[2] - b[0]}" height="${b[3] - b[1]}" class="mnBg" style="fill:${css(mix(a.color, 0.22))}"/>
        <rect x="${b[0]}" y="${b[1]}" width="${BAR}" height="${b[3] - b[1]}" style="fill:${a.color}"/>
        ${(empty ? [{ s: 'Write a note…', q: true }] : it.lines).map((ln, i) => `<text transform="matrix(1 0 0 -1 ${b[0] + BAR + PAD} ${r2(b[3] - PAD - FS * 0.88 - i * LH)})" class="${ln.q ? 'mnQ' : 'mnT'}">${esc(ln.s)}</text>`).join('')}
        <title>${esc(contentsOf(a) || 'Write a note')}</title></g></g>`;
    }
    svg.innerHTML = `<g transform="matrix(${vp.transform.map(v => r2(v)).join(' ')})">${html}</g>`;
    if (M.edit?.page === n) placeEditor();
  }
  // the same boxes on a canvas: the collapsed view, and notes a PDF font cannot spell
  function paintBox(g, it, k, ox, oy) { // k = pixels per PDF unit; (ox, oy) = canvas position of the box's top left
    const a = it.a, w = (it.box[2] - it.box[0]) * k, h = (it.box[3] - it.box[1]) * k;
    g.fillStyle = css(mix(a.color, 0.22)); g.fillRect(ox, oy, w, h);
    g.fillStyle = a.color; g.fillRect(ox, oy, BAR * k, h);
    it.lines.forEach((ln, i) => {
      g.font = `${ln.q ? 'italic ' : ''}${FS * k}px ${FONT}`; g.fillStyle = css(ln.q ? QUOTE_INK : INK); g.textBaseline = 'alphabetic';
      g.fillText(ln.s, ox + (BAR + PAD) * k, oy + (PAD + FS * 0.88 + i * LH) * k);
    });
    g.strokeStyle = css(LINE); g.lineWidth = 0.6 * k; g.strokeRect(ox + 0.3 * k, oy + 0.3 * k, w - 0.6 * k, h - 0.6 * k);
  }
  function paint(g, vp, n, dy = 0, view = null) {
    if (view) views.set(n, view);
    for (const it of layout(n)) {
      const p = (x, y) => { const q = vp.convertToViewportPoint(x, y); return [q[0], q[1] - dy]; };
      const l = it.line; g.beginPath(); g.moveTo(...p(l[0], l[1])); g.lineTo(...p(l[2], l[3])); g.lineTo(...p(l[4], l[5])); g.strokeStyle = css(LINE); g.lineWidth = 0.7 * vp.scale; g.stroke();
      paintBox(g, it, vp.scale, ...p(it.box[0], it.box[3]));
    }
  }

  // =============== jumping between the two ends ===============
  const q1 = s => container.querySelector(s);
  const inView = r => { const v = container.getBoundingClientRect(); return r.right > v.left + 20 && r.left < v.right - 20 && r.top > v.top - 4 && r.bottom < v.bottom + 4 && r.left > v.left - 4 && r.left < v.right - 60; };
  function bringIn(node) { // scroll only when the other end is off screen (zoomed in)
    if (!node) return; const r = node.getBoundingClientRect(); if (inView(r)) return;
    const v = container.getBoundingClientRect();
    if (r.top < v.top || r.bottom > v.bottom) container.scrollTop += r.top - v.top - v.height / 3;
    if (r.left < v.left || r.left > v.right - 60) container.scrollLeft += r.left - v.left - Math.max(24, v.width - r.width - 40);
  }
  function flash(id) {
    container.querySelectorAll(`.hl[data-id="${id}"], .mn[data-id="${id}"]`).forEach(e => { e.classList.remove('flash'); void e.getBoundingClientRect(); e.classList.add('flash'); });
  }
  function select(id) {
    M.sel = id; if (!id) hideBar();
    container.querySelectorAll('.mn').forEach(g => g.classList.toggle('sel', g.dataset.id === id));
  }
  const byId = id => S.annots.find(a => a.id === id);
  function toPassage(a) { select(a.id); bringIn(q1(`.hl[data-id="${a.id}"]`)); flash(a.id); bar(a); }
  function toNote(a) { select(a.id); bringIn(q1(`.mn[data-id="${a.id}"] .mnBox`)); flash(a.id); bar(a); }

  // =============== the small bar under a selected note ===============
  const barEl = el('div', 'hidden'); barEl.id = 'mnBar'; document.body.appendChild(barEl);
  function hideBar() { barEl.classList.add('hidden'); }
  function bar(a) {
    const it = layout(a.page).find(x => x.a === a), node = q1(`.mn[data-id="${a.id}"] .mnBox`);
    if (!it || !node || M.edit) return hideBar();
    barEl.innerHTML = `<button data-b="edit">Edit</button>${a.text ? `<button data-b="quote" class="${a.mn.quote ? 'on' : ''}" title="Show the highlighted words in the note">Quote</button>` : ''}${it.cut || a.mn.open ? `<button data-b="open">${a.mn.open ? 'Shorten' : 'Show all'}</button>` : ''}${a.mn.y != null ? '<button data-b="auto" title="Put it back beside its passage">Reset place</button>' : ''}<button data-b="hl" title="Colour, define, copy, workspace, delete">Highlight…</button><button data-b="off" title="Take the note off the page. The highlight and its note text stay.">Remove from margin</button>`;
    barEl.classList.remove('hidden');
    requestAnimationFrame(() => {
      const r = node.getBoundingClientRect(), w = barEl.offsetWidth, h = barEl.offsetHeight, v = container.getBoundingClientRect();
      if (r.bottom < v.top || r.top > v.bottom) return hideBar();
      barEl.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left)) + 'px';
      barEl.style.top = (r.bottom + h + 14 > innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6) + 'px';
    });
    barEl.dataset.id = a.id;
  }
  barEl.addEventListener('mousedown', e => e.preventDefault());
  barEl.addEventListener('click', e => {
    const b = e.target.closest('[data-b]')?.dataset.b, a = byId(barEl.dataset.id); if (!b || !a?.mn) return;
    if (b === 'edit') return edit(a);
    if (b === 'hl') { hideBar(); return ctx.showAnnotPop(a); }
    if (b === 'off') return remove(a);
    if (b === 'quote') { a.mn.quote = !a.mn.quote; if (!a.mn.quote && !a.note) { a.mn.quote = true; ctx.status('This note has only its quote. Write something first, or remove it from the margin.'); } }
    if (b === 'open') a.mn.open = !a.mn.open;
    if (b === 'auto') delete a.mn.y;
    ctx.changed(a); ctx.touch([a.page]); bar(a);
  });
  container.addEventListener('scroll', hideBar, { passive: true });
  document.addEventListener('pointerdown', e => { if (M.sel && !e.target.closest?.('#mnBar, .mn, .mnEdit, #pop')) select(null); });

  // =============== pointer: click, double-click, drag up and down ===============
  function wire(svg) {
    const boxOf = e => e.target.closest?.('.mnBox')?.parentNode;
    for (const t of ['mousedown', 'mouseup']) svg.addEventListener(t, e => { if (boxOf(e)) e.stopPropagation(); });
    svg.addEventListener('pointerdown', e => {
      const g = boxOf(e); if (!g || e.button) return;
      const a = byId(g.dataset.id); if (!a) return;
      // with a finger, a note moves only once it is selected, so swiping over the column still scrolls
      if (e.pointerType !== 'mouse' && M.sel !== a.id) return;
      const it = layout(a.page).find(x => x.a === a);
      M.drag = { a, y0: e.clientY, top: it.y, moved: false, id: e.pointerId, svg }; svg.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    svg.addEventListener('pointermove', e => {
      const d = M.drag; if (!d || d.id !== e.pointerId) return;
      const dy = e.clientY - d.y0; if (!d.moved && Math.abs(dy) < 5) return;
      d.moved = true; hideBar();
      const v = views.get(d.a.page), turn = viewer.pagesRotation; if (turn % 360) return; // turned pages: no dragging
      d.a.mn.y = r2(d.top - dy * (v[3] - v[1]) / svg.getBoundingClientRect().height); draw(d.a.page);
    });
    const up = e => {
      const d = M.drag; if (!d || d.id !== e.pointerId) return; M.drag = null;
      M.justDragged = true; setTimeout(() => { M.justDragged = false; }, 60); // the click that follows is this one
      if (!d.moved) { if (e.type === 'pointerup') press(d.a); } else { ctx.changed(d.a); ctx.touch([d.a.page]); select(d.a.id); bar(d.a); }
    };
    svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
    svg.addEventListener('click', e => {
      const g = boxOf(e); if (!g || M.justDragged) return;
      e.stopPropagation(); const a = byId(g.dataset.id); if (a) press(a);
    });
    function press(a) {
      ctx.hidePop();
      const now = performance.now(), twice = M.last?.id === a.id && now - M.last.t < 450; M.last = { id: a.id, t: now };
      if (twice || !contentsOf(a)) edit(a); else toPassage(a);
    }
  }

  // =============== writing ===============
  function placeEditor() {
    const e = M.edit; if (!e) return;
    const a = byId(e.id), it = a && layout(a.page).find(x => x.a === a), pv = viewer.getPageView(e.page - 1);
    if (!it || !pv?.div) return;
    const cw = pv.div.querySelector('.canvasWrapper') || pv.div, vp = pv.viewport;
    const p = vp.convertToViewportPoint(it.box[0], it.box[3]), q = vp.convertToViewportPoint(it.box[2], it.box[1]);
    const k = cw.offsetWidth / vp.width;
    const x = Math.min(p[0], q[0]) * k, y = Math.min(p[1], q[1]) * k, w = Math.abs(q[0] - p[0]) * k;
    if (e.ta.parentNode !== pv.div) { const pos = e.ta.selectionStart; pv.div.appendChild(e.ta); e.ta.focus({ preventScroll: true }); e.ta.setSelectionRange(pos, pos); }
    Object.assign(e.ta.style, { left: cw.offsetLeft + x + 'px', top: cw.offsetTop + y + 'px', width: Math.max(w, 150) + 'px', fontSize: Math.max(12, FS * vp.scale * k) + 'px', background: css(mix(a.color, 0.22)), borderLeftColor: a.color });
    fit();
  }
  const fit = () => { const t = M.edit?.ta; if (t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 4 + 'px'; } };
  function edit(a) {
    finish(); hideBar(); select(a.id);
    const ta = el('textarea', 'mnEdit'); ta.value = a.note || ''; ta.placeholder = 'Write a note…'; ta.rows = 2;
    M.edit = { id: a.id, page: a.page, ta };
    const pv = viewer.getPageView(a.page - 1); if (!pv?.div) { M.edit = null; return; }
    pv.div.appendChild(ta); draw(a.page);
    bringIn(ta);
    ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.addEventListener('input', fit);
    for (const t of ['mousedown', 'mouseup', 'pointerdown', 'click', 'touchend']) ta.addEventListener(t, e => e.stopPropagation());
    ta.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') { ta.value = a.note || ''; finish(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) finish();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); finish(); ctx.save(); }
    });
    // a page redrawn under the editor (zoom) takes focus away without the person leaving it
    ta.addEventListener('blur', () => setTimeout(() => { if (M.edit?.ta === ta && document.activeElement !== ta) finish(); }, 0));
  }
  function finish() {
    const e = M.edit; if (!e) return; M.edit = null;
    const a = byId(e.id), v = e.ta.value.trim(); e.ta.remove(); if (!a) return;
    // left empty: the box keeps the passage itself, as a snippet
    if (!v && a.mn && !a.mn.quote) { a.mn.quote = true; ctx.changed(a); }
    if (v !== (a.note || '')) ctx.setNote(a, v); else ctx.touch([a.page]);
  }

  // put a highlight's note (or its words, as a snippet) in the notes column
  async function add(a, { quote = false, write = false } = {}) {
    if (!(await column())) { ctx.status('This PDF has no blank notes column on the right, so the note stays in the Notes list.'); return false; }
    const page = await S.doc.getPage(a.page), v = page.view; views.set(a.page, v);
    const k = (v[2] - v[0]) / M.col.pageW;
    if (!a.mn) { a.mn = { x: r2(v[0] + M.col.x * k), w: r2(M.col.w * k), quote: !!(quote || (!write && !a.note)) }; }
    else if (quote) a.mn.quote = true;
    ctx.changed(a); ctx.touch([a.page]);
    if (write) edit(a); else select(a.id);
    return true;
  }
  function remove(a) {
    if (a.mnRef) S.removed.push({ pdfRef: a.mnRef, popupRef: '', page: a.page });
    delete a.mn; delete a.mnRef; select(null); ctx.changed(a); ctx.touch([a.page]);
  }

  // =============== reading from and writing to the PDF ===============
  async function chapterOf(n) {
    if (M.chap?.doc !== S.doc) {
      const doc = S.doc, list = [];
      const walk = async (items, path) => {
        for (const it of items || []) {
          const t = (it.title || '').replace(/\s+/g, ' ').trim(), p = [...path, t].filter(Boolean);
          try {
            let d = it.dest; if (typeof d === 'string') d = await doc.getDestination(d);
            const i = Array.isArray(d) ? (typeof d[0] === 'object' ? await doc.getPageIndex(d[0]) : d[0]) : null;
            if (Number.isInteger(i)) list.push({ page: i + 1, title: p.join(' › ') });
          } catch {}
          await walk(it.items, p);
        }
      };
      try { await walk(await doc.getOutline(), []); } catch {}
      M.chap = { doc, list };
    }
    let best = ''; let at = 0;
    for (const c of M.chap.list) if (c.page <= n && c.page >= at) { at = c.page; best = c.title; }
    return best;
  }
  const lit = s => { let o = ''; for (const ch of s) { const c = code(ch); o += c === 40 || c === 41 || c === 92 ? '\\' + ch : c > 126 ? '\\' + c.toString(8).padStart(3, '0') : c < 0 ? '?' : String.fromCharCode(c); } return o; };
  async function jpeg(it) {
    const k = 4, c = document.createElement('canvas'); c.width = Math.round((it.box[2] - it.box[0]) * k); c.height = Math.round((it.box[3] - it.box[1]) * k);
    paintBox(c.getContext('2d'), it, k, 0, 0);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
    return { w: c.width, h: c.height, data: new Uint8Array(await blob.arrayBuffer()) };
  }
  // the annotation-storage value that saves this highlight's note as a FreeText callout (see scripts/patch-worker.mjs)
  async function serialize(a, author) {
    const page = await S.doc.getPage(a.page); views.set(a.page, page.view);
    const it = layout(a.page).find(x => x.a === a); if (!it) return null;
    const b = it.box, l = it.line, m = 2.5, rgb = c => c.join(' ');
    const rect = [Math.min(b[0], l[0], l[2]) - m, Math.min(b[1], l[1]) - m, Math.max(b[2], l[2]) + m, Math.max(b[3], l[1]) + m].map(r2);
    const fill = mix(a.color, 0.22), w = r2(b[2] - b[0]), h = r2(b[3] - b[1]);
    const cs = ['q', `${rgb(LINE)} RG 0.7 w 1 J 1 j`, `${l[0]} ${l[1]} m ${l[2]} ${l[3]} l ${l[4]} ${l[5]} l S`];
    { const r = 1.7, k = r * 0.5523, [x, y] = l; // the dot at the passage
      cs.push(`${rgb(LINE)} rg`, `${r2(x + r)} ${y} m ${r2(x + r)} ${r2(y + k)} ${r2(x + k)} ${r2(y + r)} ${x} ${r2(y + r)} c ${r2(x - k)} ${r2(y + r)} ${r2(x - r)} ${r2(y + k)} ${r2(x - r)} ${y} c ${r2(x - r)} ${r2(y - k)} ${r2(x - k)} ${r2(y - r)} ${x} ${r2(y - r)} c ${r2(x + k)} ${r2(y - r)} ${r2(x + r)} ${r2(y - k)} ${r2(x + r)} ${y} c f`); }
    let image = null;
    if (it.lines.every(ln => plain(ln.s))) {
      cs.push(`${rgb(fill)} rg ${b[0]} ${b[1]} ${w} ${h} re f`, `${rgb(mix(a.color, 1))} rg ${b[0]} ${b[1]} ${BAR} ${h} re f`, `0.6 w ${b[0]} ${b[1]} ${w} ${h} re S`, 'BT');
      it.lines.forEach((ln, i) => cs.push(`${rgb(ln.q ? QUOTE_INK : INK)} rg /${ln.q ? 'HelvO' : 'Helv'} ${FS} Tf 1 0 0 1 ${r2(b[0] + BAR + PAD)} ${r2(b[3] - PAD - FS * 0.88 - i * LH)} Tm (${lit(ln.s)}) Tj`));
      cs.push('ET');
    } else { image = await jpeg(it); cs.push(`q ${w} 0 0 ${h} ${b[0]} ${b[1]} cm /Im0 Do Q`); }
    cs.push('Q');
    return {
      annotationType: pdfjsLib.AnnotationEditorType.FREETEXT, pageIndex: a.page - 1, rect, rotation: 0, color: [20, 20, 26], fontSize: FS,
      value: contentsOf(a), user: author, structTreeParentId: null, popupRef: '',
      lx: { nm: a.id + '-note', id: a.id, quote: a.text || '', chapter: await chapterOf(a.page), content: cs.join('\n'), image, fill, da: `${rgb(LINE)} RG ${rgb(INK)} rg /Helv ${FS} Tf`,
        line: l, rd: [b[0] - rect[0], b[1] - rect[1], rect[2] - b[2], rect[3] - b[3]].map(r2), box: b, rects: a.rects.flat(), hl: mix(a.color, 1), open: !!a.mn.open, showQuote: !!a.mn.quote, pinned: a.mn.y != null },
    };
  }
  const near = (p, q, t = 1.5) => !!p && !!q && p.length === q.length && p.every((v, i) => Math.abs(v - q[i]) < t);
  const sameHl = (a, x) => near(x.lxNote.hl, mix(a.color, 1), 0.03);
  // does the note in the file (x) still show what the app would write now?
  function fresh(a, x, it) {
    const L = x.lxNote;
    return !!it && (x.contentsObj?.str || '').replace(/\r\n?/g, '\n') === contentsOf(a) && near(L.box, it.box) && L.open === !!a.mn.open && L.showQuote === !!a.mn.quote && L.pinned === (a.mn.y != null) && sameHl(a, x);
  }
  // After a page's highlights were read: match its margin notes to them. Edits made in another PDF app are taken over.
  // Returns true when something changed that belongs in the notes file.
  function read(n, anns, view) {
    views.set(n, view);
    const notes = anns.filter(x => x.lxNote), gone = new Set(S.removed.map(r => r.pdfRef)); let ch = false;
    for (const x of notes) {
      if (gone.has(x.id)) continue;
      const L = x.lxNote, box = L.box?.length === 4 ? L.box : null; if (!box) continue;
      const str = (x.contentsObj?.str || '').replace(/\r\n?/g, '\n');
      let a = S.annots.find(y => y.id === L.id && y.page === n);
      if (!a) { // its highlight was deleted elsewhere (or never came along): the note keeps enough to bring the passage back
        if (!L.rects?.length || L.rects.length % 4) continue;
        const rects = []; for (let i = 0; i < L.rects.length; i += 4) rects.push(L.rects.slice(i, i + 4));
        const hex = '#' + (L.hl || [1, 0.95, 0.46]).map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
        a = { id: L.id || ctx.newId(), page: n, rects, color: hex, text: L.quote, note: '', author: '', created: new Date().toISOString(), modified: '', pdfRef: null, popupRef: null, origin: 'app', synced: false };
        S.annots.push(a); ch = true; a.note = stripQuote(L, L.written);
      }
      const wrote = stripQuote(L, L.written);
      if (!a.mn) { a.mn = { x: box[0], w: r2(box[2] - box[0]), quote: L.showQuote }; if (L.open) a.mn.open = true; if (L.pinned) a.mn.y = box[3]; if (L.quote) a.text = L.quote; ch = true; }
      if (str !== L.written.replace(/\r\n?/g, '\n') && (a.note || '') === wrote) { a.note = stripQuote(L, str); if (L.showQuote && !str.startsWith('“' + L.quote.trim())) a.mn.quote = false; a.synced = false; ch = true; }
      // moved in another app: the annotation's own box differs from the one we wrote
      const rd = x.lxNote.rd, now = rd?.length === 4 ? [x.rect[0] + rd[0], x.rect[1] + rd[1], x.rect[2] - rd[2], x.rect[3] - rd[3]] : null;
      if (now && !near(now, box, 2) && now[2] - now[0] > 40) { a.mn.x = r2(now[0]); a.mn.w = r2(now[2] - now[0]); a.mn.y = r2(now[3]); a.synced = false; ch = true; }
      if (a.mnRef !== x.id) { a.mnRef = x.id; ch = true; }
      a._mn = x;
    }
    const ids = new Set(notes.map(x => x.id));
    for (const a of notesOn(n)) if (a.mnRef && !ids.has(a.mnRef)) { a.mnRef = null; a._mn = null; ch = true; }
    check(n);
    return ch;
  }
  const stripQuote = (L, s) => { s = (s || '').replace(/\r\n?/g, '\n'); const q = `“${(L.quote || '').trim()}”`; return L.showQuote && s.startsWith(q) ? s.slice(q.length).replace(/^\n/, '') : s; };
  // a note that had to move (or shrink) because a neighbour changed must be written again too
  function check(n) {
    if (!S.scanned.has(n) && !notesOn(n).some(a => a._mn)) return;
    const its = notesOn(n).length ? layout(n) : [];
    for (const it of its) if (it.a.synced && !(it.a._mn && it.a._mn.id === it.a.mnRef && fresh(it.a, it.a._mn, it))) it.a.synced = false;
  }

  $('#btnNotesCol').onclick = () => {
    S.settings.notesColumn = !on(); ctx.api.settingsSet({ notesColumn: S.settings.notesColumn }); label();
    ctx.status(on() ? (M.col ? 'New notes go in the PDF’s notes column.' : 'New notes will go in the notes column of PDFs that have a blank right side.') : 'New notes no longer go in the PDF’s notes column. Notes already there stay.');
  };
  addEventListener('resize', hideBar);
  label();
  return {
    draw, paint, column, ready, add, remove, edit, toNote, toPassage, serialize, read, check, layout, hideBar, contentsOf,
    docChanged() { finishQuiet(); views.clear(); M.sel = null; hideBar(); if (M.path === S.path && M.col && M.doc !== S.doc) { M.doc = S.doc; M.colP = Promise.resolve(M.col); } else setTimeout(() => { M.col = null; column(); label(); }, 300); },
    finish, isEditing: () => !!M.edit,
  };
  function finishQuiet() { if (M.edit) { M.edit.ta.remove(); M.edit = null; } }
}
