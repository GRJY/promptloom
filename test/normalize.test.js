'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const n = require('../src/main/normalize');

test('parseAspect reads ratio, dimensions and words', () => {
  assert.deepStrictEqual(n.parseAspect('3840×2160 (16:9)').aspect, '16:9');
  assert.strictEqual(n.parseAspect('1080x1920').aspect, '9:16');
  assert.strictEqual(n.parseAspect('1080x1920').orientation, 'portrait');
  assert.strictEqual(n.parseAspect('2048×2048 (1:1), döşenebilir').orientation, 'square');
  assert.strictEqual(n.parseAspect('3840×1300 (about 3:1)').aspect, '3:1');
  assert.strictEqual(n.parseAspect('wide banner').orientation, 'landscape');
  assert.strictEqual(n.parseAspect('').aspect, '');
});

test('parseTransparent understands Turkish and English', () => {
  assert.strictEqual(n.parseTransparent('Evet (zemin şeffaf)'), true);
  assert.strictEqual(n.parseTransparent('Hayır'), false);
  assert.strictEqual(n.parseTransparent('yes'), true);
  assert.strictEqual(n.parseTransparent(undefined), false);
});

test('itemsFromJsonTexts finds the prompt list in an artifact data file', () => {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures.json'), 'utf8');
  const items = n.itemsFromJsonTexts(['{"not":"it"}', 'garbage', text]);
  assert.strictEqual(items.length, 3);
  assert.deepStrictEqual(items.map((i) => i.key), ['hero-sky.jpg', 'pine-cutout.png', 'story-poster.jpg']);
  assert.strictEqual(items[0].aspect, '16:9');
  assert.strictEqual(items[1].transparent, true);
  assert.strictEqual(items[2].orientation, 'portrait');
  assert.strictEqual(items[0].note, 'Hero gökyüzü');
});

test('items without file names get stable hash keys and safe names', () => {
  const items = n.normalizeItems([
    { prompt: 'x'.repeat(60) },
    { prompt: 'short' },
    { title: 'a/b:c', text: 'y'.repeat(80) },
  ]);
  assert.strictEqual(items.length, 2);
  assert.match(items[0].key, /^p_[0-9a-f]{10}$/);
  assert.strictEqual(items[0].file, 'image-001');
});

test('duplicate file names are made unique', () => {
  const p = 'z'.repeat(50);
  const items = n.normalizeItems([{ file: 'a.png', prompt: p + '1' }, { file: 'a.png', prompt: p + '2' }]);
  assert.deepStrictEqual(items.map((i) => i.key), ['a.png', 'a.png-2']);
});

test('fillTemplate fills fields and drops empty aspect sentence', () => {
  const tpl = 'Create an image. {prompt}\n\nAspect ratio {aspect} ({orientation}).{transparent}';
  const a = n.fillTemplate(tpl, { prompt: 'P', aspect: '16:9', orientation: 'landscape', transparent: true, file: 'f' });
  assert.match(a, /Aspect ratio 16:9 \(landscape\)\. Transparent background/);
  const b = n.fillTemplate(tpl, { prompt: 'P', aspect: '', orientation: '', transparent: false, file: 'f' });
  assert.strictEqual(b, 'Create an image. P');
});

test('safeFileName strips path separators', () => {
  assert.strictEqual(n.safeFileName('../../etc/passwd', 'x'), '-..-etc-passwd');
  assert.strictEqual(n.safeFileName('', 'fallback'), 'fallback');
});
