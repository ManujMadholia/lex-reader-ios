import SwiftUI
import UIKit
import Capacitor
import UniformTypeIdentifiers
import SQLite3
import AuthenticationServices

// Lex Reader for iOS: native side.
// Google Drive (sign-in tokens, download, upload) is in LexDrive.swift; the plugin methods for it are at the end of this file.
// - LexBridgeViewController registers the LexFiles plugin with Capacitor.
// - LexFilesPlugin gives the web UI (the same UI as the Windows app) access to:
//   PDFs picked in the Files app (Google Drive, iCloud, On My iPhone) through security-scoped bookmarks,
//   folders (books folder, notes repository), the notes sidecars, appending saved highlights to a PDF,
//   and the law dictionary SQLite file (added to the finished .ipa by scripts/add-dictionaries.py, never
//   committed here; the person can also pick another file, which is copied into the app).

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        LexBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

class LexBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(LexFilesPlugin())
    }
}

// Files and links handed to the app (Open in Lex Reader from Files, lexreader:// links), kept until the web UI asks.
final class LexIncoming {
    static let shared = LexIncoming()
    static let note = Notification.Name("LexIncomingURL")
    private var pending: [URL] = []
    private let lock = NSLock()

    func receive(_ url: URL) {
        lock.lock(); pending.append(url); lock.unlock()
        NotificationCenter.default.post(name: LexIncoming.note, object: nil)
    }

    func take() -> [URL] {
        lock.lock(); defer { lock.unlock() }
        let p = pending
        pending = []
        return p
    }
}

enum LexError: LocalizedError {
    case msg(String)
    var errorDescription: String? {
        switch self { case .msg(let m): return m }
    }
}

// MARK: - Registry of picked files and folders (security-scoped bookmarks)

struct LexItem: Codable {
    var bookmark: Data
    var name: String
    var path: String
}

struct LexRegistry: Codable {
    var docs: [String: LexItem] = [:]
    var folders: [String: LexItem] = [:]
    var dict: LexItem?
    var dictPicked: Bool?   // true when the person chose a file since the dictionaries were built in (0.15.0)
}

@objc(LexFilesPlugin)
public class LexFilesPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "LexFilesPlugin"
    public let jsName = "LexFiles"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pickPdfs", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFolder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickDictionary", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "refreshDictionary", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "names", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "docInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appendPdf", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sidecarRead", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sidecarWrite", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "folderInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "folderList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "folderReadText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "folderWriteText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appRead", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appWrite", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "useBuiltinDictionary", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dictInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dictQuery", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copyText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takePending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "driveStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "driveSignIn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "driveSignOut", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "driveList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "driveUpload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "driveTakeRemote", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "driveCancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "driveClear", returnType: CAPPluginReturnPromise)
    ]

    private let io = DispatchQueue(label: "lexreader.io", qos: .userInitiated)
    private var registry = LexRegistry()
    private var active: [String: URL] = [:]          // scope key -> URL whose security scope is started
    private var pickerCall: CAPPluginCall?
    private var pickerMode = ""
    private var db: OpaquePointer?
    private var dbError: String?
    private lazy var drive = LexDrive(dir: supportDir.appendingPathComponent("drive", isDirectory: true))
    private var signInSession: ASWebAuthenticationSession?

    // MARK: setup

    private var supportDir: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("LexReader", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }
    private var registryFile: URL { supportDir.appendingPathComponent("registry.json") }
    private var dictFile: URL { supportDir.appendingPathComponent("law_dictionaries.sqlite") }
    private var builtinDict: URL? { Bundle.main.url(forResource: "law_dictionaries", withExtension: "sqlite") }
    /// The built-in dictionaries, unless the person picked a file of their own that is still in the app.
    private var usesBuiltin: Bool {
        guard builtinDict != nil else { return false }
        return !(registry.dictPicked == true && FileManager.default.fileExists(atPath: dictFile.path))
    }

    @objc override public func load() {
        if let d = try? Data(contentsOf: registryFile), let r = try? JSONDecoder().decode(LexRegistry.self, from: d) { registry = r }
        NotificationCenter.default.addObserver(self, selector: #selector(incomingArrived), name: LexIncoming.note, object: nil)
        _ = drive      // created here once, before any call can come in on another thread
        io.async { self.openDb() }
    }

    private func saveRegistry() {
        if let d = try? JSONEncoder().encode(registry) { try? d.write(to: registryFile, options: .atomic) }
    }

    @objc private func incomingArrived() {
        notifyListeners("incoming", data: [:])
    }

    // MARK: bookmarks / scopes

    private func makeItem(_ url: URL) throws -> LexItem {
        let bm = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
        return LexItem(bookmark: bm, name: url.lastPathComponent, path: url.standardizedFileURL.path)
    }

    private func resolve(_ key: String, _ item: LexItem) throws -> URL {
        if let u = active[key] { return u }
        var stale = false
        let url = try URL(resolvingBookmarkData: item.bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale)
        _ = url.startAccessingSecurityScopedResource()
        active[key] = url
        if stale, let fresh = try? makeItem(url) {
            if key.hasPrefix("d:") { registry.docs[key] = fresh }
            else if key.hasPrefix("F:") { registry.folders[String(key.dropFirst(2))] = fresh }
            else if key == "dict" { registry.dict = fresh }
            saveRegistry()
        }
        return url
    }

    private func folderURL(_ fid: String) throws -> URL {
        guard let item = registry.folders[fid] else { throw LexError.msg("This folder is no longer connected. Choose it again.") }
        return try resolve("F:" + fid, item)
    }

    private func safeRel(_ rel: String) throws -> String {
        let parts = rel.split(separator: "/").map(String.init)
        if parts.contains("..") { throw LexError.msg("bad path") }
        return parts.joined(separator: "/")
    }

    /// Document ids: "d:<uuid>" is a single file picked in Files; "f:<folderId>/<relative path>" is a file inside a connected folder;
    /// "g:<Drive file id>" is a Google Drive file, read from its local copy (LexDrive).
    private func docURL(_ id: String) throws -> URL {
        if id.hasPrefix("d:") {
            guard let item = registry.docs[id] else { throw LexError.msg("This file is no longer known to Lex Reader. Open it again from Files.") }
            return try resolve(id, item)
        }
        if id.hasPrefix("g:") { return try drive.localURL(String(id.dropFirst(2))) }
        if id.hasPrefix("f:") {
            let rest = String(id.dropFirst(2))
            guard let slash = rest.firstIndex(of: "/") else { throw LexError.msg("bad id") }
            let fid = String(rest[..<slash])
            let rel = try safeRel(String(rest[rest.index(after: slash)...]))
            let base = try folderURL(fid)
            return base.appendingPathComponent(rel)
        }
        throw LexError.msg("bad id")
    }

    private func registerDoc(_ url: URL) throws -> [String: Any] {
        _ = url.startAccessingSecurityScopedResource()
        let path = url.standardizedFileURL.path
        let name = url.lastPathComponent
        // a file inside a connected folder gets a folder-relative id, so its notes file can sit next to it
        for (fid, f) in registry.folders {
            let prefix = f.path.hasSuffix("/") ? f.path : f.path + "/"
            if path.hasPrefix(prefix) {
                let rel = String(path.dropFirst(prefix.count))
                return ["id": "f:\(fid)/\(rel)", "name": name]
            }
        }
        if let hit = registry.docs.first(where: { $0.value.path == path }) {
            if let fresh = try? makeItem(url) { registry.docs[hit.key] = fresh }
            active[hit.key] = url
            saveRegistry()
            return ["id": hit.key, "name": name]
        }
        let id = "d:" + UUID().uuidString
        registry.docs[id] = try makeItem(url)
        active[id] = url
        saveRegistry()
        return ["id": id, "name": name]
    }

    // Make sure a cloud file (e.g. Google Drive) is downloaded before reading it.
    private func coordinatedRead(_ url: URL) throws {
        var err: NSError?
        var inner: Error?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &err) { u in
            do { _ = try u.resourceValues(forKeys: [.fileSizeKey]) } catch { inner = error }
        }
        if let e = inner { throw e }
        if let e = err { throw e }
    }

    private func attrs(_ url: URL) throws -> (size: Int, mtime: Double) {
        let a = try FileManager.default.attributesOfItem(atPath: url.path)
        let size = (a[.size] as? NSNumber)?.intValue ?? 0
        let mt = (a[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        return (size, mt * 1000)
    }

    // MARK: pickers

    private func present(_ picker: UIDocumentPickerViewController, mode: String, call: CAPPluginCall) {
        if let old = pickerCall { old.resolve(["cancelled": true]) }
        pickerCall = call
        pickerMode = mode
        picker.delegate = self
        bridge?.viewController?.present(picker, animated: true)
    }

    @objc func pickPdfs(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let p = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.pdf], asCopy: false)
            p.allowsMultipleSelection = true
            self.present(p, mode: "pdfs", call: call)
        }
    }

    @objc func pickFolder(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let p = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.folder], asCopy: false)
            self.present(p, mode: "folder", call: call)
        }
    }

    @objc func pickDictionary(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var types: [UTType] = [UTType.data]
            if let s = UTType(filenameExtension: "sqlite") { types.insert(s, at: 0) }
            let p = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: false)
            self.present(p, mode: "dict", call: call)
        }
    }

    @objc func exportText(_ call: CAPPluginCall) {
        let name = (call.getString("name") ?? "notes.md").replacingOccurrences(of: "/", with: " ")
        let text = call.getString("text") ?? ""
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        do { try Data(text.utf8).write(to: tmp, options: .atomic) } catch { return call.reject(error.localizedDescription) }
        DispatchQueue.main.async {
            let p = UIDocumentPickerViewController(forExporting: [tmp], asCopy: true)
            self.present(p, mode: "export", call: call)
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        pickerCall?.resolve(["cancelled": true])
        pickerCall = nil
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = pickerCall else { return }
        pickerCall = nil
        let mode = pickerMode
        io.async {
            do {
                switch mode {
                case "pdfs":
                    var files: [[String: Any]] = []
                    for u in urls { files.append(try self.registerDoc(u)) }
                    call.resolve(["files": files])
                case "folder":
                    guard let u = urls.first else { call.resolve(["cancelled": true]); return }
                    _ = u.startAccessingSecurityScopedResource()
                    let path = u.standardizedFileURL.path
                    let fid = self.registry.folders.first(where: { $0.value.path == path })?.key ?? UUID().uuidString
                    self.registry.folders[fid] = try self.makeItem(u)
                    self.active["F:" + fid] = u
                    self.saveRegistry()
                    call.resolve(try self.folderInfoDict(fid))
                case "dict":
                    guard let u = urls.first else { call.resolve(["cancelled": true]); return }
                    _ = u.startAccessingSecurityScopedResource()
                    self.registry.dict = try self.makeItem(u)
                    self.active["dict"] = u
                    try self.copyDictionary(from: u, force: true)
                    self.registry.dictPicked = true
                    self.saveRegistry()
                    self.closeDb()
                    call.resolve(self.dictInfoDict())
                case "export":
                    call.resolve(["name": urls.first?.lastPathComponent ?? ""])
                default:
                    call.resolve([:])
                }
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    // MARK: documents

    @objc func names(_ call: CAPPluginCall) {
        io.async {
            var docs: [String: String] = [:]
            for (k, v) in self.registry.docs { docs[k] = v.name }
            for (k, v) in self.drive.names { docs["g:" + k] = v }
            var folders: [String: String] = [:]
            for (k, v) in self.registry.folders { folders[k] = v.name }
            call.resolve(["docs": docs, "folders": folders])
        }
    }

    @objc func docInfo(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        if id.hasPrefix("g:") { return driveDocInfo(id, call) }
        io.async {
            do {
                let url = try self.docURL(id)
                try self.coordinatedRead(url)
                let a = try self.attrs(url)
                // the web view's file handler reads the original in place: check that it can
                let fh = try FileHandle(forReadingFrom: url)
                _ = try fh.read(upToCount: 1024)
                try fh.close()
                call.resolve(["name": url.lastPathComponent, "size": a.size, "mtime": a.mtime, "path": url.path])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    /// Append the incremental-update bytes that pdf.js produced. The original bytes of the PDF are never rewritten.
    @objc func appendPdf(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let expected = call.getInt("expectedSize") ?? -1
        guard let b64 = call.getString("data"), let tail = Data(base64Encoded: b64) else { return call.reject("no data") }
        io.async {
            do {
                let url = try self.docURL(id)
                var err: NSError?
                var inner: Error?
                var newSize = 0
                NSFileCoordinator().coordinate(writingItemAt: url, options: [], error: &err) { u in
                    do {
                        let size = try self.attrs(u).size
                        if size != expected {
                            throw LexError.msg("The PDF changed since it was opened (size \(size), expected \(expected)). Reopen it and save again.")
                        }
                        if id.hasPrefix("g:") { self.drive.markPending(String(id.dropFirst(2))) }
                        let fh = try FileHandle(forWritingTo: u)
                        try fh.seekToEnd()
                        try fh.write(contentsOf: tail)
                        try fh.synchronize()
                        try fh.close()
                        newSize = size + tail.count
                    } catch { inner = error }
                }
                if let e = inner { throw e }
                if let e = err { throw e }
                self.logSave(id: id, name: url.lastPathComponent, before: expected, after: newSize)
                call.resolve(["size": newSize])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    private func logSave(id: String, name: String, before: Int, after: Int) {
        let entry: [String: Any] = ["time": ISO8601DateFormatter().string(from: Date()), "id": id, "name": name, "sizeBefore": before, "sizeAfter": after]
        guard var line = try? JSONSerialization.data(withJSONObject: entry) else { return }
        line.append(0x0A)
        let f = supportDir.appendingPathComponent("save-log.jsonl")
        if let h = try? FileHandle(forWritingTo: f) {
            _ = try? h.seekToEnd()
            try? h.write(contentsOf: line)
            try? h.close()
        } else {
            try? line.write(to: f)
        }
    }

    // MARK: notes sidecar (<file>.pdf.notes.json next to the PDF when its folder is connected; always also inside the app)

    private func sidecarURLs(_ id: String) throws -> (beside: URL?, local: URL) {
        let key = Data(id.utf8).base64EncodedString()
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "=", with: "")
        let notesDir = supportDir.appendingPathComponent("notes", isDirectory: true)
        try? FileManager.default.createDirectory(at: notesDir, withIntermediateDirectories: true)
        let local = notesDir.appendingPathComponent(String(key.suffix(120)) + ".notes.json")
        if id.hasPrefix("f:") {
            let url = try docURL(id)
            return (url.deletingLastPathComponent().appendingPathComponent(url.lastPathComponent + ".notes.json"), local)
        }
        return (nil, local)
    }

    @objc func sidecarRead(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        io.async {
            do {
                let s = try self.sidecarURLs(id)
                if let b = s.beside, let t = self.readText(b) { call.resolve(["text": t, "file": b.lastPathComponent]); return }
                if let t = self.readText(s.local) { call.resolve(["text": t, "file": "Lex Reader app storage"]); return }
                call.resolve(["file": s.beside?.lastPathComponent ?? "Lex Reader app storage"])
            } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func sidecarWrite(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let text = call.getString("text") ?? ""
        io.async {
            do {
                let s = try self.sidecarURLs(id)
                try self.writeText(s.local, text)      // always keep the app copy
                if let b = s.beside, (try? self.writeText(b, text)) != nil {
                    call.resolve(["file": b.lastPathComponent]); return
                }
                call.resolve(["file": "Lex Reader app storage"])
            } catch { call.reject(error.localizedDescription) }
        }
    }

    private func readText(_ url: URL) -> String? {
        var out: String?
        var err: NSError?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &err) { u in
            out = try? String(contentsOf: u, encoding: .utf8)
        }
        return out
    }

    private func writeText(_ url: URL, _ text: String) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        var err: NSError?
        var inner: Error?
        NSFileCoordinator().coordinate(writingItemAt: url, options: [.forReplacing], error: &err) { u in
            do { try Data(text.utf8).write(to: u, options: .atomic) } catch { inner = error }
        }
        if let e = inner { throw e }
        if let e = err { throw e }
    }

    // MARK: folders (books folder, notes repository)

    private func folderInfoDict(_ fid: String) throws -> [String: Any] {
        let u = try folderURL(fid)
        let has = { (p: String) -> Bool in FileManager.default.fileExists(atPath: u.appendingPathComponent(p).path) }
        return ["id": fid, "name": u.lastPathComponent, "obsidian": has(".obsidian"), "logseq": has("logseq") && has("pages"), "git": has(".git")]
    }

    @objc func folderInfo(_ call: CAPPluginCall) {
        let fid = call.getString("id") ?? ""
        io.async {
            do { call.resolve(try self.folderInfoDict(fid)) } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func folderList(_ call: CAPPluginCall) {
        let fid = call.getString("id") ?? ""
        let relIn = call.getString("rel") ?? ""
        io.async {
            do {
                let rel = try self.safeRel(relIn)
                let base = try self.folderURL(fid)
                let dir = rel.isEmpty ? base : base.appendingPathComponent(rel, isDirectory: true)
                var err: NSError?
                var inner: Error?
                var items: [[String: Any]] = []
                NSFileCoordinator().coordinate(readingItemAt: dir, options: [], error: &err) { u in
                    do {
                        let keys: [URLResourceKey] = [.isDirectoryKey, .fileSizeKey]
                        let kids = try FileManager.default.contentsOfDirectory(at: u, includingPropertiesForKeys: keys, options: [])
                        for c in kids {
                            let v = try? c.resourceValues(forKeys: Set(keys))
                            let isDir = v?.isDirectory ?? false
                            var name = c.lastPathComponent
                            // iCloud items that are not downloaded yet show as ".name.icloud"
                            if name.hasPrefix(".") && name.hasSuffix(".icloud") { name = String(name.dropFirst().dropLast(7)) }
                            if name.hasPrefix(".") { continue }
                            if !isDir && !name.lowercased().hasSuffix(".pdf") { continue }
                            items.append(["name": name, "dir": isDir, "size": v?.fileSize ?? 0])
                        }
                    } catch { inner = error }
                }
                if let e = inner { throw e }
                if let e = err { throw e }
                call.resolve(["items": items])
            } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func folderReadText(_ call: CAPPluginCall) {
        let fid = call.getString("id") ?? ""
        let relIn = call.getString("rel") ?? ""
        io.async {
            do {
                let url = try self.folderURL(fid).appendingPathComponent(try self.safeRel(relIn))
                if FileManager.default.fileExists(atPath: url.path), let t = self.readText(url) { call.resolve(["text": t]) } else { call.resolve([:]) }
            } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func folderWriteText(_ call: CAPPluginCall) {
        let fid = call.getString("id") ?? ""
        let relIn = call.getString("rel") ?? ""
        let text = call.getString("text") ?? ""
        io.async {
            do {
                let url = try self.folderURL(fid).appendingPathComponent(try self.safeRel(relIn))
                try self.writeText(url, text)
                call.resolve(["file": url.lastPathComponent])
            } catch { call.reject(error.localizedDescription) }
        }
    }

    // MARK: app data (settings)

    @objc func appRead(_ call: CAPPluginCall) {
        let name = (call.getString("name") ?? "").replacingOccurrences(of: "/", with: "_")
        io.async {
            let u = self.supportDir.appendingPathComponent(name)
            if let t = try? String(contentsOf: u, encoding: .utf8) { call.resolve(["text": t]) } else { call.resolve([:]) }
        }
    }

    @objc func appWrite(_ call: CAPPluginCall) {
        let name = (call.getString("name") ?? "").replacingOccurrences(of: "/", with: "_")
        let text = call.getString("text") ?? ""
        io.async {
            do {
                try Data(text.utf8).write(to: self.supportDir.appendingPathComponent(name), options: .atomic)
                call.resolve()
            } catch { call.reject(error.localizedDescription) }
        }
    }

    // MARK: dictionary (built in, or the user's own law_dictionaries.sqlite copied into the app)

    private func closeDb() {
        if db != nil { sqlite3_close(db); db = nil }
    }

    private func copyDictionary(from src: URL, force: Bool) throws {
        try coordinatedRead(src)
        let s = try attrs(src)
        if !force, let c = try? attrs(dictFile), c.size == s.size, c.mtime >= s.mtime { return }
        closeDb()
        let tmp = supportDir.appendingPathComponent("law_dictionaries.sqlite.part")
        try? FileManager.default.removeItem(at: tmp)
        var err: NSError?
        var inner: Error?
        NSFileCoordinator().coordinate(readingItemAt: src, options: [], error: &err) { u in
            do { try FileManager.default.copyItem(at: u, to: tmp) } catch { inner = error }
        }
        if let e = inner { throw e }
        if let e = err { throw e }
        try? FileManager.default.removeItem(at: dictFile)
        try FileManager.default.moveItem(at: tmp, to: dictFile)
        var rv = URLResourceValues()
        rv.isExcludedFromBackup = true
        var df = dictFile
        try? df.setResourceValues(rv)
        openDb()
    }

    private func openDb() {
        if db != nil { return }
        dbError = nil
        let file = usesBuiltin ? (builtinDict ?? dictFile) : dictFile
        guard FileManager.default.fileExists(atPath: file.path) else {
            dbError = "No dictionary yet. Choose law_dictionaries.sqlite (for example from Google Drive in the Files app)."
            return
        }
        var h: OpaquePointer?
        if sqlite3_open_v2(file.path, &h, SQLITE_OPEN_READONLY, nil) != SQLITE_OK {
            dbError = "Could not open the dictionary: " + String(cString: sqlite3_errmsg(h))
            sqlite3_close(h)
            return
        }
        db = h
        // The copy that versions before 0.15.0 made of the Drive file is no longer read; free its 136 MB.
        if usesBuiltin { try? FileManager.default.removeItem(at: dictFile) }
    }

    private func dictInfoDict() -> [String: Any] {
        openDb()
        guard db != nil else { return ["error": dbError ?? "Dictionary not loaded"] }
        do {
            let rows = try query("SELECT count(*) AS n FROM entries", [])
            return ["count": rows.first?["n"] ?? 0, "name": usesBuiltin ? "Built-in" : (registry.dict?.name ?? "law_dictionaries.sqlite"),
                    "builtin": usesBuiltin, "hasBuiltin": builtinDict != nil]
        } catch {
            return ["error": "The dictionary file could not be read: " + error.localizedDescription]
        }
    }

    @objc func dictInfo(_ call: CAPPluginCall) {
        io.async { call.resolve(self.dictInfoDict()) }
    }

    /// Re-copy the dictionary if the original (e.g. on Google Drive) changed since it was copied.
    @objc func refreshDictionary(_ call: CAPPluginCall) {
        io.async {
            if !self.usesBuiltin, let item = self.registry.dict, let src = try? self.resolve("dict", item) {
                try? self.copyDictionary(from: src, force: false)
            }
            call.resolve(self.dictInfoDict())
        }
    }

    @objc func useBuiltinDictionary(_ call: CAPPluginCall) {
        io.async {
            self.registry.dictPicked = false
            self.saveRegistry()
            self.closeDb()
            call.resolve(self.dictInfoDict())
        }
    }

    private func query(_ sql: String, _ params: [Any]) throws -> [[String: Any]] {
        guard let db = db else { throw LexError.msg(dbError ?? "Dictionary not loaded") }
        var st: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &st, nil) == SQLITE_OK else { throw LexError.msg(String(cString: sqlite3_errmsg(db))) }
        defer { sqlite3_finalize(st) }
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for (i, p) in params.enumerated() {
            let idx = Int32(i + 1)
            if let s = p as? String {
                sqlite3_bind_text(st, idx, s, -1, transient)
            } else if let n = p as? Int {
                sqlite3_bind_int64(st, idx, Int64(n))
            } else if let d = p as? Double {
                sqlite3_bind_double(st, idx, d)
            } else {
                sqlite3_bind_null(st, idx)
            }
        }
        var rows: [[String: Any]] = []
        while true {
            let rc = sqlite3_step(st)
            if rc == SQLITE_DONE { break }
            guard rc == SQLITE_ROW else { throw LexError.msg(String(cString: sqlite3_errmsg(db))) }
            var row: [String: Any] = [:]
            for c in 0..<sqlite3_column_count(st) {
                let name = sqlite3_column_name(st, c).map { String(cString: $0) } ?? "c\(c)"
                switch sqlite3_column_type(st, c) {
                case SQLITE_INTEGER: row[name] = Int(sqlite3_column_int64(st, c))
                case SQLITE_FLOAT: row[name] = sqlite3_column_double(st, c)
                case SQLITE_TEXT: row[name] = sqlite3_column_text(st, c).map { String(cString: $0) } ?? ""
                default: row[name] = NSNull()
                }
            }
            rows.append(row)
        }
        return rows
    }

    @objc func dictQuery(_ call: CAPPluginCall) {
        let sql = call.getString("sql") ?? ""
        let params: [Any] = call.getArray("params") ?? []
        guard sql.trimmingCharacters(in: .whitespaces).uppercased().hasPrefix("SELECT") else { return call.reject("read-only") }
        io.async {
            self.openDb()
            do { call.resolve(["rows": try self.query(sql, params)]) } catch { call.reject(error.localizedDescription) }
        }
    }

    // MARK: misc

    @objc func openExternal(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let u = URL(string: s) else { return call.reject("bad url") }
        DispatchQueue.main.async {
            UIApplication.shared.open(u, options: [:]) { ok in call.resolve(["ok": ok]) }
        }
    }

    @objc func copyText(_ call: CAPPluginCall) {
        let t = call.getString("text") ?? ""
        DispatchQueue.main.async {
            UIPasteboard.general.string = t
            call.resolve()
        }
    }

    /// Files opened from the Files app or share sheet, and lexreader:// links, received since the last call.
    @objc func takePending(_ call: CAPPluginCall) {
        io.async {
            var out: [[String: Any]] = []
            for u in LexIncoming.shared.take() {
                if u.isFileURL {
                    if var r = try? self.registerDoc(u) { r["kind"] = "file"; out.append(r) }
                } else {
                    out.append(["kind": "url", "url": u.absoluteString])
                }
            }
            call.resolve(["items": out])
        }
    }

    // MARK: Google Drive (see LexDrive.swift)

    private func fileId(_ call: CAPPluginCall) -> String {
        let id = call.getString("id") ?? ""
        return id.hasPrefix("g:") ? String(id.dropFirst(2)) : id
    }

    private func progress(_ id: String) -> (Int64, Int64) -> Void {
        return { [weak self] done, total in self?.notifyListeners("driveProgress", data: ["id": "g:" + id, "done": Double(done), "total": Double(total)]) }
    }

    /// Codes the web UI acts on; the message is shown to the person.
    private func reject(_ call: CAPPluginCall, _ error: Error) {
        var code = "error"
        if let e = error as? DriveError {
            switch e {
            case .signIn: code = "signin"
            case .cancelled: code = "cancelled"
            case .offline: code = "offline"
            case .msg: break
            }
        }
        call.reject(error.localizedDescription, code)
    }

    private func driveStatusDict() -> [String: Any] {
        ["signedIn": drive.signedIn, "clientId": drive.clientId ?? "", "email": drive.email ?? "",
         "pending": drive.pending.map { "g:" + $0 }, "cacheBytes": drive.cacheBytes]
    }

    @objc func driveStatus(_ call: CAPPluginCall) {
        io.async { call.resolve(self.driveStatusDict()) }
    }

    @objc func driveSignIn(_ call: CAPPluginCall) {
        guard let cid = LexDrive.cleanClientId(call.getString("clientId") ?? "") else {
            return call.reject("That is not a Google client ID. It ends in .apps.googleusercontent.com", "clientid")
        }
        let verifier = LexDrive.random(), state = LexDrive.random()
        let url = drive.signInURL(clientId: cid, verifier: verifier, state: state)
        DispatchQueue.main.async {
            // Google's own page in the system sign-in sheet. The redirect scheme needs no entry in Info.plist here,
            // and Google never sees the app's bundle id, so it doesn't matter that Sideloadly changes it.
            let s = ASWebAuthenticationSession(url: url, callbackURLScheme: LexDrive.scheme(cid)) { back, err in
                self.signInSession = nil
                guard let back = back else {
                    if (err as? ASWebAuthenticationSessionError)?.code == .canceledLogin { call.resolve(["cancelled": true]) }
                    else { call.reject(err?.localizedDescription ?? "Sign-in failed") }
                    return
                }
                Task {
                    do {
                        try await self.drive.finishSignIn(callback: back, clientId: cid, verifier: verifier, state: state)
                        call.resolve(self.driveStatusDict())
                    } catch { self.reject(call, error) }
                }
            }
            s.presentationContextProvider = self
            self.signInSession = s
            if !s.start() { self.signInSession = nil; call.reject("The sign-in page could not be opened.") }
        }
    }

    @objc func driveSignOut(_ call: CAPPluginCall) {
        Task { await self.drive.signOut(); call.resolve(self.driveStatusDict()) }
    }

    @objc func driveList(_ call: CAPPluginCall) {
        let q = call.getString("q") ?? "", order = call.getString("orderBy") ?? "folder,name_natural", page = call.getString("pageToken")
        Task {
            do {
                let r = try await self.drive.list(q: q, orderBy: order, pageToken: page)
                var out: [String: Any] = ["items": r.items]
                if let n = r.next { out["next"] = n }
                call.resolve(out)
            } catch { self.reject(call, error) }
        }
    }

    private func driveDocInfo(_ id: String, _ call: CAPPluginCall) {
        let fid = String(id.dropFirst(2))
        Task {
            do {
                let p = try await self.drive.prepare(fid, progress: self.progress(fid))
                let url = try self.docURL(id), a = try self.attrs(url), e = self.drive.entry(fid)
                var out: [String: Any] = ["name": e?.name ?? "Untitled.pdf", "size": a.size, "mtime": a.mtime, "path": url.path,
                                          "pending": e?.pending ?? false, "readOnly": e?.readOnly ?? false, "replaced": p.replaced]
                if let n = p.note { out["note"] = n }
                call.resolve(out)
            } catch { self.reject(call, error) }
        }
    }

    @objc func driveUpload(_ call: CAPPluginCall) {
        let fid = fileId(call)
        DispatchQueue.main.async {
            // lets an upload finish when the person leaves the app right after saving
            var bg = UIBackgroundTaskIdentifier.invalid
            let end = { DispatchQueue.main.async { if bg != .invalid { UIApplication.shared.endBackgroundTask(bg); bg = .invalid } } }
            bg = UIApplication.shared.beginBackgroundTask(withName: "Drive upload", expirationHandler: { end() })
            Task {
                do { call.resolve(["state": try await self.drive.upload(fid).rawValue]) } catch { self.reject(call, error) }
                end()
            }
        }
    }

    @objc func driveTakeRemote(_ call: CAPPluginCall) {
        let fid = fileId(call)
        Task {
            do { try await self.drive.takeRemote(fid, progress: self.progress(fid)); call.resolve() } catch { self.reject(call, error) }
        }
    }

    @objc func driveCancel(_ call: CAPPluginCall) {
        drive.cancelDownload(fileId(call))
        call.resolve()
    }

    @objc func driveClear(_ call: CAPPluginCall) {
        let keep = call.getString("keep") ?? ""
        io.async {
            self.drive.clearCache(keep: keep.hasPrefix("g:") ? String(keep.dropFirst(2)) : nil)
            call.resolve(self.driveStatusDict())
        }
    }
}

extension LexFilesPlugin: ASWebAuthenticationPresentationContextProviding {
    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
