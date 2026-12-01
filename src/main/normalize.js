'use strict';
// Artifact'ten gelen ham veriyi (JSON ya da Claude'un çıkardığı liste) tek bir
// öğe biçimine çevirir: { key, no, file, prompt, aspect, orientation, transparent, group, note }.
// Saf fonksiyonlar; test/ altında sınanıyor.
const crypto = require('crypto');

const MIN_PROMPT = 40;

function hash(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 10);
}

function pickKey(obj, patterns) {
  const keys = Object.keys(obj);
  for (const re of patterns) {
    const k = keys.find((key) => re.test(key) && obj[key] != null && obj[key] !== '');
    if (k) return k;
  }
  return null;
}

function longestString(obj) {
  let best = null;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && (!best || v.length > obj[best].length)) best = k;
  }
  return best;
}

function looksLikePromptArray(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return false;
  const objs = arr.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
  if (objs.length < Math.max(1, arr.length * 0.6)) return false;
  const withPrompt = objs.filter((o) => {
    const k = pickKey(o, [/^prompt$/i, /prompt/i]) || longestString(o);
    return k && typeof o[k] === 'string' && o[k].length >= MIN_PROMPT;
  });
  return withPrompt.length >= Math.max(1, objs.length * 0.6);
}

// JSON ağacında prompt dizisi arar; en çok öğesi olanı döner.
function findPromptArrays(value, depth = 0, found = []) {
  if (depth > 6 || value == null) return found;
  if (Array.isArray(value)) {
    if (looksLikePromptArray(value)) found.push(value);
    else for (const v of value.slice(0, 50)) findPromptArrays(v, depth + 1, found);
  } else if (typeof value === 'object') {
    for (const v of Object.values(value)) findPromptArrays(v, depth + 1, found);
  }
  return found;
}

function gcd(a, b) { return b ? gcd(b, a % b) : a; }

// "3840×2160 (16:9)", "16:9", "1080x1920", "wide 16:9", "square" → { aspect, orientation }
function parseAspect(raw) {
  const s = String(raw || '');
  let w, h;
  const ratio = s.match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
  const dims = s.match(/(\d{2,5})\s*[×x*]\s*(\d{2,5})/i);
  if (ratio) { w = parseFloat(ratio[1]); h = parseFloat(ratio[2]); }
  else if (dims) {
    w = parseInt(dims[1], 10); h = parseInt(dims[2], 10);
    const g = gcd(w, h); w /= g; h /= g;
  } else if (/square|kare/i.test(s)) { w = 1; h = 1; }
  else if (/vertical|portrait|dikey/i.test(s)) { w = 2; h = 3; }
  else if (/wide|landscape|yatay/i.test(s)) { w = 3; h = 2; }
  if (!w || !h) return { aspect: '', orientation: '', ratio: 0 };
  const r = w / h;
  const orientation = Math.abs(r - 1) < 0.08 ? 'square' : r > 1 ? 'landscape' : 'portrait';
  return { aspect: `${+w.toFixed(2)}:${+h.toFixed(2)}`, orientation, ratio: r };
}

function parseTransparent(raw) {
  if (raw === true) return true;
  if (raw === false || raw == null) return false;
  return /^(evet|yes|true|1|şeffaf|transparent)/i.test(String(raw).trim());
}

function safeFileName(name, fallback) {
  let s = String(name || '').trim().replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').replace(/\s+/g, '-');
  s = s.replace(/^\.+/, '').slice(0, 120);
  return s || fallback;
}

function normalizeItem(o, index) {
  const promptKey = pickKey(o, [/^prompt$/i, /^(full_?)?prompt/i, /prompt/i, /^text$/i]) || longestString(o);
  const prompt = String(o[promptKey] || '').trim();
  if (prompt.length < MIN_PROMPT) return null;
  const fileKey = pickKey(o, [/^file(name)?$/i, /file/i, /^(slug|name|id)$/i]);
  const sizeKey = pickKey(o, [/^aspect/i, /ratio/i, /^size$/i, /dimension|boyut|oran/i]);
  const alphaKey = pickKey(o, [/^alpha$/i, /transparen|şeffaf/i]);
  const noKey = pickKey(o, [/^(no|n|num|number|index|sira|sıra)$/i]);
  const groupKey = pickKey(o, [/^group$/i, /category|section|grup/i]);
  const noteKey = pickKey(o, [/^use$/i, /^(title|label|usage|where|nerede|note)$/i]);
  const no = noKey ? Number(o[noKey]) || index + 1 : index + 1;
  const { aspect, orientation } = parseAspect(sizeKey ? o[sizeKey] : prompt);
  const transparent = alphaKey ? parseTransparent(o[alphaKey]) : /transparent background/i.test(prompt);
  const file = safeFileName(fileKey ? o[fileKey] : '', `image-${String(no).padStart(3, '0')}`);
  return {
    key: fileKey ? file : 'p_' + hash(prompt),
    no,
    file,
    prompt,
    aspect,
    orientation,
    transparent,
    group: groupKey ? String(o[groupKey]) : '',
    note: noteKey ? String(o[noteKey]) : '',
    size: sizeKey ? String(o[sizeKey]) : '',
  };
}

function normalizeItems(arr) {
  const out = [];
  const seen = new Set();
  arr.forEach((o, i) => {
    const it = normalizeItem(o, i);
    if (!it) return;
    let k = it.key; let n = 2;
    while (seen.has(k)) k = `${it.key}-${n++}`;
    it.key = k; seen.add(k);
    out.push(it);
  });
  return out;
}

// JSON metinleri listesinden en iyi prompt listesini seçer.
function itemsFromJsonTexts(texts) {
  let best = [];
  for (const t of texts) {
    let v;
    try { v = JSON.parse(t); } catch { continue; }
    for (const arr of findPromptArrays(v)) {
      const items = normalizeItems(arr);
      if (items.length > best.length) best = items;
    }
  }
  return best;
}

function fillTemplate(tpl, item) {
  const map = {
    prompt: item.prompt.replace(/\s+$/, ''),
    aspect: item.aspect || 'original',
    orientation: item.orientation || 'any orientation',
    transparent: item.transparent ? ' Transparent background, PNG with alpha channel.' : '',
    file: item.file,
  };
  let s = tpl.replace(/\{(\w+)\}/g, (m, k) => (k in map ? map[k] : m));
  if (!item.aspect) s = s.replace(/\n*Aspect ratio original \(any orientation\)\./, '');
  return s.trim();
}

module.exports = {
  parseAspect, parseTransparent, safeFileName, normalizeItems, itemsFromJsonTexts,
  findPromptArrays, fillTemplate, hash,
};
