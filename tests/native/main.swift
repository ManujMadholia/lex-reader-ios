// Runs LexDrive.swift on a Mac against tests/fake-drive.mjs (see .github/workflows/ios.yml).
import Foundation

final class MemoryTokens: DriveTokenStore { var t: String?; func read() -> String? { t }; func write(_ token: String?) throws { t = token } }

func check(_ ok: Bool, _ what: String) { if ok { print("ok   " + what) } else { print("FAIL " + what); exit(1) } }
func code(_ f: () async throws -> Void) async -> String {
    do { try await f(); return "none" } catch let e as DriveError {
        switch e { case .signIn: return "signin"; case .cancelled: return "cancelled"; case .offline: return "offline"; case .msg(let m): return m }
    } catch { return "\(error)" }
}
@discardableResult func set(_ q: String) async throws -> [String: Any] {
    let (d, _) = try await URLSession.shared.data(from: URL(string: "http://localhost:8124/set?" + q)!)
    return try JSONSerialization.jsonObject(with: d) as! [String: Any]
}

let base = "http://localhost:8124"
let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lexdrive-" + UUID().uuidString)
let tokens = MemoryTokens()
func make() -> LexDrive {
    LexDrive(dir: dir, tokens: tokens, endpoints: DriveEndpoints(auth: base + "/auth", token: base + "/token", revoke: base + "/revoke", api: base + "/drive", upload: base + "/upload"))
}
var d = make()
let cid = "123-abc.apps.googleusercontent.com"
let nothing: (Int64, Int64) -> Void = { _, _ in }
func local() throws -> String { try String(contentsOf: try d.localURL("book1"), encoding: .utf8) }
func append(_ s: String) throws { // what appendPdf does
    d.markPending("book1")
    let h = try FileHandle(forWritingTo: try d.localURL("book1")); try h.seekToEnd(); try h.write(contentsOf: Data(s.utf8)); try h.close()
}

do {
    check(LexDrive.cleanClientId(" " + cid + "\n") == cid && LexDrive.cleanClientId("nonsense") == nil && LexDrive.cleanClientId("a b.apps.googleusercontent.com") == nil, "client id check")
    check((try? d.localURL("../x")) == nil, "file ids can't leave the folder")
    let a = URLComponents(url: d.signInURL(clientId: cid, verifier: "v1", state: "s1"), resolvingAgainstBaseURL: false)!.queryItems!
    let val = { (n: String) in a.first { $0.name == n }?.value ?? "" }
    check(val("redirect_uri") == "com.googleusercontent.apps.123-abc:/oauth2redirect" && val("code_challenge_method") == "S256", "sign-in address")
    try await set("challenge=" + val("code_challenge"))
    let back = URL(string: "com.googleusercontent.apps.123-abc:/oauth2redirect?state=s1&code=good%2Fcode%2B1&scope=x")!
    check(await code { try await d.finishSignIn(callback: back, clientId: cid, verifier: "v1", state: "other") }.contains("did not match"), "a foreign answer is refused")
    check(!d.signedIn, "not signed in yet")
    try await d.finishSignIn(callback: back, clientId: cid, verifier: "v1", state: "s1")
    check(d.signedIn && d.email == "reader@example.com", "signed in with PKCE")

    let q = "name contains 'R & D + \\'é\\'' and trashed=false"
    let p1 = try await d.list(q: q, orderBy: "folder", pageToken: nil), p2 = try await d.list(q: q, orderBy: "folder", pageToken: p1.next)
    check(p1.items.count == 2 && p1.items[0]["dir"] as? Bool == true && p2.items.first?["id"] as? String == "book1" && p2.next == nil, "folder listing, paging, shortcuts, odd characters")

    var r = try await d.prepare("book1", progress: nothing)
    check(try local() == "%PDF-1 original" && !r.replaced && d.names["book1"] == "Contract + Tort.pdf", "download")
    try append(" +note")
    check(try await d.upload("book1") == .done, "upload after a save")
    check(try await set("")["body"] as? String == "%PDF-1 original +note" && d.pending.isEmpty, "the same Drive file has the notes")

    try await set("expire=1")
    r = try await d.prepare("book1", progress: nothing)
    check(!r.replaced && r.note == nil, "a stale access token is renewed quietly")
    try await set("remote=" + "%25PDF-1%20from%20the%20PC")
    r = try await d.prepare("book1", progress: nothing)
    check(r.replaced && (try local()) == "%PDF-1 from the PC", "a newer Drive version is fetched")

    try append(" +ipad")
    try await set("fail=503")
    check(await code { _ = try await d.upload("book1") } == "offline" && d.pending == ["book1"], "a failed upload stays waiting")
    d = make()
    check(d.pending == ["book1"] && d.signedIn, "and is remembered after a restart")
    r = try await d.prepare("book1", progress: nothing)
    check(try local().hasSuffix("+ipad"), "a waiting copy is not replaced on opening")
    d.clearCache(keep: nil)
    check(try local().hasSuffix("+ipad"), "nor removed with the downloaded copies")
    try await set("fail=0&remote=" + "%25PDF-1%20PC%20again")
    check(try await d.upload("book1") == .conflict, "a changed Drive file is a conflict")
    check(try await set("")["body"] as? String == "%PDF-1 PC again", "and is not overwritten")
    try await d.takeRemote("book1", progress: nothing)
    check(try local() == "%PDF-1 PC again" && d.pending.isEmpty, "taking the Drive version")

    try append(" +more")
    try await set("lose=1")
    check(await code { _ = try await d.upload("book1") } == "offline", "the answer to an upload is lost")
    let before = try await set("")["uploads"] as! Int
    check(try await d.upload("book1") == .done, "which is recognised as done")
    check(try await set("")["uploads"] as! Int == before, "without sending it twice")

    try append(" +ro"); try await set("edit=0")
    check(try await d.upload("book1") == .readonly && d.pending == ["book1"], "a view-only file is not uploaded")
    try await set("edit=1"); _ = try await d.upload("book1")
    try await set("fail=403")
    check(await code { _ = try await d.list(q: q, orderBy: "", pageToken: nil) }.contains("not switched on"), "Drive API not enabled is explained")
    try await set("fail=503")
    r = try await d.prepare("book1", progress: nothing)
    check(r.note == "offline", "opens the local copy when Drive fails")
    try await set("fail=0&revoke=1")
    r = try await d.prepare("book1", progress: nothing)
    check(r.note == "signin" && !d.signedIn, "opens the local copy when the sign-in has ended")
    d.clearCache(keep: nil)
    check(await code { _ = try await d.prepare("book1", progress: nothing) } == "signin", "and asks to sign in when there is none")
    print("Google Drive: all ok")
} catch { print("FAIL \(error)"); exit(1) }
