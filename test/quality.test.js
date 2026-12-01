'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { sharpness, assess } = require('../src/main/quality');

// Sözde rastgele, tekrarlanabilir doku.
function texture(w, h, seed = 7) {
  const px = new Uint8Array(w * h * 4);
  let s = seed;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const base = 90 + 60 * Math.sin(x / 9) + 40 * Math.cos(y / 13);
      const v = Math.max(0, Math.min(255, base + ((s >> 16) % 50) - 25 + ((x % 24 < 2 || y % 31 < 2) ? 70 : 0)));
      const i = (y * w + x) * 4;
      px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255;
    }
  }
  return px;
}

function boxBlur(px, w, h, r, passes) {
  let src = px;
  for (let p = 0; p < passes; p++) {
    const dst = new Uint8Array(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0; let n = 0;
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx)); const yy = Math.min(h - 1, Math.max(0, y + dy));
          sum += src[(yy * w + xx) * 4]; n++;
        }
        const i = (y * w + x) * 4;
        dst[i] = dst[i + 1] = dst[i + 2] = sum / n; dst[i + 3] = 255;
      }
    }
    src = dst;
  }
  return src;
}

test('sharp texture scores higher than its blurred copy', () => {
  const w = 200; const h = 150;
  const sharp = texture(w, h);
  const mud = boxBlur(sharp, w, h, 3, 3);
  assert.ok(sharpness(sharp, w, h).p99 > 30);
  assert.ok(sharpness(mud, w, h).p99 < 10);
});

const frame = (pixels, reblur, w, h, size = [1536, 1024]) => ({ width: size[0], height: size[1], pixels, reblur, sampleWidth: w, sampleHeight: h });

test('image that loses detail when re-blurred is sharp', () => {
  const w = 200; const h = 150;
  const sharp = texture(w, h);
  const r = assess(frame(sharp, boxBlur(sharp, w, h, 1, 1), w, h));
  assert.strictEqual(r.muddy, false);
  assert.ok(r.ratio > 1.5, `ratio=${r.ratio}`);
});

test('image with nothing left to lose is muddy', () => {
  const w = 200; const h = 150;
  const sharp = texture(w, h);
  const mud = boxBlur(sharp, w, h, 1, 2);
  // Yeniden örnekleme halkalanması çamurda detay "ekler": oran < 1.
  const r = assess(frame(mud, sharp, w, h));
  assert.strictEqual(r.muddy, true);
  assert.match(r.reasons[0], /bulanık/);
  assert.strictEqual(assess(frame(mud, sharp, w, h), { sensitivity: 0 }).muddy, false);
});

test('flat, textureless frames are not judged on a weak signal', () => {
  const w = 120; const h = 120;
  const flat = new Uint8Array(w * h * 4).fill(128);
  const r = assess(frame(flat, flat, w, h));
  assert.strictEqual(r.muddy, false);
});

test('low resolution counts as muddy', () => {
  const w = 200; const h = 150;
  const sharp = texture(w, h);
  const r = assess(frame(sharp, boxBlur(sharp, w, h, 1, 1), w, h, [512, 400]));
  assert.strictEqual(r.muddy, true);
  assert.match(r.reasons[0], /çözünürlük/);
});

test('transparent pixels are ignored', () => {
  const w = 120; const h = 120;
  const px = texture(w, h);
  for (let i = 3; i < px.length; i += 4) px[i] = 0;
  assert.strictEqual(sharpness(px, w, h).samples, 0);
  assert.strictEqual(assess(frame(px, px, w, h, [1024, 1024])).muddy, false);
});
