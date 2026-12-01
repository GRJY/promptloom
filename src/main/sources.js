'use strict';
// Kaynaklar = izlenen Claude artifact'leri (ya da Claude Code / ortak çalışma
// üzerinden gelen listeler). Dinleyici, açık kaynakları belirli aralıkla yeniden
// okur; yeni eklenen promptlar kendiliğinden kuyruğa düşer.
const { readArtifact, isArtifactUrl } = require('./artifact');
const { normalizeItems, safeFileName } = require('./normalize');

class Sources {
  constructor({ store, bridge, queue, emit }) {
    this.store = store;
    this.bridge = bridge;
    this.queue = queue;
    this.emit = emit;
    this.chains = new Map(); // accountId -> Promise (aynı tarayıcıda sırayla okuma)
    this.syncing = new Map(); // sourceId -> durum metni
    this.collab = null; // main.js bağlar
    this.ticker = setInterval(() => this.tick(), 30000);
  }

  list() { return this.store.data.sources; }
  get(id) { return this.list().find((s) => s.id === id); }
  byUrl(url) { return this.list().find((s) => s.url && s.url === url); }

  add({ url, accountId, listen = true, title, origin = 'local' }) {
    url = String(url || '').trim().replace(/[?#].*$/, '');
    if (!isArtifactUrl(url)) throw new Error('claude.ai/artifact/… biçiminde bir bağlantı gir.');
    const dupe = this.byUrl(url);
    if (dupe) { this.sync(dupe.id); return dupe; }
    const acc = this.bridge.get(accountId) || this.bridge.byKind('claude')[0];
    if (!acc) throw new Error('Önce Claude hesabını bağla.');
    const s = {
      id: this.store.id('src'), kind: 'artifact', url, accountId: acc.id, listen,
      title: title || 'Artifact', folder: '', origin, itemCount: 0,
      lastSyncAt: 0, lastError: '', method: '', createdAt: Date.now(),
    };
    this.list().push(s);
    this.store.save();
    this.emit('sources');
    this.sync(s.id);
    return s;
  }

  // Claude Code (MCP) ya da ortak çalışma ortağından gelen hazır liste.
  addList({ title, url, items, origin = 'claude-code', ownerKey }) {
    const norm = normalizeItems(items || []);
    if (!norm.length) throw new Error('Listede geçerli prompt yok (prompt en az 40 karakter olmalı).');
    let s = (ownerKey && this.list().find((x) => x.ownerKey === ownerKey)) || (url && this.byUrl(url));
    if (!s) {
      s = {
        id: this.store.id('src'), kind: 'list', url: url || '', accountId: null, listen: false,
        title: title || 'Claude Code listesi', folder: '', origin, ownerKey: ownerKey || null,
        itemCount: 0, lastSyncAt: 0, lastError: '', method: origin, createdAt: Date.now(),
      };
      this.list().push(s);
    }
    if (title) s.title = title;
    s.itemCount = Math.max(s.itemCount, norm.length);
    s.lastSyncAt = Date.now();
    s.lastError = '';
    if (!s.folder) s.folder = safeFileName(s.title, s.id);
    const r = this.queue.upsertItems(s, norm, { origin });
    this.store.save();
    this.emit('sources');
    return { source: s, ...r };
  }

  update(id, patch) {
    const s = this.get(id);
    if (!s) throw new Error('Kaynak yok');
    if ('listen' in patch) s.listen = !!patch.listen;
    if ('title' in patch && patch.title) s.title = String(patch.title);
    if ('folder' in patch) s.folder = safeFileName(patch.folder, '');
    if ('accountId' in patch && this.bridge.get(patch.accountId)) s.accountId = patch.accountId;
    this.store.save();
    this.emit('sources');
    return s;
  }

  remove(id) {
    this.queue.removeSourceJobs(id);
    this.store.data.sources = this.list().filter((s) => s.id !== id);
    this.store.save();
    this.emit('sources');
  }

  tick() {
    const every = Math.max(1, this.store.settings.pollMinutes) * 60000;
    for (const s of this.list()) {
      const online = this.bridge.isOnline(s.accountId) || this.bridge.byKind('claude').some((a) => this.bridge.isOnline(a.id));
      if (s.kind === 'artifact' && s.listen && online && !this.syncing.has(s.id) && Date.now() - (s.lastSyncAt || 0) > every) {
        this.sync(s.id);
      }
    }
  }

  sync(id, { force = false } = {}) {
    const s = this.get(id);
    if (!s || s.kind !== 'artifact' || this.syncing.has(id)) return Promise.resolve();
    let acc = this.bridge.get(s.accountId);
    if (!acc || !this.bridge.isOnline(acc.id)) acc = this.bridge.byKind('claude').find((a) => this.bridge.isOnline(a.id)) || acc;
    if (!acc) { s.lastError = 'Claude hesabı yok'; this.emit('sources'); return Promise.resolve(); }
    const setState = (t) => { this.syncing.set(id, t); this.emit('sources'); };
    setState('Sırada');
    const prev = this.chains.get(acc.id) || Promise.resolve();
    const job = prev.catch(() => {}).then(async () => {
      try {
        // Elle "Eşitle" denince sürüm bakılmadan yeniden okunur; dinleyici yalnız değişince okur.
        const res = await readArtifact(this.bridge, acc, s.url, { onStatus: setState, knownVersion: force ? null : s.version || null });
        if (res.unchanged) { s.lastSyncAt = Date.now(); s.lastError = ''; return; }
        s.version = res.version || s.version;
        s.title = res.title || s.title;
        if (!s.folder) s.folder = safeFileName(s.title, s.id);
        s.method = res.method;
        s.itemCount = res.items.length;
        s.lastError = res.items.length ? '' : 'Artifact’te prompt bulunamadı.';
        s.lastSyncAt = Date.now();
        if (acc.signedIn !== true) { acc.signedIn = true; this.emit('accounts'); }
        if (this.collab && this.collab.isJoined()) {
          await this.collab.pushSource(s, res.items);
        } else {
          const r = this.queue.upsertItems(s, res.items);
          s.lastAdded = r.added;
        }
      } catch (e) {
        s.lastError = e.message;
        s.lastSyncAt = Date.now();
        if (e.code === 'NOT_LOGGED_IN') { acc.signedIn = false; this.emit('accounts'); }
      } finally {
        this.syncing.delete(id);
        this.store.save();
        this.emit('sources');
        this.emit('jobs', {});
      }
    });
    this.chains.set(acc.id, job);
    return job;
  }

  syncState() { return Object.fromEntries(this.syncing); }

  dispose() { clearInterval(this.ticker); }
}

module.exports = { Sources };
