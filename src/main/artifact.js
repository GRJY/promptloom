'use strict';
// Claude artifact okuyucu. Artifact, Claude hesabının bağlı olduğu Chrome
// profilinde eklenti tarafından açılır; sayfanın yüklediği JSON dosyaları ve
// metni buraya gelir. Bilinen bir prompt listesi bulunamazsa metin Claude Code'a
// (abonelik) verilip yapılandırılmış listeye çevrilir.
const { itemsFromJsonTexts, normalizeItems } = require('./normalize');
const claudeCode = require('./claudeCode');

const ARTIFACT_RE = /^https:\/\/(?:www\.)?claude\.ai\/(?:code\/)?artifact\/[\w-]+/i;

function isArtifactUrl(url) {
  return ARTIFACT_RE.test(String(url || '').trim());
}

async function readArtifact(bridge, account, url, { onStatus = () => {}, knownVersion = null } = {}) {
  if (!isArtifactUrl(url)) throw new Error('Bu bir claude.ai artifact bağlantısı değil.');
  const raw = await bridge.call(account.id, 'readArtifact', { url, knownVersion }, { onProgress: onStatus, timeoutMs: 120000 });
  if (raw.unchanged) return { unchanged: true, version: raw.version };
  let items = itemsFromJsonTexts(raw.jsons || []);
  let method = 'json';
  if (!items.length && raw.text) {
    onStatus('Claude Code ile ayrıştırılıyor');
    items = normalizeItems(await claudeCode.extractPrompts(raw.text, null));
    method = 'claude-code';
  }
  return { title: raw.title || 'Artifact', items, method, frameUrl: raw.href, version: raw.version || null };
}

module.exports = { readArtifact, isArtifactUrl };
