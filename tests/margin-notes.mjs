// Margin notes, end to end in an iPad-sized touch browser: write, link, save into the PDF, reopen without the notes file.
// Needs a book with a blank right side at tests/tmp/book.pdf, `npm run build:web` and `node tests/serve.mjs`.
// node tests/margin-notes.mjs [page] [screenshot folder]
import { createRequire } from 'node:module'; import assert from 'node:assert/strict'; import fs from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const pg = +(process.argv[2] || 60), out = process.argv[3], file = new URL('./tmp/book.pdf', import.meta.url), before = fs.readFileSync(file);
const b = await chromium.launch();
const open = async () => {
  const c = await b.newContext({ viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true }); const p = await c.newPage();
  p.on('pageerror', e => { console.log('page error:', e.message); process.exitCode = 1; });
  await p.goto('http://localhost:8123/'); await p.waitForFunction(() => window.__lex);
  await p.evaluate(() => { window.__lex.WS.show(false); document.querySelector('#sidebar').classList.add('hidden'); return window.__lex.openFile('d:book'); });
  const col = await p.evaluate(() => window.__lex.MN.column()); assert(col, 'a notes column was found');
  await p.evaluate(n => { window.__lex.viewer.currentPageNumber = n; }, pg);
  await p.waitForSelector(`.page[data-page-number="${pg}"] .textLayer span`, { state: 'attached' }); await p.waitForTimeout(900);
  return p;
};
const shot = async (p, n) => { if (out) await p.screenshot({ path: `${out}/${n}.png` }); };
const sel = (p, i) => p.evaluate(([n, i]) => { // the i-th longer line of the page
  const t = [...document.querySelectorAll(`.page[data-page-number="${n}"] .textLayer span`)].filter(x => !x.children.length && x.textContent.trim().length > 40)[i];
  const r = document.createRange(); r.setStart(t.firstChild, 4); r.setEnd(t.firstChild, 30); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return s.toString();
}, [pg, i]);
let p = await open();
await sel(p, 2); await p.waitForSelector('#pop:not(.hidden) [data-act=note]'); await shot(p, 'pop'); await p.tap('#pop [data-act=note]'); await p.waitForSelector('.mnEdit');
await p.keyboard.type('Compare O’Sullivan 2.39'); await shot(p, 'edit'); await p.keyboard.press('Control+Enter'); await p.waitForTimeout(200);
await sel(p, 9); await p.waitForSelector('#pop:not(.hidden) [data-act=snippet]'); await p.tap('#pop [data-act=snippet]'); await p.waitForTimeout(300);
assert.equal(await p.locator('.mnBox').count(), 2);
await p.locator('.mnBox').first().tap(); await p.waitForSelector('#mnBar:not(.hidden)'); assert.equal(await p.locator('.mn.sel').count(), 1); await shot(p, 'selected');
const hl = await p.locator('.hl').last().boundingBox(); await p.touchscreen.tap(hl.x + 8, hl.y + hl.height / 2); await p.waitForTimeout(300);
assert.equal(await p.evaluate(() => document.querySelector('.mn.sel')?.dataset.id), await p.evaluate(() => window.__lex.S.annots[1].id), 'tapping the highlight selects its note');
assert(await p.evaluate(() => window.__lex.saveToPdf())); await p.waitForTimeout(500);
assert(await p.evaluate(() => window.__lex.S.annots.every(a => a.synced && a.mnRef)), 'everything is in the PDF');
const ids = await p.evaluate(() => window.__lex.S.annots.map(a => a.id).sort());
const after = fs.readFileSync(file); assert(after.length > before.length && after.subarray(0, before.length).equals(before), 'the original bytes are untouched');
p = await open(); await p.waitForTimeout(500); // a fresh context has no notes file: everything must come back from the PDF
const back = await p.evaluate(() => window.__lex.S.annots.map(a => ({ id: a.id, note: a.note, quote: a.mn?.quote, synced: a.synced })));
assert.deepEqual(back.map(x => x.id).sort(), ids); assert(back.some(x => x.note === 'Compare O’Sullivan 2.39')); assert(back.some(x => x.quote)); assert(back.every(x => x.synced));
await shot(p, 'reopened'); await b.close(); console.log('margin notes: ok');
