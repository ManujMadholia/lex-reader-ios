// Lex Reader — renderer. PDF.js viewer + highlights/notes + law dictionary popup.
// iOS build: same UI as the Windows app, with window.api provided by ios-bridge.js.
import * as pdfjsLib from './pdfjs/build/pdf.mjs';
const BASE = new URL('./', location.href).href;
globalThis.pdfjsLib = pdfjsLib;
const { EventBus, PDFViewer, PDFLinkService, PDFFindController, LinkTarget } = await import('./pdfjs/web/pdf_viewer.mjs');

pdfjsLib.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.lex.mjs';
const api = window.api;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#fff176', '#a5d6a7', '#90caf9', '#f8bbd0', '#ffcc80'];
const EDITOR_PREFIX = 'pdfjs_internal_editor_';
let LX = null; // collapse, link lines, margin comments (liquid.js)
let MN = null; // notes in the PDF's own notes column (margin.js)
let HOME = null; // projects home (home.js)
let GD = null; // Google Drive (drive.js)
let WS = null; // workspace (set up near the end, see workspace.js)

// ---------------- state ----------------
const S = {
  path: null, info: null, doc: null, loadToken: 0,
  annots: [], removed: [], scanned: new Set(),
  settings: {}, color: COLORS[0], dictOk: false, sidecarFile: null,
};

// ---------------- viewer setup ----------------
const container = $('#viewerContainer');
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
const findController = new PDFFindController({ eventBus, linkService });
const l10n = {
  getLanguage: () => 'en-US', getDirection: () => 'ltr', get: async () => '', translate: async () => {}, translateOnce: async () => {},
  pause() {}, resume() {}, destroy: async () => {},
};
const viewer = new PDFViewer({
  container, eventBus, linkService, findController, l10n,
  textLayerMode: 1,
  annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS,
  annotationEditorMode: pdfjsLib.AnnotationEditorType.DISABLE,
  removePageBorders: false,
});
linkService.setViewer(viewer);

// ---------------- small UI helpers ----------------
function status(t) { $('#statusText').textContent = t; }
function busy(t) { $('#busyCancel').classList.add('hidden'); $('#busyText').textContent = t; $('#busy').classList.toggle('hidden', !t); }
function modal(html, onReady) {
  return new Promise(resolve => {
    $('#modalBody').innerHTML = html; $('#modal').classList.remove('hidden');
    const done = v => { $('#modal').classList.add('hidden'); resolve(v); };
    onReady?.($('#modalBody'), done);
  });
}
function askPassword(reason) {
  return modal(`<b>${reason === 2 ? 'Wrong password. Try again.' : 'This PDF is password protected.'}</b>
    <input id="pw" type="password" placeholder="Password"><div class="row"><button id="pwCancel">Cancel</button><button id="pwOk" class="primary">Open</button></div>`,
  (el, done) => {
    const i = el.querySelector('#pw'); i.focus();
    el.querySelector('#pwOk').onclick = () => done(i.value);
    el.querySelector('#pwCancel').onclick = () => done(null);
    i.onkeydown = e => { if (e.key === 'Enter') done(i.value); if (e.key === 'Escape') done(null); };
  });
}
function alertBox(msg) {
  return modal(`<div style="white-space:pre-wrap;max-width:520px">${esc(msg)}</div><div class="row"><button id="okB" class="primary">OK</button></div>`,
    (el, done) => { const b = el.querySelector('#okB'); b.focus(); b.onclick = () => done(); });
}
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const hexToRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const rgbToHex = c => '#' + Array.from(c).slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
const colorClose = (a, b) => { const x = hexToRgb(a), y = hexToRgb(b); return Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) + Math.abs(x[2] - y[2]) < 8; };

// ---------------- open / close documents ----------------
function rangeTransport(info) {
  const t = new pdfjsLib.PDFDataRangeTransport(info.size, new Uint8Array(0));
  const v = Date.now();
  t.requestDataRange = (begin, end) => {
    fetch(info.url + '?v=' + v, { headers: { Range: `bytes=${begin}-${Math.min(end, info.size) - 1}` } })
      .then(r => r.arrayBuffer())
      .then(b => t.onDataRange(begin, new Uint8Array(b)))
      .catch(e => status('Read error: ' + e.message));
  };
  return t;
}
async function openFile(path, { keepView = false, page = null } = {}) {
  const token = ++S.loadToken;
  hidePop();
  let info;
  try { info = await api.fileInfo(path); } catch (e) {
    if (token === S.loadToken) busy('');
    if (e.code === 'cancelled') { status('Download cancelled'); return; }
    if (e.code === 'signin') { if (await GD.signIn()) return openFile(path, { keepView, page }); return; }
    await alertBox('Could not open file:\n' + api.displayName(path) + '\n\n' + e.message); return;
  }
  if (token !== S.loadToken) return;   // another PDF was opened during the download
  const prevView = keepView && S.doc ? { scale: viewer.currentScaleValue, top: container.scrollTop, left: container.scrollLeft } : null;
  busy(keepView ? 'Reloading…' : 'Opening ' + info.name + '…');
  const task = pdfjsLib.getDocument({
    range: rangeTransport(info),
    cMapUrl: BASE + 'pdfjs/cmaps/', cMapPacked: true,
    standardFontDataUrl: BASE + 'pdfjs/standard_fonts/',
    wasmUrl: BASE + 'pdfjs/wasm/', iccUrl: BASE + 'pdfjs/iccs/',
    rangeChunkSize: 1 << 20, disableAutoFetch: true, isEvalSupported: false, enableXfa: false,
  });
  task.onPassword = async (cb, reason) => { busy(''); const pw = await askPassword(reason); if (pw === null) task.destroy(); else { busy('Opening…'); cb(pw); } };
  let doc;
  try { doc = await task.promise; }
  catch (e) { busy(''); if (token === S.loadToken && !/destroy/i.test(e.message)) await alertBox('Could not open this PDF.\n\n' + e.message); return; }
  if (token !== S.loadToken) { doc.destroy(); return; }
  const old = S.doc;
  const samePath = S.path === path;
  S.doc = doc; S.path = path; S.info = info; GD?.draw();
  if (!samePath) S.repoSynced = false;
  api.currentFile(path);
  S.scanned = new Set();
  if (!samePath || !keepView) {
    S.annots = []; S.removed = [];
    const r = await api.notesRead(path);
    if (r.data) { S.annots = (r.data.annotations || []).map(a => ({ ...a, synced: false })); S.removed = r.data.removed || []; }
    S.sidecarFile = r.file || null;
  }
  viewer.setDocument(doc);
  LX?.docChanged(); MN?.docChanged();
  linkService.setDocument(doc, null);
  $('#welcome').classList.add('hidden'); HOME?.hide();
  $('#pageCount').textContent = '/ ' + doc.numPages;
  document.title = info.name + ' — Lex Reader';
  busy('');
  eventBus.on('pagesinit', function once() {
    eventBus.off('pagesinit', once);
    if (prevView) {
      viewer.currentScaleValue = prevView.scale;
      container.scrollTop = prevView.top; container.scrollLeft = prevView.left;
    } else {
      const pos = S.settings.positions?.[path];
      viewer.currentScaleValue = pos?.scale || 'auto';
      const want = page || pos?.page;
      if (want > 1 && want <= doc.numPages) viewer.currentPageNumber = want;
    }
  });
  if (!keepView) { api.recentAdd(path).then(r => { S.settings.recent = r; }); buildThumbs(); buildOutline(); }
  else refreshThumbsDoc();
  renderNotes(); updateDirty();
  if (S.annots.length) syncRepo();
  startBackgroundScan(token);
  if (old) setTimeout(() => { try { (old.destroy ? old.destroy() : old.loadingTask?.destroy()); } catch {} }, 1000);
  status(`${info.name} — ${doc.numPages} pages`); updateTitle();
  renderProjectBar();
  $('#btnAddProj').classList.toggle('hidden', !!projDocOf(S.path));
  if (S.project && S.notesMode === 'project') renderProjectNotes();
  container.focus();
}
async function openFromDrive() { const [f] = await GD.browse(); if (f) openFile(f.id); }
// Google Drive has a newer version than the one this iPad's saved copy came from: start from that version,
// put the highlights and notes that it lacks into it, and upload the result.
async function combineWithDrive(path) {
  busy('Combining…');
  try {
    // the notes file is the source: bring it up to date first
    await api.notesWrite(path, sidecarData());
    await api.driveTakeRemote(path);
  } catch (e) { busy(''); await alertBox('Could not combine the two versions. Nothing was changed.\n\n' + e.message); return; }
  if (S.path === path) S.path = null;    // read the notes file again
  await openFile(path);
  if (S.path !== path) return;
  for (const a of S.annots) a.assumeSynced = false;
  for (const n of new Set(S.annots.map(a => a.page))) await scanPage(n);
  await saveToPdf();
}
async function chooseAndOpen() {
  await GD.refresh();
  if (GD.status.signedIn) {
    const w = await modal(`<div style="min-width:min(380px,86vw)"><b>Open a PDF from</b><div class="gdFrom"><button data-w="drive" class="primary">Google Drive</button>${S.settings.books?.id ? `<button data-w="books">Books folder: ${esc(S.settings.books.name)}</button>` : ''}<button data-w="files">Files app</button></div><div class="row"><button data-w="">Cancel</button></div></div>`,
      (el, done) => el.querySelectorAll('[data-w]').forEach(b => b.onclick = () => done(b.dataset.w)));
    if (w === 'drive') return openFromDrive();
    if (w === 'books') return browseBooks('');
    if (w === 'files') return pickFromFiles();
    return;
  }
  if (S.settings.books?.id) return browseBooks('');
  const files = await api.openDialog();
  if (files.length) openFile(files[files.length - 1]);
}
async function pickFromFiles() {
  const files = await api.openDialog();
  if (files.length) openFile(files[files.length - 1]);
}
// Books folder: a folder from the Files app (iCloud Drive, On My iPhone, or a provider that allows folders).
// PDFs opened from it keep their notes file next to them, like on Windows.
async function browseBooks(rel) {
  let items;
  try { items = await api.booksList(rel); }
  catch (e) { await alertBox('Could not read the books folder:\n' + e.message); return; }
  items.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
  const r = await modal(`<div class="browser"><div class="row" style="justify-content:space-between;margin:0 0 8px">
      <b>${esc(S.settings.books.name)}${rel ? ' / ' + esc(rel) : ''}</b><button id="bxClose">Close</button></div>
    <div class="blist">${rel ? '<a data-up="1">⬑ Up</a>' : ''}${items.map(i => `<a data-name="${esc(i.name)}" data-dir="${i.dir ? 1 : 0}">${i.dir ? '📁 ' : ''}${esc(i.name)}${i.dir ? '' : `<small>${(i.size / 1048576).toFixed(1)} MB</small>`}</a>`).join('') || '<p class="muted small">No PDFs here.</p>'}</div>
    <div class="row" style="justify-content:space-between"><button id="bxFiles">Other file (Files app)…</button><button id="bxChange">Change books folder…</button></div></div>`,
  (el, done) => {
    el.querySelector('#bxClose').onclick = () => done(null);
    el.querySelector('#bxFiles').onclick = () => done({ files: true });
    el.querySelector('#bxChange').onclick = () => done({ change: true });
    el.querySelectorAll('.blist a').forEach(a => a.onclick = () => done(a.dataset.up ? { dir: parent } : { [a.dataset.dir === '1' ? 'dir' : 'file']: (rel ? rel + '/' : '') + a.dataset.name }));
  });
  if (!r) return;
  if (r.files) return pickFromFiles();
  if (r.change) { if (await api.booksFolderChoose()) return browseBooks(''); return; }
  if (r.dir !== undefined) return browseBooks(r.dir);
  if (r.file) openFile(api.booksDocId(r.file));
}
async function setBooksFolder() {
  const b = await api.booksFolderChoose();
  if (b) { S.settings.books = b; browseBooks(''); }
}

// ---------------- viewer events ----------------
eventBus.on('pagechanging', e => {
  $('#pageInput').value = e.pageNumber;
  markCurrentThumb(e.pageNumber);
  markCurrentNotes(e.pageNumber);
  savePosition();
});
eventBus.on('updateviewarea', () => LX?.redraw());
eventBus.on('scalechanging', e => {
  const sel = $('#zoomSelect');
  const v = String(e.presetValue || e.scale);
  if ([...sel.options].some(o => o.value === v && !o.hidden)) sel.value = v;
  else { const c = sel.querySelector('option[value=custom]'); c.textContent = Math.round(e.scale * 100) + '%'; sel.value = 'custom'; }
  savePosition();
});
eventBus.on('pagesloaded', () => { $('#pageInput').value = viewer.currentPageNumber; });
eventBus.on('pagerendered', e => { drawOverlay(e.pageNumber); scanPage(e.pageNumber); });
eventBus.on('textlayerrendered', e => drawOverlay(e.pageNumber));
eventBus.on('updatefindmatchescount', e => showFindCount(e.matchesCount));
eventBus.on('updatefindcontrolstate', e => {
  if (e.state === 1) { $('#findCount').textContent = 'Not found'; return; }
  showFindCount(e.matchesCount);
});
function showFindCount(m) { if (m) $('#findCount').textContent = m.total ? `${m.current} of ${m.total}` : ''; }
const savePosition = debounce(() => {
  if (S.path) api.positionSet(S.path, { page: viewer.currentPageNumber, scale: viewer.currentScaleValue });
}, 800);

// ---------------- thumbnails ----------------
let thumbObserver = null, thumbQueue = [], thumbBusy = 0;
function buildThumbs() {
  const box = $('#thumbs'); box.innerHTML = '';
  thumbObserver?.disconnect(); thumbQueue = [];
  const n = S.doc.numPages;
  thumbObserver = new IntersectionObserver(entries => {
    for (const en of entries) if (en.isIntersecting && !en.target.dataset.done) { en.target.dataset.done = '1'; thumbQueue.push(en.target); }
    pumpThumbs();
  }, { root: $('#tab-thumbs'), rootMargin: '300px' });
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= n; i++) {
    const d = document.createElement('div');
    d.className = 'thumb'; d.dataset.page = i;
    d.innerHTML = `<div class="tbox" style="height:170px"></div><div>${i}</div>`;
    d.onclick = () => { viewer.currentPageNumber = i; closeOverlays(); };
    frag.appendChild(d);
  }
  box.appendChild(frag);
  box.querySelectorAll('.thumb').forEach(t => thumbObserver.observe(t));
}
function refreshThumbsDoc() { /* same pages after a save; existing thumbnails stay valid */ }
async function pumpThumbs() {
  if (thumbBusy >= 2 || !thumbQueue.length) return;
  const el = thumbQueue.shift(); thumbBusy++;
  const doc = S.doc;
  try {
    const page = await doc.getPage(+el.dataset.page);
    const vp0 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 260 / vp0.width });
    const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    await page.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
    if (doc === S.doc) { const b = el.querySelector('.tbox'); b.style.height = ''; b.innerHTML = ''; b.appendChild(c); }
  } catch {}
  thumbBusy--; pumpThumbs();
}
function markCurrentThumb(n) {
  document.querySelectorAll('.thumb.current').forEach(t => t.classList.remove('current'));
  const t = document.querySelector(`.thumb[data-page="${n}"]`);
  if (t) { t.classList.add('current'); if (!$('#tab-thumbs').classList.contains('hidden')) t.scrollIntoView({ block: 'nearest' }); }
}

// ---------------- outline ----------------
async function buildOutline() {
  const box = $('#outline');
  const outline = await S.doc.getOutline().catch(() => null);
  if (!outline?.length) { box.innerHTML = '<p class="muted" style="padding:8px">No table of contents in this PDF.</p>'; return; }
  const mk = (items, depth) => {
    const ul = document.createElement('ul');
    for (const it of items) {
      const li = document.createElement('li');
      const row = document.createElement('div');
      const tw = document.createElement('span'); tw.className = 'tw';
      const a = document.createElement('a'); a.textContent = it.title || '(untitled)';
      a.onclick = () => { if (it.dest) { linkService.goToDestination(it.dest); closeOverlays(); } else if (it.url) window.open(it.url); };
      row.append(tw, a); li.appendChild(row);
      if (it.items?.length) {
        const sub = mk(it.items, depth + 1);
        const open = depth < 1 && items.length < 40;
        sub.classList.toggle('hidden', !open); tw.textContent = open ? '▾' : '▸';
        tw.onclick = () => { sub.classList.toggle('hidden'); tw.textContent = sub.classList.contains('hidden') ? '▸' : '▾'; };
        li.appendChild(sub);
      }
      ul.appendChild(li);
    }
    return ul;
  };
  box.innerHTML = ''; box.appendChild(mk(outline, 0));
}

// ---------------- annotations: geometry ----------------
function pageViewOf(n) { return viewer.getPageView(n - 1); }
function pageBox(pv) { return (pv.div.querySelector('.textLayer') || pv.div.querySelector('.canvasWrapper') || pv.div).getBoundingClientRect(); }
function textRectsOfRange(range) {
  const out = [];
  const root = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentNode;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = w.nextNode())) {
    if (!range.intersectsNode(n) || !n.parentElement?.closest('.textLayer')) continue;
    const r = document.createRange(); r.selectNodeContents(n);
    if (n === range.startContainer) r.setStart(n, range.startOffset);
    if (n === range.endContainer) r.setEnd(n, range.endOffset);
    for (const cr of r.getClientRects()) if (cr.width > 0.5 && cr.height > 0.5) out.push(cr);
  }
  return out;
}
// Returns [{page, rects:[[x1,y1,x2,y2]...] in PDF user space}]
function selectionToPageRects(sel) {
  if (!sel || sel.isCollapsed || !sel.rangeCount) return [];
  const byPage = new Map();
  const range = sel.getRangeAt(0);
  const pages = [];
  for (let i = 0; i < viewer.pagesCount; i++) {
    const pv = viewer.getPageView(i);
    if (pv?.div && pv.viewport && range.intersectsNode(pv.div)) pages.push(pv);
  }
  for (const cr of textRectsOfRange(range)) {
    const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
    const pv = pages.find(p => { const b = p.div.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
    if (!pv) continue;
    const box = pageBox(pv), vp = pv.viewport;
    const sx = vp.width / box.width, sy = vp.height / box.height;
    const p1 = vp.convertToPdfPoint((cr.left - box.left) * sx, (cr.top - box.top) * sy);
    const p2 = vp.convertToPdfPoint((cr.right - box.left) * sx, (cr.bottom - box.top) * sy);
    const r = [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1])];
    const n = pv.id;
    if (!byPage.has(n)) byPage.set(n, []);
    byPage.get(n).push(r);
  }
  return [...byPage.entries()].map(([page, rs]) => ({ page, rects: mergeRects(rs) }));
}
// rs arrive in reading order (PDF user space, y up). Scanned books with an OCR layer have
// one box per word, boxes taller than the line spacing and lines that drift on skewed scans,
// so: split into lines by reading order, trim boxes where two lines overlap, and join words
// only along the same line.
function mergeRects(rs) {
  rs = rs.map(r => r.slice());
  const lines = []; let cur = null, prev = null;
  for (const r of rs) {
    const h = r[3] - r[1], cy = (r[1] + r[3]) / 2;
    const newLine = !prev || r[0] < prev[0] - h * 0.5 || Math.abs(cy - (prev[1] + prev[3]) / 2) > Math.max(h, prev[3] - prev[1]) * 0.8;
    if (newLine) lines.push(cur = []);
    cur.push(r); prev = r;
  }
  // trim vertical overlap between boxes of different lines that sit over each other
  const all = lines.flatMap((l, i) => l.map(r => ({ r, i, cy: (r[1] + r[3]) / 2 })));
  const cuts = all.map(o => o.r.slice());
  for (let a = 0; a < all.length; a++) for (let b = 0; b < all.length; b++) {
    const A = all[a], B = all[b];
    if (A.i === B.i || A.cy <= B.cy) continue; // A is above B
    if (Math.min(A.r[2], B.r[2]) - Math.max(A.r[0], B.r[0]) <= 0) continue;
    if (A.r[1] >= B.r[3]) continue;
    const mid = (A.cy + B.cy) / 2;
    cuts[a][1] = Math.max(cuts[a][1], mid);
    cuts[b][3] = Math.min(cuts[b][3], mid);
  }
  if (lines.length > 2) { // edge lines have no neighbour to trim against: cap them at the typical trimmed height
    const hs = cuts.map(r => r[3] - r[1]).sort((x, y) => x - y), med = hs[hs.length >> 1];
    for (const r of cuts) if (r[3] - r[1] > med * 1.05) { const c = (r[1] + r[3]) / 2; r[1] = c - med / 2; r[3] = c + med / 2; }
  }
  const out = []; let k = 0;
  for (const l of lines) {
    let run = null;
    for (let j = 0; j < l.length; j++, k++) {
      const r = cuts[k], h = r[3] - r[1];
      if (run) {
        const rh = run[3] - run[1];
        const vOverlap = Math.min(run[3], r[3]) - Math.max(run[1], r[1]);
        const sameBand = vOverlap > 0.75 * Math.min(h, rh) && Math.abs((run[1] + run[3]) / 2 - (r[1] + r[3]) / 2) < 0.2 * Math.min(h, rh);
        const uh = Math.max(run[3], r[3]) - Math.min(run[1], r[1]);
        if (sameBand && uh <= 1.15 * Math.max(h, rh) && r[0] <= run[2] + h * 1.2) { run[0] = Math.min(run[0], r[0]); run[1] = Math.min(run[1], r[1]); run[2] = Math.max(run[2], r[2]); run[3] = Math.max(run[3], r[3]); continue; }
        out.push(run);
      }
      run = r.slice();
    }
    if (run) out.push(run);
  }
  return out.filter((r, i) => !out.some((o, j) => j !== i && o[0] <= r[0] + .1 && o[1] <= r[1] + .1 && o[2] >= r[2] - .1 && o[3] >= r[3] - .1 && !(j > i && o[0] === r[0] && o[1] === r[1] && o[2] === r[2] && o[3] === r[3])))
    .map(r => r.map(v => Math.round(v * 100) / 100));
}
function quadsToRects(q) {
  const out = [];
  for (let i = 0; i + 7 < q.length; i += 8) {
    const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]], ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]];
    out.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(v => Math.round(v * 100) / 100));
  }
  return out;
}
function rectsMatch(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((r, i) => r.every((v, k) => Math.abs(v - b[i][k]) < 0.75));
}

// ---------------- annotations: model ----------------
const originOf = a => a.origin || (a.imported ? 'pdf' : 'app');
const listed = a => S.settings.showPdfHighlights || originOf(a) === 'app';
function newId() { return crypto.randomUUID(); }
function annotsOnPage(n) { return S.annots.filter(a => a.page === n); }
function hasUnsaved() { return S.removed.length > 0 || S.annots.some(a => !a.synced && !(a.pdfRef && !S.scanned.has(a.page) && a.assumeSynced)); }
function changed(a) { a.modified = new Date().toISOString(); a.synced = false; a.assumeSynced = false; }
const sidecarData = () => ({
  app: 'Lex Reader', format: 1, pdf: S.info?.name, pdfSize: S.info?.size, updated: new Date().toISOString(),
  annotations: S.annots.map(({ synced, assumeSynced, _mn, ...a }) => a), removed: S.removed,
});
const writeSidecar = debounce(async () => {
  if (!S.path) return;
  const data = sidecarData();
  try { const r = await api.notesWrite(S.path, data); S.sidecarFile = r.file; } catch (e) { status('Could not write notes file: ' + e.message); }
  syncRepo();
}, 400);
function touch(pages) {
  [...new Set(pages)].forEach(n => { MN?.check(n); drawOverlay(n); });
  LX?.annotsChanged();
  renderNotes(); updateDirty(); writeSidecar();
}
function updateDirty() {
  const d = hasUnsaved();
  $('#btnSave').disabled = !d || !S.doc;
  const ss = $('#saveState');
  ss.textContent = !S.doc ? '' : d ? '● Highlights not yet written into the PDF (Ctrl+S)' : (S.annots.length ? 'All highlights saved in the PDF' : '');
  ss.classList.toggle('dirty', d);
  api.setDirty(d);
  document.title = (S.info ? (d ? '• ' : '') + S.info.name + ' — ' : '') + 'Lex Reader';
}
// "The art of statistics _ how to learn from data -- David Spiegelhalter -- … -- isbn13 … -- Anna's Archive.pdf"
// → "The art of statistics: how to learn from data". The full file name stays in tooltips.
function bookTitle(name) {
  let t = String(name || '').replace(/\.pdf$/i, '');
  t = t.split(/\s+--\s+/)[0].replace(/\s+_\s+/g, ': ').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length > 70) t = t.slice(0, 68).replace(/\s+\S*$/, '') + '…';
  return t ? t[0].toUpperCase() + t.slice(1) : String(name || '');
}
// a selection that starts or ends inside a word grows to take the whole word (finger selections on iPad are rough)
const WORDCH = /[\p{L}\p{N}'’\-]/u;
function snapToWords(sel) {
  if (!sel.rangeCount || sel.isCollapsed) return;
  const r = sel.getRangeAt(0).cloneRange();
  const sc = r.startContainer, ec = r.endContainer;
  if (sc.nodeType === 3) { let o = r.startOffset; const t = sc.data; while (o > 0 && WORDCH.test(t[o - 1]) && WORDCH.test(t[o] || ' ')) o--; r.setStart(sc, o); }
  if (ec.nodeType === 3) { let o = r.endOffset; const t = ec.data; while (o < t.length && WORDCH.test(t[o]) && o > 0 && WORDCH.test(t[o - 1])) o++; r.setEnd(ec, o); }
  sel.removeAllRanges(); sel.addRange(r);
}
function createFromSelection(color, withNote) {
  const sel = getSelection();
  snapToWords(sel);
  const parts = selectionToPageRects(sel);
  if (!parts.length) return null;
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  const group = parts.length > 1 ? newId() : undefined;
  const now = new Date().toISOString();
  const made = parts.filter(p => p.rects.length).map(p => ({
    id: newId(), page: p.page, rects: p.rects, color: color || S.color, text, note: '', group,
    author: S.settings.author || '', created: now, modified: now, pdfRef: null, popupRef: null, synced: false, origin: 'app',
  }));
  S.annots.push(...made);
  sel.removeAllRanges();
  touch(made.map(a => a.page));
  return made[0];
}
function deleteAnnot(a) {
  const group = a.group ? S.annots.filter(x => x.group === a.group) : [a];
  for (const x of group) {
    if (x.pdfRef) S.removed.push({ pdfRef: x.pdfRef, popupRef: x.popupRef || '', page: x.page });
    if (x.mnRef) S.removed.push({ pdfRef: x.mnRef, popupRef: '', page: x.page });
    S.annots = S.annots.filter(y => y !== x);
  }
  hidePop();
  touch(group.map(x => x.page));
}

// ---------------- overlay drawing ----------------
function drawOverlay(n) {
  const pv = pageViewOf(n);
  if (!pv?.div || !pv.viewport) return;
  MN?.draw(n);
  let layer = pv.div.querySelector(':scope > .hl-layer');
  const list = annotsOnPage(n);
  if (!list.length) { layer?.remove(); return; }
  if (!layer) { layer = document.createElement('div'); layer.className = 'hl-layer'; pv.div.appendChild(layer); }
  // position the layer exactly over the page content (inside the border)
  const tl = pv.div.querySelector('.canvasWrapper');
  if (tl) { layer.style.inset = 'auto'; layer.style.left = tl.offsetLeft + 'px'; layer.style.top = tl.offsetTop + 'px'; layer.style.width = tl.offsetWidth + 'px'; layer.style.height = tl.offsetHeight + 'px'; }
  const vp = pv.viewport;
  let html = '';
  for (const a of list) {
    const inPdf = a.synced || (a.pdfRef && !S.scanned.has(n) && a.assumeSynced);
    a.rects.forEach((r, i) => {
      const v = [...vp.convertToViewportPoint(r[0], r[1]), ...vp.convertToViewportPoint(r[2], r[3])];
      const x = Math.min(v[0], v[2]) / vp.width * 100, y = Math.min(v[1], v[3]) / vp.height * 100;
      const w = Math.abs(v[2] - v[0]) / vp.width * 100, h = Math.abs(v[3] - v[1]) / vp.height * 100;
      html += `<div class="hl${inPdf ? ' saved' : ''}${i === 0 && WS?.cardFor(a.id) ? ' linked' : ''}" data-id="${a.id}" style="left:${x}%;top:${y}%;width:${w}%;height:${h}%;background:${a.color}"></div>`;
      if (i === 0 && a.note && !a.mn) html += `<div class="notepin" title="${esc(a.note.slice(0, 200))}" style="left:${x + w}%;top:${y}%"></div>`;
    });
  }
  layer.innerHTML = html;
  LX?.redraw();
}
function redrawAll() { for (let i = 1; i <= (S.doc?.numPages || 0); i++) drawOverlay(i); }

// ---------------- read highlights already in the PDF ----------------
async function pageText(page) {
  try { return (await page.getTextContent()).items; } catch { return []; }
}
function textUnderRects(items, rects) {
  const parts = [];
  for (const r of rects) {
    for (const it of items) {
      if (!it.str) continue;
      const x = it.transform[4], y = it.transform[5], w = it.width, h = it.height || Math.abs(it.transform[3]);
      const vo = Math.min(y + h, r[3]) - Math.max(y, r[1]);
      if (vo < 0.5 * Math.min(h, r[3] - r[1]) || w <= 0) continue;
      const s = Math.max(x, r[0]), e = Math.min(x + w, r[2]);
      if (e - s <= 0) continue;
      const n = it.str.length;
      parts.push(it.str.slice(Math.floor((s - x) / w * n), Math.ceil((e - x) / w * n)));
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}
const scanning = new Map();
async function scanPage(n) {
  if (!S.doc || S.scanned.has(n)) return;
  if (scanning.has(n)) return scanning.get(n);
  const doc = S.doc;
  const p = (async () => {
    let page, anns;
    try { page = await doc.getPage(n); anns = await page.getAnnotations({ intent: 'display' }); } catch { return; }
    if (doc !== S.doc) return;
    const hls = anns.filter(x => x.annotationType === pdfjsLib.AnnotationType.HIGHLIGHT && x.quadPoints);
    const removedRefs = new Set(S.removed.map(r => r.pdfRef));
    const claimed = new Set();
    const mine = annotsOnPage(n);
    let items = null, changedAny = false;
    for (const a of mine) {
      let h = hls.find(x => x.lxNM && x.lxNM === a.id && !claimed.has(x.id) && !removedRefs.has(x.id) && rectsMatch(quadsToRects(x.quadPoints), a.rects));
      if (!h) h = a.pdfRef && hls.find(x => x.id === a.pdfRef && !claimed.has(x.id) && rectsMatch(quadsToRects(x.quadPoints), a.rects));
      if (!h) h = hls.find(x => !claimed.has(x.id) && !removedRefs.has(x.id) && rectsMatch(quadsToRects(x.quadPoints), a.rects));
      if (h) {
        claimed.add(h.id);
        a.pdfRef = h.id; a.popupRef = h.popupRef || null;
        const pdfNote = h.contentsObj?.str || '';
        a.synced = colorClose(rgbToHex(h.color || [255, 255, 0]), a.color) && pdfNote === (a.note || '');
      } else { if (a.pdfRef) changedAny = true; a.pdfRef = null; a.popupRef = null; a.synced = false; }
      a.assumeSynced = false;
    }
    for (const h of hls) {
      if (claimed.has(h.id) || removedRefs.has(h.id)) continue;
      items ??= await pageText(page);
      const rects = quadsToRects(h.quadPoints);
      // a highlight Lex Reader wrote into the PDF carries the author "<name> · Lex Reader" (shared format, PROJECTS.md)
      const t = h.titleObj?.str || '', ours = /Lex Reader\s*$/.test(t);
      S.annots.push({
        id: h.lxNM && !S.annots.some(x => x.id === h.lxNM) ? h.lxNM : newId(), page: n, rects, color: rgbToHex(h.color || [255, 255, 0]), text: textUnderRects(items, rects),
        note: h.contentsObj?.str || '', author: t.replace(/\s*·?\s*Lex Reader\s*$/, ''), created: new Date().toISOString(), modified: h.modificationDate || '',
        pdfRef: h.id, popupRef: h.popupRef || null, synced: true, imported: !ours, origin: ours ? 'app' : 'pdf',
      });
      changedAny = true;
    }
    if (MN?.read(n, anns, page.view)) changedAny = true;
    S.removed = S.removed.filter(r => r.page !== n || anns.some(h => h.id === r.pdfRef));
    S.scanned.add(n);
    MN?.check(n);
    drawOverlay(n);
    if (changedAny) writeSidecar();
    notesChanged();
  })();
  scanning.set(n, p);
  try { await p; } finally { scanning.delete(n); }
}
const notesChanged = debounce(() => { renderNotes(); updateDirty(); }, 150);
function startBackgroundScan(token) {
  // assume highlights that a previous save wrote are still in the file until their page is checked
  for (const a of S.annots) if (a.pdfRef && !S.scanned.has(a.page)) a.assumeSynced = true;
  updateDirty();
  let i = 1;
  const step = async () => {
    if (token !== S.loadToken || !S.doc) return;
    const until = performance.now() + 12;
    while (i <= S.doc.numPages && performance.now() < until) { const n = i++; if (!S.scanned.has(n)) await scanPage(n); }
    if (i <= S.doc.numPages) setTimeout(step, 15);
  };
  setTimeout(step, 600);
}

// ---------------- save into the PDF ----------------
async function saveToPdf() {
  MN?.finish();
  if (!S.doc || !hasUnsaved()) return true;
  busy('Writing highlights into the PDF…');
  try {
    // make sure every page with a pending change has been checked against the file
    const pages = new Set([...S.annots.filter(a => !a.synced).map(a => a.page), ...S.removed.map(r => r.page)]);
    for (const p of pages) await scanPage(p);
    const st = S.doc.annotationStorage;
    let k = 0;
    const put = v => st.setValue(EDITOR_PREFIX + 'lex' + (k++), v);
    for (const r of S.removed) put({ id: r.pdfRef, deleted: true, pageIndex: r.page - 1, popupRef: r.popupRef || '' });
    for (const a of S.annots) {
      if (a.synced) continue;
      if (a.pdfRef) put({ id: a.pdfRef, deleted: true, pageIndex: a.page - 1, popupRef: a.popupRef || '' });
      if (a.mnRef) put({ id: a.mnRef, deleted: true, pageIndex: a.page - 1, popupRef: '' });
      const page = await S.doc.getPage(a.page);
      const view = page.view;
      const ur = [Math.min(...a.rects.map(r => r[0])), Math.min(...a.rects.map(r => r[1])), Math.max(...a.rects.map(r => r[2])), Math.max(...a.rects.map(r => r[3]))];
      const v = {
        annotationType: pdfjsLib.AnnotationEditorType.HIGHLIGHT, pageIndex: a.page - 1, rect: ur, rotation: 0,
        structTreeParentId: null, popupRef: '', color: hexToRgb(a.color), opacity: 1, thickness: 12,
        quadPoints: new Float32Array(a.rects.flatMap(r => [r[0], r[3], r[2], r[3], r[0], r[1], r[2], r[1]])),
        outlines: a.rects.map(r => [r[0], r[1], r[2], r[1], r[2], r[3], r[0], r[3]]),
        user: (a.author || S.settings.author || 'Reader') + ' · Lex Reader',
      };
      v.lx = { nm: a.id, margin: !!a.mn, contents: a.mn ? a.note || '' : '' };
      if (a.note && !a.mn) v.popup = { contents: a.note, deleted: false, rect: [view[2] + 1, ur[3] - 100, view[2] + 181, ur[3]] };
      put(v);
      const box = a.mn && await MN.serialize(a, v.user); if (box) put(box);
    }
    const out = await S.doc.saveDocument();
    const size = S.info.size;
    if (!(out.length > size)) throw new Error('Unexpected output from the PDF writer; nothing was written.');
    const tail = out.slice(size);
    const r = await api.appendPdf(S.path, size, tail);
    S.removed = [];
    writeSidecar();
    busy('');
    status(`Saved into the PDF (+${Math.max(1, Math.round(tail.length / 1024))} KB)`);
    await openFile(S.path, { keepView: true });
    for (const p of pages) await scanPage(p);
    renderNotes(); updateDirty();
    return true;
  } catch (e) {
    busy('');
    // clear anything we queued so a retry starts clean
    try { for (const key of [...(S.doc.annotationStorage.serializable?.map?.keys?.() || [])]) if (key.includes('lex')) S.doc.annotationStorage.remove(key); } catch {}
    await alertBox('Could not write into the PDF. Your highlights and notes are still safe in the notes file next to it.\n\n' + e.message);
    return false;
  }
}

// ---------------- popup (selection toolbar, highlight editor, dictionary) ----------------
const pop = $('#pop');
let popState = null;
function hidePop() { pop.classList.add('hidden'); popState = null; }
function placePop(rect) {
  pop.classList.remove('hidden');
  const pw = pop.offsetWidth, ph = Math.min(pop.offsetHeight, innerHeight * 0.7);
  let left = Math.min(Math.max(8, rect.left + rect.width / 2 - pw / 2), innerWidth - pw - 8);
  let top = rect.bottom + 8;
  if (top + ph > innerHeight - 8) top = Math.max(8, rect.top - ph - 8);
  pop.style.left = left + 'px'; pop.style.top = top + 'px';
}
const PI = {
  excerpt: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="9" height="14" rx="1.5"/><path d="M15 12h6m-3-3 3 3-3 3"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M5 5h14v10H10l-5 4z"/></svg>',
  define: '<svg viewBox="0 0 24 24"><path d="M4 5.5C6.5 4.5 9.5 4.5 12 6c2.5-1.5 5.5-1.5 8-.5v13c-2.5-1-5.5-1-8 .5-2.5-1.5-5.5-1.5-8-.5z"/><path d="M12 6v13"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="11" height="12" rx="2"/><path d="M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/></svg>',
  margin: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M12.5 4v16M15 8.5h3M15 12h3M6 8.5h4"/></svg>',
  canvas: '<svg viewBox="0 0 24 24"><circle cx="7" cy="8" r="2.5"/><circle cx="17" cy="16" r="2.5"/><path d="m9 9.5 6 5"/></svg>',
};
function swatches(cur) { return COLORS.map(c => `<span class="swatch${c === cur ? ' sel' : ''}" data-color="${c}" style="background:${c}"></span>`).join(''); }
function wordCount(t) { return t.split(/\s+/).filter(Boolean).length; }
function cleanTerm(t) { return t.replace(/[“”‘’"'()[\]{}<>,.;:!?—–]+/g, ' ').replace(/\s+/g, ' ').trim(); }

function showSelectionPop() {
  const sel = getSelection();
  // auto-excerpt (MarginNote habit): every selection becomes a highlight and a card at once
  if (S.settings.autoExcerpt && !sel.isCollapsed) { const a = createFromSelection(S.color); if (a) { WS.addExcerpt(a); status('Excerpted. Auto-excerpt is on (⋯ menu).'); } return; }
  const text = sel.toString().trim();
  if (!text) return;
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  popState = { kind: 'sel', text };
  const short = wordCount(text) <= 4 && text.length < 60;
  pop.innerHTML = `<div class="pbar"><button class="excerpt" title="Tap to put it on the workspace, or drag it there">${PI.excerpt}<span>Excerpt</span></button><span class="pdiv"></span><span class="pswatches">${swatches(null)}</span><span class="pdiv"></span><button data-act="note" title="${MN?.ready() ? 'Highlight, and write a note beside it in the notes column' : 'Highlight and add a note'}">${PI.note}<span>Note</span></button>${MN?.ready() ? `<button data-act="snippet" title="Highlight, and put these words in the notes column">${PI.margin}<span>Snippet</span></button>` : ''}<button data-act="define" title="Look it up in the dictionaries">${PI.define}<span>Define</span></button><button data-act="copy" title="Copy">${PI.copy}</button></div>
    <div class="pbody">${short ? '<div class="muted small" style="padding-top:8px">Looking up…</div>' : ''}</div>`;
  pop.querySelector('.pbody').classList.toggle('hidden', !short);
  placePop(rect);
  wirePopBar(text);
  WS.dragSource(pop.querySelector('.excerpt'), () => createFromSelection(S.color), text);
  if (short) defineInto(pop.querySelector('.pbody'), cleanTerm(text), rect);
}
function wirePopBar(text, annot) {
  pop.querySelectorAll('.swatch').forEach(s => s.onclick = () => {
    if (annot) { const grp = annot.group ? S.annots.filter(x => x.group === annot.group) : [annot]; grp.forEach(x => { x.color = s.dataset.color; changed(x); }); touch(grp.map(x => x.page)); showAnnotPop(annot); }
    else { S.color = s.dataset.color; renderColorPick(); createFromSelection(s.dataset.color); hidePop(); }
  });
  pop.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
    const act = b.dataset.act;
    if (act === 'copy') { api.copy(text); status('Copied'); hidePop(); }
    if (act === 'define') { const body = pop.querySelector('.pbody'); body.classList.remove('hidden'); defineInto(body, cleanTerm(text)); }
    if (act === 'note') { const a = annot || createFromSelection(S.color); if (a) newNote(a); }
    if (act === 'snippet') { const a = createFromSelection(S.color); hidePop(); if (a) MN.add(a, { quote: true }); }
    if (act === 'tomargin' && annot) { hidePop(); if (annot.mn) MN.toNote(annot); else MN.add(annot); }
    if (act === 'delete' && annot) deleteAnnot(annot);
    if (act === 'goto' && annot) goToAnnot(annot);
  });
}
// a new note is written in the PDF's own notes column when it has one, otherwise in the popup
function newNote(a) { if (MN?.ready()) { hidePop(); MN.add(a, { write: true }); } else showAnnotPop(a, true); }
function annotScreenRect(a) {
  const el = document.querySelector(`.hl[data-id="${a.id}"]`);
  return el ? el.getBoundingClientRect() : container.getBoundingClientRect();
}
function showAnnotPop(a, focusNote) {
  popState = { kind: 'annot', id: a.id };
  const card = WS.cardFor(a.id);
  pop.innerHTML = `<div class="pbar">${card ? `<button class="oncanvas" title="Show its card on the workspace">${PI.canvas}<span>On workspace</span></button>` : `<button class="excerpt" title="Tap to put it on the workspace, or drag it there">${PI.excerpt}<span>Excerpt</span></button>`}<span class="pdiv"></span><span class="pswatches">${swatches(a.color)}</span><span class="pdiv"></span>${a.mn || MN?.ready() ? `<button data-act="tomargin" title="${a.mn ? 'Go to its note in the notes column' : 'Put it in the notes column'}">${PI.margin}<span>${a.mn ? 'Go to note' : 'To margin'}</span></button>` : ''}<button data-act="define" title="Look it up in the dictionaries">${PI.define}</button><button data-act="copy" title="Copy">${PI.copy}</button><span class="grow"></span><button data-act="delete" class="danger" title="Delete highlight">${PI.trash}</button></div>
    <div class="pbody">${a.text ? `<div class="muted small" style="margin-top:8px">“${esc(a.text.slice(0, 300))}${a.text.length > 300 ? '…' : ''}”</div>` : ''}
    <textarea placeholder="Add a note…">${esc(a.note || '')}</textarea><div class="muted small">Page ${a.page}${a.author ? ' · ' + esc(a.author) : ''}</div><div class="defBox"></div></div>`;
  placePop(annotScreenRect(a));
  wirePopBar(a.text || '', a);
  if (card) { pop.querySelector('.oncanvas').onclick = () => { WS.reveal(card.id); hidePop(); }; if (WS.isOn()) WS.reveal(card.id); }
  else WS.dragSource(pop.querySelector('.excerpt'), () => a, a.text);
  const ta = pop.querySelector('textarea');
  const commit = () => {
    const v = ta.value.trim();
    if (v === (a.note || '')) return;
    const grp = a.group ? S.annots.filter(x => x.group === a.group) : [a];
    grp.forEach(x => { x.note = v; changed(x); }); WS?.noteFromAnnot?.(a.id, v);
    touch(grp.map(x => x.page));
  };
  ta.addEventListener('input', debounce(commit, 500));
  ta.addEventListener('blur', commit);
  pop.querySelector('[data-act=define]').onclick = () => defineInto(pop.querySelector('.defBox'), cleanTerm(a.text || ''));
  if (focusNote) setTimeout(() => ta.focus(), 0);
}
function hitTest(evt) {
  const pageEl = evt.target.closest?.('.page');
  if (!pageEl) return null;
  const n = +pageEl.dataset.pageNumber;
  const pv = pageViewOf(n);
  if (!pv?.viewport) return null;
  const box = pageBox(pv), vp = pv.viewport;
  const [x, y] = vp.convertToPdfPoint((evt.clientX - box.left) * vp.width / box.width, (evt.clientY - box.top) * vp.height / box.height);
  return annotsOnPage(n).reverse().find(a => a.rects.some(r => x >= r[0] - 1 && x <= r[2] + 1 && y >= r[1] - 1 && y <= r[3] + 1)) || null;
}

// ---------------- dictionary ----------------
const SHORT_LEN = 700;
function renderDef(e, { full = false } = {}) {
  let def = esc(e.definition || '');
  const xr = (e.xrefs || []).filter(x => x.target);
  // turn cross-reference words inside the text into links (first occurrence of each)
  for (const x of xr) {
    const t = esc(x.ref_text);
    if (!t || t.length < 2) continue;
    const i = def.indexOf(t);
    if (i >= 0 && !def.slice(Math.max(0, i - 30), i).includes('<span')) def = def.slice(0, i) + `<span class="xref" data-id="${x.target}">${t}</span>` + def.slice(i + t.length);
  }
  const long = (e.definition || '').length > SHORT_LEN;
  const src = [e.label, e.parent ? 'under ' + esc(e.parent) : '', e.printed_page ? 'p. ' + esc(e.printed_page) : (e.pdf_page ? 'pdf p. ' + e.pdf_page : '')].filter(Boolean).join(' · ');
  const chips = xr.length ? `<div class="xchips"><span class="muted">See:</span>${xr.slice(0, 20).map(x => `<span class="xref" data-id="${x.target}">${esc(x.target_headword || x.ref_text)}${x.target_label && x.target_dict !== e.dict_key ? ' (' + esc(x.target_label) + ')' : ''}</span>`).join('')}</div>` : '';
  return `<div class="dentry" data-id="${e.id}"><span class="hw">${esc(e.headword)}</span><span class="src">${src}</span>
    <div class="def${long && !full ? ' clamped' : ''}">${def}</div>${long && !full ? '<div class="more">Show full entry</div>' : ''}${chips}</div>`;
}
async function loadXrefs(results) {
  return Promise.all(results.map(async r => { const full = await api.dictEntry(r.id); return full.error ? r : full; }));
}
async function defineInto(box, term, anchorRect) {
  if (!term) { box.innerHTML = '<div class="muted small" style="padding-top:8px">Select a word to define.</div>'; return; }
  const res = await api.dictLookup(term);
  if (res.error) {
    box.innerHTML = `<div class="small" style="padding-top:8px">${esc(res.error)}<br><button data-act2="choose" style="margin-top:6px">Choose dictionary file…</button></div>`;
    box.querySelector('[data-act2=choose]').onclick = chooseDict;
    return;
  }
  if (!res.results.length) {
    box.innerHTML = `<div style="padding-top:8px"><b>${esc(term)}</b> <span class="muted small">— no exact entry</span></div>` +
      (res.suggestions.length ? `<div class="sugg">${res.suggestions.slice(0, 12).map(s => `<a data-id="${s.id}">${esc(s.headword)}<small>${esc(s.label)}</small></a>`).join('')}</div>` : '<div class="muted small">Nothing similar found.</div>');
    box.querySelectorAll('.sugg a').forEach(a => a.onclick = () => showEntryIn(box, +a.dataset.id, term));
    if (anchorRect) placePop(anchorRect);
    return;
  }
  const results = await loadXrefs(res.results.slice(0, 12));
  const dicts = [...new Set(results.map(r => r.label))];
  const draw = which => {
    const list = which === 'All' ? results : results.filter(r => r.label === which);
    box.innerHTML = `<div class="dtabs">${['All', ...dicts].map(d => `<button class="${d === which ? 'on' : ''}" data-d="${esc(d)}">${esc(d)}${d === 'All' ? '' : ' ' + results.filter(r => r.label === d).length}</button>`).join('')}</div>` +
      list.map(r => renderDef(r)).join('');
    box.querySelectorAll('.dtabs button').forEach(b => b.onclick = () => draw(b.dataset.d));
    wireDefs(box, term);
  };
  draw(dicts.length > 1 ? 'All' : dicts[0]);
  if (anchorRect) placePop(anchorRect);
}
function wireDefs(box, term) {
  box.querySelectorAll('.more').forEach(m => m.onclick = () => { m.previousElementSibling.classList.remove('clamped'); m.remove(); });
  box.querySelectorAll('.xref').forEach(x => x.onclick = ev => { ev.stopPropagation(); showEntryIn(box, +x.dataset.id, term); });
}
async function showEntryIn(box, id, backTerm) {
  const e = await api.dictEntry(id);
  if (e.error) return;
  box.innerHTML = `<div class="dtabs"><button data-back>← ${esc(backTerm)}</button></div>` + renderDef(e, { full: (e.definition || '').length < 4000 });
  box.querySelector('[data-back]').onclick = () => defineInto(box, backTerm);
  wireDefs(box, backTerm);
  box.scrollTop = 0;
}
async function chooseDict() {
  const r = await api.dictChoose();
  setDictStatus(r.dict, r.dictError);
}
function setDictStatus(dict, err) {
  S.dictOk = !!dict;
  const txt = dict ? `${dict.builtin ? 'Built-in dictionaries' : 'Dictionary'}: ${dict.count.toLocaleString()} entries${dict.cached && !dict.builtin ? ' (local copy)' : ''}` : (err || 'Dictionary not loaded');
  $('#dictStatus').innerHTML = `${esc(txt)} · <a href="#" id="dictChange">${dict?.builtin ? 'use another file' : 'change file'}</a>${dict?.hasBuiltin && !dict.builtin ? ' · <a href="#" id="dictBuiltin">use built-in</a>' : ''}`;
  if ($('#dictBuiltin')) $('#dictBuiltin').onclick = async ev => { ev.preventDefault(); const r = await api.dictBuiltin(); setDictStatus(r.dict, r.dictError); };
  $('#welcomeDict').innerHTML = esc(txt) + (dict ? '' : ' · <a href="#" id="dictChange2">choose law_dictionaries.sqlite</a>');
  for (const id of ['#dictChange', '#dictChange2']) { const a = $(id); if (a) a.onclick = ev => { ev.preventDefault(); chooseDict(); }; }
}
// dictionary side panel
const dictSearch = debounce(async () => {
  const q = $('#dictInput').value.trim();
  const box = $('#dictResults');
  if (!q) { box.innerHTML = ''; return; }
  const r = await api.dictSearch(q, $('#dictFull').checked);
  if (r.error) { box.innerHTML = `<div class="muted small">${esc(r.error)}</div>`; return; }
  box.innerHTML = r.results.map(x => `<a data-id="${x.id}">${esc(x.headword)}<small>${esc(x.label)}${x.parent ? ' · ' + esc(x.parent) : ''}</small></a>`).join('') || '<div class="muted small">No matches</div>';
  box.querySelectorAll('a').forEach(a => a.onclick = () => showPanelEntry(+a.dataset.id));
}, 200);
async function showPanelEntry(id) {
  const e = await api.dictEntry(id);
  if (e.error) return;
  const box = $('#dictEntry');
  box.innerHTML = renderDef(e, { full: true });
  box.querySelectorAll('.xref').forEach(x => x.onclick = () => showPanelEntry(+x.dataset.id));
}
async function panelDefine(term) {
  showSidebar(true); selectTab('dict');
  $('#dictInput').value = term; dictSearch();
  const r = await api.dictLookup(term);
  if (r.results?.length) showPanelEntry(r.results[0].id);
}

// ---------------- notes panel ----------------
function renderNotes() {
  if (WS?.mode?.() === 'notes') WS.renderNotes();
  const list = $('#notesList');
  const f = $('#notesFilter').value.trim().toLowerCase();
  const seenGroups = new Set();
  const items = S.annots.filter(a => {
    if (a.group) { if (seenGroups.has(a.group)) return false; seenGroups.add(a.group); }
    return listed(a) && (!f || (a.text || '').toLowerCase().includes(f) || (a.note || '').toLowerCase().includes(f));
  }).sort((a, b) => a.page - b.page || (b.rects[0]?.[3] ?? 0) - (a.rects[0]?.[3] ?? 0));
  $('#notesCount').textContent = S.annots.length ? `(${items.length})` : '';
  const hiddenPdf = S.settings.showPdfHighlights ? 0 : S.annots.filter(a => originOf(a) === 'pdf').length;
  $('#showPdfHl').checked = !!S.settings.showPdfHighlights;
  $('#showPdfHl').parentElement.lastChild.textContent = ` Include the PDF's earlier highlights${hiddenPdf ? ` (${hiddenPdf})` : ''}`;
  if (!items.length) { list.innerHTML = `<p class="muted small">${S.doc ? (f ? 'No matches.' : (window.LEX_IOS ? 'Press and hold a word, then tap a colour to highlight or Note to add a note.' : 'Select text and press H to highlight, or N to add a note.')) : ''}</p>`; renderNotesWhere(); return; }
  const cur = viewer.currentPageNumber;
  let html = '', lastPage = 0;
  for (const a of items) {
    if (a.page !== lastPage) { html += `<div class="pgHead${a.page === cur ? ' current' : ''}" data-page="${a.page}">Page ${a.page}</div>`; lastPage = a.page; }
    const unsaved = !a.synced && !(a.pdfRef && a.assumeSynced);
    html += `<div class="ncard" data-id="${a.id}" style="border-left-color:${a.color}">
      ${a.text ? `<div class="quote">${esc(a.text)}</div>` : ''}
      <div class="note${a.note ? '' : ' empty'}">${a.note ? esc(a.note) : 'Add a note…'}</div>
      <div class="meta">${unsaved ? '<span class="unsavedDot" title="Not yet written into the PDF">●</span>' : ''}<span>${esc(a.author || '')}</span><span class="grow"></span>
      <button data-a="define">Define</button><button data-a="del">Delete</button></div></div>`;
  }
  list.innerHTML = html;
  renderNotesWhere();
  list.querySelectorAll('.ncard').forEach(card => {
    const a = S.annots.find(x => x.id === card.dataset.id);
    card.onclick = ev => {
      const btn = ev.target.closest('button');
      if (btn?.dataset.a === 'del') { deleteAnnot(a); return; }
      if (btn?.dataset.a === 'define') { panelDefine(cleanTerm(a.text || '')); return; }
      if (ev.target.classList.contains('note')) { editNoteInCard(card, a); return; }
      closeOverlays();
      goToAnnot(a);
    };
  });
}
function renderNotesWhere() {
  const el = $('#notesWhere'); if (!el) return;
  if (!S.doc) { el.innerHTML = ''; return; }
  const r = S.settings.repo;
  el.innerHTML = `Highlights are saved as you make them in <b>${esc(S.sidecarFile || 'the notes file')}</b>. ` +
    (r?.path ? `Markdown note: <b>${esc(r.name)} / ${esc(repoRel())}</b>. ` : `<a href="#" id="nwRepo">Choose a notes folder</a> to also get a Markdown note per book. `) +
    'Save writes them into the PDF too.';
  $('#nwRepo')?.addEventListener('click', ev => { ev.preventDefault(); repoSetup(false); });
}
function editNoteInCard(card, a) {
  const n = card.querySelector('.note');
  const ta = document.createElement('textarea'); ta.value = a.note || '';
  n.replaceWith(ta); ta.focus();
  const commit = () => {
    const v = ta.value.trim();
    if (v !== (a.note || '')) { const grp = a.group ? S.annots.filter(x => x.group === a.group) : [a]; grp.forEach(x => { x.note = v; changed(x); }); touch(grp.map(x => x.page)); }
    else renderNotes();
  };
  ta.onblur = commit;
  ta.onkeydown = e => { if (e.key === 'Escape') { ta.value = a.note || ''; ta.blur(); } if (e.key === 'Enter' && e.ctrlKey) ta.blur(); };
}
function markCurrentNotes(n) {
  WS?.markNotes?.(n);
  document.querySelectorAll('.pgHead').forEach(h => h.classList.toggle('current', +h.dataset.page === n));
  if ($('#notesPanel').matches(':hover')) return;
  const h = document.querySelector(`.pgHead[data-page="${n}"]`);
  if (h) h.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function goToAnnot(a) {
  const r = a.rects[0];
  viewer.scrollPageIntoView({ pageNumber: a.page, destArray: [null, { name: 'XYZ' }, r ? r[0] - 40 : null, r ? r[3] + 60 : null, null] });
  setTimeout(() => {
    document.querySelectorAll(`.hl[data-id="${a.id}"]`).forEach(el => { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); });
    document.querySelectorAll('.ncard.active').forEach(c => c.classList.remove('active'));
    document.querySelector(`.ncard[data-id="${a.id}"]`)?.classList.add('active');
  }, 250);
}
// ---------------- notes repository (Obsidian / Logseq / any Markdown folder) ----------------
const KIND_LABEL = { obsidian: 'Obsidian', logseq: 'Logseq', folder: 'Markdown folder' };
function safeName(n) { return n.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled'; }
function repoRel() { const r = S.settings.repo; return (r.subfolder ? r.subfolder.replace(/^[\\/]+|[\\/]+$/g, '') + '/' : '') + safeName(S.info.name) + '.md'; }
function pageLink(page) { return `lexreader://open?file=${encodeURIComponent(S.path)}&page=${page}`; }
function fileUrl() { if (window.LEX_IOS) return pageLink(1); return 'file:///' + S.path.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:'); }
function noteItems() {
  const seen = new Set();
  return S.annots.filter(a => listed(a) && (!a.group || (!seen.has(a.group) && seen.add(a.group))))
    .sort((a, b) => a.page - b.page || (b.rects[0]?.[3] ?? 0) - (a.rects[0]?.[3] ?? 0));
}
function buildNote(kind) {
  const name = safeName(S.info.name), items = noteItems(), today = new Date().toISOString().slice(0, 10);
  const oneLine = t => (t || '').replace(/\s+/g, ' ').trim();
  if (kind === 'logseq') {
    const header = `title:: ${name}\nsource:: [${S.info.name}](${fileUrl()})\ntags:: reading-notes\n\n`;
    let g = `- [Open in Lex Reader](${pageLink(1)}) · ${items.length} highlights · updated ${today}\n`;
    for (const a of items) {
      g += `- > ${oneLine(a.text) || '(highlight)'}\n\t- [p. ${a.page}](${pageLink(a.page)})\n`;
      if (a.note) g += a.note.split('\n').map((l, i) => (i ? '\t  ' : '\t- ') + l).join('\n') + '\n';
    }
    return { header, generated: g };
  }
  const header = `---\ntitle: "${name.replace(/"/g, "'")}"\nsource: "${fileUrl()}"\ntags: [reading-notes]\n---\n# ${name}\n\n`;
  let g = `[Open in Lex Reader](${pageLink(1)}) · ${items.length} highlights · updated ${today}\n`;
  let last = 0;
  for (const a of items) {
    if (a.page !== last) { g += `\n## Page ${a.page}\n`; last = a.page; }
    g += `\n> ${oneLine(a.text) || '(highlight)'} [p. ${a.page}](${pageLink(a.page)})\n`;
    if (a.note) g += `\n${a.note.trim()}\n`;
    g += `^lex-${a.id.slice(0, 8)}\n`;
  }
  return { header, generated: g };
}
const syncRepo = debounce(async () => {
  const repo = S.settings.repo;
  if (!repo?.path || repo.autoSync === false || !S.path) return;
  if (!S.annots.length && !S.repoSynced) return;
  try {
    const r = await api.repoSync(S.path, repoRel(), buildNote(repo.kind));
    S.repoSynced = true;
    if (r.changed) status(`Synced to ${KIND_LABEL[repo.kind]}: ${repoRel()}`);
    // on iOS a plain Markdown folder has no app to open the note in, so the button only shows for Obsidian and Logseq
    $('#btnOpenRepo').classList.toggle('hidden', !!window.LEX_IOS && repo.kind === 'folder');
  } catch (e) { status('Could not sync to notes repository: ' + e.message); }
}, 800);
function updateRepoButton() {
  const r = S.settings.repo;
  $('#btnRepo').textContent = r?.path ? `${KIND_LABEL[r.kind]}: ${r.name}` : 'Set notes repo';
  $('#btnRepo').classList.toggle('on', !!r?.path);
  $('#btnOpenRepo').textContent = r?.kind === 'obsidian' ? 'Open in Obsidian' : r?.kind === 'logseq' ? 'Open in Logseq' : 'Open note';
}
async function repoSetup(firstRun) {
  let pick = S.settings.repo ? { ...S.settings.repo } : null;
  const result = await modal('', (el, done) => {
    const draw = () => {
      el.innerHTML = `<div style="max-width:520px">
        <b style="font-size:15px">${firstRun ? 'Where should your notes go?' : 'Notes repository'}</b>
        <p class="muted small">Lex Reader keeps one Markdown note per book in your notes repository, with every highlight, your notes and links that open the PDF at the right page. It works with an Obsidian vault, a Logseq graph, or any folder (other PKMS apps that read Markdown).</p>
        ${pick ? `<div style="margin:10px 0"><div><b>${esc(pick.name)}</b> <span class="muted small">${esc(pick.path)}</span></div>
          <label class="small">Type <select id="rKind"><option value="obsidian">Obsidian vault</option><option value="logseq">Logseq graph</option><option value="folder">Other Markdown folder</option></select></label>
          <label class="small" style="margin-left:8px">Subfolder <input id="rSub" type="text" value="${esc(pick.subfolder || '')}" style="width:150px"></label>
          <div class="small" style="margin-top:8px"><label><input id="rAuto" type="checkbox" ${pick.autoSync === false ? '' : 'checked'}> Keep notes synced automatically</label></div></div>` : ''}
        <div class="row" style="justify-content:space-between"><button id="rPick">${pick ? 'Change folder…' : 'Choose folder…'}</button>
          <span>${firstRun ? '<button id="rSkip">Not now</button>' : '<button id="rCancel">Cancel</button>'} ${pick?.path && !firstRun && S.settings.repo ? '<button id="rRemove">Disconnect</button>' : ''} <button id="rOk" class="primary" ${pick ? '' : 'disabled'}>Save</button></span></div></div>`;
      if (pick) {
        el.querySelector('#rKind').value = pick.kind;
        el.querySelector('#rKind').onchange = e => { pick.kind = e.target.value; const sub = el.querySelector('#rSub'); if (pick.kind === 'logseq') sub.value = 'pages'; else if (sub.value === 'pages') sub.value = 'Reading Notes'; };
      }
      el.querySelector('#rPick').onclick = async () => { const r = await api.repoChoose(); if (r) { pick = { ...r, autoSync: true }; draw(); } };
      el.querySelector('#rSkip')?.addEventListener('click', () => done('skip'));
      el.querySelector('#rCancel')?.addEventListener('click', () => done(null));
      el.querySelector('#rRemove')?.addEventListener('click', () => done('remove'));
      el.querySelector('#rOk').onclick = () => {
        pick.kind = el.querySelector('#rKind').value;
        pick.subfolder = el.querySelector('#rSub').value.trim();
        pick.autoSync = el.querySelector('#rAuto').checked;
        done(pick);
      };
    };
    draw();
  });
  if (result === 'skip') { S.settings.repoSkipped = true; await api.settingsSet({ repoSkipped: true }); return; }
  if (result === 'remove') { S.settings.repo = null; await api.settingsSet({ repo: null }); updateRepoButton(); $('#btnOpenRepo').classList.add('hidden'); return; }
  if (!result) return;
  S.settings.repo = result;
  await api.settingsSet({ repo: result, repoSkipped: false });
  updateRepoButton();
  status(`Notes repository: ${KIND_LABEL[result.kind]} · ${result.path}`);
  if (S.path && S.annots.length) syncRepo();
}

async function exportMarkdown() {
  if (!S.doc) return;
  const name = S.info.name.replace(/\.pdf$/i, '');
  const seen = new Set();
  const items = S.annots.filter(a => !a.group || (!seen.has(a.group) && seen.add(a.group))).sort((a, b) => a.page - b.page || b.rects[0][3] - a.rects[0][3]);
  let md = `---\nsource: "${window.LEX_IOS ? S.info.name : S.path.replace(/\\/g, '/')}"\nexported: ${new Date().toISOString().slice(0, 10)}\n---\n# ${name}\n\n`;
  for (const a of items) {
    md += `> ${(a.text || '').replace(/\n/g, ' ')}\n>\n> — p. ${a.page}\n\n`;
    if (a.note) md += a.note + '\n\n';
  }
  const f = await api.saveText(S.info.name.replace(/\.pdf$/i, '') + ' - notes.md', md);
  if (f) status('Exported ' + f);
}

// ---------------- sidebar / panels ----------------
// On narrower screens (iPad portrait, phones) the side panels float over the page: only one at a time, and they close after a jump.
const overlayMode = () => innerWidth < 1100;
function closeOverlays() { if (!overlayMode()) return; $('#sidebar').classList.add('hidden'); }
function showSidebar(on) { $('#sidebar').classList.toggle('hidden', !on); S.settings.sidebar = on; api.settingsSet({ sidebar: on }); WS?.applySplit(); }
function selectTab(t) {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  ['thumbs', 'outline', 'dict', 'project'].forEach(x => $('#tab-' + x).classList.toggle('hidden', x !== t));
  if (t === 'dict') setTimeout(() => $('#dictInput').focus(), 0);
  if (t === 'thumbs') markCurrentThumb(viewer.currentPageNumber);
}
// highlights and notes are a tab of the third pane (beside Canvas, Outline, Mind map and Review)
function showNotes(on) { if (on) { if (overlayMode() && innerWidth < 900) $('#sidebar').classList.add('hidden'); WS.show(true, 'notes'); } else if (WS.mode() === 'notes') WS.show(false); }
function renderColorPick() {
  $('#colorPick').innerHTML = swatches(S.color);
  $('#colorPick').querySelectorAll('.swatch').forEach(s => s.onclick = () => {
    S.color = s.dataset.color; renderColorPick(); api.settingsSet({ color: S.color });
    if (!getSelection().isCollapsed) { createFromSelection(S.color); hidePop(); }
  });
}
function setNight(on) { document.body.classList.toggle('night', on); $('#btnNight').classList.toggle('on', on); api.settingsSet({ night: on }); }
function updateTitle() {
  $('#docName').textContent = S.info ? bookTitle(S.info.name) : 'Lex Reader'; $('#docName').title = S.info?.name || '';
  $('#docProj').textContent = S.project && bookTitle(S.project.name) !== $('#docName').textContent ? bookTitle(S.project.name) : '';
}
// the ⋯ menu: secondary commands (dictionary, zoom, rotate, dark mode, notes repository)
function showMenu(on) {
  const m = $('#moreMenu'); m.classList.toggle('hidden', !on); $('#btnMore').classList.toggle('on', on);
  if (on) { const r = $('#btnMore').getBoundingClientRect(); m.style.top = r.bottom + 6 + 'px'; m.style.right = 'auto'; const w = m.offsetWidth; m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px'; m.style.maxHeight = (innerHeight - r.bottom - 16) + 'px'; m.style.overflowY = 'auto'; }
}
$('#btnMore').onclick = () => showMenu($('#moreMenu').classList.contains('hidden'));
$('#moreMenu').addEventListener('click', e => { if (e.target.closest('button') && !e.target.closest('.mrow')) showMenu(false); });
document.addEventListener('pointerdown', e => { if (!e.target.closest('#moreMenu, #btnMore')) showMenu(false); });

// ---------------- events ----------------
$('#btnOpen').onclick = chooseAndOpen;
$('#welcomeOpen').onclick = chooseAndOpen;
$('#btnSave').onclick = saveToPdf;
$('#btnSidebar').onclick = () => showSidebar($('#sidebar').classList.contains('hidden'));
$('#btnNotes').onclick = () => showNotes(WS.mode() !== 'notes');
$('#btnDict').onclick = () => { showSidebar(true); selectTab('dict'); };
$('#btnNight').onclick = () => setNight(!document.body.classList.contains('night'));
$('#btnHighlight').onclick = () => { if (createFromSelection(S.color)) hidePop(); else status('Select some text first'); };
$('#btnPrev').onclick = () => viewer.previousPage();
$('#btnNext').onclick = () => viewer.nextPage();
$('#btnZoomIn').onclick = () => viewer.increaseScale();
$('#btnZoomOut').onclick = () => viewer.decreaseScale();
$('#btnRotate').onclick = () => { viewer.pagesRotation = (viewer.pagesRotation + 90) % 360; };
$('#zoomSelect').onchange = e => { if (e.target.value !== 'custom') viewer.currentScaleValue = e.target.value; container.focus(); };
$('#pageInput').onchange = e => { const n = parseInt(e.target.value, 10); if (n >= 1 && n <= (S.doc?.numPages || 0)) viewer.currentPageNumber = n; else e.target.value = viewer.currentPageNumber; container.focus(); };
$('#btnExport').onclick = exportMarkdown;
$('#btnRepo').onclick = () => repoSetup(false);
$('#btnOpenRepo').onclick = () => { if (S.path && S.settings.repo) api.repoOpen(repoRel()); };
api.onGotoPage(n => { if (S.doc && n >= 1 && n <= S.doc.numPages) viewer.currentPageNumber = n; });
$('#notesFilter').oninput = debounce(renderNotes, 150);
$('#showPdfHl').onchange = e => { S.settings.showPdfHighlights = e.target.checked; api.settingsSet({ showPdfHighlights: e.target.checked }); renderNotes(); syncRepo(); };
$('#btnProjects').onclick = () => (HOME.isOn() && S.doc ? HOME.hide() : HOME.show());
$('#btnAddProj').onclick = () => addToProjectDialog();
document.querySelectorAll('#notesTabs button').forEach(b => b.onclick = () => setNotesMode(b.dataset.m));
$('#dictInput').oninput = dictSearch;
$('#dictFull').onchange = dictSearch;
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => selectTab(b.dataset.tab));

let lastFind = '';
function doFind(prev) {
  const q = $('#findInput').value;
  if (!S.doc) return;
  eventBus.dispatch('find', { source: window, type: q === lastFind ? 'again' : '', query: q, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: prev, matchDiacritics: false });
  lastFind = q;
  if (!q) $('#findCount').textContent = '';
}
$('#findInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); doFind(e.shiftKey); } if (e.key === 'Escape') { $('#findInput').value = ''; doFind(false); container.focus(); } };
$('#findInput').oninput = debounce(() => doFind(false), 300);
$('#findNext').onclick = () => doFind(false);
$('#findPrev').onclick = () => doFind(true);

// selection / clicks in the page
let downAt = null;
container.addEventListener('mousedown', e => { downAt = [e.clientX, e.clientY]; });
container.addEventListener('mouseup', e => {
  if (e.button !== 0) return;
  setTimeout(() => {
    const sel = getSelection();
    if (!sel.isCollapsed && sel.toString().trim() && container.contains(sel.anchorNode)) { showSelectionPop(); return; }
    const moved = downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4;
    if (moved) return;
    const a = hitTest(e);
    if (a?.mn) { hidePop(); MN.toNote(a); } else if (a) showAnnotPop(a); else { if (popState) hidePop(); closeOverlays(); }
  }, 10);
});
// touch: a long-press selection fires no mouseup, so show the popup once the selection stops changing
let touching = false;
container.addEventListener('touchstart', () => { touching = true; }, { passive: true });
document.addEventListener('touchend', () => { touching = false; setTimeout(selectionSettled, 350); }, { passive: true });
const selectionSettled = debounce(() => {
  if (touching) return;
  const sel = getSelection();
  if (sel.isCollapsed || !container.contains(sel.anchorNode)) return;
  const text = sel.toString().trim();
  if (!text || (popState?.kind === 'sel' && popState.text === text)) return;
  showSelectionPop();
}, 450);
document.addEventListener('selectionchange', selectionSettled);
// pinch to zoom (Safari gesture events): preview with a CSS transform, re-render at the new scale when the fingers lift
let pinch = null;
container.addEventListener('gesturestart', e => { if (!S.doc) return; e.preventDefault(); pinch = { x: e.clientX, y: e.clientY }; }, { passive: false });
container.addEventListener('gesturechange', e => {
  if (!pinch) return; e.preventDefault();
  const r = $('#viewer').getBoundingClientRect();
  $('#viewer').style.transformOrigin = `${pinch.x - r.left}px ${pinch.y - r.top}px`;
  $('#viewer').style.transform = `scale(${e.scale})`;
  pinch.scale = e.scale;
}, { passive: false });
container.addEventListener('gestureend', e => {
  if (!pinch) return; e.preventDefault();
  $('#viewer').style.transform = ''; $('#viewer').style.transformOrigin = '';
  const f = pinch.scale || 1; const at = [pinch.x, pinch.y]; pinch = null;
  if (Math.abs(f - 1) > 0.03) viewer.updateScale({ scaleFactor: f, origin: at });
}, { passive: false });
api.onOpenRequest?.(({ file, page }) => {
  if (file === S.path && page) { if (page >= 1 && page <= S.doc.numPages) viewer.currentPageNumber = page; }
  else openFile(file, { page });
});
// keep the text selection when clicking toolbar / popup buttons
for (const el of [pop, $('#toolbar'), $('#moreMenu')]) el.addEventListener('mousedown', e => { if (!e.target.closest('input, textarea, select')) e.preventDefault(); });
document.addEventListener('mousedown', e => { if (popState && !pop.contains(e.target) && !container.contains(e.target)) hidePop(); });
container.addEventListener('scroll', () => { if (popState && !pop.contains(document.activeElement)) hidePop(); }, { passive: true });
container.addEventListener('wheel', e => {
  if (!e.ctrlKey || !S.doc) return;
  e.preventDefault();
  viewer.updateScale({ scaleFactor: e.deltaY < 0 ? 1.1 : 1 / 1.1, origin: [e.clientX, e.clientY], drawingDelay: 250 });
}, { passive: false });

document.addEventListener('keydown', e => {
  const typing = e.target.closest?.('input, textarea, select');
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (k === 'o') { e.preventDefault(); chooseAndOpen(); return; }
    if (k === 's') { e.preventDefault(); saveToPdf(); return; }
    if (k === 'f') { e.preventDefault(); const sel = getSelection().toString().trim(); if (sel && sel.length < 80) $('#findInput').value = sel; $('#findInput').focus(); $('#findInput').select(); return; }
    if (k === 'b') { e.preventDefault(); showSidebar($('#sidebar').classList.contains('hidden')); return; }
    if (k === 'd' && e.shiftKey) { e.preventDefault(); setNight(!document.body.classList.contains('night')); return; }
    if (k === 'd') { e.preventDefault(); const t = getSelection().toString().trim(); if (t) panelDefine(cleanTerm(t)); else { showSidebar(true); selectTab('dict'); } return; }
    if (k === 'e') { e.preventDefault(); WS.show(!WS.isOn()); return; }
    if (k === 'm') { e.preventDefault(); showNotes(WS.mode() !== 'notes'); return; }
    if (k === 'n') { e.preventDefault(); api.newWindow(null); return; }
    if (k === 'i' && e.shiftKey) { api.toggleDevtools(); return; }
    if (k === '=' || k === '+') { e.preventDefault(); viewer.increaseScale(); return; }
    if (k === '-') { e.preventDefault(); viewer.decreaseScale(); return; }
    if (k === '0') { e.preventDefault(); viewer.currentScaleValue = 'page-width'; return; }
  }
  if (e.key === 'F11') { e.preventDefault(); api.toggleFullscreen(); return; }
  if (typing) return;
  if (e.key === 'Escape') { hidePop(); getSelection().removeAllRanges(); return; }
  if (!S.doc) return;
  if (k === 'h' && !getSelection().isCollapsed) { e.preventDefault(); createFromSelection(S.color); hidePop(); return; }
  if (k === 'n' && !getSelection().isCollapsed) { e.preventDefault(); const a = createFromSelection(S.color); if (a) newNote(a); return; }
  if (k === 'r' && !e.ctrlKey) { viewer.pagesRotation = (viewer.pagesRotation + 90) % 360; return; }
  if (e.key === 'Home' && !e.ctrlKey) { viewer.currentPageNumber = 1; e.preventDefault(); return; }
  if (e.key === 'End' && !e.ctrlKey) { viewer.currentPageNumber = S.doc.numPages; e.preventDefault(); return; }
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && container.scrollWidth <= container.clientWidth + 2) {
    e.preventDefault(); e.key === 'ArrowRight' ? viewer.nextPage() : viewer.previousPage(); return;
  }
});

// drag & drop
const fileDrag = e => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragover', e => { if (!fileDrag(e)) return; e.preventDefault(); document.body.classList.add('dragover'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragover'); });
document.addEventListener('drop', e => {
  if (!fileDrag(e)) return;
  e.preventDefault(); document.body.classList.remove('dragover');
  const files = [...e.dataTransfer.files].filter(f => /\.pdf$/i.test(f.name)).map(f => api.pathForFile(f));
  if (!files.length) return;
  if (S.doc) files.forEach(f => api.newWindow(f)); else { openFile(files[0]); files.slice(1).forEach(f => api.newWindow(f)); }
});

api.onSaveAndClose(async () => { if (await saveToPdf()) api.closeNow(); });

// ---------------- projects (LiquidText-style workspaces; format lex-project/1, see PROJECTS.md) ----------------
S.notesMode = 'pdf';
const now = () => new Date().toISOString();
const noteQuote = n => n.links?.find(l => l.quote)?.quote || n.quote || '';   // Windows and iPad 0.4.1+ keep it in links[].quote
function projDocOf(loc) { return S.project?.documents.find(d => d.locators?.ios === loc); }
function docEntry(f, rel) {
  return { id: newId(), path: rel || null, name: f.name, added: now(), locators: { ios: f.id } };
}
const saveProject = debounce(async () => {
  if (!S.project) return;
  try { await api.projectSave(S.project); } catch (e) { status('Could not save the project: ' + e.message); }
  syncProjectNote();
}, 500);
async function projectsDialog() {
  const list = await api.projectsList();
  const r = await modal(`<div style="min-width:min(520px,86vw)"><div class="row" style="justify-content:space-between;margin:0 0 8px"><b>Projects</b><button id="pxClose">Close</button></div>
    <p class="muted small">A project groups several PDFs with notes of its own, like a LiquidText workspace. Each PDF keeps its own highlights.</p>
    <div class="blist">${list.map(p => `<div class="prow"><a data-id="${p.id}">${esc(p.name)}<small>${p.documents} PDF${p.documents === 1 ? '' : 's'} · ${p.notes} note${p.notes === 1 ? '' : 's'}</small></a>
      <button data-addto="${p.id}" title="Add PDFs or a folder to this project">+ Add</button></div>`).join('') || '<p class="muted small">No projects yet.</p>'}</div>
    ${S.path ? `<div class="row" style="margin:4px 0"><button id="pxAddThis">Add “${esc(S.info.name)}” to a project…</button></div>` : ''}
    <input id="pxName" type="text" placeholder="New project name" style="width:100%;margin:6px 0">
    <div class="row" style="justify-content:space-between"><button id="pxFiles">New from PDFs…</button><button id="pxFolder">New from a folder…</button></div>
    ${S.project ? '<div class="row" style="justify-content:flex-end;margin-top:8px"><button id="pxCloseProj">Close current project</button></div>' : ''}</div>`,
  (el, done) => {
    el.querySelector('#pxClose').onclick = () => done(null);
    el.querySelectorAll('.blist a').forEach(a => a.onclick = () => done({ open: a.dataset.id }));
    el.querySelectorAll('[data-addto]').forEach(b => b.onclick = () => done({ addto: b.dataset.addto }));
    el.querySelector('#pxAddThis')?.addEventListener('click', () => done({ addThis: true }));
    el.querySelector('#pxFiles').onclick = () => done({ make: 'files', name: el.querySelector('#pxName').value.trim() });
    el.querySelector('#pxFolder').onclick = () => done({ make: 'folder', name: el.querySelector('#pxName').value.trim() });
    el.querySelector('#pxCloseProj')?.addEventListener('click', () => done({ closeProj: true }));
  });
  if (!r) return;
  if (r.closeProj) return closeProject();
  if (r.addThis) return addToProjectDialog();
  if (r.addto) {
    const p = S.project?.id === r.addto ? S.project : await api.projectLoad(r.addto); if (!p) return;
    const how = await modal(`<b>Add to ${esc(p.name)}</b><div class="row" style="margin-top:10px">${S.path && !p.documents.some(d => d.locators?.ios === S.path) ? '<button id="mThis">This PDF</button>' : ''}<button id="mFiles">PDFs…</button><button id="mFolder">A folder…</button><button id="mNo">Cancel</button></div>`,
      (el, done) => { el.querySelector('#mThis')?.addEventListener('click', () => done('this')); el.querySelector('#mFiles').onclick = () => done('files'); el.querySelector('#mFolder').onclick = () => done('folder'); el.querySelector('#mNo').onclick = () => done(null); });
    if (!how) return;
    if (how === 'this') addDocs(p, [{ id: S.path, name: S.info.name }]);
    if (how === 'files') addDocs(p, await api.pickPdfFiles());
    if (how === 'folder') { const f = await api.importFolder(); if (f) addDocs(p, f.files); }
    await api.projectSave(p);
    if (S.project?.id === p.id) { renderProjectBar(); saveProject(); } else openProject(p, { open: !S.path });
    return;
  }
  if (r.open) { const p = await api.projectLoad(r.open); if (p) openProject(p); else alertBox('Could not open this project.'); return; }
  return makeProject(r);
}
async function makeProject(r) {
  let files = [], folderName = '', where = null, folders = [];
  if (r.make === 'folder') {
    const f = await api.importFolder(); if (!f) return;
    if (!f.files.length) return alertBox('No PDFs found in ' + f.name + '.');
    files = f.files; folderName = f.name; folders = ['.'];
    where = { kind: 'folder', fid: f.fid, rel: api.docKey(r.name || f.name) + '.lexproject.json' };
  } else {
    files = r.make === 'drive' ? await GD.browse({ pick: true }) : await api.pickPdfFiles(); if (!files.length) return;
  }
  const p = {
    format: 'lex-project/1', id: newId(), name: r.name || folderName || bookTitle(files[0].name), created: now(), updated: now(),
    folders, documents: files.map(f => docEntry(f, where ? f.rel : null)), notes: [], activeDoc: null,
  };
  if (where) p._where = where;
  await api.projectSave(p);
  openProject(p);
}
function openProject(p, { open = true } = {}) {
  S.project = p; HOME?.hide();
  api.settingsSet({ currentProject: p.id });
  $('#notesTabs').classList.remove('hidden');
  renderProjectBar();
  const want = p.documents.find(d => d.id === p.activeDoc) || p.documents[0];
  if (open && want?.locators?.ios && want.locators.ios !== S.path) openFile(want.locators.ios);
  setNotesMode('project');
  WS?.projectChanged(); updateTitle();
}
function closeProject() {
  if (WS?.isOn()) WS.show(false);
  S.project = null; api.settingsSet({ currentProject: null }); updateTitle();
  $('#notesTabs').classList.add('hidden');
  setNotesMode('pdf'); renderProjectBar();
}
// the project lives in the left pane's Project tab, as on Windows: its PDFs, add more, rename, close
function renderProjectBar() {
  $('#projectBar').classList.add('hidden');
  const box = $('#projectBox'); const p = S.project;
  if (!p) {
    box.innerHTML = `<p class="muted small" style="padding:10px">No project is open. A project keeps PDFs together with their canvas, notes and mind map.</p><div class="pjBtns"><button data-a="home" class="primarySm">Projects…</button></div>`;
    box.querySelector('[data-a=home]').onclick = () => HOME.show();
    return;
  }
  const inProj = !!projDocOf(S.path);
  box.innerHTML = `<div class="pjHead"><b>${esc(p.name)}</b><span class="muted small">${p.documents.length} PDF${p.documents.length === 1 ? '' : 's'} · ${p.notes.length} note${p.notes.length === 1 ? '' : 's'}</span></div>
    <div class="pjBtns"><button data-a="files" class="primarySm">Add PDFs…</button><button data-a="folder" class="primarySm">Add folder…</button><button data-a="drive" class="primarySm">Add from Drive…</button>${S.path && !inProj ? '<button data-a="this" class="primarySm">Add this PDF</button>' : ''}</div>
    <div class="pjBtns small"><button data-a="rename">Rename</button><button data-a="close">Close</button><button data-a="home">All projects</button></div>
    <div class="pjDocs">${p.documents.map(d => { const ok = !!d.locators?.ios; return `<div class="pjDoc${d.locators?.ios === S.path ? ' current' : ''}${ok ? '' : ' missing'}" data-id="${d.id}" title="${ok ? esc(d.name) : 'Not on this iPad yet: tap to find it'}"><span class="pjName">${esc(bookTitle(d.name))}</span>${ok ? '<button data-remove title="Remove from project (the file is not deleted)">×</button>' : '<button data-relink>Find…</button>'}</div>`; }).join('')}</div>`;
  box.querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
    const a = b.dataset.a;
    if (a === 'files') { const files = await api.pickPdfFiles(); addDocs(p, files); saveProject(); renderProjectBar(); if (files[0]) openFile(files[0].id); }
    if (a === 'folder') await addFolderTo(p);
    if (a === 'drive') { const files = await GD.browse({ pick: true }); if (files.length) { addDocs(p, files); saveProject(); renderProjectBar(); openFile(files[0].id); } }
    if (a === 'this') { p.documents.push(docEntry({ id: S.path, name: S.info.name })); saveProject(); renderProjectBar(); }
    if (a === 'close') { closeProject(); HOME.show(); }
    if (a === 'home') HOME.show();
    if (a === 'rename') {
      const n = await modal(`<div style="min-width:min(380px,86vw)"><b>Rename project</b><input id="pjName" type="text" value="${esc(p.name)}" style="width:100%;margin:10px 0"><div class="row"><span class="grow"></span><button id="pjC">Cancel</button><button id="pjOk" class="primary">Rename</button></div></div>`,
        (el, done) => { const i = el.querySelector('#pjName'); i.focus(); i.select(); el.querySelector('#pjOk').onclick = () => done(i.value.trim()); el.querySelector('#pjC').onclick = () => done(null); i.onkeydown = e => { if (e.key === 'Enter') done(i.value.trim()); }; });
      if (n && n !== p.name) { p.name = n; saveProject(); renderProjectBar(); updateTitle(); WS?.render(); }
    }
  });
  box.querySelectorAll('.pjDoc').forEach(el => el.onclick = async ev => {
    const d = p.documents.find(x => x.id === el.dataset.id); if (!d) return;
    if (ev.target.closest('[data-remove]')) { p.documents = p.documents.filter(x => x !== d); saveProject(); renderProjectBar(); return; }
    if (!d.locators?.ios) { const files = await api.pickPdfFiles(); if (files[0]) { d.locators = { ...(d.locators || {}), ios: files[0].id }; saveProject(); openFile(files[0].id); } return; }
    closeOverlays(); p.activeDoc = d.id; saveProject(); if (d.locators.ios !== S.path) openFile(d.locators.ios);
  });
}
function addDocs(p, files) {
  let added = 0;
  // same PDF = same id on this iPad, else same file name (the shared key); a known name without an iPad locator gets linked
  for (const f of files) {
    const d = p.documents.find(d => d.locators?.ios === f.id) || p.documents.find(d => api.docKey(d.name) === api.docKey(f.name));
    if (!d) { p.documents.push(docEntry(f)); added++; }
    else if (!d.locators?.ios) d.locators = { ...(d.locators || {}), ios: f.id };
  }
  return added;
}
async function addFolderTo(p) {
  const f = await api.importFolder(); if (!f) return;
  const n = addDocs(p, f.files);
  await api.projectSave(p); if (S.project?.id === p.id) { saveProject(); renderProjectBar(); }
  status(`Added ${n} PDF${n === 1 ? '' : 's'} from ${f.name} to ${p.name}`);
}
// "Add to project": put the open PDF (or other PDFs / a folder) into any project, new or existing
async function addToProjectDialog() {
  const list = await api.projectsList();
  const cur = S.info?.name;
  const r = await modal(`<div style="min-width:min(520px,86vw)"><div class="row" style="justify-content:space-between;margin:0 0 8px"><b>Add to a project</b><button id="apClose">Close</button></div>
    ${cur ? `<p class="small">Adding <b>${esc(cur)}</b>. Pick a project:</p>` : '<p class="small">Pick a project, then choose PDFs or a folder.</p>'}
    <div class="blist">${list.map(p => `<a data-id="${p.id}">${esc(p.name)}<small>${p.documents} PDF${p.documents === 1 ? '' : 's'}</small></a>`).join('') || '<p class="muted small">No projects yet.</p>'}</div>
    <input id="apName" type="text" placeholder="…or a new project name" style="width:100%;margin:6px 0">
    <div class="row" style="justify-content:space-between"><label class="small"><input id="apMore" type="checkbox" ${cur ? '' : 'checked disabled'}> also choose more PDFs or a folder</label><button id="apNew" class="primary">Create</button></div></div>`,
  (el, done) => {
    const more = () => el.querySelector('#apMore').checked;
    el.querySelector('#apClose').onclick = () => done(null);
    el.querySelectorAll('.blist a').forEach(a => a.onclick = () => done({ id: a.dataset.id, more: more() }));
    el.querySelector('#apNew').onclick = () => done({ name: el.querySelector('#apName').value.trim() || (cur || 'New project').replace(/\.pdf$/i, ''), more: more() });
  });
  if (!r) return;
  let p = r.id ? (S.project?.id === r.id ? S.project : await api.projectLoad(r.id))
    : { format: 'lex-project/1', id: newId(), name: r.name, created: now(), updated: now(), folders: [], documents: [], notes: [], activeDoc: null };
  if (!p) return alertBox('Could not open this project.');
  if (S.path && cur) addDocs(p, [{ id: S.path, name: cur }]);
  if (r.more) {
    const how = await modal(`<b>Add more to ${esc(p.name)}</b><div class="row" style="margin-top:10px"><button id="mFiles">PDFs…</button><button id="mFolder">A folder…</button><button id="mNo">Done</button></div>`,
      (el, done) => { el.querySelector('#mFiles').onclick = () => done('files'); el.querySelector('#mFolder').onclick = () => done('folder'); el.querySelector('#mNo').onclick = () => done(null); });
    if (how === 'files') addDocs(p, await api.pickPdfFiles());
    if (how === 'folder') { const f = await api.importFolder(); if (f) addDocs(p, f.files); }
  }
  await api.projectSave(p);
  if (S.project?.id === p.id) { S.project = p; renderProjectBar(); saveProject(); }
  else openProject(p, { open: !S.path });
  status(`Project “${p.name}”: ${p.documents.length} PDFs`);
}
function setNotesMode(m) {
  if (m === 'project' && !S.project) m = 'pdf';
  S.notesMode = m;
  document.querySelectorAll('#notesTabs button').forEach(b => b.classList.toggle('on', b.dataset.m === m));
  $('#notesPdf').classList.toggle('hidden', m !== 'pdf');
  $('#projectNotes').classList.toggle('hidden', m !== 'project');
  if (m === 'project') renderProjectNotes(); else renderNotes();
}
async function jumpTo(docId, page) {
  const d = S.project?.documents.find(x => x.id === docId); const loc = d?.locators?.ios;
  if (!loc) return status('That PDF is not on this iPad yet.');
  closeOverlays();
  if (loc === S.path) { if (page) viewer.currentPageNumber = page; } else openFile(loc, { page });
}
async function renderProjectNotes() {
  const box = $('#projectNotes'); const p = S.project; if (!p) { box.innerHTML = ''; return; }
  const cur = projDocOf(S.path);
  const sel = getSelection(); const quote = !sel.isCollapsed && container.contains(sel.anchorNode) ? sel.toString().trim().slice(0, 500) : '';
  let html = `<div class="pnHead"><button id="pnAdd" class="primary small">+ Project note${cur ? ' (this page)' : ''}</button>
    <span class="muted small">Notes here belong to “${esc(p.name)}”, not to one PDF.</span></div>`;
  const notes = [...p.notes].sort((a, b) => (b.modified || '').localeCompare(a.modified || ''));
  html += notes.map(n => {
    const l = n.links?.[0]; const d = l && p.documents.find(x => x.id === l.doc);
    return `<div class="ncard pnote" data-id="${n.id}" style="border-left-color:${n.color || '#90caf9'}">
      ${l ? `<div class="plink" data-doc="${l.doc}" data-page="${l.page || ''}">${esc(d ? bookTitle(d.name) : 'PDF')}${l.page ? ', p. ' + l.page : ''}${n.quote ? '' : ''}</div>` : ''}
      ${noteQuote(n) ? `<div class="quote">${esc(noteQuote(n))}</div>` : ''}
      <div class="note${n.text ? '' : ' empty'}">${n.text ? esc(n.text) : 'Write the note…'}</div>
      <div class="meta"><span class="muted">${esc((n.modified || '').slice(0, 10))}</span><span class="grow"></span><button data-a="del">Delete</button></div></div>`;
  }).join('') || '<p class="muted small">No project notes yet.</p>';
  html += `<div class="pgHead">Highlights in this project</div><div id="pnHl" class="muted small">Loading…</div>`;
  box.innerHTML = html;
  box.querySelector('#pnAdd').onclick = () => {
    const n = { id: newId(), text: '', color: S.color, created: now(), modified: now(), links: cur ? [{ doc: cur.id, page: viewer.currentPageNumber, annotation: null, ...(quote ? { quote } : {}) }] : [] };
    if (quote && !cur) n.quote = quote;
    p.notes.push(n); saveProject(); renderProjectNotes().then(() => { const c = box.querySelector(`.pnote[data-id="${n.id}"] .note`); if (c) editProjectNote(c, n); });
  };
  box.querySelectorAll('.pnote').forEach(card => {
    const n = p.notes.find(x => x.id === card.dataset.id);
    card.onclick = ev => {
      if (ev.target.closest('[data-a=del]')) { p.notes = p.notes.filter(x => x !== n); saveProject(); renderProjectNotes(); return; }
      if (ev.target.classList.contains('note')) { editProjectNote(ev.target, n); return; }
      const l = ev.target.closest('.plink'); if (l) jumpTo(l.dataset.doc, +l.dataset.page || null);
    };
  });
  // highlights of every PDF in the project (each PDF keeps its own; read from their notes files)
  const parts = [];
  for (const d of p.documents) {
    let anns = [];
    if (d.locators?.ios === S.path) anns = S.annots;
    else if (d.locators?.ios) { try { anns = (await api.notesRead(d.locators.ios)).data?.annotations || []; } catch {} }
    const seen = new Set();
    anns = anns.filter(a => listed(a) && (!a.group || (!seen.has(a.group) && seen.add(a.group)))).sort((a, b) => a.page - b.page);
    if (anns.length) parts.push(`<div class="pdocHead">${esc(bookTitle(d.name))} <span class="muted">(${anns.length})</span></div>` + anns.map(a =>
      `<div class="ncard phl" data-doc="${d.id}" data-page="${a.page}" style="border-left-color:${a.color}"><div class="quote">${esc(a.text || '(highlight)')}</div>${a.note ? `<div class="note">${esc(a.note)}</div>` : ''}<div class="meta"><span class="muted">p. ${a.page}</span></div></div>`).join(''));
  }
  const hl = box.querySelector('#pnHl'); if (!hl) return;
  hl.outerHTML = parts.join('') || '<p class="muted small">No highlights in these PDFs yet.</p>';
  box.querySelectorAll('.phl').forEach(c => c.onclick = () => jumpTo(c.dataset.doc, +c.dataset.page));
}
function editProjectNote(el, n) {
  const ta = document.createElement('textarea'); ta.value = n.text || ''; ta.rows = 4;
  el.replaceWith(ta); ta.focus();
  const commit = () => { const v = ta.value.trim(); if (v !== (n.text || '')) { n.text = v; n.modified = now(); saveProject(); } renderProjectNotes(); };
  ta.addEventListener('blur', commit);
}
function buildProjectNote() {
  const p = S.project, today = now().slice(0, 10);
  const link = (d, page) => d?.locators?.ios ? `lexreader://open?file=${encodeURIComponent(d.locators.ios)}&page=${page || 1}` : '';
  let g = `${p.documents.length} PDFs · ${p.notes.length} project notes · updated ${today}\n\n## Documents\n`;
  for (const d of p.documents) g += `- ${link(d) ? `[${d.name}](${link(d)})` : d.name}\n`;
  // project notes as a nested list, following the workspace outline (note.tree)
  g += `\n## Project notes\n\n`;
  const known = new Set(p.notes.map(n => n.id));
  const par = n => (n.tree?.parent && known.has(n.tree.parent)) ? n.tree.parent : null;
  const kids = pid => p.notes.filter(n => par(n) === pid).sort((a, b) => (a.tree?.o ?? 1e9) - (b.tree?.o ?? 1e9) || (a.created || '').localeCompare(b.created || ''));
  const walk = (pid, depth) => {
    for (const n of kids(pid)) {
      const l = n.links?.[0]; const d = l && p.documents.find(x => x.id === l.doc); const pad = '  '.repeat(depth);
      const q = noteQuote(n).replace(/\s+/g, ' ');
      g += `${pad}- ${q ? `“${q}”` : ''}${q && n.text ? ' ' : ''}${n.text ? n.text.replace(/\n+/g, ' ') : ''}${!q && !n.text ? '(empty)' : ''}`;
      g += d ? ` ([${bookTitle(d.name)}, p. ${l.page}](${link(d, l.page)}))\n` : '\n';
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  return { header: `---\ntitle: "${p.name.replace(/"/g, "'")}"\ntags: [reading-project]\n---\n# ${p.name}\n\n`, generated: g };
}
const syncProjectNote = debounce(async () => {
  const repo = S.settings.repo; if (!repo?.path || !S.project) return;
  try { await api.repoSync(null, 'Reading Notes/' + safeName(S.project.name) + '.md', buildProjectNote()); } catch {}
}, 800);

// ---------------- start ----------------
function renderRecent() {
  const r = (S.settings.recent || []).slice(0, 10);
  $('#recent').innerHTML = r.length ? '<div class="muted small" style="margin:10px 0 4px">Recent</div>' + r.map(p => {
    const name = api.displayName(p);
    return `<div class="ritem" data-p="${esc(p)}"><span>${esc(name)}</span></div>`;
  }).join('') : '';
  $('#recent').querySelectorAll('.ritem').forEach(el => el.onclick = () => openFile(el.dataset.p));
}
// ---------------- workspace (split view with a canvas of excerpts and notes; see workspace.js) ----------------
const { setupWorkspace } = await import('./workspace.js');
WS = setupWorkspace({
  listed: a => listed(a), deleteAnnot: a => deleteAnnot(a),
  setAnnotNote(a, v) { const grp = a.group ? S.annots.filter(x => x.group === a.group) : [a]; grp.forEach(x => { x.note = v; changed(x); }); touch(grp.map(x => x.page)); },
  renderNotes: () => renderNotes(),
  savePath: n => n,
  bookTitle,
  onView: () => LX?.redraw(),
  S, $, esc, newId, now, status, COLORS, debounce, viewer, api, device: window.LEX_IOS ? 'ios' : 'windows',
  saveProject, openFile, goToAnnot, hidePop, showNotes, redrawAll,
  project: () => S.project,
  currentDoc: () => S.path ? projDocOf(S.path) : null,
  locOf: d => d.locators?.ios || null,
  samePath: (a, b) => a === b,
  // the open PDF must be in the open project; with no project, start one named after the book
  ensureProject() {
    if (S.project) {
      if (S.path && !projDocOf(S.path)) { addDocs(S.project, [{ id: S.path, name: S.info.name }]); renderProjectBar(); saveProject(); }
      return S.project;
    }
    if (!S.path) return null;
    const p = { format: 'lex-project/1', id: newId(), name: bookTitle(S.info.name), created: now(), updated: now(),
      folders: [], documents: [], notes: [], activeDoc: null, workspace: { edges: [] } };
    addDocs(p, [{ id: S.path, name: S.info.name }]);
    p.activeDoc = p.documents[0].id;
    openProject(p, { open: false });
    saveProject();
    status(`Started a workspace for “${p.name}”. Add more PDFs to it from the Project tab on the left.`);
    return p;
  },
  notesChanged: () => { if (S.notesMode === 'project' && !$('#notesPanel').classList.contains('hidden')) renderProjectNotes(); },
});
// study switches in the ⋯ menu
function studyMenu() {
  $('#autoState').textContent = S.settings.autoExcerpt ? 'On' : 'Off';
  $('#chapState').textContent = S.settings.chapterMap === false ? 'Off' : 'On';
}
$('#btnAutoExcerpt').onclick = () => { S.settings.autoExcerpt = !S.settings.autoExcerpt; api.settingsSet({ autoExcerpt: S.settings.autoExcerpt }); studyMenu(); status(S.settings.autoExcerpt ? 'Auto-excerpt on: selected text goes straight onto the workspace as a card.' : 'Auto-excerpt off.'); };
$('#btnChapters').onclick = () => { S.settings.chapterMap = S.settings.chapterMap === false; api.settingsSet({ chapterMap: S.settings.chapterMap }); studyMenu(); status(S.settings.chapterMap ? 'New excerpts are filed under their chapter in the outline and mind map.' : 'New excerpts are no longer filed by chapter.'); };
const { setupDrive } = await import('./drive.js');
GD = setupDrive({ $, esc, S, modal, alertBox, busy, status, api, combine: id => combineWithDrive(id) });
$('#welcomeDrive').onclick = () => openFromDrive();
const { setupHome } = await import('./home.js');
HOME = setupHome({
  version: 'iPad 0.16.0',
  $, esc, bookTitle, modal,
  hasDoc: () => !!S.doc,
  openPdf: () => chooseAndOpen(),
  openDrive: () => openFromDrive(),
  list: async () => (await api.projectsList()).map(p => ({ key: p.id, name: p.name, updated: p.updated, documents: p.documents, notes: p.notes, current: S.project?.id === p.id })),
  open: async key => { const p = S.project?.id === key ? S.project : await api.projectLoad(key); if (p) openProject(p); else alertBox('Could not open this project.'); },
  create: kind => makeProject({ make: kind, name: '' }),
  async rename(key, name) {
    const p = S.project?.id === key ? S.project : await api.projectLoad(key); if (!p) return;
    p.name = name; await api.projectSave(p);
    if (S.project?.id === key) { renderProjectBar(); updateTitle(); WS?.render(); }
  },
  async remove(key) { if (S.project?.id === key) closeProject(); await api.projectDelete(key); },
  deleteNote: 'It is removed from Lex Reader with its canvas, outline, mind map and project notes.',
  recent: () => (S.settings.recent || []).map(path => ({ path, name: api.displayName(path) })),
  openRecent: path => openFile(path),
  tips: 'Press and hold a word to select it: its legal meaning appears below. Pinch the page vertically to collapse it.',
});
const { setupMargin } = await import('./margin.js');
MN = setupMargin({
  S, $, esc, viewer, pdfjsLib, api, status, newId, changed, touch, hidePop, showAnnotPop: a => showAnnotPop(a), save: () => saveToPdf(),
  setNote(a, v) { const grp = a.group ? S.annots.filter(x => x.group === a.group) : [a]; grp.forEach(x => { x.note = v; changed(x); }); WS?.noteFromAnnot?.(a.id, v); touch(grp.map(x => x.page)); },
});
const { setupLiquid } = await import('./liquid.js');
LX = setupLiquid({
  S, $, esc, viewer, api, status, WS: () => WS, createFromSelection, hidePop, showAnnotPop, pageViewOf, MN: () => MN, listed,
  isOpenDoc: id => !!S.path && projDocOf(S.path)?.id === id,
  docName: id => S.project?.documents.find(d => d.id === id)?.name && bookTitle(S.project.documents.find(d => d.id === id).name),
});
const init = await api.init();
S.settings = init.settings;
// 0.9 layout: navigation | PDF | notes and workspace. Earlier versions saved the side panes as closed; start the new layout open once.
if (S.settings.layout !== 3) { Object.assign(S.settings, { layout: 3, sidebar: true, workspace: true }); delete S.settings.notesPanel; api.settingsSet({ layout: 3, sidebar: true, workspace: true }); }
S.color = COLORS.includes(init.settings.color) ? init.settings.color : COLORS[0];
renderColorPick();
setDictStatus(init.dict, init.dictError);
showSidebar(init.settings.sidebar === true || (init.settings.sidebar !== false && innerWidth >= 1100));
if (init.settings.night) setNight(true);
renderRecent(); studyMenu();
renderNotes();
$('#welcomeBooks').onclick = () => (S.settings.books ? browseBooks('') : setBooksFolder());
$('#welcomeBooks').textContent = S.settings.books ? 'Books folder: ' + S.settings.books.name : 'Set a books folder…';
updateRepoButton();
// the app always starts on the Projects page (LiquidText habit); a PDF sent to the app (Files, Share, a lexreader:// link) opens straight away, in its project
if (init.file) {
  if (S.settings.currentProject) { const p = await api.projectLoad(S.settings.currentProject); if (p) openProject(p, { open: false }); }
  openFile(init.file, { page: init.page });
} else HOME.show();
GD.syncAll();   // uploads left over from last time
if (!S.settings.repo && !S.settings.repoSkipped) repoSetup(true);
if (S.settings.workspace !== false && innerWidth >= 900) WS.show(true, S.project ? (S.settings.wsMode || 'notes') : 'notes');
window.__lex = { S, viewer, buildProjectNote, openFile, saveToPdf, createFromSelection, eventBus, selectionToPageRects, touch, get GD() { return GD; }, get LX() { return LX; }, get MN() { return MN; }, get HOME() { return HOME; }, get WS() { return WS; } };
