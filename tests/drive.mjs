// Google Drive in the iPad UI, end to end in an iPad-sized touch browser with a mock plugin (tests/mock.js).
// npm run build:web; node tests/serve.mjs; node tests/drive.mjs [screenshot folder]
import { createRequire } from 'node:module'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2], tmp = n => new URL('./tmp/' + n, import.meta.url);
fs.mkdirSync(tmp(''), { recursive: true }); fs.copyFileSync(new URL('./sample-test.pdf', import.meta.url), tmp('drive-remote.pdf')); fs.rmSync(tmp('drive-local.pdf'), { force: true });
const original = fs.readFileSync(tmp('drive-remote.pdf'));
const b = await chromium.launch(), c = await b.newContext({ viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
const page = async () => { const p = await c.newPage(); p.on('pageerror', e => { console.log('page error:', e.message); process.exitCode = 1; }); await p.goto('http://localhost:8123/'); await p.waitForFunction(() => window.__lex); return p; };
const shot = async (p, n) => { if (out) await p.screenshot({ path: `${out}/${n}.png` }); };
const mark = (p, i, note) => p.evaluate(async ([i, note]) => { // highlight the i-th longer line of page 1 and save
  const { S, touch, saveToPdf } = window.__lex; let t;
  for (let k = 0; k < 50 && !(t = [...document.querySelectorAll('.page[data-page-number="1"] .textLayer span')].filter(x => !x.children.length && x.textContent.trim().length > 20)[i]); k++) await new Promise(r => setTimeout(r, 100));
  const v = window.__lex.viewer.getPageView(0), pr = v.div.getBoundingClientRect(), r = t.getBoundingClientRect();
  const [x1, y1] = v.viewport.convertToPdfPoint(r.left - pr.left, r.bottom - pr.top), [x2, y2] = v.viewport.convertToPdfPoint(r.right - pr.left, r.top - pr.top);
  S.annots.push({ id: crypto.randomUUID(), page: 1, rects: [[x1, y1, x2, y2]], color: '#a5d6a7', text: t.textContent, note, author: 'T', created: new Date().toISOString(), modified: '', pdfRef: null, popupRef: null, synced: false, origin: 'app' });
  touch([1]); await new Promise(r => setTimeout(r, 600)); return saveToPdf();
}, [i, note]);
const notes = p => p.evaluate(() => window.__lex.S.annots.filter(a => a.origin === 'app').map(a => a.note).sort());
const footer = (p, t) => p.waitForFunction(t => document.querySelector('#driveState').textContent.includes(t), t, { timeout: 8000 });

let p = await page();
await shot(p, 'home'); await p.tap('#home [data-h=drive]');
await p.fill('#gdCid', 'nonsense'); await p.tap('#gdGo'); await p.waitForFunction(() => document.querySelector('#gdErr').textContent.includes('not a Google client ID'));
await shot(p, 'signin');
await p.fill('#gdCid', '1-a.apps.googleusercontent.com'); await p.tap('#gdGo'); await p.waitForSelector('#gdList a');
assert.equal(await p.locator('#gdList a').nth(1).locator('span').textContent(), 'Loose <b>.pdf', 'names are shown as text');
await p.tap('#gdList a[data-id=law]'); await p.waitForSelector('#gdList a[data-id=book1]'); await shot(p, 'browser');
await p.fill('#gdFind', "O'Sullivan"); await p.waitForFunction(() => window.__drive.queries.some(q => q.startsWith("name contains 'O\\'Sullivan' and")));
await p.fill('#gdFind', ''); await p.waitForFunction(() => document.querySelectorAll('#gdList a').length === 2 && document.querySelector('#gdPath').textContent.includes('Law books'));
await p.tap('#gdList a[data-id=book1]'); await p.waitForFunction(() => window.__lex.S.path === 'g:book1');
assert(await mark(p, 0, 'first')); await footer(p, 'Saved to Google Drive'); await shot(p, 'saved');
let remote = fs.readFileSync(tmp('drive-remote.pdf'));
assert(remote.length > original.length && remote.subarray(0, original.length).equals(original), 'the note reached Drive, original bytes kept');

// offline: kept, then uploaded on request
await p.evaluate(() => { window.__drive.fail = 'offline'; }); assert(await mark(p, 1, 'second')); await footer(p, 'Waiting to upload'); await shot(p, 'waiting');
assert(fs.readFileSync(tmp('drive-remote.pdf')).equals(remote));
await p.evaluate(() => { window.__drive.fail = null; }); await p.tap('#driveState'); await footer(p, 'Saved to Google Drive');

// the PC saves another note into the file on Drive while the iPad has one waiting: combine both
const pc = await (await b.newContext({ viewport: { width: 1194, height: 834 } })).newPage(); await pc.goto('http://localhost:8123/'); await pc.waitForFunction(() => window.__lex);
await pc.evaluate(() => window.__lex.openFile('d:pc')); assert(await mark(pc, 3, 'from the PC'));
remote = fs.readFileSync(tmp('drive-remote.pdf'));
assert(await mark(p, 2, 'third')); await p.waitForSelector('#gcOk'); await shot(p, 'conflict');
assert(fs.readFileSync(tmp('drive-remote.pdf')).equals(remote), 'nothing overwritten before the answer');
await p.tap('#gcOk'); await footer(p, 'Saved to Google Drive'); await p.waitForTimeout(800);
const all = ['first', 'from the PC', 'second', 'third'];
assert.deepEqual(await notes(p), all, 'the iPad has every note once');
await pc.reload(); await pc.waitForFunction(() => window.__lex); await pc.evaluate(() => { sessionStorage.clear(); return window.__lex.openFile('d:pc'); }); await pc.waitForTimeout(1500);
assert.deepEqual(await notes(pc), all, 'and so has the file on Drive');

// several PDFs into a project
await p.evaluate(() => window.__lex.HOME.show()); await p.tap('#home .hhead [data-h=new]'); await p.tap('#hnDrive'); await p.waitForSelector('#gdAll'); await p.waitForSelector('#gdList a[data-id=book1]');
await p.tap('#gdAll'); await shot(p, 'pick'); assert.equal(await p.textContent('#gdAdd'), 'Add 2 PDFs'); await p.tap('#gdAdd');
await p.waitForFunction(() => window.__lex.S.project?.documents.length === 2);
assert.deepEqual(await p.evaluate(() => window.__lex.S.project.documents.map(d => d.locators.ios)), ['g:book1', 'g:x2']);
await b.close(); console.log('drive: ok');
