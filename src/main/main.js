'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, clipboard } = require('electron');

const { Store } = require('./store');
const { Accounts } = require('./engine');
const { Queue, sourceDir } = require('./queue');
const { Sources } = require('./sources');
const { Collab } = require('./collab');
const { startMcp } = require('./mcp');
const claudeCode = require('./claudeCode');
const { Updates } = require('./updates');
const commands = require('./commands');

// Geliştirme/test için ayrı veri klasörü.
if (process.env.PROMPTLOOM_USER_DATA) app.setPath('userData', process.env.PROMPTLOOM_USER_DATA);

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

protocol.registerSchemesAsPrivileged([{ scheme: 'plimg', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win = null;
let ctx = null;
let emitTimer = null;
const pendingTopics = new Set();

function emit(topic, payload) {
  // Ev sahibiyken her değişiklik ortak ekrana yayılır.
  if (ctx && topic !== 'collab' && topic !== 'update') ctx.collab.bump();
  if (topic === 'live') { win?.webContents.send('live', payload); return; }
  if (topic === 'accounts' && ctx) {
    // Hesap bağlanınca bekleyen işler ve artifact dinleyicisi hemen devam etsin.
    ctx.queue.kick();
    setTimeout(() => ctx.sources.tick(), 500);
  }
  pendingTopics.add(topic);
  clearTimeout(emitTimer);
  emitTimer = setTimeout(() => {
    const topics = [...pendingTopics]; pendingTopics.clear();
    win?.webContents.send('changed', topics);
  }, 60);
}

function snapshot() {
  const { store, queue, sources, collab, accounts } = ctx;
  return {
    platform: process.platform,
    version: app.getVersion(),
    settings: store.settings,
    accounts: accounts.view(),
    sources: store.data.sources,
    jobs: store.data.jobs,
    worker: queue.status(),
    syncing: sources.syncState(),
    collab: collab.status(),
    claudeCli: claudeCode.findClaude(),
    chromeLinks: process.platform === 'darwin',
    mcpUrl: `http://127.0.0.1:${store.settings.mcpPort}/mcp`,
    update: ctx.updates.state,
  };
}

function insideOutput(p) {
  const root = path.resolve(ctx.store.settings.outputDir) + path.sep;
  const full = path.resolve(p);
  return full.startsWith(root) ? full : null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1000,
    minHeight: 640,
    title: 'Promptloom',
    icon: path.join(__dirname, '..', 'renderer', 'icon.png'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 20 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.removeMenu?.();
  // PROMPTLOOM_HEADLESS: geliştirici testleri pencere göstermeden çalışsın.
  if (!process.env.PROMPTLOOM_HEADLESS) win.once('ready-to-show', () => win.show());
  // Gizli çalışma pencereleri açık kalsa da ana pencere kapanınca uygulama kapanır.
  win.on('closed', () => { win = null; app.quit(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (process.env.PROMPTLOOM_SCREENSHOTS) captureViews(process.env.PROMPTLOOM_SCREENSHOTS);
}

// Geliştirici yardımcısı: her görünümün ekran görüntüsünü alır (README için).
function captureViews(dir) {
  const views = (process.env.PROMPTLOOM_VIEWS || 'production,accounts,collab,settings').split(',');
  win.webContents.once('did-finish-load', async () => {
    fs.mkdirSync(dir, { recursive: true });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(Number(process.env.PROMPTLOOM_SHOT_DELAY || 1500));
    for (const v of views) {
      await win.webContents.executeJavaScript(`document.querySelector('[data-nav="${v}"]')?.click()`);
      await wait(800);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `${v}.png`), img.toPNG());
    }
  });
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (err) { return { ok: false, error: err.message, code: err.code }; }
  });
}

function registerIpc() {
  const { store, accounts, queue, sources, collab } = ctx;

  handle('state', () => snapshot());

  handle('accounts:ensure', (kind) => accounts.ensure(kind).id);
  handle('accounts:add', (kind) => accounts.add(kind).id);
  handle('accounts:connect', (id) => accounts.connect(id));
  handle('accounts:signOut', async (id) => { await accounts.signOut(id); return true; });
  handle('accounts:update', (id, patch) => { accounts.update(id, patch); return true; });
  handle('accounts:remove', async (id) => { await accounts.remove(id); return true; });
  handle('accounts:check', (id) => accounts.refreshIdentity(id));
  handle('accounts:focus', (id) => accounts.focus(id));
  handle('accounts:activeChatgpt', (id) => { store.patchSettings({ activeChatgptId: id }); emit('worker'); queue.kick(); return id; });
  handle('clipboard:write', (text) => { clipboard.writeText(String(text || '')); return true; });

  handle('claude:status', () => claudeCode.authStatus(null));
  handle('claude:registerMcp', () => claudeCode.registerMcp(null, store.settings.mcpPort, store.settings.mcpKey));

  handle('sources:add', (opts) => sources.add(opts || {}));
  handle('sources:sync', (id) => { sources.sync(id, { force: true }); return true; });
  handle('sources:update', (id, patch) => sources.update(id, patch));
  handle('sources:remove', (id) => { sources.remove(id); return true; });
  handle('sources:open', (id) => {
    const s = sources.get(id);
    const dir = sourceDir(store.settings.outputDir, s || { id: '', title: '' });
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  handle('sources:openUrl', (id) => { const s = sources.get(id); if (s?.url) shell.openExternal(s.url); return true; });

  handle('jobs:status', (ids, status) => queue.setStatus(ids, status));
  handle('command:run', async (text, sourceId) => {
    const s = sources.get(sourceId);
    const js = queue.jobs.filter((j) => j.sourceId === sourceId);
    const c = (st) => js.filter((j) => j.status === st).length;
    const p = await commands.plan(text, { title: s ? s.title : '', total: js.length, done: c('done'), queued: c('queued'), failed: c('failed') });
    const message = queue.apply(sourceId, p.actions);
    return { message: p.reply || message, actions: p.actions, via: p.via };
  });
  handle('jobs:reveal', (id) => { const j = queue.job(id); if (j?.output) shell.showItemInFolder(j.output); return true; });
  handle('jobs:open', (id) => { const j = queue.job(id); if (j?.output) return shell.openPath(j.output); return ''; });
  handle('jobs:chat', (id) => { const j = queue.job(id); if (j?.conversationUrl) shell.openExternal(j.conversationUrl); return true; });
  handle('jobs:copyPrompt', (id) => { const j = queue.job(id); if (j) clipboard.writeText(j.prompt); return true; });

  handle('worker:start', () => {
    const acc = accounts.get(store.settings.activeChatgptId);
    if (!acc || acc.signedIn !== true) throw new Error('Önce ChatGPT hesabını bağla.');
    queue.start();
    return true;
  });
  handle('worker:stop', () => { queue.stop(); return true; });
  handle('worker:resume', () => { store.patchSettings({ pausedUntil: 0 }); emit('worker'); queue.kick(); return true; });

  handle('settings:patch', (patch) => {
    const allowed = ['pollMinutes', 'autoStart', 'jobTimeoutSec', 'maxAttempts', 'cropToAspect', 'qualityRetries', 'blurSensitivity', 'minImageSide', 'autoQueue', 'promptTemplate', 'lang', 'outputDir'];
    const clean = Object.fromEntries(Object.entries(patch || {}).filter(([k]) => allowed.includes(k)));
    if ('pollMinutes' in clean) clean.pollMinutes = Math.max(1, Math.min(1440, clean.pollMinutes | 0));
    if ('jobTimeoutSec' in clean) clean.jobTimeoutSec = Math.max(60, Math.min(1800, clean.jobTimeoutSec | 0));
    if ('qualityRetries' in clean) clean.qualityRetries = Math.max(0, Math.min(5, clean.qualityRetries | 0));
    if ('blurSensitivity' in clean) clean.blurSensitivity = Math.max(0, Math.min(200, clean.blurSensitivity | 0));
    if ('minImageSide' in clean) clean.minImageSide = Math.max(0, Math.min(4000, clean.minImageSide | 0));
    if ('maxAttempts' in clean) clean.maxAttempts = Math.max(1, Math.min(5, clean.maxAttempts | 0));
    const s = store.patchSettings(clean);
    emit('settings');
    return s;
  });
  handle('settings:chooseOutput', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: store.settings.outputDir });
    if (r.canceled || !r.filePaths[0]) return null;
    store.patchSettings({ outputDir: r.filePaths[0] });
    emit('settings');
    return r.filePaths[0];
  });
  handle('settings:openOutput', () => { fs.mkdirSync(store.settings.outputDir, { recursive: true }); return shell.openPath(store.settings.outputDir); });

  handle('collab:host', () => collab.startHost());
  handle('collab:join', (host, code, name) => collab.join(host, code, name));
  handle('collab:leave', () => collab.leave());
  handle('collab:removePeer', (id) => collab.removePeer(id));
  handle('collab:thumb', (jobId) => collab.remoteThumb(jobId));

  handle('open:external', (url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return true; });
  handle('clipboard:mcpCommand', () => {
    const cmd = `claude mcp add --scope user --transport http promptloom http://127.0.0.1:${store.settings.mcpPort}/mcp --header "X-Promptloom-Key: ${store.settings.mcpKey}"`;
    clipboard.writeText(cmd);
    return true;
  });
}

// Eski sürümlerden geçiş: v0.1 (uygulamanın Chrome profilleri) ve v0.2 (eklenti)
// hesapları uygulama içi oturumlara taşınır; bir kez giriş yapmak yeterli.
function migrate(store) {
  for (const a of store.data.accounts) {
    if ('code' in a || 'token' in a || 'status' in a) {
      for (const k of ['code', 'token', 'pairedAt', 'lastSeen', 'version', 'status', 'claudeConfigDir', 'checkedAt']) delete a[k];
      a.signedIn = null;
      a.email = '';
    }
  }
  for (const p of [path.join(app.getPath('userData'), 'profiles'), path.join(os.homedir(), 'Promptloom Eklentisi')]) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch {}
  }
  delete store.settings.chromePath;
  delete store.settings.bridgePort;
  delete store.settings.concurrency;
  if ((store.data.version || 1) < 2) {
    store.settings.cropToAspect = false;
    store.settings.autoStart = true;
  }
  store.data.version = 3;
  store.save();
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  const store = new Store(userData);
  migrate(store);
  // İlk açılışta dil bilgisayarın diline göre seçilir; sonra sol alttaki TR | EN ile değişir.
  if (!store.settings.langChosen) {
    store.settings.lang = /^tr/i.test(app.getLocale()) ? 'tr' : 'en';
    store.settings.langChosen = true;
    store.save();
  }
  const accounts = new Accounts({ store, emit });
  const queue = new Queue({ store, bridge: accounts, emit });
  const sources = new Sources({ store, bridge: accounts, queue, emit });
  const collab = new Collab({ store, queue, sources, emit });
  sources.collab = collab;
  const updates = new Updates({ current: app.getVersion(), emit });
  ctx = { store, accounts, queue, sources, collab, updates };

  protocol.handle('plimg', (req) => {
    const u = new URL(req.url);
    const p = insideOutput(decodeURIComponent(u.searchParams.get('p') || ''));
    if (!p || !fs.existsSync(p)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(p).toString());
  });

  registerIpc();
  createWindow();

  try { await accounts.start(); }
  catch (e) { console.error('Bağlantı linki sunucusu açılamadı:', e.message); }
  // Kayıtlı oturumlar hâlâ açık mı?
  setTimeout(() => accounts.refreshAll(), 1500);
  try { ctx.mcp = await startMcp(ctx); }
  catch (e) { console.error('MCP sunucusu açılamadı:', e.message); }
  emit('state');
  updates.start();

  // Otomatik başlatma: sırada iş varsa ChatGPT bağlanınca kendiliğinden üretir.
  if (store.settings.autoStart && store.data.jobs.some((j) => j.status === 'queued')) store.settings.workerRunning = true;
  if (store.settings.workerRunning) queue.kick();
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
app.on('window-all-closed', () => app.quit());

let quitting = false;
app.on('before-quit', async (e) => {
  if (quitting || !ctx) return;
  e.preventDefault();
  quitting = true;
  try {
    ctx.sources.dispose();
    ctx.updates.stop();
    await ctx.collab.shutdown().catch(() => {});
    ctx.accounts.shutdown();
    ctx.store.flush();
  } finally { app.quit(); }
});
