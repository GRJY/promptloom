'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net } = require('electron');

const { Store } = require('./store');
const { BrowserPool, findChrome } = require('./browser');
const { Accounts } = require('./accounts');
const { Queue } = require('./queue');
const { Sources } = require('./sources');
const { Collab } = require('./collab');
const { startMcp } = require('./mcp');
const claudeCode = require('./claudeCode');

// Geliştirme/test için ayrı veri klasörü.
if (process.env.PROMPTLOOM_USER_DATA) app.setPath('userData', process.env.PROMPTLOOM_USER_DATA);

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

protocol.registerSchemesAsPrivileged([{ scheme: 'plimg', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win = null;
let ctx = null;
const logins = new Map();
let emitTimer = null;
const pendingTopics = new Set();

function emit(topic, payload) {
  if (topic === 'live') { win?.webContents.send('live', payload); return; }
  pendingTopics.add(topic);
  clearTimeout(emitTimer);
  emitTimer = setTimeout(() => {
    const topics = [...pendingTopics]; pendingTopics.clear();
    win?.webContents.send('changed', topics);
  }, 60);
}

function snapshot() {
  const { store, queue, sources, collab } = ctx;
  return {
    platform: process.platform,
    version: app.getVersion(),
    settings: store.settings,
    accounts: store.data.accounts,
    sources: store.data.sources,
    jobs: store.data.jobs,
    worker: queue.status(),
    syncing: sources.syncState(),
    collab: collab.status(),
    chrome: findChrome(store.settings.chromePath),
    claudeCli: claudeCode.findClaude(),
    mcpUrl: `http://127.0.0.1:${store.settings.mcpPort}/mcp`,
  };
}

function insideOutput(p) {
  const root = path.resolve(ctx.store.settings.outputDir) + path.sep;
  const full = path.resolve(p);
  return full.startsWith(root) ? full : null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1260,
    height: 820,
    minWidth: 980,
    minHeight: 620,
    title: 'Promptloom',
    backgroundColor: '#00000000',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 18 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.removeMenu?.();
  win.once('ready-to-show', () => win.show());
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
  const views = (process.env.PROMPTLOOM_VIEWS || 'sources,queue,gallery,accounts,collab,settings').split(',');
  win.webContents.once('did-finish-load', async () => {
    fs.mkdirSync(dir, { recursive: true });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await wait(Number(process.env.PROMPTLOOM_SHOT_DELAY || 1500));
    for (const v of views) {
      await win.webContents.executeJavaScript(`document.querySelector('[data-nav="${v}"]')?.click()`);
      await wait(700);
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
  const { store, pool, accounts, queue, sources, collab } = ctx;

  handle('state', () => snapshot());

  handle('accounts:add', (kind, label) => accounts.add(kind, label));
  handle('accounts:connect', (id) => accounts.connect(id));
  handle('accounts:show', (id) => accounts.show(id));
  handle('accounts:close', (id) => pool.close(id));
  handle('accounts:update', (id, patch) => accounts.update(id, patch));
  handle('accounts:remove', (id) => accounts.remove(id));
  handle('accounts:activeChatgpt', (id) => { store.patchSettings({ activeChatgptId: id }); emit('worker'); return id; });

  handle('claude:status', (id) => claudeCode.authStatus(accounts.get(id)?.claudeConfigDir || null));
  handle('claude:login', (id) => {
    const acc = accounts.get(id);
    if (!acc) throw new Error('Hesap yok');
    logins.get(id)?.cancel();
    const l = claudeCode.login(acc.claudeConfigDir, (text) => {
      const url = text.match(/https:\/\/\S+/);
      if (url && /claude\.(ai|com)|anthropic\.com/.test(url[0])) shell.openExternal(url[0]).catch(() => {});
      win?.webContents.send('claude-login', { id, text });
    });
    logins.set(id, l);
    l.done.then((code) => { logins.delete(id); win?.webContents.send('claude-login', { id, done: true, code }); });
    return true;
  });
  handle('claude:loginInput', (id, line) => { logins.get(id)?.writeLine(String(line)); return true; });
  handle('claude:registerMcp', (id) => claudeCode.registerMcp(accounts.get(id)?.claudeConfigDir || null, store.settings.mcpPort, store.settings.mcpKey));

  handle('sources:add', (opts) => sources.add(opts || {}));
  handle('sources:sync', (id) => { sources.sync(id); return true; });
  handle('sources:update', (id, patch) => sources.update(id, patch));
  handle('sources:remove', (id) => sources.remove(id));
  handle('sources:open', (id) => {
    const s = sources.get(id);
    const dir = require('./queue').sourceDir(store.settings.outputDir, s || { id: '', title: '' });
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  handle('sources:openUrl', (id) => { const s = sources.get(id); if (s?.url) shell.openExternal(s.url); return true; });

  handle('jobs:status', (ids, status) => queue.setStatus(ids, status));
  handle('jobs:reveal', (id) => { const j = queue.job(id); if (j?.output) shell.showItemInFolder(j.output); return true; });
  handle('jobs:open', (id) => { const j = queue.job(id); if (j?.output) return shell.openPath(j.output); return ''; });
  handle('jobs:chat', (id) => { const j = queue.job(id); if (j?.conversationUrl) shell.openExternal(j.conversationUrl); return true; });

  handle('worker:start', () => { if (!accounts.get(store.settings.activeChatgptId)) throw new Error('Önce bir ChatGPT hesabı bağla.'); queue.start(); return true; });
  handle('worker:stop', () => { queue.stop(); return true; });
  handle('worker:resume', () => { store.patchSettings({ pausedUntil: 0 }); emit('worker'); queue.kick(); return true; });

  handle('settings:patch', (patch) => {
    const allowed = ['pollMinutes', 'concurrency', 'jobTimeoutSec', 'maxAttempts', 'cropToAspect', 'qualityRetries', 'blurSensitivity', 'minImageSide', 'autoQueue', 'promptTemplate', 'chromePath', 'lang', 'outputDir'];
    const clean = Object.fromEntries(Object.entries(patch || {}).filter(([k]) => allowed.includes(k)));
    if ('concurrency' in clean) clean.concurrency = Math.max(1, Math.min(3, clean.concurrency | 0));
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
  handle('settings:chooseChrome', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    store.patchSettings({ chromePath: r.filePaths[0] });
    emit('settings');
    return r.filePaths[0];
  });
  handle('settings:openOutput', () => { fs.mkdirSync(store.settings.outputDir, { recursive: true }); return shell.openPath(store.settings.outputDir); });

  handle('collab:host', () => collab.startHost());
  handle('collab:join', (host, code, name) => collab.join(host, code, name));
  handle('collab:leave', () => collab.leave());
  handle('collab:removePeer', (id) => collab.removePeer(id));

  handle('open:external', (url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return true; });
  handle('clipboard:mcpCommand', () => {
    const { clipboard } = require('electron');
    const cmd = `claude mcp add --scope user --transport http promptloom http://127.0.0.1:${store.settings.mcpPort}/mcp --header "X-Promptloom-Key: ${store.settings.mcpKey}"`;
    clipboard.writeText(cmd);
    return true;
  });
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  const store = new Store(userData);
  const pool = new BrowserPool(userData, () => store.settings);
  const accounts = new Accounts(store, pool, emit);
  const queue = new Queue({ store, pool, accounts, emit });
  const sources = new Sources({ store, pool, accounts, queue, emit });
  const collab = new Collab({ store, queue, sources, emit });
  sources.collab = collab;
  ctx = { store, pool, accounts, queue, sources, collab };

  protocol.handle('plimg', (req) => {
    const u = new URL(req.url);
    const p = insideOutput(decodeURIComponent(u.searchParams.get('p') || ''));
    if (!p || !fs.existsSync(p)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(p).toString());
  });

  registerIpc();
  createWindow();

  try { ctx.mcp = await startMcp(ctx); }
  catch (e) { console.error('MCP sunucusu açılamadı:', e.message); }

  if (store.settings.workerRunning) queue.kick();
  // Açılışta dinlenen kaynakları bir kez tazele.
  setTimeout(() => sources.tick(), 4000);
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
    await ctx.collab.shutdown().catch(() => {});
    ctx.store.flush();
    await ctx.pool.closeAll();
  } finally { app.quit(); }
});
