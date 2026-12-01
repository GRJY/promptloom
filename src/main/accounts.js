'use strict';
// Hesap bağlama. Claude ve ChatGPT hesapları birer Chrome profilidir; kullanıcı
// açılan pencerede kendi giriş yöntemiyle (Google, e-posta, Apple…) oturum açar.
// Oturum açıldığı, pencere gezdirilmeden sayfanın kendisinden anlaşılır.
const path = require('path');

const LOGIN_URL = {
  claude: 'https://claude.ai/login',
  chatgpt: 'https://chatgpt.com/',
};

// Sekmeyi gezdirmeden oturum durumunu tahmin eder.
async function probe(kind, page) {
  const url = page.url();
  if (kind === 'claude') {
    if (!/claude\.ai/.test(url)) return 'unknown';
    if (/\/(login|logout|magic-link)/.test(url)) return 'signed_out';
    if (/claude\.ai\/(new|chat|recents|project|projects|artifact|code|settings)/.test(url)) return 'signed_in';
    return 'unknown';
  }
  if (!/chatgpt\.com|chat\.openai\.com/.test(url)) return 'unknown';
  return page.evaluate(() => {
    const login = document.querySelector('[data-testid="login-button"], a[href*="/auth/login"], button[data-testid="welcome-login-button"]');
    const composer = document.querySelector('#prompt-textarea');
    const avatar = document.querySelector('[data-testid="profile-button"], [data-testid="accounts-profile-button"]');
    if (avatar || (composer && !login)) return 'signed_in';
    if (login) return 'signed_out';
    return 'unknown';
  }).catch(() => 'unknown');
}

class Accounts {
  constructor(store, pool, emit) {
    this.store = store;
    this.pool = pool;
    this.emit = emit;
    this.watchers = new Map();
  }

  list() { return this.store.data.accounts; }
  get(id) { return this.list().find((a) => a.id === id); }
  byKind(kind) { return this.list().filter((a) => a.kind === kind); }

  add(kind, label) {
    if (!['claude', 'chatgpt'].includes(kind)) throw new Error('Bilinmeyen hesap türü');
    const id = this.store.id(kind === 'claude' ? 'cl' : 'gp');
    const n = this.byKind(kind).length + 1;
    const acc = {
      id, kind,
      label: label || (kind === 'claude' ? `Claude ${n}` : `ChatGPT ${n}`),
      status: 'new',
      checkedAt: 0,
      startUrl: kind === 'chatgpt' ? 'https://chatgpt.com/' : undefined,
      // İlk Claude hesabı makinedeki mevcut Claude Code girişini kullanır;
      // sonrakiler kendi yapılandırma klasörünü alır.
      claudeConfigDir: kind === 'claude' && n > 1 ? path.join(this.store.userData, 'claude-config', id) : null,
    };
    this.list().push(acc);
    if (kind === 'chatgpt' && !this.store.settings.activeChatgptId) this.store.settings.activeChatgptId = id;
    this.store.save();
    this.emit('accounts');
    return acc;
  }

  update(id, patch) {
    const a = this.get(id);
    if (!a) throw new Error('Hesap yok');
    for (const k of ['label', 'startUrl']) if (k in patch) a[k] = String(patch[k] || '').trim() || a[k];
    if (a.startUrl && !/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(a.startUrl)) {
      a.startUrl = 'https://chatgpt.com/';
    }
    this.store.save();
    this.emit('accounts');
    return a;
  }

  async remove(id) {
    this.stopWatch(id);
    await this.pool.close(id);
    this.pool.removeProfile(id);
    this.store.data.accounts = this.list().filter((a) => a.id !== id);
    if (this.store.settings.activeChatgptId === id) {
      this.store.settings.activeChatgptId = this.byKind('chatgpt')[0]?.id || null;
    }
    this.store.save();
    this.emit('accounts');
  }

  setStatus(id, status) {
    const a = this.get(id);
    if (!a || a.status === status) return;
    a.status = status;
    a.checkedAt = Date.now();
    this.store.save();
    this.emit('accounts');
  }

  // Giriş penceresini açar ve oturum açılana kadar sessizce izler.
  async connect(id) {
    const a = this.get(id);
    if (!a) throw new Error('Hesap yok');
    const page = await this.pool.page(id);
    const target = a.kind === 'chatgpt' ? (a.startUrl || LOGIN_URL.chatgpt) : 'https://claude.ai/new';
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await page.bringToFront().catch(() => {});
    this.setStatus(id, 'connecting');
    this.watch(id);
    return a;
  }

  watch(id) {
    this.stopWatch(id);
    const started = Date.now();
    const tick = async () => {
      const a = this.get(id);
      if (!a || !this.pool.isOpen(id)) { this.stopWatch(id); if (a && a.status === 'connecting') this.setStatus(id, 'unknown'); return; }
      try {
        const b = await this.pool.get(id);
        const pages = await b.pages();
        let state = 'unknown';
        for (const p of pages) {
          const s = await probe(a.kind, p);
          if (s === 'signed_in') { state = s; break; }
          if (s === 'signed_out') state = s;
        }
        if (state === 'signed_in') { this.setStatus(id, 'signed_in'); this.stopWatch(id); return; }
        if (state === 'signed_out') this.setStatus(id, 'connecting');
      } catch {}
      if (Date.now() - started > 15 * 60 * 1000) { this.stopWatch(id); return; }
      this.watchers.set(id, setTimeout(tick, 2500));
    };
    this.watchers.set(id, setTimeout(tick, 1500));
  }

  stopWatch(id) {
    clearTimeout(this.watchers.get(id));
    this.watchers.delete(id);
  }

  async show(id) {
    const page = await this.pool.page(id);
    await page.bringToFront().catch(() => {});
  }
}

module.exports = { Accounts, probe };
