'use strict';
// Claude artifact okuyucu. Artifact'i kullanıcının kendi Claude oturumunun açık
// olduğu Chrome profilinde açar; sayfanın yüklediği JSON dosyalarını aynı
// kaynaktan yeniden okur. Bilinen bir prompt listesi bulunamazsa sayfa metnini
// Claude Code'a (abonelik) verip yapılandırılmış listeye çevirir.
const { itemsFromJsonTexts, normalizeItems } = require('./normalize');
const claudeCode = require('./claudeCode');

const ARTIFACT_RE = /^https:\/\/(?:www\.)?claude\.ai\/(?:code\/)?artifact\/[\w-]+/i;

function isArtifactUrl(url) {
  return ARTIFACT_RE.test(String(url || '').trim());
}

// Artifact çerçevesi içinde çalışır (puppeteer frame.evaluate).
/* istanbul ignore next */
async function collectInFrame() {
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
  for (const s of document.querySelectorAll('script[type="application/json"],script[type="application/ld+json"]')) {
    if (s.textContent.length < 8e6) jsons.push(s.textContent);
  }
  const body = document.body;
  return {
    href: location.href,
    title: document.title || '',
    jsons,
    text: body ? body.innerText.slice(0, 400000) : '',
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readArtifact(pool, account, url, { onStatus = () => {} } = {}) {
  if (!isArtifactUrl(url)) throw new Error('Bu bir claude.ai artifact bağlantısı değil.');
  onStatus('Claude oturumu açılıyor');
  const page = await pool.newPage(account.id);
  try {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 }).catch(() => {});
    if (/\/login|\/logout/.test(page.url())) {
      throw Object.assign(new Error(`${account.label}: claude.ai oturumu kapalı. Hesaplar’dan yeniden bağlan.`), { code: 'NOT_LOGGED_IN' });
    }
    onStatus('Artifact bekleniyor');
    let best = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 45000) {
      const frames = page.frames().filter((f) => {
        const u = f.url();
        return /^https?:/.test(u) && !/^https:\/\/(www\.)?claude\.ai\//.test(u);
      });
      const results = [];
      for (const f of frames) {
        try { results.push(await f.evaluate(collectInFrame)); } catch {}
      }
      best = results.sort((a, b) => (b.jsons.length - a.jsons.length) || (b.text.length - a.text.length))[0] || best;
      if (best && (best.jsons.length || best.text.length > 400)) break;
      // Oturum kapalıyken artifact adresi yönlenmez; sayfada giriş düğmesi görünür.
      if (!frames.length && Date.now() - t0 > 6000) {
        const signedOut = await page.evaluate(() => !!document.querySelector('a[href^="/login"], a[href*="claude.ai/login"], button[data-testid="login-button"]')
          || /\/login/.test(location.pathname)).catch(() => false);
        if (signedOut) {
          throw Object.assign(new Error(`${account.label}: claude.ai oturumu kapalı ya da bu artifact bu hesaba açık değil.`), { code: 'NOT_LOGGED_IN' });
        }
      }
      await sleep(1500);
    }
    if (!best) {
      throw new Error('Artifact içeriği okunamadı. Bağlantının bu Claude hesabına açık olduğundan emin ol.');
    }
    let title = best.title;
    if (!title) title = (await page.title().catch(() => '')).replace(/\s*[|–-]\s*Claude\s*$/i, '');

    let items = itemsFromJsonTexts(best.jsons);
    let method = 'json';
    if (!items.length) {
      onStatus('Claude Code ile ayrıştırılıyor');
      const raw = await claudeCode.extractPrompts(best.text, account.claudeConfigDir || null);
      items = normalizeItems(raw);
      method = 'claude-code';
    }
    return { title: title || 'Artifact', items, method, frameUrl: best.href };
  } finally {
    await page.close().catch(() => {});
  }
}

module.exports = { readArtifact, isArtifactUrl };
