'use strict';
// macOS: kullanıcının kendi Chrome'unu (Google Chrome, Brave, Edge, Chromium)
// Apple Events ile sürer. Kullanıcı Chrome'da bir kez
//   Görünüm → Geliştirici → "Apple Events'ten JavaScript'e izin ver"
// ayarını açar; sonra uygulama, bağlantı linkinin yapıştırıldığı pencerede
// (yani o pencerenin Chrome profilinde, o hesabın açık oturumuyla) sayfa içi
// komut çalıştırır. Parola, çerez ya da oturum anahtarı uygulamaya gelmez.
const { execFile } = require('child_process');

const APPS = ['Google Chrome', 'Brave Browser', 'Microsoft Edge', 'Chromium', 'Google Chrome for Testing', 'Safari'];
const isSafari = (ref) => ref.app === 'Safari';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHUNK = 400000;

// osascript sınırında Türkçe karakterler bozulabiliyor (GUI uygulamalarında LANG
// yok). Bu yüzden Chrome'a giden kod ve gelen sonuç yalnızca ASCII taşır:
// ASCII dışı her karakter \uXXXX kaçışına çevrilir; JS bunu aynen anlar.
const asciiJs = (code) => String(code).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

function osa(lines, args = [], timeout = 30000) {
  return new Promise((resolve, reject) => {
    const argv = lines.flatMap((l) => ['-e', l]).concat(args);
    const env = { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };
    execFile('osascript', argv, { timeout, env, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message);
        if (/JavaScript.*(turned off|kapalı)|Apple Events.*JavaScript|AppleScript.*JavaScript|do JavaScript|Allow JavaScript from Apple Events/i.test(msg)) {
          return reject(Object.assign(new Error('Chrome’da “Apple Events’ten JavaScript’e izin ver” kapalı.'), { code: 'JS_OFF' }));
        }
        if (/-1743|not allowed|izin verilmiyor|Not authorized/i.test(msg)) {
          return reject(Object.assign(new Error('macOS, Promptloom’un Chrome’u kontrol etmesine izin vermiyor. Sistem Ayarları → Gizlilik ve Güvenlik → Otomasyon’dan izin ver.'), { code: 'NO_AUTOMATION' }));
        }
        if (/-1728|Can.t get (window|tab)|alınamıyor/i.test(msg)) {
          return reject(Object.assign(new Error('Bağlı Chrome penceresi kapanmış.'), { code: 'WINDOW_GONE' }));
        }
        return reject(new Error(msg.trim().slice(0, 300)));
      }
      resolve(String(stdout).replace(/\n$/, ''));
    });
  });
}

// Çalışan Chromium tabanlı tarayıcılar (yüklü olmayanı sorup diyalog açmamak için ps'den).
function runningApps() {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'comm'], { maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve([]);
      const s = String(out);
      resolve(APPS.filter((a) => s.includes(`/${a}.app/Contents/MacOS/${a}\n`) || s.includes(`/${a}.app/Contents/MacOS/${a}`)));
    });
  });
}

const TAB = 'tab id (item 2 of argv as integer) of window id (item 1 of argv as integer)';
// Safari sekmelerinin kimliği yok; pencere içindeki sıra numarası kullanılır.
const STAB = 'tab (item 2 of argv as integer) of window id (item 1 of argv as integer)';

async function findTab(needle) {
  for (const app of await runningApps()) {
    if (app === 'Safari') {
      const out = await osa(['on run argv', 'tell application "Safari"', 'repeat with w in windows',
        'try', 'set n to count of tabs of w', 'repeat with i from 1 to n',
        'if (URL of tab i of w) contains (item 1 of argv) then return ((id of w) as text) & "," & (i as text)',
        'end repeat', 'end try', 'end repeat', 'end tell', 'return ""', 'end run'], [needle]).catch(() => '');
      if (out) { const [w, t] = out.split(',').map(Number); return { app, windowId: w, tabId: t }; }
      continue;
    }
    const out = await osa([
      'on run argv',
      `tell application "${app}"`,
      'repeat with w in windows',
      'repeat with t in tabs of w',
      'if (URL of t) contains (item 1 of argv) then return ((id of w) as text) & "," & ((id of t) as text)',
      'end repeat',
      'end repeat',
      'end tell',
      'return ""',
      'end run',
    ], [needle]).catch((e) => { if (e.code === 'NO_AUTOMATION') throw e; return ''; });
    if (out) {
      const [w, t] = out.split(',').map(Number);
      return { app, windowId: w, tabId: t };
    }
  }
  return null;
}

function js(ref, code, timeout = 60000) {
  if (isSafari(ref)) {
    return osa(['on run argv', `tell application "Safari" to return do JavaScript (item 3 of argv) in ${STAB}`, 'end run'],
      [String(ref.windowId), String(ref.tabId), code], timeout);
  }
  return osa(['on run argv', `tell application "${ref.app}" to return execute (${TAB}) javascript (item 3 of argv)`, 'end run'],
    [String(ref.windowId), String(ref.tabId), code], timeout);
}

async function tabAlive(ref) {
  const T = isSafari(ref) ? '(tab (item 2 of argv as integer) of window id (item 1 of argv as integer))' : '(tab id (item 2 of argv as integer) of window id (item 1 of argv as integer))';
  const out = await osa(['on run argv', `tell application "${ref.app}"`,
    'if not (exists window id (item 1 of argv as integer)) then return "nowin"',
    `if not (exists ${T}) then return "notab"`,
    'return "ok"', 'end tell', 'end run'], [String(ref.windowId), String(ref.tabId)]).catch(() => 'nowin');
  return out;
}

async function newTab(ref, url) {
  if (isSafari(ref)) {
    const o = await osa(['on run argv', 'tell application "Safari"', 'tell window id (item 1 of argv as integer)',
      'set t to make new tab at end of tabs with properties {URL:(item 2 of argv)}', 'return (index of t) as text',
      'end tell', 'end tell', 'end run'], [String(ref.windowId), url]);
    return Number(o);
  }
  const out = await osa(['on run argv', `tell application "${ref.app}"`,
    'set t to make new tab at end of tabs of window id (item 1 of argv as integer) with properties {URL:(item 2 of argv)}',
    'return (id of t) as text', 'end tell', 'end run'], [String(ref.windowId), url]);
  return Number(out);
}

async function navigate(ref, url, timeout = 60000) {
  if (isSafari(ref)) {
    await osa(['on run argv', `tell application "Safari" to set URL of ${STAB} to (item 3 of argv)`, 'end run'],
      [String(ref.windowId), String(ref.tabId), url]);
    await sleep(800);
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const st = await js(ref, 'document.readyState', 10000).catch(() => '');
      if (st === 'complete') break;
      await sleep(400);
    }
    await sleep(500);
    return;
  }
  await osa(['on run argv', `tell application "${ref.app}" to set URL of (${TAB}) to (item 3 of argv)`, 'end run'],
    [String(ref.windowId), String(ref.tabId), url]);
  await sleep(600);
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const loading = await osa(['on run argv', `tell application "${ref.app}" to return (loading of (${TAB})) as text`, 'end run'],
      [String(ref.windowId), String(ref.tabId)]).catch(() => 'false');
    if (loading !== 'true') break;
    await sleep(400);
  }
  await sleep(500);
}

async function currentUrl(ref) {
  if (isSafari(ref)) return osa(['on run argv', `tell application "Safari" to return URL of ${STAB}`, 'end run'], [String(ref.windowId), String(ref.tabId)]);
  return osa(['on run argv', `tell application "${ref.app}" to return URL of (${TAB})`, 'end run'], [String(ref.windowId), String(ref.tabId)]);
}

// Sayfa işlevini (async olabilir) çalıştırır ve sonucunu parça parça geri alır.
async function run(ref, fn, args = [], { timeout = 120000 } = {}) {
  const k = '__pl' + Math.random().toString(36).slice(2);
  await js(ref, `(function(){var k=${JSON.stringify(k)};window[k]={d:0};Promise.resolve().then(function(){return (${fn.toString()}).apply(null, ${JSON.stringify(args)});}).then(function(v){window[k]={d:1,ok:1,v:v};},function(e){window[k]={d:1,ok:0,e:String(e&&e.message||e)};});return 'ok';})()`);
  const t0 = Date.now();
  let head = '';
  while (Date.now() - t0 < timeout) {
    head = await js(ref, `(function(){var k=${JSON.stringify(k)};var r=window[k];if(!r)return 'gone';if(!r.d)return '';var s=JSON.stringify(r).replace(/[\\u007f-\\uffff]/g,function(c){return '\\\\u'+('000'+c.charCodeAt(0).toString(16)).slice(-4);});delete window[k];if(s.length<=${CHUNK})return 'J'+s;window[k+'s']=s;return 'C'+s.length;})()`);
    if (head) break;
    await sleep(250);
  }
  if (!head) throw new Error('Tarayıcıdan yanıt gelmedi.');
  if (head === 'gone' || head === 'missing value') throw new Error('Sayfa değişti, işlem yarıda kaldı.');
  let s;
  if (head[0] === 'J') s = head.slice(1);
  else {
    const len = Number(head.slice(1));
    const parts = [];
    for (let i = 0; i < len; i += CHUNK) parts.push(await js(ref, `window[${JSON.stringify(k + 's')}].slice(${i},${i + CHUNK})`));
    await js(ref, `delete window[${JSON.stringify(k + 's')}];'ok'`).catch(() => {});
    s = parts.join('');
  }
  const r = JSON.parse(s);
  if (!r.ok) throw new Error(r.e || 'Sayfada hata');
  return r.v;
}

// Penceredeki sekme sayısı (yalnızca Promptloom'a ayrılmış pencereyi gizlemek için).
async function tabCount(ref) {
  const out = await osa(['on run argv', `tell application "${ref.app}" to return (count of tabs of window id (item 1 of argv as integer)) as text`, 'end run'], [String(ref.windowId)]);
  return Number(out) || 0;
}

// Pencereyi gizler (Dock'a küçültür) ya da geri getirir. Küçültme bazen tutmuyor:
// doğrulanır, tutmazsa pencere tamamen görünmez yapılır.
async function setMinimized(ref, minimized) {
  const W = String(ref.windowId);
  if (!minimized) {
    await osa(['on run argv', `tell application "${ref.app}"`, 'set w to window id (item 1 of argv as integer)',
      'set visible of w to true', 'set minimized of w to false', 'set index of w to 1', 'activate', 'end tell', 'end run'], [W]);
    return;
  }
  for (let i = 0; i < 3; i++) {
    const out = await osa(['on run argv', `tell application "${ref.app}"`, 'set w to window id (item 1 of argv as integer)',
      'if minimized of w is false then set minimized of w to true', 'delay 0.8', 'return (minimized of w) as text', 'end tell', 'end run'], [W], 15000).catch(() => 'false');
    if (out === 'true') return;
  }
  await osa(['on run argv', `tell application "${ref.app}" to set visible of window id (item 1 of argv as integer) to false`, 'end run'], [W]).catch(() => {});
}

// Bağlı pencereyle aynı Chrome profilinde yeni, boş bir pencere açar ve kimliğini
// döner. Chrome "yeni pencere"yi son etkin pencerenin profilinde açar; bu yüzden
// önce bağlı pencere kısa süreliğine öne alınır.
async function newWindowLike(ref, url) {
  const out = await osa(['on run argv', `tell application "${ref.app}"`,
    'activate',
    'set index of window id (item 1 of argv as integer) to 1',
    'delay 0.4',
    'set w to make new window',
    'set URL of active tab of w to (item 2 of argv)',
    'return ((id of w) as text) & "," & ((id of active tab of w) as text)',
    'end tell', 'end run'], [String(ref.windowId), url], 30000);
  const [w, t] = out.split(',').map(Number);
  return { app: ref.app, windowId: w, tabId: t };
}

async function closeWindow(ref) {
  await osa(['on run argv', `tell application "${ref.app}" to close window id (item 1 of argv as integer)`, 'end run'], [String(ref.windowId)]).catch(() => {});
}

module.exports = { runningApps, findTab, js, run, navigate, newTab, tabAlive, currentUrl, tabCount, setMinimized, newWindowLike, closeWindow, APPS };
