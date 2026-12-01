'use strict';
// Hesaplar. İki bağlanma yolu var:
//
// 1) Chrome (macOS, varsayılan): uygulama her hesap için bir link verir
//    (http://127.0.0.1:<port>/bagla/<kod>). Kullanıcı linki, o hesabın zaten açık
//    olduğu Chrome penceresine yapıştırır; uygulama o pencereyi bulur ve işleri
//    orada, kullanıcının kendi oturumuyla yapar (chromemac.js, Apple Events).
//    Şifre gerekmez, eklenti yok.
// 2) Uygulama içi (her işletim sistemi): Promptloom'un içinde bir pencere açılır,
//    hesaba bir kez girilir; çerezler o hesaba ayrılmış oturumda kalır.
//
// Her iki yolda da parola, çerez ya da oturum anahtarı uygulamadan dışarı çıkmaz.
const crypto = require('crypto');
const http = require('http');
const C = require('./chromemac');
const { menuGuideHtml } = require('./guide');
const { BrowserWindow, session } = require('electron');
const P = require('./pagefns');

const NAMES = { chatgpt: 'ChatGPT', claude: 'Claude' };
const HOME = { chatgpt: 'https://chatgpt.com/', claude: 'https://claude.ai/new' };
const LOGIN = { chatgpt: 'https://chatgpt.com/auth/login', claude: 'https://claude.ai/login' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code6 = () => [...crypto.randomBytes(6)].map((b) => ALPHABET[b % ALPHABET.length]).join('');
const CHROME_OK = process.platform === 'darwin';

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
    this.pairing = new Map(); // kod -> durum
    this.watching = new Set(); // kullanıcının izlemek için açtığı gizli pencereler
    this.server = null;
    this.health = null;
    // Her hesabın her zaman güncel bir bağlantı linki olsun.
    let changed = false;
    for (const a of this.list()) if (!a.code) { a.code = code6(); changed = true; }
    if (changed) this.store.save();
  }

  get port() { return this.store.settings.linkPort || 47823; }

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
      mode: null,
      chrome: null,
      code: code6(),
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
    Object.assign(a, { email: '', signedIn: null, mode: null, chrome: null, chromeGone: false, chromeDedicated: false, dedicateTried: false, code: code6() });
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
    const p = a.code && this.pairing.get(a.code);
    if ((this.login.has(a.id) || (p && p.state !== 'paired')) && a.signedIn !== true) return 'connecting';
    if (a.mode === 'chrome' && a.chromeGone) return 'offline';
    if (a.signedIn === true) return 'online';
    if (a.signedIn === false && (a.email || a.mode === 'chrome')) return 'signed_out';
    return 'waiting';
  }

  isOnline(id) {
    const a = this.get(id);
    return !!a && a.signedIn === true && !(a.mode === 'chrome' && a.chromeGone);
  }

  link(a) { return a.code ? `http://127.0.0.1:${this.port}/bagla/${a.code}` : ''; }

  view() {
    return this.list().map((a) => ({
      id: a.id, kind: a.kind, label: a.label, email: a.email, signedIn: a.signedIn,
      status: this.status(a), startUrl: a.startUrl, mode: a.mode,
      browser: a.chrome ? a.chrome.app : '', link: CHROME_OK ? this.link(a) : '', dedicated: !!a.chromeDedicated,
      pairState: a.code && this.pairing.get(a.code) ? this.pairing.get(a.code).state : '',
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
    if (a.mode === 'chrome') {
      try {
        const ref = await this.chromeTab(a, HOME[a.kind]);
        if (!/chatgpt\.com|claude\.ai/.test(await C.currentUrl(ref).catch(() => ''))) await C.navigate(ref, HOME[a.kind]);
        return await C.run(ref, a.kind === 'chatgpt' ? P.cgSession : P.clAccount, [], { timeout: 30000 });
      } catch (e) {
        if (e.code === 'WINDOW_GONE' || e.code === 'NOT_CONNECTED') { a.chromeGone = true; this.emit('accounts'); }
        return null;
      }
    }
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
    if (a.mode === 'chrome' && a.chromeGone) throw fail(`${NAMES[a.kind]} için bağlı Chrome penceresi kapalı. Yeni linki o pencereye yapıştır.`, 'NOT_CONNECTED');
    if (a.mode === 'chrome') {
      if (method === 'generate') return this.chromeGenerate(a, params, onProgress);
      if (method === 'readArtifact') return this.chromeReadArtifact(a, params, onProgress);
      if (method === 'focus') return this.chromeShow(a);
    }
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
      if (s.imgs.length) {
        // Gizli pencerede "Durdur/Düşünüyor" göstergesi takılı kalabiliyor: görsel
        // 10 sn hiç değişmezse bitmiş say (gösterge kalktıysa 3 sn yeter).
        const sig = s.imgs.map((i) => i.src + i.w).join('|');
        if (sig === last) { if (Date.now() - stableSince > (s.generating ? 10000 : 3000)) break; } else { last = sig; stableSince = Date.now(); }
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

  // ================= Chrome (macOS) =================
  async chromeTab(a, url) {
    if (!a.chrome) throw fail('Chrome penceresi bağlı değil.', 'NOT_CONNECTED');
    const alive = await C.tabAlive(a.chrome);
    if (alive === 'nowin') { a.chromeGone = true; this.store.save(); this.emit('accounts'); throw fail('Bağlı Chrome penceresi kapanmış. Yeni linki o hesabın penceresine yapıştır.', 'NOT_CONNECTED'); }
    if (alive === 'notab') {
      a.chrome.tabId = await C.newTab(a.chrome, url || HOME[a.kind]);
      this.store.save();
      await sleep(1500);
    }
    if (a.chromeGone) { a.chromeGone = false; this.emit('accounts'); }
    // Ayrı pencere yalnızca bir kez denenir; olmazsa bir daha kendiliğinden pencere açılmaz.
    if (!a.chromeDedicated && !a.dedicateTried) await this.makeDedicated(a).catch(() => {});
    if (a.chromeDedicated && !this.watching.has(a.id)) await C.setMinimized(a.chrome, true).catch(() => {});
    return a.chrome;
  }

  // Kullanıcının kendi penceresine bağlıysa: aynı profilde Promptloom'a ait yeni
  // bir pencere açar, aynı hesabın açık olduğunu doğrular, onu gizler ve bundan
  // sonra işleri orada yapar. Kullanıcının penceresine bir daha dokunulmaz.
  async makeDedicated(a) {
    if (this.dedicating) return this.dedicating;
    a.dedicateTried = true;
    this.store.save();
    this.dedicating = (async () => {
      const ref = await C.newWindowLike(a.chrome, HOME[a.kind]);
      await sleep(2500);
      const who = await C.run(ref, a.kind === 'chatgpt' ? P.cgSession : P.clAccount, [], { timeout: 30000 }).catch(() => null);
      const same = who && who.signedIn !== false && (!a.email || !who.email || who.email === a.email);
      if (!same) { await C.closeWindow(ref); return false; }
      a.chrome = ref;
      a.chromeDedicated = true;
      if (who.email) a.email = who.email;
      this.store.save();
      this.emit('accounts');
      await C.setMinimized(ref, true).catch(() => {});
      return true;
    })().finally(() => { this.dedicating = null; });
    return this.dedicating;
  }

  // "Pencereyi göster": gizli pencereyi bir süreliğine öne getirir.
  async chromeShow(a) {
    await this.chromeTab(a);
    this.watching.add(a.id);
    setTimeout(() => this.watching.delete(a.id), 5 * 60 * 1000);
    await C.setMinimized(a.chrome, false);
    return true;
  }

  async chromeGenerate(a, { prompt, startUrl, timeoutSec = 300 }, progress) {
    const fresh = String(startUrl || HOME.chatgpt).replace(/\/c\/[\w-]+.*$/, '/');
    progress('ChatGPT açılıyor');
    const ref = await this.chromeTab(a, fresh);
    await C.navigate(ref, fresh);
    let st = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 45000) {
      st = await C.run(ref, P.cgComposer, [], { timeout: 15000 }).catch(() => null);
      if (st && (st.ready || st.login)) break;
      await sleep(1000);
    }
    if (!st || !st.ready) {
      if (st && st.login) { this.markSignedOut(a.id); throw fail('Bu Chrome penceresinde ChatGPT oturumu kapalı.', 'NOT_LOGGED_IN'); }
      throw fail('ChatGPT yazı kutusu bulunamadı (arayüz değişmiş olabilir).');
    }
    await sleep(800);
    const before = await C.run(ref, P.cgImages);
    progress('Prompt yapıştırılıyor');
    const pasted = await C.run(ref, P.cgPaste, [prompt]);
    if (!pasted || !pasted.ok) throw fail('Prompt yazı kutusuna yapıştırılamadı.');
    await sleep(500);
    let sent = false;
    for (let i = 0; i < 20 && !sent; i++) { sent = await C.run(ref, P.cgSend); if (!sent) await sleep(500); }
    if (!sent) throw fail('Gönder düğmesi bulunamadı.');
    progress('Görsel üretiliyor');
    let last = null; let stableSince = 0;
    const g0 = Date.now();
    while (Date.now() - g0 < timeoutSec * 1000) {
      await sleep(2500);
      const s = await C.run(ref, P.cgState, [before], { timeout: 20000 }).catch(() => null);
      if (!s) continue;
      if (s.limit) throw fail('ChatGPT görsel sınırına ulaşıldı.', 'LIMIT', { retryAt: Date.now() + P.parseRetry(s.tail) });
      if (s.refused && !s.imgs.length && !s.generating) throw fail('ChatGPT bu promptu reddetti.', 'REFUSED');
      if (s.imgs.length) {
        // Gizli pencerede "Durdur/Düşünüyor" göstergesi takılı kalabiliyor: görsel
        // 10 sn hiç değişmezse bitmiş say (gösterge kalktıysa 3 sn yeter).
        const sig = s.imgs.map((i) => i.src + i.w).join('|');
        if (sig === last) { if (Date.now() - stableSince > (s.generating ? 10000 : 3000)) break; } else { last = sig; stableSince = Date.now(); }
      }
    }
    const final = await C.run(ref, P.cgState, [before]);
    if (!final || !final.imgs.length) throw fail('Süre doldu, görsel gelmedi.', 'TIMEOUT');
    progress('İndiriliyor');
    const images = [];
    for (const img of final.imgs.sort((x, y) => y.w * y.h - x.w * x.h)) {
      images.push({ ...(await C.run(ref, P.cgGrab, [img.src], { timeout: 180000 })), w: img.w, h: img.h });
    }
    return { images, conversationUrl: await C.currentUrl(ref).catch(() => '') };
  }

  // Artifact, claude.ai'nin kendi "Export → ZIP" özelliğiyle okunur: ZIP
  // İndirilenler'e iner, açılır, içindeki JSON'lar okunur, ZIP silinir.
  async chromeReadArtifact(a, { url, knownVersion }, progress) {
    if (!/^https:\/\/(www\.)?claude\.ai\/(code\/)?artifact\//.test(url || '')) throw fail('Geçersiz artifact bağlantısı.');
    progress('Artifact açılıyor');
    const ref = await this.chromeTab(a, url);
    await C.navigate(ref, url);
    const v = await C.run(ref, P.clVersion, [], { timeout: 30000 }).catch(() => ({ version: null }));
    if (v && v.signedOut) { this.markSignedOut(a.id); throw fail('Bu Chrome penceresinde claude.ai oturumu kapalı ya da artifact bu hesaba açık değil.', 'NOT_LOGGED_IN'); }
    // Artifact değişmediyse ZIP indirme: indirme listesi dolmasın.
    if (v && v.version && knownVersion && v.version === knownVersion) return { unchanged: true, version: v.version };
    const downloads = require('electron').app.getPath('downloads');
    const t0 = Date.now() - 1000;
    progress('Artifact dışa aktarılıyor (ZIP)');
    const r = await C.run(ref, P.clExportZip, [], { timeout: 40000 });
    if (r && r.signedOut) { this.markSignedOut(a.id); throw fail('Bu Chrome penceresinde claude.ai oturumu kapalı ya da artifact bu hesaba açık değil.', 'NOT_LOGGED_IN'); }
    if (!r || !r.ok) throw fail(`Artifact dışa aktarılamadı: ${(r && r.error) || 'bilinmeyen hata'}`);
    progress('ZIP bekleniyor');
    const zip = await waitForZip(downloads, t0, 60000);
    if (!zip) throw fail('ZIP İndirilenler klasörüne gelmedi. Chrome “nereye kaydedilsin” diye soruyorsa İndirilenler’i seç.');
    try {
      const { jsons, text } = readZip(zip);
      const title = String(r.title || '').replace(/\s*[|–-]\s*Claude\s*$/i, '');
      return { title, jsons, text, href: url, version: v && v.version };
    } finally {
      try { require('fs').rmSync(zip, { force: true }); } catch {}
    }
  }

  // ---- bağlantı linki ----
  async pairHit(code) {
    const a = this.list().find((x) => x.code === code);
    if (!a) return;
    const cur = this.pairing.get(code);
    if (cur && cur.running) return;
    const st = { state: 'searching', running: true, error: '' };
    this.pairing.set(code, st);
    this.emit('accounts');
    const t0 = Date.now();
    while (Date.now() - t0 < 15 * 60 * 1000 && this.get(a.id) && a.code === code) {
      try {
        const ref = await C.findTab(`/bagla/${code}`);
        if (ref) {
          await C.js(ref, 'document.title');
          st.state = 'paired';
          this.emit('accounts');
          await sleep(1800); // sayfa "Bağlandı" yazsın
          a.mode = 'chrome';
          a.chrome = ref;
          a.chromeGone = false;
          a.dedicateTried = false;
          // Yalnızca bu sekmenin olduğu yeni pencere Promptloom'a ayrılır ve gizlenir.
          a.chromeDedicated = (await C.tabCount(ref).catch(() => 2)) === 1;
          await C.navigate(ref, HOME[a.kind]);
          if (a.chromeDedicated) await C.setMinimized(ref, true).catch(() => {});
          else {
            await this.makeDedicated(a).catch(() => {});
            // Bağlantı sekmesi kullanıcının penceresinde kaldıysa kapat.
            if (a.chrome.windowId !== ref.windowId) await C.js(ref, 'window.close();"ok"').catch(() => {});
          }
          // Sayfa yönlenirken ilk deneme boşa çıkabilir; birkaç kez dene.
          let r = null;
          for (let i = 0; i < 4 && !r; i++) {
            r = await C.run(ref, a.kind === 'chatgpt' ? P.cgSession : P.clAccount, [], { timeout: 30000 }).catch(() => null);
            if (!r) await sleep(2000);
          }
          // Oturum durumu okunamazsa pencereye güven: link oraya yapıştırıldı.
          a.signedIn = r ? r.signedIn !== false : true;
          if (r && r.email) a.email = r.email;
          a.code = code6();
          this.store.save();
          this.emit('accounts');
          this.emit('signedIn', { id: a.id });
          break;
        }
        if (st.state !== 'searching') { st.state = 'searching'; this.emit('accounts'); }
      } catch (e) {
        const next = e.code === 'JS_OFF' ? 'js_off' : e.code === 'NO_AUTOMATION' ? 'no_automation' : 'searching';
        if (next !== st.state) { st.state = next; this.emit('accounts'); }
        st.error = e.message;
      }
      await sleep(2000);
    }
    st.running = false;
    setTimeout(() => this.pairing.delete(code), 60000);
    this.emit('accounts');
  }

  start() {
    if (!CHROME_OK) return Promise.resolve();
    this.health = setInterval(() => this.checkChrome(), 30000);
    this.server = http.createServer((req, res) => this.handle(req, res));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, '127.0.0.1', resolve);
    });
  }

  async checkChrome() {
    for (const a of this.list().filter((x) => x.mode === 'chrome' && x.chrome)) {
      const alive = await C.tabAlive(a.chrome).catch(() => 'nowin');
      const gone = alive === 'nowin';
      if (gone !== !!a.chromeGone) { a.chromeGone = gone; this.store.save(); this.emit('accounts'); }
    }
  }

  handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const m = url.pathname.match(/^\/bagla\/([A-Z0-9]{6})(\/status)?$/i);
    if (req.method === 'GET' && m) {
      const code = m[1].toUpperCase();
      const a = this.list().find((x) => x.code === code);
      const st = this.pairing.get(code);
      if (m[2]) {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({ state: st ? st.state : (a ? 'searching' : 'gone') }));
      }
      if (a) this.pairHit(code);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self'" });
      return res.end(pairPage(a, code));
    }
    if (req.method === 'GET' && url.pathname === '/bagla.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      return res.end(PAIR_JS);
    }
    if (req.method === 'GET' && url.pathname === '/icon.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return require('fs').createReadStream(require('path').join(__dirname, '..', 'renderer', 'icon.png')).on('error', () => res.end()).pipe(res);
    }
    res.writeHead(404); res.end();
  }

  markSignedOut(id) {
    const a = this.get(id);
    if (a) { a.signedIn = false; this.store.save(); this.emit('accounts'); }
  }

  shutdown() {
    this.quitting = true;
    clearInterval(this.health);
    if (this.server) { try { this.server.close(); this.server.closeAllConnections?.(); } catch {} }
    for (const id of [...this.login.keys(), ...this.work.keys()]) this.closeWindows(id);
  }
}

function waitForZip(dir, since, timeout) {
  const fs = require('fs'); const path = require('path');
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      let best = null;
      try {
        for (const f of fs.readdirSync(dir)) {
          if (!/\.zip$/i.test(f)) continue;
          const st = fs.statSync(path.join(dir, f));
          if (st.mtimeMs >= since && (!best || st.mtimeMs > best.t)) best = { f: path.join(dir, f), t: st.mtimeMs, size: st.size };
        }
      } catch {}
      if (best && best.size > 0) {
        // Yazma bitsin diye boyutun sabitlendiğini bekle.
        setTimeout(() => { try { if (fs.statSync(best.f).size === best.size) return resolve(best.f); } catch {} tick(); }, 600);
        return;
      }
      if (Date.now() - t0 > timeout) return resolve(null);
      setTimeout(tick, 700);
    };
    tick();
  });
}

function readZip(zip) {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { execFileSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-zip-'));
  try {
    execFileSync('ditto', ['-x', '-k', zip, dir], { timeout: 30000 });
    const jsons = []; let text = '';
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.json$/i.test(e.name) && fs.statSync(p).size < 8e6) jsons.push(fs.readFileSync(p, 'utf8'));
        else if (/\.(html?|md|txt)$/i.test(e.name) && text.length < 400000) text += '\n' + fs.readFileSync(p, 'utf8').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      }
    };
    walk(dir);
    return { jsons, text: text.slice(0, 400000) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const PAIR_JS = `(function(){
  var root=document.querySelector('[data-code]'); if(!root||!root.dataset.code) return;
  var code=root.dataset.code;
  function tick(){
    fetch('/bagla/'+code+'/status',{cache:'no-store'}).then(function(r){return r.json();}).then(function(j){
      document.documentElement.dataset.state=j.state;
      if(j.state!=='paired'&&j.state!=='gone') setTimeout(tick,1200);
    }).catch(function(){setTimeout(tick,2000);});
  }
  tick();
})();`;

function pairPage(a, code) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const name = a ? NAMES[a.kind] : '';
  const body = !a ? `<h1>Bu link artık geçerli değil</h1><p class="lead">Promptloom’daki güncel linki kopyala.</p>` : `
    <p class="kicker">Promptloom · ${esc(name)}</p>
    <h1>Bu Chrome penceresi ${esc(name)} hesabı olarak bağlanıyor</h1>
    <p class="lead">Bu linki ${esc(name)} hesabının açık olduğu Chrome profilinde, <b>yeni bir pencerede (⌘N)</b> açtıysan doğru yerdesin. Promptloom bu pencereyi bağlanınca Dock’a küçültür ve işleri orada, görünmeden, senin oturumunla yapar.</p>
    <p class="s searching"><span class="spin"></span>Pencere aranıyor…</p>
    <div class="s js_off">
      <h2>Chrome’da bir ayarı aç (bu profilde bir kez)</h2>
      <p>Ekranın en üstündeki menü çubuğunda <b>Görünüm</b>’e tıkla, <b>Geliştirici</b>’nin üzerine gel ve en alttaki <b>Apple Events’ten JavaScript’e izin ver</b>’e tıkla. “Geliştirici Araçları” değil. Bu sayfa kendiliğinden devam eder.</p>
      <div class="guide">${menuGuideHtml()}</div>
    </div>
    <div class="s no_automation">
      <h2>macOS izni gerekiyor</h2>
      <p><b>Sistem Ayarları → Gizlilik ve Güvenlik → Otomasyon</b>’da Promptloom altında Chrome’u işaretle. Bu sayfa kendiliğinden devam eder.</p>
    </div>
    <p class="s paired ok">Bağlandı. Bu pencere birazdan gizlenecek; Promptloom’a dönebilirsin.</p>`;
  return `<!doctype html><html lang="tr" data-state="searching"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Promptloom · bağlanıyor</title>
<style>
  :root { color-scheme: light dark; --bg:#fbfbfa; --ink:#1c1c1a; --ink2:#5d5d58; --line:#e4e3df; --accent:#1f6b55; --warn:#9a5400; --warn-soft:#f7ecdc; }
  @media (prefers-color-scheme: dark) { :root { --bg:#161615; --ink:#ecebe7; --ink2:#a8a7a1; --line:#2c2c2a; --accent:#5fbf9c; --warn:#e2a65e; --warn-soft:#30261a; } }
  body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 -apple-system, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing:antialiased; }
  main { max-width:800px; margin:0 auto; padding:64px 24px; }
  .guide { margin-top:16px; overflow-x:auto; }
  .brand { display:flex; align-items:center; gap:10px; font-weight:600; margin-bottom:40px; } .brand img { width:28px; height:28px; }
  .kicker { margin:0 0 6px; font-size:12px; font-weight:600; letter-spacing:.08em; text-transform:uppercase; color:var(--ink2); }
  h1 { margin:0 0 12px; font-size:30px; line-height:1.15; letter-spacing:-.025em; font-weight:600; }
  h2 { margin:0 0 6px; font-size:16px; }
  .lead { margin:0 0 28px; color:var(--ink2); }
  .s { display:none; } .js_off, .no_automation { background:var(--warn-soft); color:var(--ink); padding:16px 18px; border-radius:8px; }
  html[data-state="searching"] .searching, html[data-state="js_off"] .js_off, html[data-state="no_automation"] .no_automation, html[data-state="paired"] .paired { display:block; }
  .searching { color:var(--ink2); display:none; align-items:center; gap:10px; } html[data-state="searching"] .searching { display:flex; }
  .ok { color:var(--accent); font-weight:600; font-size:17px; }
  .spin { width:12px; height:12px; border:1.5px solid var(--line); border-top-color:var(--ink2); border-radius:50%; animation:s .7s linear infinite; display:inline-block; }
  @keyframes s { to { transform:rotate(360deg); } }
</style></head>
<body><main data-code="${a ? esc(code) : ''}"><div class="brand"><img src="/icon.png" alt="">Promptloom</div>${body}</main><script src="/bagla.js"></script></body></html>`;
}

module.exports = { Accounts, NAMES, chromeUA, pairPage, readZip };
