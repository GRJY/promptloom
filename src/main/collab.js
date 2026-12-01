'use strict';
// Ortak çalışma: bir makine "ev sahibi" olur ve ChatGPT hesabını paylaşır; diğerleri
// kendi Claude hesaplarıyla okudukları artifact'leri ona gönderir, biten görseller
// kendi klasörlerine iner. Bağlantı yerel ağda (ya da Tailscale/ZeroTier gibi bir
// sanal ağda) düz HTTP'dir; eşleşme kodu tek kullanımlık bir oturum anahtarı verir.
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { sourceDir } = require('./queue');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code6 = () => [...crypto.randomBytes(6)].map((b) => ALPHABET[b % ALPHABET.length]).join('');

function lanAddresses(port) {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${port}`);
  }
  return out;
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

class Collab {
  constructor({ store, queue, sources, emit }) {
    this.store = store;
    this.queue = queue;
    this.sources = sources;
    this.emit = emit;
    this.server = null;
    this.code = null;
    this.failures = 0;
    this.poller = null;
    this.lastError = '';
    if (this.state.mode === 'host') this.startHost().catch((e) => { this.lastError = e.message; });
    if (this.state.mode === 'join') this.startPolling();
  }

  get state() { return this.store.data.collab; }
  isJoined() { return this.state.mode === 'join' && !!this.state.token; }

  status() {
    const st = this.state;
    return {
      mode: st.mode,
      code: st.mode === 'host' ? this.code : null,
      addresses: st.mode === 'host' ? lanAddresses(this.store.settings.collabPort) : [],
      peers: (st.peers || []).map(({ id, name, joinedAt, lastSeen }) => ({ id, name, joinedAt, lastSeen })),
      host: st.mode === 'join' ? st.host : '',
      hostName: st.hostName || '',
      error: this.lastError,
    };
  }

  // ---- Ev sahibi ----
  async startHost() {
    await this.stopAll();
    this.state.mode = 'host';
    this.state.peers = this.state.peers || [];
    this.code = code6();
    this.failures = 0;
    this.server = http.createServer((req, res) => this.handle(req, res).catch((e) => send(res, 500, { error: e.message })));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.store.settings.collabPort, '0.0.0.0', resolve);
    });
    this.lastError = '';
    this.store.save();
    this.emit('collab');
  }

  peerFor(req) {
    const m = String(req.headers.authorization || '').match(/^Bearer (.+)$/);
    if (!m) return null;
    const peer = (this.state.peers || []).find((p) => p.token && crypto.timingSafeEqual(
      Buffer.from(crypto.createHash('sha256').update(p.token).digest()),
      Buffer.from(crypto.createHash('sha256').update(m[1]).digest()),
    ));
    if (peer) { peer.lastSeen = Date.now(); }
    return peer || null;
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/pair') {
      const body = await readBody(req, 64 * 1024);
      if (!this.code || String(body.code || '').toUpperCase().replace(/\s/g, '') !== this.code) {
        if (++this.failures >= 5) { this.code = code6(); this.failures = 0; this.emit('collab'); }
        return send(res, 403, { error: 'Kod yanlış' });
      }
      const peer = { id: crypto.randomBytes(4).toString('hex'), name: String(body.name || 'Ortak').slice(0, 40), token: crypto.randomBytes(24).toString('base64url'), joinedAt: Date.now(), lastSeen: Date.now() };
      this.state.peers.push(peer);
      this.code = code6(); // kod tek kullanımlık
      this.store.save();
      this.emit('collab');
      return send(res, 200, { token: peer.token, hostName: os.hostname() });
    }
    const peer = this.peerFor(req);
    if (!peer) return send(res, 401, { error: 'Yetkisiz' });

    if (req.method === 'POST' && url.pathname === '/push') {
      const body = await readBody(req);
      const src = body.source || {};
      const r = this.sources.addList({
        title: `${src.title || 'Artifact'} · ${peer.name}`, url: '', items: body.items || [],
        origin: `peer:${peer.name}`, ownerKey: `${peer.id}:${src.url || src.title}`,
      });
      return send(res, 200, { sourceId: r.source.id, added: r.added });
    }
    if (req.method === 'GET' && url.pathname === '/jobs') {
      const sid = url.searchParams.get('source');
      const s = this.sources.get(sid);
      if (!s || !String(s.ownerKey || '').startsWith(peer.id + ':')) return send(res, 404, { error: 'Kaynak yok' });
      const jobs = this.queue.jobs.filter((j) => j.sourceId === sid).map((j) => ({
        id: j.id, key: j.key, status: j.status, error: j.error, updatedAt: j.updatedAt, file: j.output ? path.basename(j.output) : null,
      }));
      return send(res, 200, { jobs, worker: this.queue.status().running });
    }
    const fm = url.pathname.match(/^\/file\/([\w-]+)$/);
    if (req.method === 'GET' && fm) {
      const j = this.queue.job(fm[1]);
      const s = j && this.sources.get(j.sourceId);
      if (!j || !s || !String(s.ownerKey || '').startsWith(peer.id + ':') || !j.output || !fs.existsSync(j.output)) return send(res, 404, { error: 'Dosya yok' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(path.basename(j.output)) });
      return fs.createReadStream(j.output).pipe(res);
    }
    send(res, 404, { error: 'Yok' });
  }

  removePeer(id) {
    this.state.peers = (this.state.peers || []).filter((p) => p.id !== id);
    this.store.save();
    this.emit('collab');
  }

  // ---- Katılan ----
  async join(host, code, name) {
    host = String(host || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(host)) host = 'http://' + host;
    const r = await fetch(host + '/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: name || os.hostname() }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `Bağlanılamadı (${r.status})`);
    await this.stopAll();
    Object.assign(this.state, { mode: 'join', host, token: data.token, hostName: data.hostName });
    this.store.save();
    this.startPolling();
    this.emit('collab');
    // Mevcut artifact kaynaklarını ev sahibine gönder.
    for (const s of this.sources.list()) if (s.kind === 'artifact') this.sources.sync(s.id);
  }

  async api(pathname, opts = {}) {
    const r = await fetch(this.state.host + pathname, {
      ...opts,
      headers: { authorization: `Bearer ${this.state.token}`, 'content-type': 'application/json', ...(opts.headers || {}) },
    });
    if (r.status === 401) { this.lastError = 'Ev sahibi bu cihazı çıkardı.'; this.emit('collab'); }
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    return r;
  }

  async pushSource(source, items) {
    const r = await this.api('/push', { method: 'POST', body: JSON.stringify({ source: { url: source.url, title: source.title }, items }) });
    const data = await r.json();
    source.remoteSourceId = data.sourceId;
    this.queue.upsertItems(source, items, { status: 'remote', origin: 'remote' });
    this.store.save();
    this.pollOnce().catch(() => {});
  }

  startPolling() {
    clearInterval(this.poller);
    this.poller = setInterval(() => this.pollOnce().catch((e) => { this.lastError = e.message; this.emit('collab'); }), 5000);
  }

  async pollOnce() {
    if (!this.isJoined()) return;
    for (const s of this.sources.list().filter((x) => x.remoteSourceId)) {
      const { jobs } = await (await this.api(`/jobs?source=${encodeURIComponent(s.remoteSourceId)}`)).json();
      const local = new Map(this.queue.jobs.filter((j) => j.sourceId === s.id).map((j) => [j.key, j]));
      for (const rj of jobs) {
        const j = local.get(rj.key);
        if (!j || j.status === 'done') continue;
        if (rj.status === 'done' && rj.file) {
          const res = await this.api(`/file/${rj.id}`);
          const buf = Buffer.from(await res.arrayBuffer());
          const dir = sourceDir(this.store.settings.outputDir, s);
          fs.mkdirSync(dir, { recursive: true });
          const out = path.join(dir, path.basename(rj.file));
          fs.writeFileSync(out, buf);
          this.queue.touch(j, { status: 'done', output: out, error: '', remoteStatus: 'done' });
        } else if (rj.status === 'failed') {
          this.queue.touch(j, { status: 'failed', error: rj.error, remoteStatus: 'failed' });
        } else if (j.remoteStatus !== rj.status) {
          this.queue.touch(j, { status: 'remote', remoteStatus: rj.status });
        }
      }
    }
    if (this.lastError) { this.lastError = ''; this.emit('collab'); }
  }

  async leave() {
    await this.stopAll();
    for (const j of this.queue.jobs) if (j.status === 'remote') j.status = 'pending';
    for (const s of this.sources.list()) delete s.remoteSourceId;
    Object.assign(this.state, { mode: 'off', host: '', token: '', hostName: '' });
    this.store.save();
    this.emit('collab');
    this.emit('jobs', {});
  }

  // Uygulama kapanırken: modu değiştirmeden bağlantıları kapat.
  async shutdown() {
    clearInterval(this.poller);
    if (this.server) { await new Promise((r) => this.server.close(() => r())); this.server = null; }
  }

  async stopAll() {
    clearInterval(this.poller);
    this.poller = null;
    if (this.server) { await new Promise((r) => this.server.close(() => r())); this.server = null; }
    this.code = null;
    if (this.state.mode === 'host') this.state.mode = 'off';
  }
}

module.exports = { Collab, lanAddresses };
