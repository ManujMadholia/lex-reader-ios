# Lex Reader shared formats (Windows + iPad) — FINAL, agreed 14 Dec 2026

Both apps read and write these and keep any field they don't know when rewriting a file.

## Per-PDF notes (sidecar) — unchanged file, one new field
`<file>.pdf.notes.json`: `{ app, format, pdf, pdfSize, updated, annotations[], removed[] }`.
Annotation fields: `id` (uuid), `page` (1-based), `rects` [[x1,y1,x2,y2]] in PDF user space, `color` "#rrggbb", `text`, `note`, `author`,
`created`, `modified`, `pdfRef`, `popupRef`, `group`, **`origin`**: `"app"` (made in Lex Reader) | `"pdf"` (found in the PDF, made by another program).
Old files without `origin`: `imported: true` means `"pdf"`, anything else `"app"`.

Saving into the PDF: the highlight author `/T` is written as `"<author> · Lex Reader"`. Reading a PDF: a highlight whose `/T` ends with
`Lex Reader` gets origin `"app"`, and the suffix is stripped for display.

Setting `showPdfHighlights` (default `false`): the notes list shows only origin `"app"`; when true it also shows origin `"pdf"`.

## Project file: `<Project name>.lexproject.json`
```json
{
  "format": "lex-project/1",
  "id": "uuid", "name": "Contract law reading", "created": "ISO", "updated": "ISO",
  "folders": ["relative/folder"],
  "documents": [
    { "id": "uuid", "path": "relative/path/Book.pdf", "name": "Book.pdf", "added": "ISO",
      "absPath": "optional absolute fallback",
      "locators": { "windows": "G:\\My Drive\\...\\Book.pdf", "ios": "d:UUID or f:folderId/rel/Book.pdf" } }
  ],
  "notes": [
    { "id": "uuid", "text": "Markdown allowed", "color": "#fff176", "created": "ISO", "modified": "ISO",
      "links": [ { "doc": "<document id>", "page": 12, "annotation": "<annotation id or null>", "quote": "selected text (optional)" } ] }
  ],
  "activeDoc": "<document id>",
  "imports": [ { "device": "windows", "folder": "G:\\..." } ]
}
```
- `path` is relative to the .lexproject.json file, forward slashes. Each app writes its own `locators` entry and keeps the others.
- Save location: the imported folder if the app can write there; otherwise `<notes repo>/.lexreader/projects/<Project name>.lexproject.json`
  (Windows without a repo: `%APPDATA%\Lex Reader\.lexreader\projects\`, moved once a repo is chosen). The iPad also mirrors it inside the app.
- A document that doesn't resolve is matched by file name inside the project's folder tree, otherwise shown as "not found — relink".
- The selected text of a project note is stored as `links[].quote`. iPad 0.4.0 wrote it as a note-level `quote`; both apps read both places.
- No shared index file: each app keeps its own list of known project files.
- Project notes live only in the project file; highlights stay in each PDF's sidecar (a PDF in two projects shares its highlights).

## Workspace (added Dec 2026, iPad 0.5.0; optional fields, old files stay valid)
The split-view canvas beside the PDF (LiquidText / MarginNote style) is stored in the project file:
- A project note that sits on the canvas has `"card": { "x": 120, "y": 80, "w": 260 }` (canvas units). Notes without `card` are list-only.
- An excerpt card is an ordinary project note whose `links[0]` has `annotation` (the highlight in the PDF's sidecar) and `quote`.
  Deleting the card keeps the highlight; the highlight shows a small link dot while a card points at it.
- `"workspace": { "edges": [ { "id", "from": "<note id>", "to": "<note id>", "created" } ], "views": { "ios": { "x", "y", "z" }, "windows": {…} } }`.
  `views` is each device's last pan and zoom. `"groups": [ { "id", "title", "created" } ]`; a card in a group has `card.g = "<group id>"`.
- Outline / mind map (iPad 0.6.0): a note's place in the tree is `"tree": { "parent": "<note id>" | null, "o": <order among siblings> }`.
  A canvas card without `tree` takes its parent from the canvas (iPad 0.7.1 / Windows 0.5.1): the oldest card it is linked to, else the first card of its group. Re-parenting in the map also moves the canvas link.
  Notes without `tree` are top-level, oldest first. The project's Markdown note lists project notes as a nested list in this order.
- A workspace always belongs to a project: opening it on a lone PDF makes a project named after the book.
- Headings on the canvas (iPad 0.7.0 / Windows 0.5.0): a note with `"card": { …, "kind": "heading" }`; its `text` is the heading.
  Dropping a card onto another card adds an edge between them (and the card joins that card's group, if any).
- Settings, not in the project: `marginNotes` (false hides comments in the margin). Collapsed (folded) views are not saved.

## Markdown for the PKMS
- Per book: `Reading Notes/<book>.md` (unchanged).
- Per project: `Reading Notes/<Project name>.md` — project notes, then each document's highlights grouped by document, between the
  usual `lex-reader:start` / `lex-reader:end` markers.

## Study (iPad 0.8.0 / Windows 0.6.0)
- Review deck: a note in the deck has `"review": { "due": "<ISO time>", "ivl": <days>, "ease": 2.5, "reps": 0, "lapses": 0 }` (SM-2 style).
- Chapters: a note with `"chapter": { "doc", "title", "page" }` stands for a chapter of a PDF's table of contents (outline and map only, no card).
  An excerpt filed under one has `links[0].chapter = "<chapter note id>"`; its tree parent comes from that unless it has `tree` or a canvas link.
- Tags: `#word` in a note's text. Settings: `autoExcerpt`, `chapterMap` (false = don't file by chapter).

## Notes in the PDF's notes column (iPad 0.14.0 / Windows 0.12.0)
For books with a blank right side. Shared code: `margin.js`; the PDF side is a patched pdf.js worker (`scripts/patch-worker.mjs`).
- Sidecar: a highlight whose note sits in the column has `"mn": { "x", "w", "quote", "open"?, "y"? }` in PDF units. `quote` shows the
  highlighted words in the box, `open` shows a long note in full, `y` is the top edge when the person moved it. `mnRef` = its object in the PDF.
- In the PDF: the highlight has `/NM` = the annotation id and, with a margin note, its comment in `/Contents` and `/LXM true`. The note is a
  FreeText annotation, `/IT /FreeTextCallout`, `/NM` = `<id>-note`, `/CL` = the line to the passage, `/Contents` = the full text (also when the box is shortened).
- `/LXNote` on the FreeText: `H` highlight id, `Q` quote, `Ch` chapter path from the contents ("Part › Chapter"), `W` text as written, `Box`, `R` highlight
  rectangles, `HC` colour, `Open`, `SQ`, `Pin`. A note can be exported from the PDF alone with id, quote, chapter and page.
- Edits made in another PDF app win when the text or place differs from `W` / `Box`. A PDF opened without its sidecar gives the same ids back.
- Setting `notesColumn` (false = new notes go to the popup as before).
