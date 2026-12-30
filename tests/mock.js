// Browser test harness only: an in-memory stand-in for the native LexFiles plugin.
(() => {
  const store = JSON.parse(sessionStorage.getItem('lexmock') || '{}');
  const save = () => sessionStorage.setItem('lexmock', JSON.stringify(store));
  const docs = { 'd:sample': { name: 'Sample Contract Law.pdf', path: '/tests/sample-test.pdf' }, 'd:book': { name: 'Book.pdf', path: '/tests/tmp/book.pdf' } }; // tests/tmp: put a copy of any PDF there
  const ok = v => Promise.resolve(v);
  // Google Drive: one book whose local copy is tests/tmp/drive-local.pdf and whose Drive version is tests/tmp/drive-remote.pdf.
  // window.__drive steers it: { signedIn, fail: 'offline'|'signin', base: size of the version the local copy came from, pending }
  const D = window.__drive = Object.assign({ signedIn: false, fail: null, base: null, pending: false, uploads: 0 }, store.drive);
  const keep = () => { store.drive = { ...D }; save(); };
  docs['g:book1'] = { name: "Atiyah's Contract.pdf", path: '/tests/tmp/drive-local.pdf' };
  docs['d:pc'] = { name: 'On the PC.pdf', path: '/tests/tmp/drive-remote.pdf' };
  const err = (code, m) => Promise.reject(Object.assign(new Error(m), { code }));
  const len = p => fetch(p, { method: 'HEAD' }).then(r => (r.ok ? +r.headers.get('content-length') : null));
  const cp = (from, to) => fetch(`/copy?from=${from}&to=${to}`, { method: 'POST' });
  const L = '/tests/tmp/drive-local.pdf', R = '/tests/tmp/drive-remote.pdf';
  const TREE = { root: [{ id: 'law', name: 'Law books', dir: true, size: 0 }, { id: 'x1', name: 'Loose <b>.pdf', dir: false, size: 2e6 }],
    law: [{ id: 'book1', name: "Atiyah's Contract.pdf", dir: false, size: 27000 }, { id: 'x2', name: 'Anson.pdf', dir: false, size: 3e6 }] };
  const dst = () => ({ signedIn: D.signedIn, clientId: D.signedIn ? '1-a.apps.googleusercontent.com' : '', email: D.signedIn ? 'reader@example.com' : '', pending: D.pending ? ['g:book1'] : [], cacheBytes: 27000 });
  const driveMock = {
    driveStatus: () => ok(dst()), driveClear: () => ok(dst()), driveCancel: () => ok({}),
    driveSignIn: ({ clientId }) => (/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId) ? (D.signedIn = true, D.fail = null, keep(), ok(dst())) : err('clientid', 'That is not a Google client ID.')),
    driveSignOut: () => { D.signedIn = false; keep(); return ok(dst()); },
    driveList: ({ q, orderBy }) => { (D.queries ||= []).push(q); if (D.fail) return err(D.fail, 'Drive: ' + D.fail);
      const m = /^'(.*?)' in parents/.exec(q); return ok({ items: m ? TREE[m[1]] || [] : [...TREE.root, ...TREE.law].filter(f => !f.dir) }); },
    async driveUpload() {
      if (D.fail) return err(D.fail, 'Drive: ' + D.fail);
      if (!D.pending) return { state: 'done' };
      if (await len(R) !== D.base) return { state: 'conflict' };
      await cp('drive-local.pdf', 'drive-remote.pdf'); D.base = await len(R); D.pending = false; D.uploads++; keep(); return { state: 'done' };
    },
    async driveTakeRemote() { await cp('drive-remote.pdf', 'drive-local.pdf'); D.base = await len(R); D.pending = false; keep(); return {}; },
  };
  async function driveInfo() {
    if (!D.signedIn && D.base == null) return err('signin', 'Sign in');
    let replaced = false;
    if (!D.pending && !D.fail && await len(R) !== D.base) { replaced = D.base != null; await cp('drive-remote.pdf', 'drive-local.pdf'); D.base = await len(R); keep(); }
    return { name: docs['g:book1'].name, size: await len(L), mtime: 0, path: L, pending: D.pending, readOnly: false, replaced, ...(D.fail ? { note: D.fail } : {}) };
  }
  window.__LEX_MOCK = {
    addListener() {}, takePending: () => ok({ items: [] }), names: () => ok({ docs: { 'd:sample': 'Sample Contract Law.pdf' }, folders: {} }),
    appRead: ({ name }) => ok({ text: store['app:' + name] ?? null }),
    appWrite: ({ name, text }) => { store['app:' + name] = text; save(); return ok({}); },
    ...(() => { // real lookups when serve.mjs was started with LEX_DICT=<law_dictionaries.sqlite>
      const query = ({ sql, params = [] }) => fetch('/dict', { method: 'POST', body: JSON.stringify({ sql, params }) }).then(r => (r.ok ? r.json() : { rows: [] }));
      const info = () => query({ sql: 'SELECT count(*) AS n FROM entries' }).then(r => (r.rows[0] ? { count: r.rows[0].n, name: 'Built-in', builtin: true, hasBuiltin: true } : { error: 'No dictionary in test harness' }));
      return { dictInfo: info, refreshDictionary: info, useBuiltinDictionary: info, dictQuery: query };
    })(),
    ...driveMock,
    docInfo: ({ id }) => id.startsWith('g:') ? driveInfo() : fetch(docs[id].path, { method: 'HEAD' }).then(r => ({ name: docs[id].name, size: +r.headers.get('content-length'), mtime: 0, path: docs[id].path })),
    sidecarRead: ({ id }) => ok({ text: store['side:' + id] ?? null, file: 'mock' }),
    sidecarWrite: ({ id, text }) => { store['side:' + id] = text; save(); return ok({ file: 'mock' }); },
    folderReadText: ({ rel }) => ok({ text: store['f:' + rel] ?? null }),
    folderWriteText: ({ rel, text }) => { store['f:' + rel] = text; save(); return ok({}); },
    folderList: () => ok({ items: [] }), pickPdfs: () => ok({ files: [{ id: 'd:sample', name: 'Sample Contract Law.pdf' }] }),
    pickFolder: () => ok({ cancelled: true }), copyText: () => ok({}), openExternal: () => ok({}), exportText: () => ok({ cancelled: true }),
    appendPdf: ({ id, expectedSize, data }) => (id.startsWith('g:') && (D.pending = true, keep()), docs[id].path.startsWith('/tests/tmp/') ? fetch(docs[id].path + '?expect=' + expectedSize, { method: 'POST', body: data }).then(r => { if (!r.ok) throw new Error('append failed'); return { size: 0 }; }) : ok({ size: 0 })), pickDictionary: () => ok({ cancelled: true }),
  };
  if (!store['app:settings.json']) store['app:settings.json'] = JSON.stringify({ repoSkipped: true, recent: ['d:sample'], positions: {}, author: 'Manuj' });
})();
