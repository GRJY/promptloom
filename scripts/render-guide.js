'use strict';
// Kullanım: npx electron scripts/render-guide.js
// guide.js'deki menü çizimini PNG olarak üretir (uygulama ve README için).
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { menuGuideHtml } = require('../src/main/guide');

app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 900, height: 600, show: false, webPreferences: { offscreen: true } });
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;padding:16px;background:#161615;color:#ecebe7">${menuGuideHtml()}</body>`;
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 600));
  const rect = await w.webContents.executeJavaScript(`(() => { const r = document.querySelector('.mg-stage').getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`);
  const img = await w.webContents.capturePage(rect);
  const png = img.toPNG();
  const root = path.join(__dirname, '..');
  fs.writeFileSync(path.join(root, 'src', 'renderer', 'chrome-guide.png'), png);
  fs.mkdirSync(path.join(root, 'docs', 'screenshots'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'screenshots', 'chrome-ayar.png'), png);
  console.log('ok', rect.width + 'x' + rect.height);
  app.quit();
});
