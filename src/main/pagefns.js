'use strict';
// ChatGPT ve Claude sayfalarının içinde çalışan işlevler. Her biri kendi başına
// çalışır (dış değişken kullanmaz); engine.js bunları executeJavaScript ile
// ilgili sekmede ya da çerçevede çalıştırır.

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
  const el = document.querySelector('#prompt-textarea');
  if (el) el.focus();
  return !!el;
}

function cgFilled() {
  const el = document.querySelector('#prompt-textarea');
  return { ok: !!el && ((el.value ?? el.innerText) || '').trim().length > 10 };
}

module.exports = { cgComposer, cgImages, cgPaste, cgFocus, cgFilled, cgSend, cgState, cgGrab, parseRetry, clCollect };
