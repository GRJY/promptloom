'use strict';
// ChatGPT görsel üretimi: yeni sohbet aç, promptu yaz, görsel bitene kadar bekle,
// görseli oturumun çerezleriyle sayfanın içinden indir. Arayüz metinleri TR/EN.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const COMPOSER = '#prompt-textarea';

class LimitError extends Error {
  constructor(msg, retryAt) { super(msg); this.code = 'LIMIT'; this.retryAt = retryAt; }
}

// "try again in 2 hours", "1 saat 20 dakika sonra" gibi ifadelerden bekleme süresi.
function parseRetry(text) {
  const t = String(text || '').toLowerCase();
  let ms = 0;
  const h = t.match(/(\d+)\s*(hours?|hrs?|saat)/);
  const m = t.match(/(\d+)\s*(minutes?|mins?|dakika|dk)/);
  if (h) ms += +h[1] * 3600e3;
  if (m) ms += +m[1] * 60e3;
  return ms || 30 * 60e3;
}

/* Sayfa içinde çalışır */
function pageState(before) {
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
  // Aynı görsel bulanık önizleme + tam sürüm olarak iki kez görünebilir.
  const uniq = [...new Map(imgs.map((i) => [i.src, i])).values()];
  return { limit, generating, refused, imgs: uniq, tail: tail.slice(-300) };
}

function existingImages() {
  return [...document.querySelectorAll('main img')].map((i) => i.currentSrc || i.src);
}

/* Sayfa içinde çalışır: görseli oturum çerezleriyle indirip base64 döner. */
async function grab(src) {
  const r = await fetch(src, { credentials: 'include' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const b = await r.blob();
  const buf = new Uint8Array(await b.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return { mime: b.type || 'image/png', b64: btoa(bin) };
}

async function typePrompt(page, text) {
  await page.waitForSelector(COMPOSER, { visible: true, timeout: 45000 });
  await page.click(COMPOSER);
  // Satır sonları Shift+Enter ile; düz Enter mesajı erken gönderir.
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]) await page.keyboard.sendCharacter(lines[i]);
    if (i < lines.length - 1) {
      await page.keyboard.down('Shift');
      await page.keyboard.press('Enter');
      await page.keyboard.up('Shift');
    }
  }
  await sleep(400);
  const send = await page.$('[data-testid="send-button"], button[aria-label="Send prompt"], button[aria-label="İstemi gönder"]');
  if (send) await send.click(); else await page.keyboard.press('Enter');
}

async function generate(page, { startUrl, prompt, timeoutSec = 300, onStatus = () => {} }) {
  // Her üretim yeni bir sohbette başlar: başlangıç adresi bir sohbete (/c/…)
  // işaret ediyorsa o kısım atılır, GPT ya da proje kökü kalır.
  const fresh = String(startUrl || 'https://chatgpt.com/').replace(/\/c\/[\w-]+.*$/, '/');
  await page.goto(fresh, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const ready = await page.waitForSelector(COMPOSER, { visible: true, timeout: 45000 }).catch(() => null);
  if (!ready) {
    const loginVisible = await page.$('[data-testid="login-button"], a[href*="/auth/login"]');
    if (loginVisible || /auth|login/.test(page.url())) {
      throw Object.assign(new Error('ChatGPT oturumu kapalı. Hesaplar’dan yeniden bağlan.'), { code: 'NOT_LOGGED_IN' });
    }
    throw new Error('ChatGPT yazı kutusu bulunamadı (arayüz değişmiş olabilir).');
  }
  await sleep(800);
  const before = await page.evaluate(existingImages);
  onStatus('Prompt gönderiliyor');
  await typePrompt(page, prompt);
  onStatus('Görsel üretiliyor');

  const t0 = Date.now();
  let last = null; let stableSince = 0;
  while (Date.now() - t0 < timeoutSec * 1000) {
    await sleep(2500);
    const s = await page.evaluate(pageState, before).catch(() => null);
    if (!s) continue;
    if (s.limit) throw new LimitError('ChatGPT görsel sınırına ulaşıldı.', Date.now() + parseRetry(s.tail));
    if (s.refused && !s.imgs.length && !s.generating) throw Object.assign(new Error('ChatGPT bu promptu reddetti.'), { code: 'REFUSED' });
    if (s.imgs.length && !s.generating) {
      const sig = s.imgs.map((i) => i.src + i.w).join('|');
      if (sig === last) {
        if (Date.now() - stableSince > 3000) break;
      } else { last = sig; stableSince = Date.now(); }
    }
  }
  const final = await page.evaluate(pageState, before);
  if (!final.imgs.length) throw Object.assign(new Error('Süre doldu, görsel gelmedi.'), { code: 'TIMEOUT' });

  onStatus('İndiriliyor');
  // En büyük çözünürlüklü görseller önde.
  const imgs = final.imgs.sort((a, b) => b.w * b.h - a.w * a.h);
  const out = [];
  for (const img of imgs) {
    try {
      out.push({ ...(await page.evaluate(grab, img.src)), w: img.w, h: img.h });
    } catch {
      // CORS vb. durumda görseli ayrı sekmede açıp yanıt gövdesini al.
      const p2 = await page.browser().newPage();
      try {
        const resp = await p2.goto(img.src, { timeout: 60000 });
        const buf = await resp.buffer();
        out.push({ mime: resp.headers()['content-type'] || 'image/png', b64: buf.toString('base64'), w: img.w, h: img.h });
      } finally { await p2.close().catch(() => {}); }
    }
  }
  return { images: out, conversationUrl: page.url() };
}

module.exports = { generate, LimitError, parseRetry };
