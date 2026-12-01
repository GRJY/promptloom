'use strict';
// Her hesap kendi Chrome profiliyle açılır (userData/profiles/<hesap-id>).
// Kullanıcı girişi bu pencerede kendisi yapar; çerezler profilde kalır.
// Uygulama hiçbir parola ya da API anahtarı görmez veya saklamaz.
const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');

function candidates() {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    ];
  }
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const rel = [
      'Google/Chrome/Application/chrome.exe',
      'Microsoft/Edge/Application/msedge.exe',
      'BraveSoftware/Brave-Browser/Application/brave.exe',
      'Chromium/Application/chrome.exe',
    ];
    return roots.flatMap((r) => rel.map((x) => path.join(r, x)));
  }
  return [
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium',
    '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/usr/bin/brave-browser',
    '/snap/bin/chromium', '/var/lib/flatpak/exports/bin/com.google.Chrome',
  ];
}

function findChrome(custom) {
  if (custom && fs.existsSync(custom)) return custom;
  if (process.env.PROMPTLOOM_CHROME && fs.existsSync(process.env.PROMPTLOOM_CHROME)) return process.env.PROMPTLOOM_CHROME;
  return candidates().find((p) => fs.existsSync(p)) || null;
}

class BrowserPool {
  constructor(userData, getSettings) {
    this.root = path.join(userData, 'profiles');
    this.getSettings = getSettings;
    this.instances = new Map(); // accountId -> Promise<Browser>
  }

  profileDir(accountId) {
    return path.join(this.root, accountId);
  }

  async get(accountId) {
    if (!this.instances.has(accountId)) {
      const p = this.launch(accountId).catch((e) => { this.instances.delete(accountId); throw e; });
      this.instances.set(accountId, p);
    }
    const b = await this.instances.get(accountId);
    if (!b.connected) { this.instances.delete(accountId); return this.get(accountId); }
    return b;
  }

  async launch(accountId) {
    const exe = findChrome(this.getSettings().chromePath);
    if (!exe) {
      const err = new Error('Chrome, Edge, Brave ya da Chromium bulunamadı. Ayarlar’dan tarayıcı yolunu gir.');
      err.code = 'NO_CHROME';
      throw err;
    }
    const userDataDir = this.profileDir(accountId);
    fs.mkdirSync(userDataDir, { recursive: true });
    // Aynı profil başka bir süreçte açık kaldıysa kilit dosyası bırakır.
    for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
      try { fs.rmSync(path.join(userDataDir, f), { force: true }); } catch {}
    }
    const browser = await puppeteer.launch({
      executablePath: exe,
      headless: false,
      userDataDir,
      defaultViewport: null,
      // --enable-automation bilgi çubuğu açar ve bazı giriş sayfalarını bozar.
      ignoreDefaultArgs: ['--enable-automation'],
      args: [
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-blink-features=AutomationControlled',
        '--window-size=1180,860',
      ],
    });
    browser.on('disconnected', () => this.instances.delete(accountId));
    return browser;
  }

  // Hesabın penceresindeki ilk sekmeyi (yoksa yenisini) döner.
  async page(accountId) {
    const b = await this.get(accountId);
    const pages = await b.pages();
    return pages.find((p) => !p.isClosed()) || b.newPage();
  }

  async newPage(accountId) {
    const b = await this.get(accountId);
    return b.newPage();
  }

  isOpen(accountId) {
    return this.instances.has(accountId);
  }

  async close(accountId) {
    const p = this.instances.get(accountId);
    this.instances.delete(accountId);
    if (p) { try { (await p).close(); } catch {} }
  }

  async closeAll() {
    await Promise.all([...this.instances.keys()].map((id) => this.close(id)));
  }

  removeProfile(accountId) {
    fs.rmSync(this.profileDir(accountId), { recursive: true, force: true });
  }
}

module.exports = { BrowserPool, findChrome };
