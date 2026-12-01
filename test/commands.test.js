'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseLocal, looksLikeImagePrompt } = require('../src/main/commands');
const { Store } = require('../src/main/store');
const { Queue } = require('../src/main/queue');

test('Turkish commands are understood locally', () => {
  assert.deepStrictEqual(parseLocal('27 den itibaren üretmeye başlat'), [{ type: 'start_from', n: 27 }]);
  assert.deepStrictEqual(parseLocal("27'den itibaren üret"), [{ type: 'start_from', n: 27 }]);
  assert.deepStrictEqual(parseLocal('10-20 arası üret'), [{ type: 'range', from: 10, to: 20 }]);
  assert.deepStrictEqual(parseLocal('sadece 3, 5 ve 7'), [{ type: 'only', nos: [3, 5, 7] }]);
  assert.deepStrictEqual(parseLocal('hatalıları yeniden üret'), [{ type: 'retry_failed' }]);
  assert.deepStrictEqual(parseLocal('12 yi yeniden üret'), [{ type: 'regenerate', nos: [12] }]);
  assert.deepStrictEqual(parseLocal('durdur'), [{ type: 'pause' }]);
  assert.deepStrictEqual(parseLocal('başlat'), [{ type: 'start' }]);
  assert.strictEqual(parseLocal('hero-sky'), null);
});

test('descriptive text is treated as a ChatGPT image prompt', () => {
  assert.strictEqual(looksLikeImagePrompt('A misty lake at dawn with a wooden jetty, documentary photograph'), true);
  assert.strictEqual(looksLikeImagePrompt('hero'), false);
});

test('start_from queues from n onward and skips earlier waiting items', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-cmd-'));
  const store = new Store(dir);
  store.patchSettings({ outputDir: path.join(dir, 'out'), autoStart: false });
  const q = new Queue({ store, bridge: { get: () => null, isOnline: () => false, view: () => [] }, emit: () => {} });
  const src = { id: 's1', title: 'T', folder: 'T' };
  store.data.sources.push(src);
  q.upsertItems(src, Array.from({ length: 30 }, (_, i) => ({ key: `f${i + 1}`, no: i + 1, file: `f${i + 1}.png`, prompt: 'x'.repeat(50) + i, aspect: '' })));
  q.jobs.find((j) => j.no === 3).status = 'done';
  const msg = q.apply('s1', [{ type: 'start_from', n: 27 }]);
  assert.match(msg, /27\. görselden itibaren 4 görsel/);
  const by = Object.fromEntries(q.jobs.map((j) => [j.no, j.status]));
  assert.strictEqual(by[3], 'done', 'done items untouched');
  assert.strictEqual(by[26], 'skipped');
  assert.strictEqual(by[27], 'queued');
  assert.strictEqual(by[30], 'queued');
  assert.strictEqual(store.settings.workerRunning, true);
  // Serbest prompt sıranın başına
  q.apply('s1', [{ type: 'chatgpt_prompt', prompt: 'a red bicycle' }]);
  const free = q.jobs.find((j) => j.sourceId === 'src_free');
  assert.ok(free && free.raw && free.priority === -1 && free.status === 'queued');
  store.flush();
});

test('readZip extracts json files from an exported artifact ZIP', { skip: process.platform !== 'darwin' }, () => {
  const { execFileSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-z-'));
  fs.mkdirSync(path.join(dir, 'a'));
  fs.copyFileSync(path.join(__dirname, 'fixtures.json'), path.join(dir, 'a', 'prompts.json'));
  fs.writeFileSync(path.join(dir, 'a', 'index.html'), '<h1>Merhaba</h1><script>x()</script>');
  const zip = path.join(dir, 'export.zip');
  execFileSync('ditto', ['-c', '-k', path.join(dir, 'a'), zip]);
  const { readZip } = require('../src/main/engine');
  const r = readZip(zip);
  assert.strictEqual(r.jsons.length, 1);
  assert.strictEqual(JSON.parse(r.jsons[0]).items.length, 3);
  assert.match(r.text, /Merhaba/);
  assert.doesNotMatch(r.text, /x\(\)/);
});
