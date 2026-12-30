// node tests/serve.mjs  -> http://localhost:8123/ serves www/ with the mock plugin, and tests/ (Range requests supported)
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.pdf': 'application/pdf', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
// LEX_DICT=<law_dictionaries.sqlite> gives the mock plugin real dictionary lookups (Node 22+)
const dict = process.env.LEX_DICT ? new (await import('node:sqlite')).DatabaseSync(process.env.LEX_DICT, { readOnly: true }) : null;
http.createServer((req, res) => {
  if (req.url === '/dict' && req.method === 'POST') {
    let b = ''; req.on('data', d => { b += d; }); req.on('end', () => {
      try { const { sql, params } = JSON.parse(b); const rows = dict ? dict.prepare(sql).all(...params) : []; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ rows })); }
      catch (e) { res.writeHead(500); res.end(String(e)); }
    }); return;
  }
  if (req.url.startsWith('/copy?') && req.method === 'POST') { // tests/tmp files standing in for Google Drive and the local copy
    const p = new URL(req.url, 'http://x').searchParams, at = n => path.join(root, 'tests/tmp', path.basename(p.get(n)));
    fs.copyFileSync(at('from'), at('to')); return res.end('ok');
  }
  let u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = u.startsWith('/tests/') ? path.join(root, u) : path.join(root, 'www', u === '/' ? 'index.html' : u);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  const ty = types[path.extname(f)] || 'application/octet-stream';
  if (f.endsWith('index.html')) {
    const html = fs.readFileSync(f, 'utf8').replace('<script src="ios-bridge.js">', '<script src="/tests/mock.js"></script><script src="ios-bridge.js">').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
    res.writeHead(200, { 'content-type': ty }); return res.end(html);
  }
  if (req.method === 'POST' && u.startsWith('/tests/tmp/')) { // the app's append-only save
    let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { if (fs.statSync(f).size !== +new URL(req.url, 'http://x').searchParams.get('expect')) { res.writeHead(409); return res.end(); } fs.appendFileSync(f, Buffer.from(b, 'base64')); res.end('ok'); }); return;
  }
  const size = fs.statSync(f).size; const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (m) { const s = +m[1], e = m[2] ? +m[2] : size - 1; res.writeHead(206, { 'content-type': ty, 'content-range': `bytes ${s}-${e}/${size}`, 'content-length': e - s + 1 }); return fs.createReadStream(f, { start: s, end: e }).pipe(res); }
  res.writeHead(200, { 'content-type': ty, 'content-length': size }); if (req.method === 'HEAD') return res.end(); fs.createReadStream(f).pipe(res);
}).listen(8123, () => console.log('http://localhost:8123/'));
