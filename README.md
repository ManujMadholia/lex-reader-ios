# Lex Reader for iPhone and iPad

The Windows Lex Reader (Electron + pdf.js) wrapped for iOS with Capacitor. The reading UI is the same code as on Windows
(`web/app.js`, `web/index.html`, `web/styles.css`, with small iOS patches); `web/ios-bridge.js` replaces Electron's
`preload.js`/`main.js`, and `ios/App/App/CapacitorView.swift` is the native part (files, folders, dictionary).

## What works on iOS
- Fast PDF viewing (pdf.js reads the PDF in 1 MB pieces straight from the file, so large books open quickly). Pinch to zoom.
- Press and hold a word: the Kindle-style popup shows its meaning from all four law dictionaries (tabs per dictionary, clickable cross-references). Dictionary panel with search and full-text search.
- Highlights (5 colours) and notes. They are saved instantly to a notes file, and **Save** writes them into the PDF as an incremental update (the original bytes are never rewritten), exactly like the Windows app.
- Notes repository: one Markdown note per book in an Obsidian vault, Logseq graph or any folder, with the same `lex-reader:start/end` markers as Windows, so both apps can update the same note.
- Open PDFs from the Files app (Google Drive, iCloud Drive, On My iPhone), from a "books folder", or with "Open in Lex Reader" / Share from Files. `lexreader://open?file=…&page=…` links open the book at the page.
- **Google Drive** (0.16.0): sign in once, browse My Drive / Shared with me / Recent, search by name, open a PDF. **Save** uploads it back to the same Drive file (Drive keeps earlier versions). Offline saves wait on the iPad. If the file changed on Drive meanwhile, nothing is overwritten: the app offers to write your notes into the Drive version. See "Google Drive setup".
- iPad with a keyboard: ⌘S, ⌘F, ⌘D, ⌘B, ⌘M work as Ctrl shortcuts do on Windows.

## Where things are kept on the iPhone
- Dictionary (0.15.0): the four law dictionaries are inside the app (about 125 MB), so lookup works at once and offline. "Use another file" in the Dictionary panel copies a different `law_dictionaries.sqlite` into the app; "use built-in" goes back.
- Notes file (`<book>.pdf.notes.json`): next to the PDF when the PDF is in your connected books folder; otherwise inside the app (always also kept there as a backup).
- Backup that survives deleting the app: every notes file and the settings are also copied to `.lexreader/` inside your notes repository (Obsidian/Logseq ignore dot folders). After a reinstall, choose the same repository and open the same PDF: highlights come back. Highlights saved into the PDF itself come back regardless.
- Settings and a save log (`save-log.jsonl`, byte size before each PDF save) are in the app's Application Support folder.

## Google Drive setup (once, free)
The app needs a Google OAuth client ID of your own. It is typed into the app and kept on the iPad; it is not part of this repository.
1. Open https://console.cloud.google.com/auth/overview/personal with the Google account whose Drive you want, and make a new project. "Personal" clients work only for that account, need no verification and do not expire after 7 days.
2. Client type **iOS**, bundle ID `local.manuj.lexreader`. (Google does not check it in this kind of sign-in, so the changed id after sideloading doesn't matter.)
3. Enable the Google Drive API in the same project: https://console.cloud.google.com/apis/library/drive.googleapis.com
4. In the app: Projects > Google Drive…, paste the client ID, Sign in with Google.

Code: `ios/App/App/LexDrive.swift` (sign-in, download, upload), `web/drive.js` (dialogs). The sign-in token is in the iPad's keychain. Tests: `tests/drive.mjs` (UI), `tests/native/main.swift` with `tests/fake-drive.mjs` (native part, run by the build).

## Build (no Mac needed)
GitHub Actions builds it on a GitHub-hosted Mac: `.github/workflows/ios.yml`.
- Every run produces `LexReader-unsigned-ipa` (download from the run's Artifacts) for sideloading with Sideloadly/AltStore.
- With the secrets `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`, `APPLE_TEAM_ID` set, it also signs the app and uploads it to TestFlight.

The dictionaries are the owner's own books and are **never** committed or uploaded to GitHub. GitHub builds the app without them;
`python3 scripts/add-dictionaries.py LexReader-unsigned.ipa law_dictionaries.sqlite LexReader.ipa` then adds them on your own computer, before signing.

On a Mac instead: `npm ci && npm run sync`, then open `ios/App/App.xcodeproj` in Xcode 26+, choose your team and run.
Capacitor's CLI needs Node 24+.

## Layout
- `web/` UI source (copied to `www/` by `scripts/build-web.mjs` together with the pdf.js legacy build)
- `ios/` Xcode project (Capacitor 9, Swift Package Manager, iOS 16+). Native code: `ios/App/App/CapacitorView.swift`; file-open hook in `App.swift`; PDF document type and `lexreader://` scheme in `Info.plist`.
- Bundle id `local.manuj.lexreader` (change it in Xcode / `capacitor.config.json` if Apple asks for a different one).

## Known limits
- Google Drive's Files provider usually does not let apps pick whole folders, so a vault or books folder on Google Drive may be greyed out. Single PDFs from Drive work. For the notes repository use a folder Obsidian on iOS can also open (iCloud Drive/Obsidian or On My iPhone/Obsidian).
- Whether Google Drive accepts in-place writes from other apps varies by Drive app version: try Save on a copy of a PDF first and check the highlights show in another app.
- No EPUB yet; highlights only (no ink/underline/text boxes), as on Windows.

## Margin notes (0.14.0)
Books with a blank right side get their notes there, joined to the passage and saved as PDF annotations (`web/margin.js`, format in `PROJECTS.md`).
The app ships a patched pdf.js worker made by `scripts/patch-worker.mjs` during `npm run build:web`; the build stops if a pdf.js update moves the patched code.
Test: put a copy of such a book at `tests/tmp/book.pdf`, then `npm run build:web`, `node tests/serve.mjs` and `node tests/margin-notes.mjs`.
