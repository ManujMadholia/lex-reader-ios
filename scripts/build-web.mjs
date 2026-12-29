// Copies the web UI and the pdf.js files Capacitor needs into www/.
// pdf.js "legacy" build is used so older iOS versions (16+) run it.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { patchWorker } from './patch-worker.mjs';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const www = join(root, 'www');
const pdfjs = join(root, 'node_modules', 'pdfjs-dist');
rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
cpSync(join(root, 'web'), www, { recursive: true });
cpSync(join(root, 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js'), join(www, 'capacitor.js'));
const skip = f => !f.endsWith('.map') && !f.endsWith('.d.mts');
for (const [from, to] of [
  ['legacy/build', 'pdfjs/build'], ['legacy/web', 'pdfjs/web'],
  ['cmaps', 'pdfjs/cmaps'], ['standard_fonts', 'pdfjs/standard_fonts'], ['wasm', 'pdfjs/wasm'], ['iccs', 'pdfjs/iccs'],
]) cpSync(join(pdfjs, from), join(www, to), { recursive: true, filter: skip });
// Lex Reader's worker: the stock one plus margin notes; the stock copy is not shipped
writeFileSync(join(www, 'pdf.worker.lex.mjs'), patchWorker(readFileSync(join(pdfjs, 'legacy', 'build', 'pdf.worker.mjs'), 'utf8')));
rmSync(join(www, 'pdfjs', 'build', 'pdf.worker.mjs'));
rmSync(join(www, 'pdfjs', 'build', 'pdf.worker.min.mjs'), { force: true });
console.log('web assets ready in www/');
