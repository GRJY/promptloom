'use strict';
// Eklenti ↔ uygulama köprüsü: eşleşme sayfası, köken denetimi, tek kullanımlık
// kod, WebSocket üzerinden çağrı/ilerleme/yanıt ve bağlantı kopunca hata.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { Store } = require('../src/main/store');
const { Bridge } = require('../src/main/bridge');

const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-bridge-'));
  const store = new Store(dir);
  store.patchSettings({ bridgePort: 48100 + Math.floor(Math.random() * 800) });
  const events = [];
  const bridge = new Bridge({ store, emit: (t) => events.push(t), extensionDir: () => '/tmp/ext' });
  await bridge.start();
  return { store, bridge, base: `http://127.0.0.1:${store.settings.bridgePort}` };
}

test('pair page, origin check, single-use code and RPC over WebSocket', async () => {
  const { store, bridge, base } = await setup();
  try {
    const acc = bridge.add('chatgpt');
    assert.strictEqual(bridge.status(acc), 'waiting');
    assert.match(bridge.link(acc), /\/bagla\/[A-Z0-9]{6}$/);

    const page = await fetch(bridge.link(acc)).then((r) => r.text());
    assert.match(page, /data-promptloom-pair/);
    assert.match(page, new RegExp(`data-code="${acc.code}"`));
    assert.match(page, /\/tmp\/ext/);

    // Normal bir web sayfası eşleşemez.
    const evil = await fetch(`${base}/api/pair`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ code: acc.code }) });
    assert.strictEqual(evil.status, 403);

    const code = acc.code;
    const ok = await fetch(`${base}/api/pair`, { method: 'POST', headers: { origin: EXT, 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    assert.strictEqual(ok.status, 200);
    const { token, accountId, kind } = await ok.json();
    assert.strictEqual(accountId, acc.id);
    assert.strictEqual(kind, 'chatgpt');

    const again = await fetch(`${base}/api/pair`, { method: 'POST', headers: { origin: EXT, 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    assert.strictEqual(again.status, 404, 'code is single use');
    const stale = await fetch(`${base}/bagla/${code}`).then((r) => r.text());
    assert.match(stale, /artık geçerli değil/);

    // Yanlış köken ya da anahtarla WebSocket açılamaz.
    await assert.rejects(new Promise((resolve, reject) => {
      const w = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${token}`, { origin: 'https://evil.example' });
      w.on('open', resolve); w.on('error', reject);
    }));

    // Sahte eklenti: whoami ve generate'e yanıt verir.
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${encodeURIComponent(token)}`, { origin: EXT });
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.method === 'whoami') ws.send(JSON.stringify({ id: m.id, ok: true, result: { email: 'test@example.com', signedIn: true } }));
      if (m.method === 'generate') {
        ws.send(JSON.stringify({ id: m.id, progress: 'Görsel üretiliyor' }));
        if (m.params.prompt === 'limit') ws.send(JSON.stringify({ id: m.id, ok: false, error: 'sınır', code: 'LIMIT', retryAt: 123 }));
        else ws.send(JSON.stringify({ id: m.id, ok: true, result: { images: [{ b64: 'eA==', mime: 'image/png' }] } }));
      }
    });
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'hello', version: '0.2.0' }));
    for (let i = 0; i < 50 && !acc.email; i++) await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(bridge.status(acc), 'online');
    assert.strictEqual(acc.email, 'test@example.com');

    const progress = [];
    const res = await bridge.call(acc.id, 'generate', { prompt: 'x' }, { onProgress: (p) => progress.push(p) });
    assert.deepStrictEqual(progress, ['Görsel üretiliyor']);
    assert.strictEqual(res.images.length, 1);
    await assert.rejects(bridge.call(acc.id, 'generate', { prompt: 'limit' }), (e) => e.code === 'LIMIT' && e.retryAt === 123);

    // Bağlantı koparsa bekleyen çağrı NOT_CONNECTED ile düşer, yeni çağrı da.
    const hanging = bridge.call(acc.id, 'readArtifact', { url: 'x' });
    ws.close();
    await assert.rejects(hanging, (e) => e.code === 'NOT_CONNECTED');
    for (let i = 0; i < 50 && bridge.isOnline(acc.id); i++) await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(bridge.status(acc), 'offline');
    await assert.rejects(bridge.call(acc.id, 'generate', {}), (e) => e.code === 'NOT_CONNECTED');

    // Yeni link eski anahtarı geçersiz kılar.
    bridge.relink(acc.id);
    assert.strictEqual(bridge.status(acc), 'waiting');
    assert.strictEqual(acc.token, null);
  } finally {
    await bridge.stop();
    store.flush();
  }
});
