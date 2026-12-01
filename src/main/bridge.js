'use strict';
// Hesaplar ve tarayıcı köprüsü.
//
// Her hesap (ChatGPT ya da Claude) kullanıcının kendi Chrome profilinde yaşar.
// Uygulama her hesap için bir bağlantı linki üretir: http://127.0.0.1:<port>/bagla/<kod>.
// Kullanıcı linki o hesabın açık olduğu Chrome profilinde açar; profildeki
// "Promptloom Bağlayıcı" eklentisi kodu kullanarak eşleşir ve yerel bir WebSocket
// açar. Uygulama işleri (görsel üret, artifact oku) bu kanal üzerinden ister.
// Parola, çerez ya da API anahtarı uygulamaya hiç gelmez.
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code6 = () => [...crypto.randomBytes(6)].map((b) => ALPHABET[b % ALPHABET.length]).join('');
const NAMES = { chatgpt: 'ChatGPT', claude: 'Claude' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fromExtension = (req) => /^chrome-extension:\/\/[a-p]{32}$/.test(String(req.headers.origin || ''));

class Bridge {
  constructor({ store, emit, extensionDir = () => '' }) {
    this.store = store;
    this.emit = emit;
    this.extensionDir = extensionDir;
    this.sockets = new Map(); // accountId -> ws
    this.pending = new Map(); // callId -> { resolve, reject, onProgress, timer, accountId }
    this.seq = 0;
    this.server = null;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 * 1024 });
  }

  get port() { return this.store.settings.bridgePort; }

  // ---------- hesaplar ----------
  list() { return this.store.data.accounts; }
  get(id) { return this.list().find((a) => a.id === id); }
  byKind(kind) { return this.list().filter((a) => a.kind === kind); }

  add(kind, label) {
    if (!NAMES[kind]) throw new Error('Bilinmeyen hesap türü');
    const n = this.byKind(kind).length + 1;
    const acc = {
      id: this.store.id(kind === 'claude' ? 'cl' : 'gp'),
      kind,
      label: label || (n > 1 ? `${NAMES[kind]} ${n}` : NAMES[kind]),
      code: code6(),
      token: null,
      email: '',
      signedIn: null,
      pairedAt: 0,
      lastSeen: 0,
      startUrl: kind === 'chatgpt' ? 'https://chatgpt.com/' : undefined,
      createdAt: Date.now(),
    };
    this.list().push(acc);
    if (kind === 'chatgpt' && !this.store.settings.activeChatgptId) this.store.settings.activeChatgptId = acc.id;
    this.store.save();
    this.emit('accounts');
    return acc;
  }

  // Hesap yoksa oluşturur; kurulum ekranındaki iki kutu için.
  ensure(kind) {
    return this.byKind(kind)[0] || this.add(kind);
  }

  update(id, patch) {
    const a = this.get(id);
    if (!a) throw new Error('Hesap yok');
    if (patch.label) a.label = String(patch.label).trim().slice(0, 40) || a.label;
    if (a.kind === 'chatgpt' && 'startUrl' in patch) {
      const u = String(patch.startUrl || '').trim();
      a.startUrl = /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(u) ? u : 'https://chatgpt.com/';
    }
    this.store.save();
    this.emit('accounts');
    return a;
  }

  // Yeni link: eski bağlantıyı koparır, hesap başka bir profile taşınabilir.
  relink(id) {
    const a = this.get(id);
    if (!a) throw new Error('Hesap yok');
    this.drop(id, 'Yeni link üretildi');
    Object.assign(a, { code: code6(), token: null, email: '', signedIn: null, pairedAt: 0 });
    this.store.save();
    this.emit('accounts');
    return a;
  }

  remove(id) {
    this.drop(id, 'Hesap kaldırıldı');
    this.store.data.accounts = this.list().filter((a) => a.id !== id);
    if (this.store.settings.activeChatgptId === id) {
      this.store.settings.activeChatgptId = this.byKind('chatgpt')[0]?.id || null;
    }
    this.store.save();
    this.emit('accounts');
  }

  drop(id, reason) {
    const ws = this.sockets.get(id);
    if (ws) { try { ws.close(4001, reason); } catch {} this.sockets.delete(id); }
  }

  link(a) { return a && a.code ? `http://127.0.0.1:${this.port}/bagla/${a.code}` : ''; }

  status(a) {
    if (!a.token) return 'waiting';
    return this.sockets.has(a.id) ? 'online' : 'offline';
  }

  isOnline(id) { return this.sockets.has(id); }

  view() {
    return this.list().map((a) => ({
      id: a.id, kind: a.kind, label: a.label, email: a.email, signedIn: a.signedIn,
      status: this.status(a), link: a.token ? '' : this.link(a), lastSeen: a.lastSeen, pairedAt: a.pairedAt,
      startUrl: a.startUrl, version: a.version || '',
    }));
  }

  // ---------- çağrı ----------
  call(accountId, method, params = {}, { onProgress = () => {}, timeoutMs = 15 * 60 * 1000 } = {}) {
    const ws = this.sockets.get(accountId);
    const a = this.get(accountId);
    if (!ws) {
      return Promise.reject(Object.assign(new Error(`${a ? a.label : 'Hesap'} bağlı değil. Chrome açık mı, eklenti kurulu mu?`), { code: 'NOT_CONNECTED' }));
    }
    const id = `c${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(Object.assign(new Error('Tarayıcıdan yanıt gelmedi.'), { code: 'TIMEOUT' })); }, timeoutMs);
      this.pending.set(id, { resolve, reject, onProgress, timer, accountId });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async refreshIdentity(id, allowTab = false) {
    const a = this.get(id);
    if (!a) return null;
    const r = await this.call(id, 'whoami', { allowTab }, { timeoutMs: 90000 });
    if (r) {
      if (r.email) a.email = r.email;
      if (r.signedIn !== null && r.signedIn !== undefined) a.signedIn = r.signedIn;
      this.store.save();
      this.emit('accounts');
    }
    return r;
  }

  focus(id) { return this.call(id, 'focus', {}, { timeoutMs: 10000 }); }

  // ---------- sunucu ----------
  start() {
    this.server = http.createServer((req, res) => this.handle(req, res).catch((e) => this.json(res, 500, { error: e.message })));
    this.server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, '127.0.0.1', () => resolve(this));
    });
  }

  stop() {
    for (const ws of this.sockets.values()) { try { ws.close(1001); } catch {} }
    return new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  json(res, code, body) {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const m = url.pathname.match(/^\/bagla\/([A-Z0-9]{6})$/i);
    if (req.method === 'GET' && m) return this.pairPage(res, m[1].toUpperCase());
    if (req.method === 'GET' && url.pathname === '/icon.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return require('fs').createReadStream(require('path').join(__dirname, '..', 'renderer', 'icon.png')).on('error', () => res.end()).pipe(res);
    }
    if (req.method === 'POST' && url.pathname === '/api/pair') {
      if (!fromExtension(req)) return this.json(res, 403, { error: 'Yalnızca Promptloom Bağlayıcı eklentisi eşleşebilir.' });
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 4096) return this.json(res, 413, { error: 'too large' }); }
      const body = JSON.parse(raw || '{}');
      const a = this.list().find((x) => x.code && x.code === String(body.code || '').toUpperCase());
      if (!a) return this.json(res, 404, { error: 'Link geçersiz ya da zaten kullanılmış. Promptloom’dan yeni link al.' });
      a.token = crypto.randomBytes(24).toString('base64url');
      a.code = null;
      a.pairedAt = Date.now();
      a.version = String(body.version || '').slice(0, 20);
      this.store.save();
      this.emit('accounts');
      return this.json(res, 200, { token: a.token, accountId: a.id, kind: a.kind, label: a.label });
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Promptloom');
  }

  upgrade(req, socket, head) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const token = url.searchParams.get('token') || '';
    const a = url.pathname === '/ws' && fromExtension(req) && token
      ? this.list().find((x) => x.token && crypto.timingSafeEqual(
        crypto.createHash('sha256').update(x.token).digest(),
        crypto.createHash('sha256').update(token).digest(),
      ))
      : null;
    if (!a) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(a, ws));
  }

  attach(a, ws) {
    const prev = this.sockets.get(a.id);
    if (prev && prev !== ws) { try { prev.close(1000, 'replaced'); } catch {} }
    this.sockets.set(a.id, ws);
    a.lastSeen = Date.now();
    this.emit('accounts');
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return; }
      a.lastSeen = Date.now();
      if (msg.type === 'hello') {
        a.version = String(msg.version || '').slice(0, 20);
        this.refreshIdentity(a.id, false).catch(() => {});
        return;
      }
      if (msg.type === 'ping') return;
      const p = msg.id && this.pending.get(msg.id);
      if (!p) return;
      if (msg.progress) { p.onProgress(String(msg.progress)); return; }
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(Object.assign(new Error(msg.error || 'Tarayıcıda hata'), { code: msg.code, retryAt: msg.retryAt }));
    });
    ws.on('close', () => {
      if (this.sockets.get(a.id) === ws) this.sockets.delete(a.id);
      for (const [id, p] of this.pending) {
        if (p.accountId !== a.id) continue;
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(Object.assign(new Error('Tarayıcı bağlantısı koptu.'), { code: 'NOT_CONNECTED' }));
      }
      this.emit('accounts');
    });
  }

  pairPage(res, code) {
    const a = this.list().find((x) => x.code === code);
    const name = a ? NAMES[a.kind] : '';
    const dir = this.extensionDir();
    const body = !a ? `
      <h1>Bu link artık geçerli değil</h1>
      <p class="lead">Link ya zaten kullanıldı ya da yenisi üretildi. Promptloom’da <b>Hesaplar</b>’dan yeni bağlantı linkini kopyala.</p>` : `
      <p class="kicker">${esc(name)} · ${esc(a.label)}</p>
      <h1>Bu Chrome profilini ${esc(name)} hesabı olarak bağla</h1>
      <p class="lead">Bu sayfayı, ${esc(name)} hesabının açık olduğu Chrome profilinde açtıysan doğru yerdesin. Değilse linki kopyalayıp o profilin adres çubuğuna yapıştır.</p>

      <section class="need-ext">
        <h2>Önce eklentiyi bu profile kur <span>bir kez</span></h2>
        <ol>
          <li>Adres çubuğuna <code>chrome://extensions</code> yaz ve aç.</li>
          <li>Sağ üstteki <b>Geliştirici modu</b>’nu aç.</li>
          <li><b>Paketlenmemiş öğe yükle</b>’ye bas ve şu klasörü seç:<br><code class="path">${esc(dir)}</code></li>
          <li>Bu sayfaya dönüp yenile.</li>
        </ol>
      </section>

      <section class="has-ext">
        <button id="pair" type="button">Bu profili bağla</button>
        <p id="pair-msg" class="msg"></p>
      </section>`;
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'",
      'cache-control': 'no-store',
    });
    res.end(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Promptloom · bağlan</title>
<style>
  :root { color-scheme: light dark; --bg:#fbfbfa; --ink:#1c1c1a; --ink2:#5d5d58; --line:#e4e3df; --accent:#1f6b55; --on:#fff; --bad:#b3261e; --chip:#f0efec; }
  @media (prefers-color-scheme: dark) { :root { --bg:#161615; --ink:#ecebe7; --ink2:#a8a7a1; --line:#2c2c2a; --accent:#5fbf9c; --on:#0d1f19; --bad:#f08b83; --chip:#232322; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 -apple-system, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing:antialiased; }
  main { max-width:620px; margin:0 auto; padding:72px 24px; }
  .brand { display:flex; align-items:center; gap:10px; font-weight:600; letter-spacing:-0.01em; margin-bottom:40px; }
  .brand img { width:28px; height:28px; }
  .kicker { margin:0 0 6px; font-size:12px; font-weight:500; letter-spacing:0.08em; text-transform:uppercase; color:var(--ink2); }
  h1 { margin:0 0 12px; font-size:30px; line-height:1.15; letter-spacing:-0.025em; font-weight:600; text-wrap:balance; }
  .lead { margin:0 0 32px; color:var(--ink2); }
  section { border-top:1px solid var(--line); padding-top:24px; }
  h2 { font-size:15px; margin:0 0 12px; font-weight:600; }
  h2 span { font-weight:400; color:var(--ink2); font-size:13px; margin-left:6px; }
  ol { margin:0; padding-left:20px; display:grid; gap:10px; }
  code { font:13px ui-monospace, "SF Mono", Menlo, Consolas, monospace; background:var(--chip); padding:2px 6px; border-radius:4px; }
  code.path { display:inline-block; margin-top:6px; user-select:all; word-break:break-all; }
  button { appearance:none; border:0; background:var(--accent); color:var(--on); font:600 16px/1 inherit; font-family:inherit; padding:16px 26px; border-radius:8px; cursor:pointer; transition:transform 120ms cubic-bezier(.23,1,.32,1); }
  button:active { transform:scale(0.97); }
  button:disabled { opacity:.5; }
  .msg { min-height:1.6em; margin:14px 0 0; color:var(--ink2); }
  .has-ext { display:none; }
  html[data-extension="ready"] .need-ext { display:none; }
  html[data-extension="ready"] .has-ext { display:block; }
  html[data-state="done"] #pair { display:none; }
  html[data-state="done"] .msg { color:var(--accent); font-weight:600; font-size:17px; }
  html[data-state="error"] .msg { color:var(--bad); }
</style></head>
<body><main data-promptloom-pair data-code="${a ? esc(code) : ''}">
  <div class="brand"><img src="/icon.png" alt="">Promptloom</div>
  ${body}
</main></body></html>`);
  }
}

module.exports = { Bridge, NAMES };
