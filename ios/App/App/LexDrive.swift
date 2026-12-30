import Foundation
import CryptoKit
import Security

// Google Drive for Lex Reader: sign-in tokens, folder listing, and a local copy of each opened PDF that is uploaded
// back to the same Drive file after a save. Foundation only (no UIKit), so tests/drive-native.swift can run it on a Mac.
//
// The person signs in with an OAuth client of their own ("iOS" type, which has no client secret). Its id is typed into
// the app and kept on the iPad; nothing about it belongs in this repository.
//
// Rules for the PDF:
// - A local copy with changes not uploaded yet ("pending") is never replaced, except by takeRemote() after the person agrees.
// - An upload is refused ("conflict") when the file on Drive is no longer the version this copy came from.

enum DriveError: LocalizedError {
    case signIn, cancelled, offline(String), msg(String)
    var errorDescription: String? {
        switch self {
        case .signIn: return "Google Drive needs you to sign in again."
        case .cancelled: return "Cancelled"
        case .offline(let m): return "Google Drive can't be reached. " + m
        case .msg(let m): return m
        }
    }
}

/// Where the long-lived sign-in token is kept (the keychain in the app, memory in tests).
protocol DriveTokenStore {
    func read() -> String?
    func write(_ token: String?) throws
}

struct KeychainTokenStore: DriveTokenStore {
    private let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                       kSecAttrService as String: "lexreader.google-drive", kSecAttrAccount as String: "refresh-token"]
    func read() -> String? {
        var q = base
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
    func write(_ token: String?) throws {
        SecItemDelete(base as CFDictionary)
        guard let t = token else { return }
        var q = base
        q[kSecValueData as String] = Data(t.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let rc = SecItemAdd(q as CFDictionary, nil)
        if rc != errSecSuccess { throw DriveError.msg("The iPad could not keep the Google sign-in (keychain error \(rc)).") }
    }
}

struct DriveEntry: Codable {
    var name: String
    var md5: String?          // the Drive version the local copy came from
    var pending = false       // saved here, not uploaded yet
    var readOnly = false
}

struct DriveState: Codable {
    var clientId: String?
    var email: String?
    var files: [String: DriveEntry] = [:]
}

struct DriveMeta {
    let id: String, name: String, md5: String?, size: Int, trashed: Bool, canEdit: Bool
    init(_ j: [String: Any]) {
        id = j["id"] as? String ?? ""
        name = j["name"] as? String ?? "Untitled.pdf"
        md5 = j["md5Checksum"] as? String
        size = Int(j["size"] as? String ?? "") ?? 0
        trashed = j["trashed"] as? Bool ?? false
        let caps = j["capabilities"] as? [String: Any]
        canEdit = caps?["canModifyContent"] as? Bool ?? caps?["canEdit"] as? Bool ?? true
    }
}

struct DriveEndpoints {
    var auth = "https://accounts.google.com/o/oauth2/v2/auth"
    var token = "https://oauth2.googleapis.com/token"
    var revoke = "https://oauth2.googleapis.com/revoke"
    var api = "https://www.googleapis.com/drive/v3"
    var upload = "https://www.googleapis.com/upload/drive/v3"
}

final class LexDrive {
    static let scope = "https://www.googleapis.com/auth/drive"

    private let dir: URL
    private let tokens: DriveTokenStore
    private let ends: DriveEndpoints
    private let session: URLSession
    private let lock = NSRecursiveLock()
    private var state = DriveState()
    private var access: (token: String, expires: Date)?
    private var downloads: [String: URLSessionTask] = [:]
    private var stopped = Set<String>()
    private var uploading = Set<String>()

    init(dir: URL, tokens: DriveTokenStore = KeychainTokenStore(), endpoints: DriveEndpoints = DriveEndpoints()) {
        self.dir = dir
        self.tokens = tokens
        ends = endpoints
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 40
        c.timeoutIntervalForResource = 3600
        session = URLSession(configuration: c)
        try? FileManager.default.createDirectory(at: filesDir, withIntermediateDirectories: true)
        var d = dir
        var rv = URLResourceValues()
        rv.isExcludedFromBackup = true       // books can be downloaded again
        try? d.setResourceValues(rv)
        if let t = try? Data(contentsOf: stateFile), let s = try? JSONDecoder().decode(DriveState.self, from: t) { state = s }
    }

    private var filesDir: URL { dir.appendingPathComponent("files", isDirectory: true) }
    private var stateFile: URL { dir.appendingPathComponent("state.json") }

    private func locked<T>(_ f: () throws -> T) rethrows -> T {
        lock.lock(); defer { lock.unlock() }
        return try f()
    }
    private func change(_ f: (inout DriveState) -> Void) {
        locked {
            f(&state)
            if let d = try? JSONEncoder().encode(state) { try? d.write(to: stateFile, options: .atomic) }
        }
    }

    // MARK: status

    var clientId: String? { locked { state.clientId } }
    var email: String? { locked { state.email } }
    var signedIn: Bool { tokens.read() != nil && clientId != nil }
    var names: [String: String] { locked { state.files.mapValues { $0.name } } }
    var pending: [String] { locked { state.files.filter { $0.value.pending }.map { $0.key } } }
    func entry(_ id: String) -> DriveEntry? { locked { state.files[id] } }

    static func validId(_ id: String) -> Bool {
        !id.isEmpty && id.allSatisfy { ($0.isASCII && ($0.isLetter || $0.isNumber)) || $0 == "-" || $0 == "_" }
    }
    func localURL(_ id: String) throws -> URL {
        guard LexDrive.validId(id) else { throw DriveError.msg("bad id") }
        return filesDir.appendingPathComponent(id + ".pdf")
    }
    private func hasLocal(_ id: String) -> Bool {
        guard let u = try? localURL(id) else { return false }
        return FileManager.default.fileExists(atPath: u.path)
    }
    private func size(_ u: URL) -> Int {
        ((try? FileManager.default.attributesOfItem(atPath: u.path))?[.size] as? NSNumber)?.intValue ?? 0
    }
    var cacheBytes: Int {
        locked { Array(state.files.keys) }.compactMap { try? localURL($0) }.reduce(0) { $0 + size($1) }
    }
    /// Remove downloaded copies. Copies still waiting to be uploaded, and the open one, stay.
    func clearCache(keep: String?) {
        for (id, e) in locked({ state.files }) where !e.pending && id != keep {
            if let u = try? localURL(id) { try? FileManager.default.removeItem(at: u) }
        }
    }

    // MARK: sign-in (OAuth for installed apps, with PKCE)

    static func cleanClientId(_ s: String) -> String? {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        let suffix = ".apps.googleusercontent.com"
        guard t.hasSuffix(suffix), LexDrive.validId(String(t.dropLast(suffix.count))) else { return nil }
        return t
    }
    /// The redirect scheme Google gives an iOS client: its id with the parts reversed.
    static func scheme(_ clientId: String) -> String {
        "com.googleusercontent.apps." + clientId.replacingOccurrences(of: ".apps.googleusercontent.com", with: "")
    }
    private static func redirect(_ clientId: String) -> String { scheme(clientId) + ":/oauth2redirect" }
    static func random() -> String {
        var b = [UInt8](repeating: 0, count: 48)
        _ = SecRandomCopyBytes(kSecRandomDefault, b.count, &b)
        return b64url(Data(b))
    }
    private static func b64url(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    static func form(_ p: [(String, String)]) -> String {
        var ok = CharacterSet.alphanumerics
        ok.insert(charactersIn: "-._~")
        // CharacterSet.alphanumerics includes non-ASCII letters; addingPercentEncoding still escapes those
        return p.map { $0.0 + "=" + ($0.1.addingPercentEncoding(withAllowedCharacters: ok) ?? "") }.joined(separator: "&")
    }

    func signInURL(clientId: String, verifier: String, state: String) -> URL {
        let challenge = LexDrive.b64url(Data(SHA256.hash(data: Data(verifier.utf8))))
        return URL(string: ends.auth + "?" + LexDrive.form([
            ("client_id", clientId), ("redirect_uri", LexDrive.redirect(clientId)), ("response_type", "code"), ("scope", LexDrive.scope),
            ("code_challenge", challenge), ("code_challenge_method", "S256"), ("state", state), ("prompt", "consent select_account"),
        ]))!
    }

    func finishSignIn(callback: URL, clientId: String, verifier: String, state want: String) async throws {
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let get = { (n: String) in items.first(where: { $0.name == n })?.value }
        guard get("state") == want else { throw DriveError.msg("The answer from Google did not match this sign-in. Try again.") }
        if let e = get("error") { throw e == "access_denied" ? DriveError.msg("Access was not allowed on Google's page.") : DriveError.msg("Google answered: " + e) }
        guard let code = get("code") else { throw DriveError.msg("Google did not return a sign-in code.") }
        let j = try await tokenRequest([("client_id", clientId), ("code", code), ("code_verifier", verifier),
                                        ("grant_type", "authorization_code"), ("redirect_uri", LexDrive.redirect(clientId))])
        guard (j["scope"] as? String ?? "").split(separator: " ").contains(Substring(LexDrive.scope)) else {
            throw DriveError.msg("Lex Reader was not given access to Drive. Sign in again and tick the Google Drive box.")
        }
        guard let refresh = j["refresh_token"] as? String else { throw DriveError.msg("Google did not return a lasting sign-in. Try again.") }
        try tokens.write(refresh)
        setAccess(j)
        change { $0.clientId = clientId; $0.email = nil }
        if let about = try? await json("/about", [("fields", "user(emailAddress)")]), let u = about["user"] as? [String: Any] {
            change { $0.email = u["emailAddress"] as? String }
        }
    }

    func signOut() async {
        if let t = tokens.read(), let u = URL(string: ends.revoke) {
            var r = URLRequest(url: u)
            r.httpMethod = "POST"
            r.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            r.httpBody = Data(LexDrive.form([("token", t)]).utf8)
            _ = try? await session.data(for: r)
        }
        forgetSignIn()
        change { $0.email = nil }
    }
    private func forgetSignIn() {
        try? tokens.write(nil)
        locked { access = nil }
    }
    private func setAccess(_ j: [String: Any]) {
        guard let t = j["access_token"] as? String else { return }
        let life = (j["expires_in"] as? NSNumber)?.doubleValue ?? 3000
        locked { access = (t, Date().addingTimeInterval(life - 90)) }
    }

    private func tokenRequest(_ p: [(String, String)]) async throws -> [String: Any] {
        var r = URLRequest(url: URL(string: ends.token)!)
        r.httpMethod = "POST"
        r.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        r.httpBody = Data(LexDrive.form(p).utf8)
        let (d, resp) = try await send(r)
        let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] ?? [:]
        if resp.statusCode == 200 { return j }
        let e = j["error"] as? String ?? ""
        if e == "invalid_grant" { throw DriveError.signIn }
        if resp.statusCode >= 500 { throw DriveError.offline("(Google error \(resp.statusCode))") }
        throw DriveError.msg("Google refused the sign-in: " + (j["error_description"] as? String ?? (e.isEmpty ? "error \(resp.statusCode)" : e)))
    }
    private func accessToken(fresh: Bool = false) async throws -> String {
        if !fresh, let a = locked({ access }), a.expires > Date() { return a.token }
        guard let r = tokens.read(), let cid = clientId else { throw DriveError.signIn }
        do {
            let j = try await tokenRequest([("client_id", cid), ("refresh_token", r), ("grant_type", "refresh_token")])
            setAccess(j)
        } catch DriveError.signIn {
            // expired or withdrawn on Google's side; unless a new sign-in happened meanwhile, ask for one
            if tokens.read() == r { forgetSignIn() }
            throw DriveError.signIn
        }
        guard let a = locked({ access }) else { throw DriveError.signIn }
        return a.token
    }

    // MARK: requests

    private func send(_ r: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            let (d, resp) = try await session.data(for: r)
            guard let h = resp as? HTTPURLResponse else { throw DriveError.msg("Unexpected answer from Google Drive.") }
            return (d, h)
        } catch let e as URLError { throw LexDrive.network(e) }
    }
    private static func network(_ e: URLError) -> DriveError {
        e.code == .cancelled ? .cancelled : .offline(e.localizedDescription)
    }
    private func failure(_ status: Int, _ body: Data) -> DriveError {
        let j = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
        let err = j?["error"] as? [String: Any]
        let reason = ((err?["errors"] as? [[String: Any]])?.first?["reason"] as? String) ?? ""
        if status == 401 { return .signIn }
        if status == 404 { return .msg("This file is no longer in your Google Drive, or this account can't open it.") }
        if status == 429 || status >= 500 || reason.lowercased().contains("ratelimit") { return .offline("(Google error \(status), try again in a minute)") }
        if reason == "accessNotConfigured" { return .msg("The Google Drive API is not switched on in your Google Cloud project yet. Enable it there, wait a minute and try again.") }
        if reason == "storageQuotaExceeded" { return .msg("Your Google Drive is full, so the PDF could not be uploaded.") }
        return .msg("Google Drive: " + (err?["message"] as? String ?? "error \(status)"))
    }
    /// Sends with a token; when Google says the token is stale, once more with a new one.
    private func authorized(_ make: () -> URLRequest) async throws -> (Data, HTTPURLResponse) {
        for attempt in 0...1 {
            var r = make()
            r.setValue("Bearer " + (try await accessToken(fresh: attempt == 1)), forHTTPHeaderField: "Authorization")
            let (d, h) = try await send(r)
            if h.statusCode == 401 && attempt == 0 { continue }
            if !(200..<300).contains(h.statusCode) { throw failure(h.statusCode, d) }
            return (d, h)
        }
        throw DriveError.signIn
    }
    private func json(_ path: String, _ q: [(String, String)]) async throws -> [String: Any] {
        guard let u = URL(string: ends.api + path + "?" + LexDrive.form(q)) else { throw DriveError.msg("bad address") }
        let (d, _) = try await authorized { URLRequest(url: u) }
        return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] ?? [:]
    }

    // MARK: listing

    func list(q: String, orderBy: String, pageToken: String?) async throws -> (items: [[String: Any]], next: String?) {
        var p = [("q", q), ("orderBy", orderBy), ("pageSize", "200"), ("supportsAllDrives", "true"), ("includeItemsFromAllDrives", "true"),
                 ("fields", "nextPageToken,files(id,name,mimeType,size,modifiedTime,shortcutDetails(targetId,targetMimeType))")]
        if let t = pageToken { p.append(("pageToken", t)) }
        let j = try await json("/files", p)
        var out: [[String: Any]] = []
        for f in j["files"] as? [[String: Any]] ?? [] {
            var id = f["id"] as? String ?? "", mime = f["mimeType"] as? String ?? ""
            if let s = f["shortcutDetails"] as? [String: Any], let t = s["targetId"] as? String { id = t; mime = s["targetMimeType"] as? String ?? "" }
            let isDir = mime == "application/vnd.google-apps.folder"
            guard LexDrive.validId(id), isDir || mime == "application/pdf" else { continue }
            out.append(["id": id, "name": f["name"] as? String ?? "", "dir": isDir, "size": Int(f["size"] as? String ?? "") ?? 0,
                        "modified": f["modifiedTime"] as? String ?? ""])
        }
        return (out, j["nextPageToken"] as? String)
    }

    private static let metaFields = "id,name,size,md5Checksum,trashed,capabilities(canEdit,canModifyContent)"
    private func meta(_ id: String) async throws -> DriveMeta {
        guard LexDrive.validId(id) else { throw DriveError.msg("bad id") }
        return DriveMeta(try await json("/files/" + id, [("fields", LexDrive.metaFields), ("supportsAllDrives", "true")]))
    }

    // MARK: opening

    struct Prepared {
        var note: String?          // "offline" or "signin" when the local copy could not be compared with Drive
        var replaced = false       // a newer version from Drive took the place of the local copy
    }

    /// Makes sure there is a local copy to read, the latest one when Drive can be reached.
    func prepare(_ id: String, progress: @escaping (Int64, Int64) -> Void) async throws -> Prepared {
        let had = hasLocal(id)
        if had, entry(id)?.pending == true { return Prepared() }
        let m: DriveMeta
        do {
            m = try await meta(id)
        } catch DriveError.offline(let why) {
            if had { return Prepared(note: "offline") }
            throw DriveError.offline(why)
        } catch DriveError.signIn {
            if had { return Prepared(note: "signin") }
            throw DriveError.signIn
        }
        if m.trashed && !had { throw DriveError.msg("This file is in the bin on Google Drive.") }
        if had, let e = entry(id), e.md5 != nil, e.md5 == m.md5 {
            change { $0.files[id]?.name = m.name; $0.files[id]?.readOnly = !m.canEdit }
            return Prepared()
        }
        do {
            let took = try await fetch(m, evenIfPending: false, progress: progress)
            return Prepared(replaced: had && took)
        } catch DriveError.offline(let why) {
            if had { return Prepared(note: "offline") }
            throw DriveError.offline(why)
        }
    }

    func cancelDownload(_ id: String) {
        locked { stopped.insert(id); downloads[id]?.cancel() }
    }

    private func fetch(_ m: DriveMeta, evenIfPending: Bool, progress: @escaping (Int64, Int64) -> Void) async throws -> Bool {
        let local = try localURL(m.id)
        let part = filesDir.appendingPathComponent(m.id + "." + UUID().uuidString + ".part")
        defer { try? FileManager.default.removeItem(at: part) }
        locked { _ = stopped.remove(m.id) }
        let url = URL(string: ends.api + "/files/" + m.id + "?" + LexDrive.form([("alt", "media"), ("supportsAllDrives", "true")]))!
        for attempt in 0...1 {
            var r = URLRequest(url: url)
            r.setValue("Bearer " + (try await accessToken(fresh: attempt == 1)), forHTTPHeaderField: "Authorization")
            let status = try await downloadOnce(r, id: m.id, to: part, total: Int64(m.size), progress: progress)
            if status == 401 && attempt == 0 { continue }
            if status != 200 { throw failure(status, (try? Data(contentsOf: part)) ?? Data()) }
            break
        }
        let md5 = try LexDrive.md5(part)
        if let want = m.md5, want != md5 { throw DriveError.offline("The download was incomplete. Try again.") }
        return try locked {
            // a save may have arrived while this was downloading: that copy must stay
            if !evenIfPending && state.files[m.id]?.pending == true { return false }
            if FileManager.default.fileExists(atPath: local.path) { _ = try FileManager.default.replaceItemAt(local, withItemAt: part) }
            else { try FileManager.default.moveItem(at: part, to: local) }
            change { $0.files[m.id] = DriveEntry(name: m.name, md5: md5, pending: false, readOnly: !m.canEdit) }
            return true
        }
    }

    private func downloadOnce(_ r: URLRequest, id: String, to part: URL, total: Int64, progress: @escaping (Int64, Int64) -> Void) async throws -> Int {
        var watch: NSKeyValueObservation?
        defer { watch?.invalidate(); locked { downloads[id] = nil } }
        return try await withCheckedThrowingContinuation { (c: CheckedContinuation<Int, Error>) in
            let task = session.downloadTask(with: r) { tmp, resp, err in
                if let e = err as? URLError { return c.resume(throwing: LexDrive.network(e)) }
                if let e = err { return c.resume(throwing: e) }
                do {
                    guard let t = tmp, let h = resp as? HTTPURLResponse else { throw DriveError.msg("Unexpected answer from Google Drive.") }
                    try? FileManager.default.removeItem(at: part)
                    try FileManager.default.moveItem(at: t, to: part)      // only valid inside this handler
                    c.resume(returning: h.statusCode)
                } catch { c.resume(throwing: error) }
            }
            var last = Date.distantPast
            watch = task.observe(\.countOfBytesReceived) { t, _ in
                if Date().timeIntervalSince(last) > 0.25 { last = Date(); progress(t.countOfBytesReceived, total) }
            }
            locked { downloads[id] = task; if stopped.contains(id) { task.cancel() } }
            task.resume()
        }
    }

    static func md5(_ u: URL) throws -> String {
        let f = try FileHandle(forReadingFrom: u)
        defer { try? f.close() }
        var h = Insecure.MD5()
        while try autoreleasepool(invoking: { () -> Bool in
            guard let d = try f.read(upToCount: 1 << 20), !d.isEmpty else { return false }
            h.update(data: d)
            return true
        }) {}
        return h.finalize().map { String(format: "%02x", $0) }.joined()
    }

    // MARK: saving

    /// Called just before the local copy is written, so that a crash can't leave a changed copy that looks unchanged.
    func markPending(_ id: String) { change { $0.files[id]?.pending = true } }

    enum Uploaded: String { case done, conflict, readonly, busy }

    /// Uploads the local copy over the same Drive file (Drive keeps the earlier version in its version history).
    func upload(_ id: String) async throws -> Uploaded {
        guard entry(id)?.pending == true else { return .done }
        guard locked({ uploading.insert(id).inserted }) else { return .busy }
        defer { locked { _ = uploading.remove(id) } }
        let local = try localURL(id)
        while entry(id)?.pending == true {
            // work from a snapshot: another save may add to the local copy during the upload
            let snap = filesDir.appendingPathComponent(id + "." + UUID().uuidString + ".up")
            defer { try? FileManager.default.removeItem(at: snap) }
            let base: String? = try locked {
                try FileManager.default.copyItem(at: local, to: snap)
                return state.files[id]?.md5
            }
            let mine = try LexDrive.md5(snap)
            let m = try await meta(id)
            if m.trashed { throw DriveError.msg("This file is in the bin on Google Drive. Restore it there, then try again.") }
            if m.md5 != mine {                                  // equal: an earlier upload arrived although its answer was lost
                if m.md5 != base { return .conflict }
                if !m.canEdit { change { $0.files[id]?.readOnly = true }; return .readonly }
                let after = try await put(snap, id: id)
                if after.md5 != mine { throw DriveError.offline("The upload was incomplete. It will be tried again.") }
            }
            let sent = size(snap)
            locked {
                let more = size(local) != sent
                change { $0.files[id]?.md5 = mine; $0.files[id]?.pending = more; $0.files[id]?.readOnly = false }
            }
        }
        return .done
    }

    private func put(_ file: URL, id: String) async throws -> DriveMeta {
        let bytes = size(file)
        let start = URL(string: ends.upload + "/files/" + id + "?" + LexDrive.form([("uploadType", "resumable"), ("supportsAllDrives", "true"), ("fields", LexDrive.metaFields)]))!
        let (_, h) = try await authorized {
            var r = URLRequest(url: start)
            r.httpMethod = "PATCH"
            r.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
            r.setValue("application/pdf", forHTTPHeaderField: "X-Upload-Content-Type")
            r.setValue(String(bytes), forHTTPHeaderField: "X-Upload-Content-Length")
            r.httpBody = Data("{}".utf8)
            return r
        }
        guard let loc = h.value(forHTTPHeaderField: "Location"), let to = URL(string: loc) else { throw DriveError.msg("Google Drive did not accept the upload.") }
        var r = URLRequest(url: to)
        r.httpMethod = "PUT"
        r.setValue("application/pdf", forHTTPHeaderField: "Content-Type")
        r.timeoutInterval = 120
        do {
            let (d, resp) = try await session.upload(for: r, fromFile: file)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard (200..<300).contains(code) else { throw failure(code, d) }
            return DriveMeta((try? JSONSerialization.jsonObject(with: d)) as? [String: Any] ?? [:])
        } catch let e as URLError { throw LexDrive.network(e) }
    }

    /// The person chose to go on from the Drive version. The highlights live in the notes file and are written in again by the app.
    func takeRemote(_ id: String, progress: @escaping (Int64, Int64) -> Void) async throws {
        _ = try await fetch(try await meta(id), evenIfPending: true, progress: progress)
    }
}
