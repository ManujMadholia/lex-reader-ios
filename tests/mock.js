// Browser test harness only: an in-memory stand-in for the native LexFiles plugin.
(() => {
  const store = JSON.parse(sessionStorage.getItem('lexmock') || '{}');
  const save = () => sessionStorage.setItem('lexmock', JSON.stringify(store));
  const docs = { 'd:sample': { name: 'Sample Contract Law.pdf', path: '/tests/sample-test.pdf' }, 'd:book': { name: 'Book.pdf', path: '/tests/tmp/book.pdf' } }; // tests/tmp: put a copy of any PDF there
  const ok = v => Promise.resolve(v);
  window.__LEX_MOCK = {
    addListener() {}, takePending: () => ok({ items: [] }), names: () => ok({ docs: { 'd:sample': 'Sample Contract Law.pdf' }, folders: {} }),
    appRead: ({ name }) => ok({ text: store['app:' + name] ?? null }),
    appWrite: ({ name, text }) => { store['app:' + name] = text; save(); return ok({}); },
    ...(() => { // real lookups when serve.mjs was started with LEX_DICT=<law_dictionaries.sqlite>
      const query = ({ sql, params = [] }) => fetch('/dict', { method: 'POST', body: JSON.stringify({ sql, params }) }).then(r => (r.ok ? r.json() : { rows: [] }));
      const info = () => query({ sql: 'SELECT count(*) AS n FROM entries' }).then(r => (r.rows[0] ? { count: r.rows[0].n, name: 'Built-in', builtin: true, hasBuiltin: true } : { error: 'No dictionary in test harness' }));
      return { dictInfo: info, refreshDictionary: info, useBuiltinDictionary: info, dictQuery: query };
    })(),
    docInfo: ({ id }) => fetch(docs[id].path, { method: 'HEAD' }).then(r => ({ name: docs[id].name, size: +r.headers.get('content-length'), mtime: 0, path: docs[id].path })),
    sidecarRead: ({ id }) => ok({ text: store['side:' + id] ?? null, file: 'mock' }),
    sidecarWrite: ({ id, text }) => { store['side:' + id] = text; save(); return ok({ file: 'mock' }); },
    folderReadText: ({ rel }) => ok({ text: store['f:' + rel] ?? null }),
    folderWriteText: ({ rel, text }) => { store['f:' + rel] = text; save(); return ok({}); },
    folderList: () => ok({ items: [] }), pickPdfs: () => ok({ files: [{ id: 'd:sample', name: 'Sample Contract Law.pdf' }] }),
    pickFolder: () => ok({ cancelled: true }), copyText: () => ok({}), openExternal: () => ok({}), exportText: () => ok({ cancelled: true }),
    appendPdf: ({ id, expectedSize, data }) => (docs[id].path.startsWith('/tests/tmp/') ? fetch(docs[id].path + '?expect=' + expectedSize, { method: 'POST', body: data }).then(r => { if (!r.ok) throw new Error('append failed'); return { size: 0 }; }) : ok({ size: 0 })), pickDictionary: () => ok({ cancelled: true }),
  };
  if (!store['app:settings.json']) store['app:settings.json'] = JSON.stringify({ repoSkipped: true, recent: ['d:sample'], positions: {}, author: 'Manuj' });
})();
