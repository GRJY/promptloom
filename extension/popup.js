const list = document.getElementById('list');
const name = { chatgpt: 'ChatGPT', claude: 'Claude' };
function render(items) {
  list.textContent = '';
  if (!items.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'Henüz bağlantı yok. Promptloom uygulamasındaki bağlantı linkini bu profilde aç.';
    list.replaceWith(p);
    return;
  }
  for (const c of items) {
    const li = document.createElement('li');
    const dot = document.createElement('span'); dot.className = 'dot' + (c.online ? ' on' : '');
    const g = document.createElement('div'); g.className = 'grow';
    const b = document.createElement('b'); b.textContent = `${name[c.kind] || c.kind} · ${c.label || ''}`;
    const s = document.createElement('span'); s.textContent = c.online ? 'Uygulamaya bağlı' : 'Uygulama kapalı ya da ulaşılamıyor';
    g.append(b, s);
    const x = document.createElement('button'); x.textContent = 'Kaldır';
    x.onclick = () => chrome.runtime.sendMessage({ type: 'remove', server: c.server, accountId: c.accountId }, () => load());
    li.append(dot, g, x);
    list.append(li);
  }
}
function load() { chrome.runtime.sendMessage({ type: 'status' }, (r) => render(r || [])); }
load();
