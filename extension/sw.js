// Promptloom Bağlayıcı — arka plan.
// Masaüstü uygulamasına yerel bir WebSocket ile bağlanır ve gelen işleri bu Chrome
// profilinin kendi oturumuyla yapar: ChatGPT'de görsel üretmek, Claude artifact'ini
// okumak. Parola, çerez ya da oturum anahtarı uygulamaya gönderilmez; yalnızca
// sonuçlar (prompt listesi, üretilen görsel) gider.
'use strict';

const VERSION = chrome.runtime.getManifest().version;
const sockets = new Map(); // "server|accountId" -> WebSocket
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(message, code, extra) {
  return Object.assign(new Error(message), { code }, extra || {});
}

// ---------------- bağlantılar ----------------
async function getConns() {
  return (await chrome.storage.local.get('conns')).conns || [];
}
async function setConns(list) {
  await chrome.storage.local.set({ conns: list });
}

async function pair({ server, code }) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(server)) throw new Error('Geçersiz sunucu adresi.');
  const r = await fetch(`${server}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, version: VERSION }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Bağlanamadı (HTTP ${r.status})`);
  const list = (await getConns()).filter((c) => !(c.server === server && c.accountId === d.accountId));
  const conn = { server, token: d.token, accountId: d.accountId, kind: d.kind, label: d.label };
  list.push(conn);
  await setConns(list);
  connect(conn);
  let email = '';
  try { email = (await whoami({ kind: d.kind, allowTab: false })).email || ''; } catch {}
  return { kind: d.kind, label: d.label, email };
}

function connect(conn) {
  const key = `${conn.server}|${conn.accountId}`;
  const old = sockets.get(key);
  if (old && (old.readyState === WebSocket.CONNECTING || old.readyState === WebSocket.OPEN)) return;
  let ws;
  try {
    ws = new WebSocket(`${conn.server.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(conn.token)}`);
  } catch { return; }
  sockets.set(key, ws);
  let ping = null;
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'hello', version: VERSION }));
    // Açık WebSocket trafiği hizmet çalışanını uyanık tutar (Chrome 116+).
    ping = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"ping"}'); }, 20000);
  };
  ws.onmessage = (ev) => onMessage(ws, conn, ev.data);
  ws.onclose = async (ev) => {
    clearInterval(ping);
    if (sockets.get(key) === ws) sockets.delete(key);
    if (ev.code === 4001) {
      // Uygulama bu bağlantıyı kaldırdı.
      await setConns((await getConns()).filter((c) => !(c.server === conn.server && c.accountId === conn.accountId)));
      return;
    }
    setTimeout(connectAll, 5000);
  };
  ws.onerror = () => {};
}

async function connectAll() {
  for (const c of await getConns()) connect(c);
}

chrome.runtime.onStartup.addListener(connectAll);
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('promptloom-keepalive', { periodInMinutes: 0.5 });
  connectAll();
});
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'promptloom-keepalive') connectAll(); });
connectAll();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'pair') {
    pair(msg).then((r) => sendResponse({ ok: true, ...r }), (e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg?.type === 'status') {
    getConns().then((list) => sendResponse(list.map((c) => ({
      kind: c.kind, label: c.label, server: c.server, accountId: c.accountId,
      online: sockets.get(`${c.server}|${c.accountId}`)?.readyState === WebSocket.OPEN,
    }))));
    return true;
  }
  if (msg?.type === 'remove') {
    getConns().then(async (list) => {
      const key = `${msg.server}|${msg.accountId}`;
      sockets.get(key)?.close(1000);
      await setConns(list.filter((c) => `${c.server}|${c.accountId}` !== key));
      sendResponse(true);
    });
    return true;
  }
  return false;
});

async function onMessage(ws, conn, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (!msg || !msg.id || !msg.method) return;
  const send = (o) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: msg.id, ...o })); };
  const progress = (text) => send({ progress: text });
  try {
    const fn = HANDLERS[msg.method];
    if (!fn) throw new Error('Bilinmeyen işlem: ' + msg.method);
    const result = await fn({ ...(msg.params || {}), kind: conn.kind }, progress);
    send({ ok: true, result });
  } catch (e) {
    send({ ok: false, error: e.message || String(e), code: e.code, retryAt: e.retryAt });
  }
}

// ---------------- çalışma penceresi ----------------
// Eklenti işlerini ayrı bir pencerede yapar; kullanıcının kendi sekmelerine dokunmaz.
function waitComplete(tabId, timeout = 60000) {
  return new Promise((resolve) => {
    let sawLoading = false; let done = false;
    const finish = () => { if (done) return; done = true; chrome.tabs.onUpdated.removeListener(listener); clearTimeout(timer); resolve(); };
    const listener = (id, info) => {
      if (id !== tabId) return;
      if (info.status === 'loading') sawLoading = true;
      if (info.status === 'complete' && sawLoading) finish();
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeout);
    // Gezinme olayı kaçtıysa kısa süre sonra mevcut duruma bak.
    setTimeout(() => chrome.tabs.get(tabId).then((t) => { if (t.status === 'complete') finish(); }).catch(finish), 3000);
  });
}

async function workerTab(key, url) {
  const st = (await chrome.storage.session.get('tabs')).tabs || {};
  if (st[key] != null) {
    try {
      await chrome.tabs.get(st[key]);
      await chrome.tabs.update(st[key], { url });
      await waitComplete(st[key]);
      return st[key];
    } catch {}
  }
  let { win } = await chrome.storage.session.get('win');
  let tab = null;
  if (win != null) {
    try { await chrome.windows.get(win); tab = await chrome.tabs.create({ windowId: win, url, active: true }); } catch { win = null; }
  }
  if (!tab) {
    const w = await chrome.windows.create({ url, focused: false, width: 1180, height: 860 });
    win = w.id; tab = w.tabs[0];
    await chrome.storage.session.set({ win });
  }
  st[key] = tab.id;
  await chrome.storage.session.set({ tabs: st });
  await waitComplete(tab.id);
  return tab.id;
}

async function exec(tabId, func, args = []) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args, world: 'MAIN' });
  return r ? r.result : undefined;
}

// ---------------- sayfa içi işlevler (ChatGPT) ----------------
/* Bu işlevler ChatGPT sekmesinde çalışır; dış değişken kullanamaz. */
function cgComposer() {
  const composer = document.querySelector('#prompt-textarea');
  const login = document.querySelector('[data-testid="login-button"], a[href*="/auth/login"], button[data-testid="welcome-login-button"]');
  return { ready: !!composer, login: !!login && !composer };
}

function cgImages() {
  return [...document.querySelectorAll('main img')].map((i) => i.currentSrc || i.src);
}

function cgPaste(text) {
  const el = document.querySelector('#prompt-textarea');
  if (!el) return { ok: false };
  el.focus();
  const filled = () => ((el.value ?? el.innerText) || '').trim().length > 10;
  try {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  } catch {}
  if (!filled()) {
    if (el.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      document.execCommand('insertText', false, text);
    }
  }
  return { ok: filled() };
}

function cgSend() {
  const b = document.querySelector('[data-testid="send-button"], #composer-submit-button, button[aria-label="Send prompt"], button[aria-label="İstemi gönder"]');
  if (b && !b.disabled && b.getAttribute('aria-disabled') !== 'true') { b.click(); return true; }
  return false;
}

function cgState(before) {
  const main = document.querySelector('main') || document.body;
  const txt = main.innerText || '';
  const tail = txt.slice(-1200);
  const limit = /(reached|hit) (your|the) .*limit|image generation limit|rate limit|too many (images|requests)|sınır(ına|ınıza)? ulaş|limitine ulaş|daha sonra tekrar dene/i.test(tail);
  const generating = /Creating image|Generating image|Görsel oluşturuluyor|Görüntü oluşturuluyor|Resim oluşturuluyor/i.test(tail)
    || !!document.querySelector('[data-testid="stop-button"]');
  const refused = /can't (help|create|generate) (with )?(that|this)|violat(es|e) our (content )?polic|içerik politika|bu isteğe yardımcı olamam/i.test(tail);
  const seen = new Set(before);
  const imgs = [...main.querySelectorAll('img')]
    .filter((i) => i.complete && i.naturalWidth >= 400 && i.naturalHeight >= 300 && !seen.has(i.currentSrc || i.src))
    .map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight }));
  const uniq = [...new Map(imgs.map((i) => [i.src, i])).values()];
  return { limit, generating, refused, imgs: uniq, tail: tail.slice(-300) };
}

async function cgGrab(src) {
  const r = await fetch(src, { credentials: 'include' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const b = await r.blob();
  const buf = new Uint8Array(await b.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return { mime: b.type || 'image/png', b64: btoa(bin) };
}

async function cgSession() {
  try {
    const j = await fetch('/api/auth/session', { credentials: 'include' }).then((r) => r.json());
    return { email: j?.user?.email || '', signedIn: !!j?.user };
  } catch { return { email: '', signedIn: false }; }
}

function parseRetry(text) {
  const t = String(text || '').toLowerCase();
  let ms = 0;
  const h = t.match(/(\d+)\s*(hours?|hrs?|saat)/);
  const m = t.match(/(\d+)\s*(minutes?|mins?|dakika|dk)/);
  if (h) ms += +h[1] * 3600e3;
  if (m) ms += +m[1] * 60e3;
  return ms || 30 * 60e3;
}

async function toBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ---------------- sayfa içi işlevler (Claude) ----------------
async function clCollect() {
  const urls = [...new Set(performance.getEntriesByType('resource')
    .map((e) => e.name)
    .filter((u) => /\.json(?:[?#]|$)/i.test(u) && new URL(u).origin === location.origin))];
  const jsons = [];
  for (const u of urls.slice(0, 20)) {
    try {
      const r = await fetch(u, { credentials: 'include' });
      if (r.ok) { const t = await r.text(); if (t.length < 8e6) jsons.push(t); }
    } catch {}
  }
  for (const s of document.querySelectorAll('script[type="application/json"]')) {
    if (s.textContent.length < 8e6) jsons.push(s.textContent);
  }
  return {
    href: location.href,
    title: document.title || '',
    jsons,
    text: document.body ? document.body.innerText.slice(0, 400000) : '',
    signedOut: !!document.querySelector('a[href^="/login"], a[href*="claude.ai/login"]') || /\/login/.test(location.pathname),
  };
}

async function clAccount() {
  try {
    const j = await fetch('/api/account', { credentials: 'include' }).then((r) => (r.ok ? r.json() : null));
    return { email: j?.email_address || j?.account?.email_address || '', signedIn: !!j };
  } catch { return { email: '', signedIn: false }; }
}

// ---------------- işler ----------------
async function whoami({ kind, allowTab = true }) {
  if (kind === 'chatgpt') {
    try {
      const j = await fetch('https://chatgpt.com/api/auth/session', { credentials: 'include' }).then((r) => r.json());
      if (j?.user?.email) return { email: j.user.email, signedIn: true };
    } catch {}
    if (!allowTab) return { email: '', signedIn: null };
    const tabId = await workerTab('gpt0', 'https://chatgpt.com/');
    return exec(tabId, cgSession);
  }
  try {
    const r = await fetch('https://claude.ai/api/account', { credentials: 'include' });
    if (r.ok) { const j = await r.json(); return { email: j?.email_address || j?.account?.email_address || '', signedIn: true }; }
    if (r.status === 401 || r.status === 403) return { email: '', signedIn: false };
  } catch {}
  if (!allowTab) return { email: '', signedIn: null };
  const tabId = await workerTab('claude', 'https://claude.ai/new');
  return exec(tabId, clAccount);
}

async function generate({ prompt, startUrl, timeoutSec = 300, slot = 0 }, progress) {
  const fresh = String(startUrl || 'https://chatgpt.com/').replace(/\/c\/[\w-]+.*$/, '/');
  progress('ChatGPT açılıyor');
  const tabId = await workerTab('gpt' + slot, fresh);
  let st = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    st = await exec(tabId, cgComposer).catch(() => null);
    if (st && (st.ready || st.login)) break;
    await sleep(1000);
  }
  if (!st || !st.ready) {
    if (st && st.login) throw fail('Bu Chrome profilinde ChatGPT oturumu kapalı.', 'NOT_LOGGED_IN');
    throw fail('ChatGPT yazı kutusu bulunamadı (arayüz değişmiş olabilir).');
  }
  await sleep(800);
  const before = await exec(tabId, cgImages);
  progress('Prompt yapıştırılıyor');
  const pasted = await exec(tabId, cgPaste, [prompt]);
  if (!pasted || !pasted.ok) throw fail('Prompt yazı kutusuna yapıştırılamadı.');
  await sleep(500);
  let sent = false;
  for (let i = 0; i < 20 && !sent; i++) { sent = await exec(tabId, cgSend); if (!sent) await sleep(500); }
  if (!sent) throw fail('Gönder düğmesi bulunamadı.');
  progress('Görsel üretiliyor');

  let last = null; let stableSince = 0;
  const g0 = Date.now();
  while (Date.now() - g0 < timeoutSec * 1000) {
    await sleep(2500);
    const s = await exec(tabId, cgState, [before]).catch(() => null);
    if (!s) continue;
    if (s.limit) throw fail('ChatGPT görsel sınırına ulaşıldı.', 'LIMIT', { retryAt: Date.now() + parseRetry(s.tail) });
    if (s.refused && !s.imgs.length && !s.generating) throw fail('ChatGPT bu promptu reddetti.', 'REFUSED');
    if (s.imgs.length && !s.generating) {
      const sig = s.imgs.map((i) => i.src + i.w).join('|');
      if (sig === last) { if (Date.now() - stableSince > 3000) break; }
      else { last = sig; stableSince = Date.now(); }
    }
  }
  const final = await exec(tabId, cgState, [before]);
  if (!final || !final.imgs.length) throw fail('Süre doldu, görsel gelmedi.', 'TIMEOUT');

  progress('İndiriliyor');
  const images = [];
  for (const img of final.imgs.sort((a, b) => b.w * b.h - a.w * a.h)) {
    try {
      images.push({ ...(await exec(tabId, cgGrab, [img.src])), w: img.w, h: img.h });
    } catch {
      const r = await fetch(img.src, { credentials: 'include' });
      const blob = await r.blob();
      images.push({ mime: blob.type || 'image/png', b64: await toBase64(blob), w: img.w, h: img.h });
    }
  }
  const tab = await chrome.tabs.get(tabId);
  return { images, conversationUrl: tab.url };
}

async function readArtifact({ url }, progress) {
  if (!/^https:\/\/(www\.)?claude\.ai\/(code\/)?artifact\//.test(url || '')) throw fail('Geçersiz artifact bağlantısı.');
  progress('Artifact açılıyor');
  const tabId = await workerTab('claude', url);
  progress('Artifact okunuyor');
  let best = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: clCollect, world: 'MAIN' }).catch(() => []);
    const main = results.find((r) => r.frameId === 0)?.result;
    const frames = results
      .filter((r) => r.frameId !== 0 && r.result && /^https?:/.test(r.result.href) && !/^https:\/\/(www\.)?claude\.ai\//.test(r.result.href))
      .map((r) => r.result)
      .sort((a, b) => (b.jsons.length - a.jsons.length) || (b.text.length - a.text.length));
    if (frames[0]) best = frames[0];
    if (best && (best.jsons.length || best.text.length > 400)) break;
    if (!frames.length && main && main.signedOut && Date.now() - t0 > 6000) {
      throw fail('Bu Chrome profilinde claude.ai oturumu kapalı ya da artifact bu hesaba açık değil.', 'NOT_LOGGED_IN');
    }
    await sleep(1500);
  }
  if (!best) throw fail('Artifact içeriği okunamadı. Bağlantının bu Claude hesabına açık olduğundan emin ol.');
  const tab = await chrome.tabs.get(tabId);
  const title = best.title || String(tab.title || '').replace(/\s*[|–-]\s*Claude\s*$/i, '');
  return { title, jsons: best.jsons, text: best.text, href: best.href };
}

async function focus() {
  const { win } = await chrome.storage.session.get('win');
  if (win != null) { try { await chrome.windows.update(win, { focused: true, state: 'normal' }); return true; } catch {} }
  return false;
}

const HANDLERS = { whoami, generate, readArtifact, focus, ping: async () => ({ pong: true, version: VERSION }) };
