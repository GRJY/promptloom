'use strict';
// Görsel ChatGPT'den geldiği gibi, bayt bayt kaydedilmeli; uzantı gerçek türe göre.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/main/store');
const { Queue, sniffExt } = require('../src/main/queue');

test('sniffExt reads magic bytes before mime', () => {
  assert.strictEqual(sniffExt(Buffer.from('89504e470d0a1a0a0000000000', 'hex'), 'image/jpeg'), 'png');
  assert.strictEqual(sniffExt(Buffer.from('ffd8ffe000104a4649460001', 'hex'), 'image/png'), 'jpg');
  assert.strictEqual(sniffExt(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]), ''), 'webp');
  assert.strictEqual(sniffExt(Buffer.alloc(2), 'image/webp'), 'webp');
});

test('save writes the original bytes untouched, named after the artifact file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-save-'));
  const store = new Store(dir);
  store.patchSettings({ outputDir: path.join(dir, 'out'), cropToAspect: false });
  const q = new Queue({ store, bridge: null, emit: () => {} });
  store.data.sources.push({ id: 's1', title: 'Göl', folder: 'Gol' });
  const original = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'icon.png'));
  const [out] = q.save({ sourceId: 's1', file: 'hero-sky.jpg', aspect: '16:9' }, [{ b64: original.toString('base64'), mime: 'image/png' }]);
  assert.strictEqual(path.basename(out), 'hero-sky.png', 'real type wins over the requested .jpg');
  assert.ok(fs.readFileSync(out).equals(original), 'byte for byte');
  assert.ok(!fs.existsSync(path.join(dir, 'out', 'Gol', 'kirpilmis')), 'no crop copy unless asked');
  store.flush();
});
