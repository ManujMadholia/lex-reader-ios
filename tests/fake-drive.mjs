// A stand-in for Google's sign-in and Drive servers, for tests/native/main.swift. node tests/fake-drive.mjs -> :8124
// GET /set?... changes the scenario: remote=<text> replaces the file on "Drive", expire=1 makes every access token stale,
// revoke=1 ends the sign-in, fail=<status> answers Drive calls with that status, lose=1 drops the answer to the next upload.
import http from 'node:http'; import { createHash } from 'node:crypto';
const md5 = b => createHash('md5').update(b).digest('hex');
let body = Buffer.from('%PDF-1 original'), access = 0, live = '', revoked = false, fail = 0, lose = false, edit = true, uploads = 0, challenge = '';
const meta = () => ({ id: 'book1', name: 'Contract + Tort.pdf', size: String(body.length), md5Checksum: md5(body), trashed: false, capabilities: { canEdit: edit, canModifyContent: edit } });
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost:8124'), q = u.searchParams, parts = [];
  const json = (s, o, h = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
  req.on('data', d => parts.push(d)); req.on('end', () => {
    const data = Buffer.concat(parts);
    if (u.pathname === '/set') {
      if (q.has('remote')) body = Buffer.from(q.get('remote'));
      if (q.has('expire')) live = 'none'; if (q.has('revoke')) { revoked = q.get('revoke') === '1'; live = 'none'; }
      if (q.has('fail')) fail = +q.get('fail'); if (q.has('lose')) lose = true; if (q.has('edit')) edit = q.get('edit') === '1';
      if (q.has('challenge')) challenge = q.get('challenge');
      return json(200, { body: body.toString(), uploads });
    }
    if (u.pathname === '/token') {
      const f = new URLSearchParams(data.toString());
      if (f.get('grant_type') === 'authorization_code') {
        const ok = f.get('code') === 'good/code+1' && f.get('redirect_uri') === 'com.googleusercontent.apps.123-abc:/oauth2redirect' && createHash('sha256').update(f.get('code_verifier')).digest('base64url') === challenge;
        if (!ok) return json(400, { error: 'invalid_request', error_description: 'bad exchange' });
        revoked = false;
      } else if (revoked || f.get('refresh_token') !== 'refresh-1') return json(400, { error: 'invalid_grant' });
      live = 'tok' + (++access);
      return json(200, { access_token: live, expires_in: 3599, scope: 'https://www.googleapis.com/auth/drive', ...(f.get('code') ? { refresh_token: 'refresh-1' } : {}) });
    }
    if (u.pathname === '/revoke') { revoked = true; return json(200, {}); }
    if (u.pathname === '/session') { // the resumable upload itself
      body = data; uploads++; if (lose) { lose = false; return req.socket.destroy(); }
      return json(200, meta());
    }
    if (req.headers.authorization !== 'Bearer ' + live) return json(401, { error: { message: 'stale' } });
    if (fail) return json(fail, { error: { message: 'x', errors: [{ reason: fail === 403 ? 'accessNotConfigured' : 'backendError' }] } });
    if (u.pathname === '/drive/about') return json(200, { user: { emailAddress: 'reader@example.com' } });
    if (u.pathname === '/drive/files') {
      if (q.get('q') !== "name contains 'R & D + \\'é\\'' and trashed=false") return json(400, { error: { message: 'q was ' + q.get('q') } });
      return json(200, q.get('pageToken') ? { files: [{ id: 's1', name: 'Shortcut', mimeType: 'application/vnd.google-apps.shortcut', shortcutDetails: { targetId: 'book1', targetMimeType: 'application/pdf' } }] }
        : { nextPageToken: 'p2', files: [{ id: 'f1', name: 'Folder', mimeType: 'application/vnd.google-apps.folder' }, { id: 'w', name: 'Word', mimeType: 'application/msword' }, { id: 'book1', name: 'B', mimeType: 'application/pdf', size: '15' }] });
    }
    if (u.pathname === '/drive/files/book1') {
      if (q.get('alt') !== 'media') return json(200, meta());
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': body.length }); return res.end(body);
    }
    if (u.pathname === '/upload/files/book1' && req.method === 'PATCH') return json(200, {}, { location: 'http://localhost:8124/session' });
    json(404, { error: { message: 'not found' } });
  });
}).listen(8124, () => console.log('fake Drive on :8124'));
