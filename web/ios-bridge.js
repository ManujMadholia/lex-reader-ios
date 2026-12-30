// Lex Reader for iOS: implements the same window.api the Windows (Electron) app exposes from preload.js,
// on top of the native LexFiles plugin (see ios/App/App/CapacitorView.swift).
(() => {
  'use strict';
  const Cap = window.Capacitor;
  const L = window.__LEX_MOCK || window.capacitorExports.registerPlugin('LexFiles'); // __LEX_MOCK: browser test harness only
  window.LEX_IOS = true;

  const DICT_LABELS = {
    advanced_law_lexicon_7e: 'Advanced Law Lexicon',
    blacks_law_dictionary_10e: "Black's",
    oxford_dictionary_of_law_10e: 'Oxford',
    collins_law_dictionary_2e: 'Collins',
  };
  const DEFAULT_ORDER = ['advanced_law_lexicon_7e', 'blacks_law_dictionary_10e', 'oxford_dictionary_of_law_10e', 'collins_law_dictionary_2e'];
  let settings = { recent: [], positions: {}, dictOrder: DEFAULT_ORDER, author: 'Reader', theme: 'light' };
  let names = { docs: {}, folders: {} };
  let dict = null, dictError = null;

  // ---------- settings ----------
  let saveTimer = null;
  function saveSettings() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const text = JSON.stringify(settings);
      L.appWrite({ name: 'settings.json', text }).catch(() => {});
      backupWrite('settings.json', text);
    }, 300);
  }
  function displayName(id) {
    if (!id) return '';
    if (names.docs[id]) return names.docs[id];
    return String(id).split('/').pop();
  }

  // ---------- dictionary (same queries as the Windows app's main.js) ----------
  const q = async (sql, params = []) => (await L.dictQuery({ sql, params })).rows;
  const COLS = 'id, dictionary, dict_key, headword, parent, definition, pdf_page, printed_page';
  function norm(h) {
    h = String(h).replace(/[“”‘’"']/g, '');
    return h.replace(/\s+/g, ' ').replace(/^[ .,;:]+|[ .,;:]+$/g, '').toLowerCase();
  }
  function variants(t) {
    const n = norm(t);
    const s = new Set([n]);
    const add = x => { if (x && x.length > 1) s.add(x); };
    add(n.replace(/-/g, ' ')); add(n.replace(/-/g, ''));
    if (n.endsWith('ies')) add(n.slice(0, -3) + 'y');
    if (n.endsWith('es')) add(n.slice(0, -2));
    if (n.endsWith('s') && !n.endsWith('ss')) add(n.slice(0, -1));
    if (n.endsWith('ied')) add(n.slice(0, -3) + 'y');
    if (n.endsWith('ed')) { add(n.slice(0, -2)); add(n.slice(0, -1)); }
    if (n.endsWith('ing')) { add(n.slice(0, -3)); add(n.slice(0, -3) + 'e'); }
    if (n.endsWith('ly')) add(n.slice(0, -2));
    return [...s];
  }
  const orderKey = k => { const i = (settings.dictOrder || DEFAULT_ORDER).indexOf(k); return i < 0 ? 99 : i; };
  const decorate = r => ({ ...r, label: DICT_LABELS[r.dict_key] || r.dictionary });
  function ftsQuery(text, field) {
    const words = String(text).replace(/["*():^]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return null;
    const phrase = '"' + words.join(' ') + '"';
    return field ? `${field}:${phrase}` : phrase;
  }
  async function loadDict(info) {
    if (info && !info.error && !info.cancelled) { dict = { path: info.name, cached: true, count: info.count, builtin: !!info.builtin, hasBuiltin: !!info.hasBuiltin }; dictError = null; }
    else if (info && info.error) { dict = null; dictError = info.error; }
  }
  async function search(text, fulltext = false) {
    if (!dict) return { error: dictError || 'Dictionary not loaded', results: [] };
    const n = norm(text); const seen = new Set(); const out = [];
    const push = r => { if (!seen.has(r.id)) { seen.add(r.id); out.push(decorate(r)); } };
    if (n && !fulltext) for (const r of await q('SELECT id, dict_key, headword, parent FROM entries WHERE lookup >= ? AND lookup < ? ORDER BY lookup LIMIT 40', [n, n + '￿'])) push(r);
    const fq = ftsQuery(text, fulltext ? null : 'headword');
    if (fq && out.length < 40) {
      try { for (const r of await q('SELECT e.id, e.dict_key, e.headword, e.parent FROM entries_fts JOIN entries e ON e.id = entries_fts.rowid WHERE entries_fts MATCH ? ORDER BY rank LIMIT 60', [fq])) push(r); } catch {}
    }
    return { results: out.slice(0, 60) };
  }
  async function lookup(term) {
    if (!dict) return { error: dictError || 'Dictionary not loaded' };
    const seen = new Set(); const results = [];
    for (const v of variants(term)) {
      for (const r of await q(`SELECT ${COLS} FROM entries WHERE lookup = ? LIMIT 60`, [v])) if (!seen.has(r.id)) { seen.add(r.id); results.push(decorate(r)); }
      if (results.length) break;
    }
    results.sort((a, b) => orderKey(a.dict_key) - orderKey(b.dict_key) || a.id - b.id);
    let suggestions = [];
    if (!results.length) suggestions = (await search(term)).results;
    return { term, results, suggestions };
  }
  async function entry(id) {
    if (!dict) return { error: dictError };
    const r = (await q(`SELECT ${COLS} FROM entries WHERE id = ?`, [id]))[0];
    if (!r) return { error: 'Entry not found' };
    const xr = await q('SELECT x.ref_text, x.match, x.target, t.headword AS target_headword, t.dict_key AS target_dict FROM xrefs x LEFT JOIN entries t ON t.id = x.target WHERE x.src = ? ORDER BY x.id', [id]);
    return { ...decorate(r), xrefs: xr.map(x => ({ ...x, target_label: DICT_LABELS[x.target_dict] || '' })) };
  }

  // ---------- notes repository ----------
  const START = '<!-- lex-reader:start (generated; edit outside these markers) -->';
  const END = '<!-- lex-reader:end -->';
  async function writeRepoNote(rel, body) {
    const repo = settings.repo;
    if (!repo?.path) return { skipped: true };
    const old = (await L.folderReadText({ id: repo.path, rel })).text ?? null;
    const block = START + '\n' + body.generated.trim() + '\n' + END;
    let out;
    if (old && old.includes(START) && old.includes(END)) out = old.slice(0, old.indexOf(START)) + block + old.slice(old.indexOf(END) + END.length);
    else if (old) out = old.replace(/\s*$/, '\n\n') + block + '\n';
    else out = (body.header || '') + block + '\n\n' + (body.footer || '');
    if (out !== old) await L.folderWriteText({ id: repo.path, rel, text: out });
    return { file: rel, changed: out !== old };
  }

  // ---------- backup in the notes repository (survives deleting and reinstalling the app) ----------
  // <repo>/.lexreader/notes/<pdf name>.notes.json and <repo>/.lexreader/settings.json. Obsidian and Logseq ignore dot folders.
  const backupKey = name => String(name || 'Untitled').replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
  const repoId = () => settings.repo?.path || null;
  async function backupWrite(rel, text) {
    const id = repoId(); if (!id) return;
    try { await L.folderWriteText({ id, rel: '.lexreader/' + rel, text }); } catch {}
  }
  async function backupRead(rel) {
    const id = repoId(); if (!id) return null;
    try { return (await L.folderReadText({ id, rel: '.lexreader/' + rel })).text ?? null; } catch { return null; }
  }
  // after a fresh install, the first time a notes repository is chosen: bring back settings kept there
  async function restoreSettings() {
    const t = await backupRead('settings.json'); if (!t) return;
    try {
      const old = JSON.parse(t);
      for (const k of ['dictOrder', 'author', 'color', 'night', 'driveClientId']) if (old[k] !== undefined) settings[k] = old[k];
      // reading positions are kept by book name, so they still match after a reinstall
      settings.namedPositions = { ...(old.namedPositions || {}), ...(settings.namedPositions || {}) };
    } catch {}
  }

  // ---------- projects (shared format: lexreader-project v1, see PROJECTS.md) ----------
  // Kept in <notes repository>/.lexreader/projects/ when a repository is set, and always also in the app.
  async function storeRead(rel) {
    const t = await backupRead(rel); if (t != null) return t;
    try { return (await L.appRead({ name: rel.replace(/\//g, '_') })).text ?? null; } catch { return null; }
  }
  async function storeWrite(rel, text) {
    await L.appWrite({ name: rel.replace(/\//g, '_'), text });
    await backupWrite(rel, text);
  }
  async function projectIndex() { try { return JSON.parse(await storeRead('projects/index.json') || '[]'); } catch { return []; } }
  async function walkFolder(fid, rel, depth, out) {
    if (depth > 4 || out.length >= 300) return;
    let items = [];
    try { items = (await L.folderList({ id: fid, rel })).items; } catch { return; }
    items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const it of items) {
      const r = rel ? rel + '/' + it.name : it.name;
      if (it.dir) await walkFolder(fid, r, depth + 1, out);
      else if (out.length < 300) { const id = `f:${fid}/${r}`; names.docs[id] = it.name; out.push({ id, name: it.name, rel: r }); }
    }
  }

  // ---------- incoming files and links ----------
  const openListeners = [];
  async function drainIncoming() {
    const { items } = await L.takePending();
    for (const it of items) {
      let req = null;
      if (it.kind === 'file') { names.docs[it.id] = it.name; req = { file: it.id, page: null }; }
      else if (it.kind === 'url') {
        try { const u = new URL(it.url); if (u.protocol === 'lexreader:') req = { file: u.searchParams.get('file'), page: Number(u.searchParams.get('page')) || null }; } catch {}
      }
      if (req?.file) openListeners.forEach(cb => cb(req));
    }
    return items;
  }
  L.addListener('incoming', () => drainIncoming());

  // ---------- Google Drive (documents "g:<file id>"; see drive.js and LexDrive.swift) ----------
  const driveListeners = [];
  const driveEvent = ev => driveListeners.forEach(cb => cb(ev));
  L.addListener('driveProgress', ev => driveEvent({ type: 'progress', ...ev }));
  const isDrive = id => String(id || '').startsWith('g:');
  const replaced = new Set();   // Drive files whose local copy was exchanged for a newer one since their notes were read
  async function driveSync(id) {
    driveEvent({ type: 'sync', id, state: 'uploading' });
    try {
      const { state } = await L.driveUpload({ id });
      if (state !== 'busy') driveEvent({ type: 'sync', id, state }); // busy: the upload already running reports its own end
    } catch (e) { driveEvent({ type: 'sync', id, state: ['offline', 'signin'].includes(e.code) ? e.code : 'error', message: e.message }); }
  }

  // base64 for appendPdf (only the small appended tail goes over the bridge, never the whole PDF)
  function toB64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }

  window.api = {
    async init() {
      try { const t = (await L.appRead({ name: 'settings.json' })).text; if (t) Object.assign(settings, JSON.parse(t)); } catch {}
      try { names = await L.names(); } catch {}
      await loadDict(await L.dictInfo());
      // refresh the local dictionary copy if the original on Drive changed (in the background)
      L.refreshDictionary().then(loadDict).catch(() => {});
      const first = [];
      openListeners.push(r => first.push(r));
      await drainIncoming();
      openListeners.length = 0;
      const f = first[first.length - 1];
      return { settings, dict, dictError, file: f?.file || null, page: f?.page || null };
    },
    async openDialog() {
      const r = await L.pickPdfs();
      if (r.cancelled) return [];
      r.files.forEach(f => { names.docs[f.id] = f.name; });
      return r.files.map(f => f.id);
    },
    async fileInfo(id) {
      const r = await L.docInfo({ id });
      names.docs[id] = r.name;
      const named = settings.namedPositions?.[backupKey(r.name)];
      if (named && !settings.positions[id]) settings.positions[id] = named;
      if (isDrive(id)) {
        if (r.replaced) replaced.add(id);
        driveEvent({ type: 'opened', id, note: r.note, pending: r.pending, readOnly: r.readOnly });
        if (r.pending) driveSync(id);   // a save that has not reached Drive yet
      }
      return { name: r.name, size: r.size, mtime: r.mtime, url: Cap.convertFileSrc(r.path), path: id };
    },
    async appendPdf(id, size, tail) { return L.appendPdf({ id, expectedSize: size, data: toB64(tail) }); },
    async notesRead(id) {
      const r = await L.sidecarRead({ id });
      let text = r.text, file = r.file;
      if (!text) {
        // nothing in the app or beside the PDF (e.g. after reinstalling): use the copy in the notes repository
        text = await backupRead('notes/' + backupKey(displayName(id)) + '.notes.json');
        if (text) file = 'notes repository backup';
      }
      let data = null; try { data = text ? JSON.parse(text) : null; } catch {}
      // deletions waiting to be written point at objects of the old file; in a new version those numbers can mean something else
      if (replaced.delete(id) && data) data.removed = [];
      return { data, file };
    },
    async notesWrite(id, data) {
      const text = JSON.stringify(data, null, 1);
      const r = await L.sidecarWrite({ id, text });
      backupWrite('notes/' + backupKey(displayName(id)) + '.notes.json', text);
      return r;
    },
    async saveText(defaultPath, text) {
      const r = await L.exportText({ name: String(defaultPath).split('/').pop(), text });
      return r.cancelled ? null : r.name;
    },
    async settingsSet(patch) {
      Object.assign(settings, patch);
      // a newly chosen notes repository: bring back settings kept there (e.g. after reinstalling the app)
      if (patch.repo?.path && settings.restoredFrom !== patch.repo.path) { await restoreSettings(); settings.restoredFrom = patch.repo.path; }
      saveSettings();
      return settings;
    },
    async recentAdd(id) {
      settings.recent = [id, ...settings.recent.filter(x => x !== id)].slice(0, 20); saveSettings(); return settings.recent;
    },
    async positionSet(id, pos) {
      settings.positions[id] = pos;
      (settings.namedPositions ||= {})[backupKey(displayName(id))] = pos;
      saveSettings();
    },
    dictLookup: lookup,
    dictSearch: search,
    dictEntry: entry,
    async dictChoose() {
      try { await loadDict(await L.pickDictionary()); } catch (e) { dict = null; dictError = 'Could not copy the dictionary: ' + e.message; }
      return { dict, dictError };
    },
    async dictBuiltin() { await loadDict(await L.useBuiltinDictionary()); return { dict, dictError }; },
    async dictReload() { await loadDict(await L.dictInfo()); return { dict, dictError }; },
    async confirm(opts) { return window.confirm(opts.message) ? 0 : 1; },
    setDirty() {},
    closeNow() {},
    newWindow(f) { if (f) openListeners.forEach(cb => cb({ file: f, page: null })); },
    toggleDevtools() {},
    toggleFullscreen() {},
    showInFolder() {},
    copy(t) { L.copyText({ text: t }); },
    pathForFile() { return null; },
    async repoChoose() {
      const r = await L.pickFolder();
      if (r.cancelled) return null;
      names.folders[r.id] = r.name;
      const kind = r.obsidian ? 'obsidian' : r.logseq ? 'logseq' : 'folder';
      return { path: r.id, kind, subfolder: kind === 'logseq' ? 'pages' : 'Reading Notes', name: r.name, git: r.git };
    },
    repoSync: (pdf, rel, body) => writeRepoNote(rel, body),
    async repoOpen(rel) {
      const repo = settings.repo; if (!repo) return;
      let url = null;
      if (repo.kind === 'obsidian') url = `obsidian://open?vault=${encodeURIComponent(repo.name)}&file=${encodeURIComponent(rel.replace(/\.md$/i, ''))}`;
      else if (repo.kind === 'logseq') url = `logseq://graph/${encodeURIComponent(repo.name)}?page=${encodeURIComponent(rel.replace(/^pages\//, '').replace(/\.md$/i, ''))}`;
      if (url) await L.openExternal({ url });
    },
    currentFile() {},
    onGotoPage() {},
    onSaveAndClose() {},
    // iOS additions
    onOpenRequest(cb) { openListeners.push(cb); },
    displayName,
    async booksFolderChoose() {
      const r = await L.pickFolder();
      if (r.cancelled) return null;
      names.folders[r.id] = r.name;
      settings.books = { id: r.id, name: r.name }; saveSettings();
      return settings.books;
    },
    async booksList(rel) { return (await L.folderList({ id: settings.books.id, rel: rel || '' })).items; },
    booksDocId(rel) { return `f:${settings.books.id}/${rel}`; },
    docKey: name => backupKey(name),
    driveStatus: () => L.driveStatus(),
    driveSignIn: clientId => L.driveSignIn({ clientId }),
    driveSignOut: () => L.driveSignOut(),
    async driveList(o) { const r = await L.driveList(o); r.items.forEach(f => { if (!f.dir) names.docs['g:' + f.id] = f.name; }); return r; },
    driveClear: keep => L.driveClear({ keep: keep || '' }),
    driveCancel: id => L.driveCancel({ id }),
    async driveTakeRemote(id) { await L.driveTakeRemote({ id }); replaced.add(id); },
    driveSync,
    onDrive(cb) { driveListeners.push(cb); },
    async pickPdfFiles() {
      const r = await L.pickPdfs();
      if (r.cancelled) return [];
      r.files.forEach(f => { names.docs[f.id] = f.name; });
      return r.files;
    },
    async importFolder() {
      const r = await L.pickFolder();
      if (r.cancelled) return null;
      names.folders[r.id] = r.name;
      const files = [];
      await walkFolder(r.id, '', 0, files);
      return { name: r.name, fid: r.id, files };
    },
    // Projects: lex-project/1, shared with Windows (see PROJECTS.md). Saved beside the PDFs when the project came from a folder
    // the app can write to, else in <notes repo>/.lexreader/projects/<name>.lexproject.json; always mirrored inside the app.
    // This app's own list of known project files is projects/index.json (not shared). Unknown fields are kept.
    projectsList: projectIndex,
    async projectLoad(id) {
      const meta = (await projectIndex()).find(x => x.id === id);
      let t = null;
      if (meta?.where?.kind === 'folder') { try { t = (await L.folderReadText({ id: meta.where.fid, rel: meta.where.rel })).text ?? null; } catch {} }
      else if (meta?.where?.kind === 'repo' && repoId()) { try { t = (await L.folderReadText({ id: repoId(), rel: meta.where.rel })).text ?? null; } catch {} }
      if (!t) { try { t = (await L.appRead({ name: `projects_${id}.json` })).text ?? null; } catch {} }
      try { const p = JSON.parse(t); p._where = meta?.where; return p; } catch { return null; }
    },
    async projectSave(p) {
      p.updated = new Date().toISOString();
      const where = p._where || { kind: 'repo', rel: '.lexreader/projects/' + backupKey(p.name) + '.lexproject.json' };
      const { _where, ...plain } = p;
      const text = JSON.stringify(plain, null, 1);
      await L.appWrite({ name: `projects_${p.id}.json`, text });
      if (where.kind === 'folder') { try { await L.folderWriteText({ id: where.fid, rel: where.rel, text }); } catch {} }
      else if (repoId()) { try { await L.folderWriteText({ id: repoId(), rel: where.rel, text }); } catch {} }
      p._where = where;
      const idx = (await projectIndex()).filter(x => x.id !== p.id);
      idx.unshift({ id: p.id, name: p.name, updated: p.updated, documents: p.documents.length, notes: p.notes.length, where });
      await storeWrite('projects/index.json', JSON.stringify(idx, null, 1));
    },
    async projectDelete(id) {
      const idx = (await projectIndex()).filter(x => x.id !== id);
      await storeWrite('projects/index.json', JSON.stringify(idx, null, 1));
    },
  };
})();
