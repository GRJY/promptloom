'use strict';
// ChatGPT ve Claude sayfalarının içinde çalışan işlevler. Her biri kendi başına
// çalışır (dış değişken kullanmaz); engine.js bunları executeJavaScript ile
// ilgili sekmede ya da çerçevede çalıştırır.

async function cgComposer() {
  const pick = () => [...document.querySelectorAll('#prompt-textarea, textarea#mobile-composer-prompt, textarea[id*="prompt" i], div.ProseMirror[contenteditable="true"], [contenteditable="true"][id*="prompt" i], form textarea, main textarea, [contenteditable="true"][role="textbox"]')].sort((a, b) => (b.getClientRects().length > 0) - (a.getClientRects().length > 0)).find((e) => getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden');
  const composer = pick();
  let signedIn = null;
  try {
    const j = await fetch('/api/auth/session', { credentials: 'include' }).then((r) => r.json());
    signedIn = !!(j && j.user);
  } catch (e) {}
  return { ready: !!composer && signedIn !== false, login: signedIn === false };
}

function cgImages() {
  return [...document.querySelectorAll('img')].map((i) => i.currentSrc || i.src);
}

function cgPaste(text) {
  const pick = () => [...document.querySelectorAll('#prompt-textarea, textarea#mobile-composer-prompt, textarea[id*="prompt" i], div.ProseMirror[contenteditable="true"], [contenteditable="true"][id*="prompt" i], form textarea, main textarea, [contenteditable="true"][role="textbox"]')].sort((a, b) => (b.getClientRects().length > 0) - (a.getClientRects().length > 0)).find((e) => getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden');
  const el = pick();
  if (!el) return { ok: false };
  el.focus();
  const current = () => ((el.value ?? el.innerText) || '').trim();
  // Önceki denemeden kalan metin varsa temizle: promptlar üst üste binmesin.
  if (current()) {
    if (el.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      document.execCommand('selectAll', false);
      document.execCommand('delete', false);
    }
  }
  const filled = () => {
    const c = current();
    return c.length > 10 && Math.abs(c.length - String(text).trim().length) < Math.max(40, text.length * 0.1);
  };
  if (el.tagName === 'TEXTAREA') {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch (e) {}
    if (!filled()) document.execCommand('insertText', false, text);
  }
  return { ok: filled() };
}

function cgSend() {
  const sel = '[data-testid="send-button"], #composer-submit-button, button[aria-label*="Send" i], button[aria-label*="gönder" i], button[aria-label*="Gönder"], form button[type="submit"]';
  const b = [...document.querySelectorAll(sel)].find((x) => getComputedStyle(x).display !== 'none' && !x.disabled && x.getAttribute('aria-disabled') !== 'true');
  if (b) { b.click(); return true; }
  return false;
}

function cgState(before) {
  const main = document.querySelector('main') || document.body;
  // Gizli pencerede tembel yüklenen görseller hiç yüklenmeyebilir: zorla yükle.
  for (const i of document.querySelectorAll('img[loading="lazy"]')) i.loading = 'eager';
  const txt = main.innerText || '';
  const tail = txt.slice(-1200);
  const limit = /(reached|hit) (your|the) .*limit|image generation limit|rate limit|too many (images|requests)|sınır(ına|ınıza)? ulaş|limitine ulaş|daha sonra tekrar dene/i.test(tail);
  const generating = /Creating image|Generating image|Görsel oluşturuluyor|Görüntü oluşturuluyor|Resim oluşturuluyor/i.test(tail)
    || !!document.querySelector('[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="Durdur"]');
  const refused = /can't (help|create|generate) (with )?(that|this)|violat(es|e) our (content )?polic|içerik politika|bu isteğe yardımcı olamam/i.test(tail);
  const seen = new Set(before);
  // ChatGPT üretilen görseli sohbet alanının dışındaki bir katmanda, çoğu zaman
  // blob: adresiyle gösteriyor; bu yüzden bütün sayfaya bakılır.
  const generated = (i) => /Oluşturulan görsel|Generated image|Created image|Image generated|Görsel \d|Image \d/i.test(i.alt || '')
    || /^blob:https:\/\/chatgpt\.com\//.test(i.currentSrc || i.src)
    || /oaiusercontent|estuary|backend-api\/(files|estuary)/.test(i.currentSrc || i.src);
  const imgs = [...document.querySelectorAll('img')]
    .filter((i) => i.complete && i.naturalWidth >= 400 && i.naturalHeight >= 300 && !seen.has(i.currentSrc || i.src) && generated(i))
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

function parseRetry(text) {
  const t = String(text || '').toLowerCase();
  let ms = 0;
  const h = t.match(/(\d+)\s*(hours?|hrs?|saat)/);
  const m = t.match(/(\d+)\s*(minutes?|mins?|dakika|dk)/);
  if (h) ms += +h[1] * 3600e3;
  if (m) ms += +m[1] * 60e3;
  return ms || 30 * 60e3;
}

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

function cgFocus() {
  const pick = () => [...document.querySelectorAll('#prompt-textarea, textarea#mobile-composer-prompt, textarea[id*="prompt" i], div.ProseMirror[contenteditable="true"], [contenteditable="true"][id*="prompt" i], form textarea, main textarea, [contenteditable="true"][role="textbox"]')].sort((a, b) => (b.getClientRects().length > 0) - (a.getClientRects().length > 0)).find((e) => getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden');
  const el = pick();
  if (el) el.focus();
  return !!el;
}

function cgFilled() {
  const pick = () => [...document.querySelectorAll('#prompt-textarea, textarea#mobile-composer-prompt, textarea[id*="prompt" i], div.ProseMirror[contenteditable="true"], [contenteditable="true"][id*="prompt" i], form textarea, main textarea, [contenteditable="true"][role="textbox"]')].sort((a, b) => (b.getClientRects().length > 0) - (a.getClientRects().length > 0)).find((e) => getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden');
  const el = pick();
  return { ok: !!el && ((el.value ?? el.innerText) || '').trim().length > 10 };
}

async function cgSession() {
  try {
    const j = await fetch('/api/auth/session', { credentials: 'include' }).then((r) => r.json());
    return { email: (j && j.user && j.user.email) || '', signedIn: !!(j && j.user) };
  } catch (e) { return { email: '', signedIn: false }; }
}

async function clAccount() {
  try {
    const r = await fetch('/api/account', { credentials: 'include' });
    if (r.status === 401 || r.status === 403) return { email: '', signedIn: false };
    const j = await r.json();
    return { email: j.email_address || (j.account && j.account.email_address) || '', signedIn: true };
  } catch (e) { return { email: '', signedIn: null }; }
}

// claude.ai artifact sayfasındaki içerik çerçevelerinin adresleri.
function clFrames() {
  const frames = [...document.querySelectorAll('iframe')]
    .map((f) => f.src || '')
    .filter((u) => /^https?:/.test(u) && !/^https:\/\/(www\.)?claude\.ai\//.test(u));
  const signedOut = !!document.querySelector('a[href^="/login"], a[href*="claude.ai/login"]') || /\/login/.test(location.pathname);
  return { frames, signedOut, title: document.title || '' };
}

// claude.ai artifact sayfasında, sayfanın kendi "Share → Export → ZIP" özelliğini
// tetikler; ZIP kullanıcının İndirilenler klasörüne iner.
async function clExportZip() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const txt = (e) => ((e.innerText || e.getAttribute('aria-label') || '').trim());
  if (/\/login/.test(location.pathname)) return { signedOut: true };
  for (let i = 0; i < 30 && !document.querySelector('iframe[src*="claudeusercontent.com"]'); i++) await sleep(500);
  if (document.querySelector('a[href^="/login"]') && !document.querySelector('iframe[src*="claudeusercontent.com"]')) return { signedOut: true };
  let dlg = document.querySelector('[role=dialog]');
  if (!dlg || !/Export|Dışa aktar/i.test(dlg.innerText)) {
    const findShare = () => [...document.querySelectorAll('button')].find((b) => /^(Share|Paylaş)$/i.test((b.innerText || '').trim()) || /^(Share|Paylaş)\b/i.test(b.getAttribute('aria-label') || ''));
    let share = findShare();
    for (let i = 0; i < 40 && !share; i++) { await sleep(250); share = findShare(); }
    if (!share) return { error: 'Paylaş düğmesi bulunamadı' };
    share.click();
    for (let i = 0; i < 20 && !(dlg = document.querySelector('[role=dialog]')); i++) await sleep(250);
  }
  if (!dlg) return { error: 'Paylaş penceresi açılmadı' };
  const tab = [...dlg.querySelectorAll('button,[role=tab]')].find((b) => /^(Export|Dışa aktar)$/i.test(txt(b)));
  if (tab) { tab.click(); await sleep(600); }
  let zip = null;
  for (let i = 0; i < 20 && !zip; i++) {
    const label = [...dlg.querySelectorAll('*')].find((e) => e.children.length < 4 && /^ZIP\b/.test(txt(e)));
    zip = label && (label.closest('button,[role=button],[role=option],[role=menuitem],div[tabindex]') || label);
    if (!zip) await sleep(250);
  }
  if (!zip) return { error: 'ZIP seçeneği bulunamadı' };
  zip.click();
  await sleep(500);
  return { ok: true, title: document.title };
}

// Artifact'in o anki sürümü (çerçeve adresindeki /_f/<sürüm>/); değişmediyse
// yeniden dışa aktarmaya gerek yok.
async function clVersion() {
  for (let i = 0; i < 30; i++) {
    const f = document.querySelector('iframe[src*="claudeusercontent.com"]');
    if (f) { const m = new URL(f.src).pathname.match(/\/_f\/([^/]+)\//); if (m) return { version: m[1] }; }
    if (/\/login/.test(location.pathname)) return { signedOut: true };
    await new Promise((r) => setTimeout(r, 500));
  }
  return { version: null };
}

module.exports = { cgSession, clAccount, clFrames, clExportZip, clVersion, cgComposer, cgImages, cgPaste, cgFocus, cgFilled, cgSend, cgState, cgGrab, parseRetry, clCollect };
