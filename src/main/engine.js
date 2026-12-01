'use strict';
// Hesaplar ve uygulama içi tarayıcı.
//
// Her hesap (ChatGPT ya da Claude) Promptloom'un içinde kendi yalıtılmış
// oturumunda yaşar (Electron "persist:" bölümü). Kullanıcı "Bağla"ya basınca
// açılan pencerede istediği hesapla bir kez giriş yapar; çerezler o bölümde
// kalır. İşler (görsel üret, artifact oku) aynı oturumda, görünmez bir çalışma
// penceresinde yapılır. Chrome başlatılmaz, eklenti gerekmez, parola uygulamaya
// hiç gelmez (giriş sayfası hizmetin kendi sayfasıdır).
const crypto = require('crypto');
const { BrowserWindow, session } = require('electron');
const P = require('./pagefns');

const NAMES = { chatgpt: 'ChatGPT', claude: 'Claude' };
const HOME = { chatgpt: 'https://chatgpt.com/', claude: 'https://claude.ai/new' };
const LOGIN = { chatgpt: 'https://chatgpt.com/auth/login', claude: 'https://claude.ai/login' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(message, code, extra) {
  return Object.assign(new Error(message), { code }, extra || {});
}

// Gömülü tarayıcı olduğu belli olmasın diye düz bir Chrome kimliği.
function chromeUA() {
  const v = process.versions.chrome;
  const os = process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7'
    : process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Safari/537.36`;
}

function exec(wc, fn, ...args) {
  return wc.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`, true);
}

async function navigate(wc, url) {
  try { await wc.loadURL(url); } catch {} // SPA yönlendirmeleri ERR_ABORTED verebilir
  await sleep(500);
}

class Accounts {
  constructor({ store, emit }) {
    this.store = store;
    this.emit = emit;
    this.login = new Map();   // id -> giriş penceresi
    this.work = new Map();    // id -> çalışma penceresi
    this.watchers = new Map();
  }

  // ---------- kayıtlar ----------
  list() { return this.store.data.accounts; }
  get(id) { return this.list().find((a) => a.id === id); }
  byKind(kind) { return this.list().filter((a) => a.kind === kind); }

  add(kind, label) {
    if (!NAMES[kind]) throw new Error('Bilinmeyen hesap türü');
    const n = this.byKind(kind).length + 1;
    const acc = {
      id: (kind === 'claude' ? 'cl_' : 'gp_') + crypto.randomBytes(5).toString('hex'),
      kind,
      label: n > 1 ? `${NAMES[kind]} ${n}` : NAMES[kind],
      email: '',
      signedIn: null,
      startUrl: kind === 'chatgpt' ? HOME.chatgpt : undefined,
      createdAt: Date.now(),
    };
    if (label) acc.label = label;
    this.list().push(acc);
    if (kind === 'chatgpt' && !this.store.settings.activeChatgptId) this.store.settings.activeChatgptId = acc.id;
    this.store.save();
    this.emit('accounts');
    return acc;
  }

  ensure(kind) { return this.byKind(kind)[0] || this.add(kind); }

  update(id, patch) {
    const a = this.get(id);
    if (!a) throw new Error('Hesap yok');
    if (patch.label) a.label = String(patch.label).trim().slice(0, 40) || a.label;
    if (a.kind === 'chatgpt' && 'startUrl' in patch) {
      const u = String(patch.startUrl || '').trim();
      a.startUrl = /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(u) ? u : HOME.chatgpt;
    }
    this.store.save();
    this.emit('accounts');
    return a;
  }

  // Oturumu kapatır ve çerezleri siler: başka bir hesapla girilebilir.
  async signOut(id) {
    const a = this.get(id);
    if (!a) throw new Error('Hesap yok');
    this.closeWindows(id);
    await this.sess(id).clearStorageData().catch(() => {});
    Object.assign(a, { email: '', signedIn: null });
    this.store.save();
    this.emit('accounts');
    return a;
  }

  async remove(id) {
    await this.signOut(id).catch(() => {});
    this.store.data.accounts = this.list().filter((a) => a.id !== id);
    if (this.store.settings.activeChatgptId === id) this.store.settings.activeChatgptId = this.byKind('chatgpt')[0]?.id || null;
    this.store.save();
    this.emit('accounts');
  }

  status(a) {
    if (this.login.has(a.id) && a.signedIn !== true) return 'connecting';
    if (a.signedIn === true) return 'online';
    if (a.signedIn === false && a.email) return 'signed_out';
    return 'waiting';
  }

  isOnline(id) { return this.get(id)?.signedIn === true; }

  view() {
    return this.list().map((a) => ({
      id: a.id, kind: a.kind, label: a.label, email: a.email, signedIn: a.signedIn,
      status: this.status(a), startUrl: a.startUrl,
    }));
  }

  // ---------- oturum ----------
  sess(id) {
    const s = session.fromPartition(`persist:pl-${id}`);
    if (!s.__promptloom) {
      s.__promptloom = true;
      s.setUserAgent(chromeUA());
      s.setPermissionRequestHandler((_wc, perm, cb) => cb(['clipboard-sanitized-write', 'clipboard-read', 'fullscreen'].includes(perm)));
    }
    return s;
  }

  makeWindow(id, { show, title }) {
    this.sess(id);
    const w = new BrowserWindow({
      width: 1180, height: 860, show, title,
      autoHideMenuBar: true,
      webPreferences: { partition: `persist:pl-${id}`, contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    // Google/Apple/Microsoft ile giriş açılır pencereleri aynı oturumda kalsın.
    w.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { partition: `persist:pl-${id}`, contextIsolation: true, sandbox: true } },
    }));
    return w;
  }

  closeWindows(id) {
    for (const map of [this.login, this.work]) {
      const w = map.get(id);
      if (w && !w.isDestroyed()) w.destroy();
      map.delete(id);
    }
    clearTimeout(this.watchers.get(id));
    this.watchers.delete(id);
  }

  // Hizmetin kendi oturum uç noktasından e-postayı okur (çerezler bu bölümde).
  async identity(id) {
    const a = this.get(id);
    if (!a) return null;
    const url = a.kind === 'chatgpt' ? 'https://chatgpt.com/api/auth/session' : 'https://claude.ai/api/account';
    try {
      const r = await this.sess(id).fetch(url, { headers: { accept: 'application/json' } });
      if (r.status === 401 || r.status === 403) return { signedIn: false, email: '' };
      const j = await r.json().catch(() => null);
      if (!j) return null;
      if (a.kind === 'chatgpt') return j.user ? { signedIn: true, email: j.user.email || '' } : { signedIn: false, email: '' };
      return { signedIn: true, email: j.email_address || j.account?.email_address || '' };
    } catch { return null; }
  }

  async refreshIdentity(id) {
    const a = this.get(id);
    if (!a) return null;
    const r = await this.identity(id);
    if (r) {
      a.signedIn = r.signedIn;
      if (r.email) a.email = r.email;
      this.store.save();
      this.emit('accounts');
    }
    return r;
  }

  refreshAll() {
    for (const a of this.list()) if (a.signedIn !== null || a.email) this.refreshIdentity(a.id).catch(() => {});
  }

  // Giriş penceresini açar; giriş yapılınca kendiliğinden kapanır.
  connect(id) {
    const a = this.get(id);
    if (!a) throw new Error('Hesap yok');
    let w = this.login.get(id);
    if (!w || w.isDestroyed()) {
      w = this.makeWindow(id, { show: true, title: `${NAMES[a.kind]} · Promptloom ile bağla` });
      this.login.set(id, w);
      w.on('closed', () => { this.login.delete(id); clearTimeout(this.watchers.get(id)); this.emit('accounts'); });
      w.loadURL(a.signedIn ? HOME[a.kind] : LOGIN[a.kind]).catch(() => {});
    }
    w.show(); w.focus();
    this.emit('accounts');
    const started = Date.now();
    const tick = async () => {
      if (!this.login.has(id)) return;
      const r = await this.identity(id);
      if (r && r.signedIn) {
        a.signedIn = true;
        if (r.email) a.email = r.email;
        this.store.save();
        this.emit('accounts');
        this.emit('signedIn', { id, kind: a.kind, email: a.email });
        setTimeout(() => { const lw = this.login.get(id); if (lw && !lw.isDestroyed()) lw.close(); }, 1200);
        return;
      }
      if (Date.now() - started < 30 * 60 * 1000) this.watchers.set(id, setTimeout(tick, 2500));
    };
    this.watchers.set(id, setTimeout(tick, 2000));
    return true;
  }

  workWindow(id) {
    let w = this.work.get(id);
    if (!w || w.isDestroyed()) {
      const a = this.get(id);
      w = this.makeWindow(id, { show: false, title: `${NAMES[a.kind]} · Promptloom çalışma penceresi` });
      // Kapatılırsa gizlensin; iş sürerken pencere yok olmasın.
      w.on('close', (e) => { if (!this.quitting) { e.preventDefault(); w.hide(); } });
      this.work.set(id, w);
    }
    return w;
  }

  focus(id) {
    const w = this.workWindow(id);
    w.show(); w.focus();
    return true;
  }

  // ---------- işler ----------
  async call(id, method, params = {}, { onProgress = () => {} } = {}) {
    const a = this.get(id);
    if (!a) throw fail('Hesap yok', 'NOT_CONNECTED');
    if (a.signedIn !== true) throw fail(`${NAMES[a.kind]} hesabına giriş yapılmadı.`, 'NOT_CONNECTED');
    if (method === 'generate') return this.generate(id, params, onProgress);
    if (method === 'readArtifact') return this.readArtifact(id, params, onProgress);
    if (method === 'whoami') return this.refreshIdentity(id);
    if (method === 'focus') return this.focus(id);
    throw new Error('Bilinmeyen işlem: ' + method);
  }

  async generate(id, { prompt, startUrl, timeoutSec = 300 }, progress) {
    const fresh = String(startUrl || HOME.chatgpt).replace(/\/c\/[\w-]+.*$/, '/');
    progress('ChatGPT açılıyor');
    const wc = this.workWindow(id).webContents;
    await navigate(wc, fresh);
    let st = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 45000) {
      st = await exec(wc, P.cgComposer).catch(() => null);
      if (st && (st.ready || st.login)) break;
      await sleep(1000);
    }
    if (!st || !st.ready) {
      if (st && st.login) { this.markSignedOut(id); throw fail('ChatGPT oturumu kapanmış. Hesaplar’dan yeniden bağlan.', 'NOT_LOGGED_IN'); }
      throw fail('ChatGPT yazı kutusu bulunamadı (arayüz değişmiş olabilir).');
    }
    await sleep(800);
    const before = await exec(wc, P.cgImages);
    progress('Prompt yapıştırılıyor');
    let pasted = await exec(wc, P.cgPaste, prompt);
    if (!pasted || !pasted.ok) {
      // Yedek: yazı kutusuna gerçek klavye girdisi gibi metin ekle.
      await exec(wc, P.cgFocus);
      wc.insertText(prompt);
      await sleep(300);
      pasted = await exec(wc, P.cgFilled);
    }
    if (!pasted || !pasted.ok) throw fail('Prompt yazı kutusuna yapıştırılamadı.');
    await sleep(500);
    let sent = false;
    for (let i = 0; i < 20 && !sent; i++) { sent = await exec(wc, P.cgSend); if (!sent) await sleep(500); }
    if (!sent) throw fail('Gönder düğmesi bulunamadı.');
    progress('Görsel üretiliyor');

    let last = null; let stableSince = 0;
    const g0 = Date.now();
    while (Date.now() - g0 < timeoutSec * 1000) {
      await sleep(2500);
      const s = await exec(wc, P.cgState, before).catch(() => null);
      if (!s) continue;
      if (s.limit) throw fail('ChatGPT görsel sınırına ulaşıldı.', 'LIMIT', { retryAt: Date.now() + P.parseRetry(s.tail) });
      if (s.refused && !s.imgs.length && !s.generating) throw fail('ChatGPT bu promptu reddetti.', 'REFUSED');
      if (s.imgs.length && !s.generating) {
        const sig = s.imgs.map((i) => i.src + i.w).join('|');
        if (sig === last) { if (Date.now() - stableSince > 3000) break; } else { last = sig; stableSince = Date.now(); }
      }
    }
    const final = await exec(wc, P.cgState, before);
    if (!final || !final.imgs.length) throw fail('Süre doldu, görsel gelmedi.', 'TIMEOUT');

    progress('İndiriliyor');
    const images = [];
    for (const img of final.imgs.sort((x, y) => y.w * y.h - x.w * x.h)) {
      try {
        images.push({ ...(await exec(wc, P.cgGrab, img.src)), w: img.w, h: img.h });
      } catch {
        // Yedek: aynı oturumun çerezleriyle ağdan, olduğu gibi al.
        const r = await this.sess(id).fetch(img.src);
        const buf = Buffer.from(await r.arrayBuffer());
        images.push({ mime: r.headers.get('content-type') || 'image/png', b64: buf.toString('base64'), w: img.w, h: img.h });
      }
    }
    return { images, conversationUrl: wc.getURL() };
  }

  async readArtifact(id, { url }, progress) {
    if (!/^https:\/\/(www\.)?claude\.ai\/(code\/)?artifact\//.test(url || '')) throw fail('Geçersiz artifact bağlantısı.');
    progress('Artifact açılıyor');
    const wc = this.workWindow(id).webContents;
    await navigate(wc, url);
    progress('Artifact okunuyor');
    let best = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 45000) {
      const frames = wc.mainFrame.framesInSubtree.filter((f) => f !== wc.mainFrame && /^https?:/.test(f.url) && !/^https:\/\/(www\.)?claude\.ai\//.test(f.url));
      const results = [];
      for (const f of frames) {
        try { results.push(await f.executeJavaScript(`(${P.clCollect.toString()})()`, true)); } catch {}
      }
      results.sort((x, y) => (y.jsons.length - x.jsons.length) || (y.text.length - x.text.length));
      if (results[0]) best = results[0];
      if (best && (best.jsons.length || best.text.length > 400)) break;
      if (!frames.length && Date.now() - t0 > 6000) {
        const main = await exec(wc, P.clCollect).catch(() => null);
        if (main && main.signedOut) { this.markSignedOut(id); throw fail('claude.ai oturumu kapalı ya da artifact bu hesaba açık değil.', 'NOT_LOGGED_IN'); }
      }
      await sleep(1500);
    }
    if (!best) throw fail('Artifact içeriği okunamadı. Bağlantının bu Claude hesabına açık olduğundan emin ol.');
    const title = best.title || String(wc.getTitle() || '').replace(/\s*[|–-]\s*Claude\s*$/i, '');
    return { title, jsons: best.jsons, text: best.text, href: best.href };
  }

  markSignedOut(id) {
    const a = this.get(id);
    if (a) { a.signedIn = false; this.store.save(); this.emit('accounts'); }
  }

  shutdown() {
    this.quitting = true;
    for (const id of [...this.login.keys(), ...this.work.keys()]) this.closeWindows(id);
  }
}

module.exports = { Accounts, NAMES, chromeUA };
