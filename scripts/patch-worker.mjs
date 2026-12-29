// Makes Lex Reader's build of the pdf.js worker from the stock one. Three small additions:
//  - write a margin note as a standard FreeText "callout" annotation (box + line to the passage) with our own appearance
//  - write and read the annotation name (/NM), so a highlight and its note keep the same ids on every device
//  - hand our margin notes to the app instead of painting them, so they can be edited in place
// Every patch must match exactly once: a pdf.js update that moves this code fails the build instead of silently losing notes.
// Usage: node scripts/patch-worker.mjs <pdf.worker.mjs> <out.mjs>
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function patchWorker(src) {
  const inClass = (cls, from, to) => {
    const a = src.indexOf(`\nclass ${cls} extends MarkupAnnotation {`);
    const b = src.indexOf('\nclass ', a + 10);
    if (a < 0 || b < 0) throw new Error('patch-worker: class not found: ' + cls);
    const body = src.slice(a, b);
    if (body.split(from).length !== 2) throw new Error(`patch-worker: expected one match in ${cls}: ${from}`);
    src = src.slice(0, a) + body.replace(from, () => to) + src.slice(b);
  };
  // ---- reading ----
  inClass('FreeTextAnnotation', '    this.setDefaultAppearance(params);\n', `    this.setDefaultAppearance(params);
    const lxNote = params.dict.get("LXNote");
    if (lxNote instanceof Dict) {
      const str = k => { const v = lxNote.get(k); return typeof v === "string" ? stringToPDFString(v) : ""; };
      const num = k => { const v = lxNote.getArray(k); return Array.isArray(v) ? v.filter(x => typeof x === "number") : null; };
      this.data.lxNote = { id: str("H"), quote: str("Q"), chapter: str("Ch"), written: str("W"), box: num("Box"), rects: num("R"), hl: num("HC"),
        open: lxNote.get("Open") === true, showQuote: lxNote.get("SQ") === true, pinned: lxNote.get("Pin") === true,
        rd: params.dict.getArray("RD") || null };
    }
`);
  inClass('FreeTextAnnotation', '    this.data.noHTML = false;\n', '    this.data.noHTML = !!(params.dict.get("LXNote") instanceof Dict);\n');
  inClass('FreeTextAnnotation', '  get hasTextContent() {\n', `  mustBeViewed(annotationStorage, renderForms) {
    return this.data.lxNote ? false : super.mustBeViewed(annotationStorage, renderForms);
  }
  get hasTextContent() {
`);
  inClass('HighlightAnnotation', '    this.data.noHTML = false;\n', `    this.data.noHTML = false;
    const lxNM = dict.get("NM");
    this.data.lxNM = typeof lxNM === "string" ? stringToPDFString(lxNM) : null;
    if (dict.get("LXM") === true) this.data.noHTML = true;
`);
  // ---- writing ----
  inClass('HighlightAnnotation', '    if (apRef || ap) {\n', `    if (annotation.lx) {
      highlight.set("NM", stringToAsciiOrUTF16BE(annotation.lx.nm));
      if (annotation.lx.contents) {
        highlight.set("Contents", stringToAsciiOrUTF16BE(annotation.lx.contents));
      }
      if (annotation.lx.margin) highlight.set("LXM", true);
    }
    if (apRef || ap) {
`);
  inClass('FreeTextAnnotation', '    if (apRef || ap) {\n', `    if (annotation.lx) {
      const lx = annotation.lx, s = stringToAsciiOrUTF16BE;
      freetext.set("NM", s(lx.nm));
      freetext.set("Subj", s("Margin note"));
      freetext.set("M", \`D:\${getModificationDate(date)}\`);
      freetext.set("DA", lx.da);
      freetext.set("C", lx.fill);
      freetext.delete("Border");
      const bs = new Dict(xref);
      bs.setIfName("Type", "Border");
      bs.set("W", 0.6);
      bs.setIfName("S", "S");
      freetext.set("BS", bs);
      freetext.set("IT", Name.get("FreeTextCallout"));
      freetext.set("CL", lx.line);
      freetext.set("LE", Name.get("Circle"));
      freetext.set("RD", lx.rd);
      const n = new Dict(xref);
      n.set("H", s(lx.id)); n.set("W", s(value)); n.set("Q", s(lx.quote)); n.set("Ch", s(lx.chapter));
      n.set("Box", lx.box); n.set("R", lx.rects); n.set("HC", lx.hl);
      n.set("Open", lx.open); n.set("SQ", lx.showQuote); n.set("Pin", lx.pinned);
      freetext.set("LXNote", n);
    }
    if (apRef || ap) {
`);
  inClass('FreeTextAnnotation', '    if (!color) {\n      return null;\n    }\n', `    if (!color) {
      return null;
    }
    if (annotation.lx) {
      const lx = annotation.lx;
      const res = new Dict(xref), fonts = new Dict(xref), apDict = new Dict(xref);
      const mk = name => {
        const f = new Dict(xref);
        f.setIfName("Type", "Font"); f.setIfName("Subtype", "Type1"); f.setIfName("BaseFont", name); f.setIfName("Encoding", "WinAnsiEncoding");
        return f;
      };
      fonts.set("Helv", baseFontRef || mk("Helvetica"));
      fonts.set("HelvO", mk("Helvetica-Oblique"));
      res.set("Font", fonts);
      if (lx.image) {
        const d = new Dict(xref);
        d.setIfName("Type", "XObject"); d.setIfName("Subtype", "Image");
        d.set("Width", lx.image.w); d.set("Height", lx.image.h);
        d.setIfName("ColorSpace", "DeviceRGB"); d.set("BitsPerComponent", 8);
        d.setIfName("Filter", "DCTDecode"); d.set("Length", lx.image.data.length);
        const ref = xref.getNewTemporaryRef();
        params.changes.put(ref, { data: new Stream(lx.image.data, 0, lx.image.data.length, d) });
        const xo = new Dict(xref);
        xo.set("Im0", ref);
        res.set("XObject", xo);
      }
      apDict.set("FormType", 1);
      apDict.setIfName("Subtype", "Form");
      apDict.setIfName("Type", "XObject");
      apDict.set("BBox", rect);
      apDict.set("Length", lx.content.length);
      apDict.set("Resources", res);
      return new StringStream(lx.content, apDict);
    }
`);
  const call = `          promises.push(FreeTextAnnotation.createNewAnnotation(xref, annotation, changes, {
            evaluator,
`;
  if (src.split(call).length !== 2) throw new Error('patch-worker: FreeText save call not found');
  return src.replace(call, call + '            changes,\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(process.argv[3], patchWorker(readFileSync(process.argv[2], 'utf8')));
  console.log('patched worker written to', process.argv[3]);
}
