'use strict';
// Ev sahibi + katılan uçtan uca: eşleşme, artifact listesi gönderme, biten görselin
// katılanın klasörüne inmesi. Gerçek HTTP, sahte tarayıcı yok (ChatGPT adımı elle "bitirilir").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/main/store');
const { Queue } = require('../src/main/queue');
const { Sources } = require('../src/main/sources');
const { Collab } = require('../src/main/collab');

function node(name, port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `pl-${name}-`));
  const store = new Store(dir);
  store.patchSettings({ outputDir: path.join(dir, 'out'), collabPort: port });
  // main.js'teki gibi: her değişiklik ortak ekrana yayılır.
  let collab = null;
  const emit = (t) => { if (collab && t !== 'collab') collab.bump(); };
  const bridge = { get: () => null, byKind: () => [], isOnline: () => false, view: () => [] };
  const queue = new Queue({ store, bridge, emit });
  const sources = new Sources({ store, bridge, queue, emit });
  collab = new Collab({ store, queue, sources, emit });
  sources.collab = collab;
  return { dir, store, queue, sources, collab };
}

const items = [
  { file: 'a.png', prompt: 'A calm lake at dawn with mist over the water, documentary photo.', size: '16:9' },
  { file: 'b.jpg', prompt: 'A pine branch with raindrops, macro photograph, soft daylight.', size: '1:1' },
];

test('host/join round trip delivers finished images to the joiner', async () => {
  const port = 47900 + Math.floor(Math.random() * 90);
  const host = node('host', port);
  const guest = node('guest', port);
  try {
    await host.collab.startHost();
    const code = host.collab.status().code;
    await assert.rejects(guest.collab.join(`127.0.0.1:${port}`, 'WRONG1', 'Ayşe'), /Kod yanlış/);
    await guest.collab.join(`127.0.0.1:${port}`, code, 'Ayşe');
    assert.notStrictEqual(host.collab.status().code, code, 'code is single use');
    assert.strictEqual(host.collab.status().peers[0].name, 'Ayşe');

    // Katılanın artifact kaynağı (okuma adımı atlanır, liste doğrudan gönderilir).
    const src = { id: 'src_guest', kind: 'artifact', url: 'https://claude.ai/artifact/x', title: 'Göl', folder: 'Gol' };
    guest.store.data.sources.push(src);
    const norm = require('../src/main/normalize').normalizeItems(items);
    await guest.collab.pushSource(src, norm);
    assert.ok(guest.queue.jobs.every((j) => j.status === 'remote'));

    const hostJobs = host.queue.jobs;
    assert.strictEqual(hostJobs.length, 2);
    assert.ok(hostJobs.every((j) => j.status === 'queued'));

    // Canlı ortak ekran: katılan, ev sahibindeki değişikliği uzun-beklemeyle hemen görür.
    const waitFor = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 30)); return fn(); };
    assert.ok(await waitFor(() => guest.collab.remote && guest.collab.remote.jobs.length === 2), 'board arrives');
    assert.deepStrictEqual(guest.collab.remote.participants.map((p) => p.name).slice(1), ['Ayşe']);
    assert.ok(!('output' in guest.collab.remote.jobs[0]), 'host paths never leave the host');
    const v = guest.collab.remote.version;
    host.queue.touch(hostJobs[0], { status: 'running' });
    host.collab.bump();
    assert.ok(await waitFor(() => guest.collab.remote.version > v && guest.collab.remote.jobs.some((j) => j.status === 'running')), 'live update');

    // Ev sahibinde biri biter, biri hata verir.
    const out = path.join(host.dir, 'done-a.png');
    fs.writeFileSync(out, Buffer.from('fakepng'));
    host.queue.touch(hostJobs[0], { status: 'done', output: out });
    host.queue.touch(hostJobs[1], { status: 'failed', error: 'reddedildi' });

    await guest.collab.pollOnce();
    const [ga, gb] = guest.queue.jobs;
    assert.strictEqual(ga.status, 'done');
    assert.strictEqual(fs.readFileSync(ga.output, 'utf8'), 'fakepng');
    assert.ok(ga.output.startsWith(path.join(guest.dir, 'out', 'Gol')));
    assert.strictEqual(gb.status, 'failed');

    // Ev sahibi ortağı çıkarınca istekler reddedilir.
    host.collab.removePeer(host.collab.status().peers[0].id);
    await assert.rejects(guest.collab.pollOnce(), /Yetkisiz|HTTP 401/);
  } finally {
    host.sources.dispose(); guest.sources.dispose();
    await host.collab.stopAll(); await guest.collab.stopAll();
    host.store.flush(); guest.store.flush();
  }
});
