'use strict';
/* global pl, I18N */
(() => {
  let S = null;              // son durum
  let view = 'production';
  let selected = null;       // seçili kaynak id
  let filter = 'all';
  let query = '';
  let drawer = null;         // ayrıntısı açık iş id
  let claudeCli = null;      // Claude Code giriş durumu
  const live = {};           // jobId -> canlı durum
  let animateNext = true;

  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const t = (k, v) => {
    const lang = S?.settings?.lang === 'en' ? 'en' : 'tr';
    let s = (I18N[lang] && I18N[lang][k]) ?? I18N.tr[k] ?? k;
    if (v) s = s.replace(/\{(\w+)\}/g, (m, x) => (x in v ? v[x] : m));
    return s;
  };
  const img = (p) => `plimg://f/?p=${encodeURIComponent(p)}`;
  // Ana süreçten gelen Türkçe durum ve hata metinleri İngilizce arayüzde çevrilir.
  const tl = (text) => {
    if (!text || S?.settings?.lang !== 'en') return text;
    const map = I18N.live || {};
    if (map[text]) return map[text];
    for (const [re, en] of I18N.liveRe || []) if (re.test(text)) return text.replace(re, en);
    return text;
  };
  // Yalnızca içerik değiştiyse yaz: aynı içerik yeniden çizilip titremesin.
  const setHTML = (el, html) => { if (el && el.__html !== html) { el.__html = html; el.innerHTML = html; } };
  const NAME = { chatgpt: 'ChatGPT', claude: 'Claude' };

  function ago(ts) {
    if (!ts) return t('never');
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 45) return t('justNow');
    if (s < 3600) return t('minAgo', { n: Math.round(s / 60) });
    if (s < 86400) return t('hourAgo', { n: Math.round(s / 3600) });
    return new Date(ts).toLocaleDateString();
  }
  const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  let toastTimer;
  function toast(msg, kind = '') {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show ' + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, kind === 'error' ? 6000 : 2400);
  }

  async function act(channel, ...args) {
    try { return await pl.call(channel, ...args); }
    catch (e) { toast(tl(e.message), 'error'); throw e; }
  }

  async function refresh() {
    S = await pl.call('state');
    document.documentElement.lang = S.settings.lang === 'en' ? 'en' : 'tr';
    if (!selected || !S.sources.some((s) => s.id === selected)) selected = S.sources[S.sources.length - 1]?.id || null;
    render();
  }

  // ---------- yardımcılar ----------
  const jobsOf = (sid) => S.jobs.filter((j) => j.sourceId === sid);
  const count = (list, st) => list.filter((j) => j.status === st).length;
  const accounts = (kind) => S.accounts.filter((a) => a.kind === kind);
  const paired = (kind) => accounts(kind).some((a) => a.status === 'online');

  // ---------- kenar çubuğu ----------
  function renderNav() {
    const active = S.jobs.filter((j) => ['queued', 'running', 'remote'].includes(j.status)).length;
    const needs = !paired('chatgpt') || !paired('claude');
    const items = [
      ['production', t('nav_production'), active || ''],
      ['accounts', t('nav_accounts'), needs ? '!' : ''],
      ['collab', S.collab.mode === 'off' ? t('nav_collab') : t('nav_board'), S.collab.mode === 'off' ? '' : '●'],
      ['settings', t('nav_settings'), ''],
    ];
    setHTML($('#nav'), items.map(([id, label, n]) =>
      `<button class="nav-item" data-nav="${id}" aria-current="${view === id ? 'page' : 'false'}"><span>${esc(label)}</span><small class="${n === '!' ? 'warn' : ''}">${esc(n)}</small></button>`).join(''));
  }

  function workerLine() {
    const w = S.worker;
    const acc = w.account;
    if (!acc || acc.status !== 'online') return { dot: acc && acc.status === 'signed_out' ? 'warn' : 'off', text: acc && acc.status === 'signed_out' ? t('w_offline') : t('w_noAccount'), btn: `<button class="btn small" data-nav="accounts">${t('connect')}</button>` };
    if (w.pausedUntil) return { dot: 'warn', text: t('w_limit', { time: clock(w.pausedUntil) }), btn: `<button class="btn small ghost" data-act="worker:resume">${t('w_tryNow')}</button>` };
    if (w.running) {
      const q = count(S.jobs, 'queued');
      return { dot: 'on', text: w.active ? t('w_running', { q }) : (q ? t('w_starting') : t('w_idle')), btn: `<button class="btn small ghost" data-act="worker:stop">${t('pause')}</button>` };
    }
    return { dot: 'off', text: t('w_stopped'), btn: `<button class="btn small primary" data-act="worker:start">${t('start')}</button>` };
  }

  function renderWorker() {
    const w = workerLine();
    const acc = S.worker.account;
    const u = S.update;
    setHTML($('#worker'), `
      <div class="worker-head"><span class="dot ${w.dot}"></span><span>${esc(acc ? (acc.email || acc.label) : 'ChatGPT')}</span></div>
      <p class="worker-line">${esc(w.text)}</p>${w.btn}`);
    const lang = S.settings.lang === 'en' ? 'en' : 'tr';
    setHTML($('#lang'), `<button data-act="setLang" data-lang="tr" aria-pressed="${lang === 'tr'}">TR</button><button data-act="setLang" data-lang="en" aria-pressed="${lang === 'en'}">EN</button>`);
    setHTML($('#version'), u && u.available
      ? `<button class="update" data-act="open:external" data-url="${esc(u.url)}"><span class="dot on"></span>${t('updateAvailable', { v: esc(u.latest) })}<b>${t('download')}</b></button><span class="ver mono">v${esc(S.version)}</span>`
      : `<span class="ver mono" title="${u && u.checkedAt ? t('upToDate') : ''}">v${esc(S.version)}${u && u.checkedAt ? ` · ${t('latest')}` : ''}</span>`);
  }

  // ---------- hesap kutusu ----------
  function linkBlock(a) {
    if (!a.link) return '';
    return `
      <ol class="howto">
        <li><span class="n">1</span><div><b>${t('lk1_' + a.kind)}</b><p>${t('lk1d')}</p></div></li>
        <li><span class="n">2</span><div><b>${t('lk2')}</b>
          <div class="linkrow"><input class="mono" readonly value="${esc(a.link)}" aria-label="${t('pairLink')}" data-select><button class="btn primary" data-act="copyText" data-text="${esc(a.link)}" data-toast="linkCopied">${t('copy')}</button></div></div></li>
      </ol>
      <details class="guide">
        <summary>${t('jsOnce')}</summary>
        <img src="chrome-guide.png" alt="${t('jsGuideAlt')}" width="760" height="330">
      </details>`;
  }

  function connectPanel(a, { compact = false } = {}) {
    const kindLine = a.kind === 'chatgpt' ? t('chatgptRole') : t('claudeRole');
    let state; let body;
    if (a.status === 'online') {
      state = `<span class="state ok"><span class="dot on"></span>${t('a_online')}</span>`;
      body = `
        <p class="who">${esc(a.email || t('connectedNoEmail'))}</p>
        <p class="muted small">${a.mode === 'chrome' ? (a.dedicated ? t('onlineHidden') : t('onlineChrome', { browser: esc(a.browser || 'Chrome') })) : t('onlineHint')}</p>
        ${a.mode === 'chrome' && !a.dedicated ? `<p class="warnbox small">${t('notDedicated')}</p>` : ''}
        <div class="row">
          <button class="btn small ghost" data-act="accounts:check" data-id="${a.id}">${t('check')}</button>
          <button class="btn small ghost" data-act="accounts:focus" data-id="${a.id}">${t('showWindow')}</button>
          <button class="btn small ghost" data-act="accounts:signOut" data-id="${a.id}">${t('switchAccount')}</button>
          ${compact ? '' : `<button class="btn small ghost danger" data-act="accounts:remove" data-id="${a.id}">${t('remove')}</button>`}
        </div>
        ${!compact && a.kind === 'chatgpt' ? `
          <form class="inline" data-starturl="${a.id}">
            <label class="small muted" for="su-${a.id}">${t('startUrl')}</label>
            <div class="linkrow"><input id="su-${a.id}" name="url" value="${esc(a.startUrl || 'https://chatgpt.com/')}"><button class="btn small ghost" type="submit">${t('save')}</button></div>
            <p class="muted small">${t('startUrlHint')}</p>
          </form>
          ${accounts('chatgpt').length > 1 ? (S.settings.activeChatgptId === a.id ? `<p class="small ok-text">${t('activeWorker')}</p>` : `<button class="btn small ghost" data-act="accounts:activeChatgpt" data-id="${a.id}">${t('makeActive')}</button>`) : ''}` : ''}`;
    } else if (a.status === 'connecting') {
      state = `<span class="state warn"><span class="spin"></span>${t('a_connecting')}</span>`;
      if (a.pairState) {
        const msg = { searching: t('ps_searching'), js_off: t('ps_js_off'), no_automation: t('ps_no_automation'), paired: t('ps_paired') }[a.pairState] || '';
        body = `<p class="${a.pairState === 'js_off' || a.pairState === 'no_automation' ? 'warnbox' : 'muted'}">${msg}</p>
          ${a.pairState === 'js_off' ? `<img class="guide-img" src="chrome-guide.png" alt="${t('jsGuideAlt')}" width="760" height="330">` : ''}`;
      } else {
        body = `
          <p class="who">${t('signInThere_' + a.kind)}</p>
          <p class="muted small">${t('signInThereHint')}</p>
          <div class="row"><button class="btn primary" data-act="accounts:connect" data-id="${a.id}">${t('bringWindow')}</button></div>`;
      }
    } else {
      const off = a.status === 'offline';
      state = off || a.status === 'signed_out'
        ? `<span class="state warn"><span class="dot warn"></span>${off ? t('a_offline') : t('a_out')}</span>`
        : `<span class="state"><span class="dot off"></span>${t('a_waiting')}</span>`;
      body = `
        ${off ? `<p class="warnbox">${t('offlineChrome', { email: esc(a.email) })}</p>` : a.status === 'signed_out' ? `<p class="warnbox">${a.mode === 'chrome' ? t('signedOutChrome_' + a.kind) : t('signedOutHint', { email: esc(a.email) })}</p>` : ''}
        ${a.link ? linkBlock(a) : `<p class="muted">${t('connectHint_' + a.kind)}</p>`}
        <div class="row">
          ${a.link
            ? `<button class="link" data-act="accounts:connect" data-id="${a.id}">${t('orInApp')}</button>`
            : `<button class="btn primary big" data-act="accounts:connect" data-id="${a.id}">${t('connectBtn_' + a.kind)}</button>`}
        </div>`;
    }
    return `
      <section class="panel ${a.status}">
        <header>
          <div><p class="kicker">${NAME[a.kind]}${accounts(a.kind).length > 1 ? ' · ' + esc(a.label) : ''}</p><h3>${esc(kindLine)}</h3></div>
          ${state}
        </header>
        ${body}
      </section>`;
  }

  function setupBlock() {
    const gp = accounts('chatgpt')[0];
    const cl = accounts('claude')[0];
    if (!gp || !cl) return `<p class="empty">${t('loading')}</p>`;
    return `
      <div class="setup">
        <div class="setup-head">
          <h1>${t('setupTitle')}</h1>
          <p class="muted">${t('setupSub')}</p>
        </div>
        <div class="panels">${connectPanel(gp, { compact: true })}${connectPanel(cl, { compact: true })}</div>
      </div>`;
  }

  // ---------- üretim ----------
  function addBar(big) {
    const cls = accounts('claude');
    return `
      <form class="add ${big ? 'big' : ''}" id="addSource">
        <input name="url" type="url" placeholder="${t('pasteArtifact')}" aria-label="${t('artifactUrl')}" required>
        ${cls.length > 1 ? `<select name="accountId" aria-label="${t('claudeAccount')}">${cls.map((a) => `<option value="${a.id}">${esc(a.email || a.label)}</option>`).join('')}</select>` : ''}
        <button class="btn primary" type="submit">${t('add')}</button>
      </form>`;
  }

  function tile(j) {
    const running = j.status === 'running';
    const cls = ['tile', j.status, j.lowQuality ? 'low' : ''].join(' ');
    let inner;
    if (j.status === 'done' && j.output) {
      inner = `<img src="${img(j.output)}" alt="${esc(j.note || j.file)}" loading="lazy">`;
    } else {
      const label = running ? (tl(live[j.id]) || t('st_running')) : j.status === 'remote' ? t('st_remote_' + (j.remoteStatus || 'queued')) : t('st_' + j.status);
      inner = `<span class="ph"><span class="mono no">${String(j.no).padStart(2, '0')}</span><span class="ph-state">${running ? '<span class="spin"></span>' : ''}${esc(label)}</span><span class="mono ph-aspect">${esc(j.aspect || '')}${j.transparent ? ' · α' : ''}</span></span>`;
    }
    return `
      <button class="${cls}" data-act="openJob" data-id="${j.id}" title="${esc(j.file)}">
        <span class="frame">${inner}</span>
        <span class="cap"><span class="mono">${esc(j.file)}</span>${j.lowQuality ? `<span class="flag">${t('blurry')}</span>` : j.status === 'failed' ? `<span class="flag bad">${t('st_failed')}</span>` : ''}</span>
      </button>`;
  }

  function sourceHeader(s, js) {
    const done = count(js, 'done');
    const total = js.length || s.itemCount;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const syncing = S.syncing[s.id];
    const w = S.worker;
    const acc = w.account;
    let primary;
    if (!acc || acc.status !== 'online') primary = `<button class="btn primary big" data-nav="accounts">${t('connectChatgpt')}</button>`;
    else if (w.running) primary = `<button class="btn big ghost" data-act="worker:stop">${t('pause')}</button>`;
    else primary = `<button class="btn primary big" data-act="worker:start">${t('startGen')}</button>`;
    const origin = s.origin === 'claude-code' ? t('fromClaudeCode') : String(s.origin || '').startsWith('peer:') ? t('fromPeer', { name: s.origin.slice(5) }) : '';
    let state;
    if (syncing) state = `<span class="spin"></span>${esc(tl(syncing))}`;
    else if (s.lastError) state = `<span class="err">${esc(tl(s.lastError))}</span>`;
    else if (s.kind === 'artifact') state = s.listen ? t('listening', { ago: ago(s.lastSyncAt) }) : t('synced', { ago: ago(s.lastSyncAt) });
    else state = t('received', { ago: ago(s.lastSyncAt) });
    const runningJob = js.find((j) => j.status === 'running');
    return `
      <div class="src-head">
        <div class="src-title">
          <h1>${esc(s.title)}</h1>
          <p class="meta">${origin ? `<span>${esc(origin)}</span>` : ''}<span class="state-line">${state}</span></p>
          <div class="row tools">
            ${s.kind === 'artifact' ? `<label class="switch" title="${t('listenHint')}"><input type="checkbox" data-act="sources:listen" data-id="${s.id}" ${s.listen ? 'checked' : ''}><span>${t('listen')}</span></label>
            <button class="btn small ghost" data-act="sources:sync" data-id="${s.id}" ${syncing ? 'disabled' : ''}>${t('syncNow')}</button>
            <button class="btn small ghost" data-act="sources:openUrl" data-id="${s.id}">${t('openArtifact')}</button>` : ''}
            <button class="btn small ghost" data-act="sources:open" data-id="${s.id}">${t('folder')}</button>
            <button class="btn small ghost danger" data-act="sources:remove" data-id="${s.id}">${t('remove')}</button>
          </div>
        </div>
        <div class="src-count">
          <div class="count"><b>${done}</b><span>/ ${total}</span></div>
          <p class="muted small">${t('generated')}</p>
          ${primary}
        </div>
      </div>
      <div class="meter" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i data-pct="${pct}"></i></div>
      ${runningJob ? `<p class="now"><span class="spin"></span><span class="mono">${esc(runningJob.file)}</span><span class="muted">${esc(tl(live[runningJob.id]) || t('st_running'))}</span></p>` : ''}`;
  }

  function viewProduction() {
    const ready = paired('chatgpt') && paired('claude');
    if (!S.sources.length) {
      return (ready ? '' : setupBlock()) + `
        <div class="start ${ready ? '' : 'later'}">
          <h2>${t('startTitle')}</h2>
          <p class="muted">${t('startSub')}</p>
          ${addBar(true)}
        </div>`;
    }
    const s = S.sources.find((x) => x.id === selected) || S.sources[0];
    const js = jobsOf(s.id).sort((a, b) => a.no - b.no);
    const filters = [
      ['all', js.length],
      ['queued', count(js, 'queued') + count(js, 'running') + count(js, 'pending') + count(js, 'remote')],
      ['done', count(js, 'done')],
      ['failed', count(js, 'failed')],
      ['blurry', js.filter((j) => j.lowQuality).length],
      ['changed', count(js, 'changed')],
      ['skipped', count(js, 'skipped')],
    ].filter(([k, n]) => k === 'all' || n || filter === k);

    const pending = js.filter((j) => j.status === 'pending').map((j) => j.id);
    const retry = js.filter((j) => j.status === 'failed' || j.status === 'changed' || j.lowQuality).map((j) => j.id);
    return `
      ${ready ? '' : `<div class="banner"><span>${t('notReady')}</span><button class="btn small" data-nav="accounts">${t('connectAccounts')}</button></div>`}
      <div class="topbar">
        ${S.sources.length > 1 ? `<div class="srcs">${S.sources.map((x) => `<button data-act="selectSource" data-id="${x.id}" aria-pressed="${x.id === s.id}">${esc(x.title)}<small>${count(jobsOf(x.id), 'done')}/${jobsOf(x.id).length || x.itemCount}</small></button>`).join('')}</div>` : '<div></div>'}
        ${addBar(false)}
      </div>
      ${sourceHeader(s, js)}
      <div class="toolbar">
        <div class="seg">${filters.map(([k, n]) => `<button data-filter="${k}" aria-pressed="${filter === k}">${t('f_' + k)}<small>${n}</small></button>`).join('')}</div>
        <form class="cmd" id="cmdForm"><input id="q" name="q" value="${esc(query)}" placeholder="${t('cmdPlaceholder')}" aria-label="${t('cmdLabel')}" autocomplete="off" spellcheck="false"><button class="btn small primary" type="submit">${t('send')}</button></form>
        ${pending.length ? `<button class="btn small" data-act="bulk" data-status="queued" data-ids="${pending.join(',')}">${t('queueAll', { n: pending.length })}</button>` : ''}
        ${retry.length ? `<button class="btn small ghost" data-act="bulk" data-status="queued" data-ids="${retry.join(',')}">${t('retryAll', { n: retry.length })}</button>` : ''}
      </div>
      <div id="gridwrap">${productionGrid(js)}</div>`;
  }

  // Izgara ayrı çizilir: komut kutusuna yazarken yalnızca burası güncellenir.
  function productionGrid(js) {
    const q = query.toLocaleLowerCase('tr').trim();
    const match = (j) => {
      if (filter === 'queued' && !['queued', 'running', 'pending', 'remote'].includes(j.status)) return false;
      if (filter === 'blurry' && !j.lowQuality) return false;
      if (!['all', 'queued', 'blurry'].includes(filter) && j.status !== filter) return false;
      return !q || `${j.file} ${j.note} ${j.prompt}`.toLocaleLowerCase('tr').includes(q);
    };
    const shown = js.filter(match);
    if (shown.length) return `<div class="grid">${shown.map(tile).join('')}</div>`;
    if (js.length && q) return `<p class="empty">${t('noMatchCmd')}</p>`;
    return `<p class="empty">${js.length ? t('noMatch') : t('noItems')}</p>`;
  }

  function renderDrawer() {
    const el = $('#drawer');
    const j = drawer && S.jobs.find((x) => x.id === drawer);
    if (!j) { el.classList.remove('open'); el.setAttribute('aria-hidden', 'true'); return; }
    const btns = [];
    if (['pending', 'failed', 'changed', 'skipped', 'done'].includes(j.status)) btns.push(`<button class="btn small primary" data-act="job" data-status="queued" data-id="${j.id}">${j.status === 'pending' ? t('enqueue') : t('regenerate')}</button>`);
    if (j.status === 'queued' || j.status === 'pending') btns.push(`<button class="btn small ghost" data-act="job" data-status="skipped" data-id="${j.id}">${t('skip')}</button>`);
    btns.push(`<button class="btn small ghost" data-act="jobs:copyPrompt" data-id="${j.id}">${t('copyPrompt')}</button>`);
    if (j.output) btns.push(`<button class="btn small ghost" data-act="jobs:open" data-id="${j.id}">${t('openFile')}</button>`, `<button class="btn small ghost" data-act="jobs:reveal" data-id="${j.id}">${t('show')}</button>`);
    if (j.conversationUrl) btns.push(`<button class="btn small ghost" data-act="jobs:chat" data-id="${j.id}">${t('chat')}</button>`);
    const status = j.status === 'running' ? (tl(live[j.id]) || t('st_running')) : j.status === 'remote' ? t('st_remote_' + (j.remoteStatus || 'queued')) : t('st_' + j.status);
    setHTML(el, `
      <div class="drawer-head">
        <span class="mono muted">${String(j.no).padStart(2, '0')}</span>
        <h2 class="mono">${esc(j.file)}</h2>
        <button class="close" data-act="closeDrawer" aria-label="${t('close')}">×</button>
      </div>
      <div class="preview">${j.output ? `<button class="zoom" data-act="lightbox" data-src="${esc(img(j.output))}" title="${t('fullSize')}"><img src="${img(j.output)}" alt=""></button>` : `<span class="muted">${esc(status)}</span>`}</div>
      <dl>
        <div><dt>${t('status')}</dt><dd><span class="pill ${j.status}">${esc(status)}</span>${j.lowQuality ? ` <span class="pill warn">${t('blurry')}</span>` : ''}</dd></div>
        ${j.aspect ? `<div><dt>${t('aspect')}</dt><dd class="mono">${esc(j.aspect)}${j.transparent ? ' · ' + t('transparent') : ''}</dd></div>` : ''}
        ${j.note ? `<div><dt>${t('usedIn')}</dt><dd>${esc(j.note)}</dd></div>` : ''}
        ${j.attempts ? `<div><dt>${t('tries')}</dt><dd>${j.attempts}</dd></div>` : ''}
      </dl>
      ${j.error ? `<p class="err">${esc(tl(j.error))}</p>` : ''}
      <div class="row">${btns.join('')}</div>
      <h3>${t('prompt')}</h3>
      <p class="prompt">${esc(j.prompt)}</p>`);
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
  }

  // ---------- hesaplar ----------
  function viewAccounts() {
    const gp = accounts('chatgpt');
    const cl = accounts('claude');
    const cc = claudeCli;
    const ccText = !S.claudeCli ? t('cc_missing') : !cc ? t('cc_unknown') : cc.loggedIn ? t('cc_in', { email: cc.email || cc.method }) : t('cc_out');
    return `
      <header class="vh"><h1>${t('nav_accounts')}</h1><p class="muted">${t('accountsSub')}</p></header>
      <div class="group">
        <div class="group-head"><h2>ChatGPT</h2><button class="btn small ghost" data-act="accounts:add" data-kind="chatgpt">${t('addAnother')}</button></div>
        <div class="panels">${gp.map((a) => connectPanel(a)).join('')}</div>
      </div>
      <div class="group">
        <div class="group-head"><h2>Claude</h2><button class="btn small ghost" data-act="accounts:add" data-kind="claude">${t('addAnother')}</button></div>
        <div class="panels">${cl.map((a) => connectPanel(a)).join('')}</div>
      </div>
      <div class="group">
        <div class="group-head"><h2>${t('mcpTitle')}</h2></div>
        <p class="muted">${t('mcpExplain')}</p>
        <div class="row">
          <span class="small">${t('claudeCode')}: <b>${esc(ccText)}</b></span>
          <button class="btn small ghost" data-act="claude:status" ${S.claudeCli ? '' : 'disabled'}>${t('check')}</button>
          <button class="btn small" data-act="claude:registerMcp" ${S.claudeCli ? '' : 'disabled'}>${t('ccMcp')}</button>
          <button class="btn small ghost" data-act="clipboard:mcpCommand">${t('copyCommand')}</button>
        </div>
      </div>`;
  }

  // ---------- ortak ekran ----------
  const thumbCache = new Map(); // "id:rev" -> data URL
  function loadThumbs() {
    for (const el of document.querySelectorAll('img[data-thumb]')) {
      const key = el.dataset.thumb;
      if (thumbCache.has(key)) { if (thumbCache.get(key)) el.src = thumbCache.get(key); continue; }
      thumbCache.set(key, '');
      pl.call('collab:thumb', key.split(':')[0]).then((url) => {
        thumbCache.set(key, url || '');
        for (const x of document.querySelectorAll(`img[data-thumb="${key}"]`)) if (url) x.src = url;
      }).catch(() => thumbCache.delete(key));
    }
  }

  function boardTile(j) {
    let inner;
    if (j.hasImage) {
      inner = j.output
        ? `<img src="${img(j.output)}" alt="" loading="lazy">`
        : `<img data-thumb="${esc(j.id)}:${j.rev}" alt="">`;
    } else {
      const running = j.status === 'running';
      inner = `<span class="ph"><span class="mono no">${String(j.no).padStart(2, '0')}</span><span class="ph-state">${running ? '<span class="spin"></span>' : ''}${esc(running ? (j.live || t('st_running')) : t('st_' + j.status))}</span><span class="mono ph-aspect">${esc(j.aspect || '')}</span></span>`;
    }
    const local = S.jobs.some((x) => x.id === j.id);
    return `
      <${local ? `button data-act="openJob" data-id="${j.id}"` : 'div'} class="tile ${j.status} ${j.lowQuality ? 'low' : ''}" title="${esc(j.file)}">
        <span class="frame">${inner}</span>
        <span class="cap"><span class="mono">${esc(j.file)}</span>${j.lowQuality ? `<span class="flag">${t('blurry')}</span>` : j.status === 'failed' ? `<span class="flag bad">${t('st_failed')}</span>` : ''}</span>
      </${local ? 'button' : 'div'}>`;
  }

  function boardView(b) {
    if (!b) return `<p class="empty"><span class="spin"></span> ${t('boardWaiting')}</p>`;
    const running = b.jobs.find((j) => j.status === 'running');
    const runSrc = running && b.sources.find((x) => x.id === running.sourceId);
    const gpt = b.chatgpt;
    const wState = !gpt ? t('w_noAccount') : gpt.status !== 'online' ? t('a_offline') : b.worker.pausedUntil ? t('w_limit', { time: clock(b.worker.pausedUntil) }) : b.worker.running ? t('boardRunning') : t('w_stopped');
    return `
      <section class="board">
        <div class="board-head">
          <div>
            <p class="kicker">${t('boardKicker')}</p>
            <div class="people">${b.participants.map((p) => `<span class="person ${p.online ? 'on' : ''}"><span class="dot ${p.online ? 'on' : 'off'}"></span>${esc(p.name)}${p.role === 'host' ? ` <small>${t('hostTag')}</small>` : ''}</span>`).join('')}</div>
          </div>
          <div class="gpt"><span class="muted small">ChatGPT</span><b>${esc(gpt ? gpt.email : '—')}</b><span class="small muted">${esc(wState)}</span></div>
        </div>
        ${running ? `<p class="now big"><span class="spin"></span><span><b class="mono">${esc(running.file)}</b> <span class="muted">· ${esc(runSrc ? runSrc.owner : '')}</span></span><span class="muted">${esc(running.live || t('st_running'))}</span></p>` : ''}
        ${b.sources.length ? b.sources.map((src) => {
          const js = b.jobs.filter((j) => j.sourceId === src.id).sort((x, y) => x.no - y.no);
          const pct = src.total ? Math.round((src.done / src.total) * 100) : 0;
          return `
          <div class="board-src">
            <div class="board-src-head">
              <div><h3>${esc(src.title)}</h3><p class="muted small">${esc(src.owner)}</p></div>
              <div class="count small-count"><b>${src.done}</b><span>/ ${src.total}</span></div>
            </div>
            <div class="meter"><i data-pct="${pct}"></i></div>
            <div class="grid dense">${js.map(boardTile).join('')}</div>
          </div>`;
        }).join('') : `<p class="empty">${t('boardEmpty')}</p>`}
      </section>`;
  }

  // ---------- ortak çalışma ----------
  function viewCollab() {
    const c = S.collab;
    let body;
    if (c.mode === 'host') {
      body = `
        <div class="hostbar">
          <span class="kicker">${t('hosting')}</span>
          <span class="hb-item"><span class="muted small">${t('pairCode')}</span><b class="mono code-sm">${esc(c.code || '—')}</b></span>
          <span class="hb-item"><span class="muted small">${t('address')}</span><span class="mono">${esc(c.addresses[0] || t('noLan'))}</span></span>
          <button class="btn small ghost" data-act="copyText" data-text="${esc((c.addresses[0] || '') + '  ' + (c.code || ''))}">${t('copy')}</button>
          <button class="btn small ghost danger" data-act="collab:leave">${t('stopHosting')}</button>
        </div>
        ${boardView(c.board)}
        ${c.peers.length ? `<div class="group"><h3>${t('peers')}</h3><ul class="peers">${c.peers.map((p) => `<li><span>${esc(p.name)}</span><span class="muted">${ago(p.lastSeen)}</span><button class="btn small ghost danger" data-act="collab:removePeer" data-id="${p.id}">${t('remove')}</button></li>`).join('')}</ul></div>` : ''}`;
    } else if (c.mode === 'join') {
      body = `
        <div class="hostbar">
          <span class="kicker">${t('joined', { name: esc(c.hostName || c.host) })}</span>
          <span class="mono muted">${esc(c.host)}</span>
          ${c.error ? `<span class="err small">${esc(c.error)}</span>` : ''}
          <button class="btn small ghost danger" data-act="collab:leave">${t('leave')}</button>
        </div>
        ${boardView(c.board)}`;
    } else {
      body = `
        <div class="panels">
          <section class="panel">
            <header><div><p class="kicker">${t('beHostKicker')}</p><h3>${t('beHost')}</h3></div></header>
            <p class="muted">${t('beHostExplain')}</p>
            <div><button class="btn primary" data-act="collab:host">${t('startHosting')}</button></div>
          </section>
          <section class="panel">
            <header><div><p class="kicker">${t('joinKicker')}</p><h3>${t('joinHost')}</h3></div></header>
            <p class="muted">${t('joinExplain')}</p>
            <form class="stack" id="joinForm">
              <input name="host" placeholder="http://192.168.1.20:${S.settings.collabPort}" required aria-label="${t('hostAddress')}">
              <input name="code" placeholder="${t('pairCode')}" required autocomplete="off" aria-label="${t('pairCode')}">
              <input name="name" placeholder="${t('yourName')}" aria-label="${t('yourName')}">
              <div><button class="btn primary" type="submit">${t('join')}</button></div>
            </form>
          </section>
        </div>
        ${c.error ? `<p class="err">${esc(c.error)}</p>` : ''}`;
    }
    const title = c.mode === 'off' ? t('nav_collab') : t('nav_board');
    return `<header class="vh"><h1>${title}</h1><p class="muted">${t('collabSub')}</p></header>${body}<p class="muted small foot">${t('collabNote')}</p>`;
  }

  // ---------- ayarlar ----------
  function viewSettings() {
    const s = S.settings;
    const num = (k, min, max) => `<input type="number" data-setting="${k}" value="${s[k]}" min="${min}" max="${max}">`;
    return `
      <header class="vh"><h1>${t('nav_settings')}</h1></header>
      <div class="form">
        <label><span>${t('outputDir')}</span><div class="row"><span class="mono small grow">${esc(s.outputDir)}</span><button class="btn small ghost" data-act="settings:chooseOutput">${t('change')}</button><button class="btn small ghost" data-act="settings:openOutput">${t('openFolder')}</button></div></label>
        <h3>${t('sec_quality')}</h3>
        <p class="muted small">${t('exactNote')}</p>
        <label class="check"><input type="checkbox" data-setting="cropToAspect" ${s.cropToAspect ? 'checked' : ''}><span>${t('crop')}</span></label>
        <label><span>${t('qualityRetries')}</span>${num('qualityRetries', 0, 5)}<small>${t('qualityRetriesHint')}</small></label>
        <label><span>${t('blurSensitivity')}</span>${num('blurSensitivity', 0, 200)}<small>${t('blurSensitivityHint')}</small></label>
        <label><span>${t('minImageSide')}</span>${num('minImageSide', 0, 4000)}<small>${t('minImageSideHint')}</small></label>
        <h3>${t('sec_flow')}</h3>
        <label class="check"><input type="checkbox" data-setting="autoStart" ${s.autoStart ? 'checked' : ''}><span>${t('autoStart')}</span></label>
        <label class="check"><input type="checkbox" data-setting="autoQueue" ${s.autoQueue ? 'checked' : ''}><span>${t('autoQueue')}</span></label>
        <label><span>${t('pollMinutes')}</span>${num('pollMinutes', 1, 1440)}<small>${t('pollHint')}</small></label>
        <label><span>${t('timeout')}</span>${num('jobTimeoutSec', 60, 1800)}</label>
        <label><span>${t('maxAttempts')}</span>${num('maxAttempts', 1, 5)}</label>
        <label><span>${t('template')}</span><textarea data-setting="promptTemplate" rows="4" spellcheck="false">${esc(s.promptTemplate)}</textarea><small>${t('templateHint')}</small></label>
        <h3>${t('sec_general')}</h3>
        <label><span>${t('language')}</span><select data-setting="lang"><option value="tr" ${s.lang !== 'en' ? 'selected' : ''}>Türkçe</option><option value="en" ${s.lang === 'en' ? 'selected' : ''}>English</option></select></label>
      </div>
      <p class="muted small foot">Promptloom v${esc(S.version)} · MIT · <button class="link" data-act="open:external" data-url="https://github.com/GRJY/promptloom">github.com/GRJY/promptloom</button></p>`;
  }

  // ---------- çizim ----------
  let deferred = false;
  let lastHtml = '';
  function typingInForm() {
    const a = document.activeElement;
    return a && a.closest('#view form, #view .form') && a.matches('input:not([type=checkbox]):not([readonly]),textarea,select');
  }
  document.addEventListener('focusout', () => setTimeout(() => { if (deferred && !typingInForm()) { deferred = false; render(); } }, 0));

  function render() {
    if (!S) return;
    renderNav();
    renderWorker();
    renderDrawer();
    if (typingInForm()) { deferred = true; return; }
    const searchFocused = document.activeElement?.id === 'q';
    const pos = searchFocused ? document.activeElement.selectionStart : 0;
    const html = { production: viewProduction, accounts: viewAccounts, collab: viewCollab, settings: viewSettings }[view]();
    const el = $('#view');
    // Değişen bir şey yoksa dokunma: görseller yeniden yüklenmesin, titreme olmasın.
    if (html === lastHtml && !animateNext) return;
    lastHtml = html;
    el.innerHTML = html;
    for (const bar of el.querySelectorAll('.meter i[data-pct]')) bar.style.width = bar.dataset.pct + '%';
    if (view === 'collab') loadThumbs();
    if (animateNext) { el.classList.remove('enter'); void el.offsetWidth; el.classList.add('enter'); animateNext = false; }
    if (searchFocused) { const f = $('#q'); if (f) { f.focus(); try { f.setSelectionRange(pos, pos); } catch {} } }
  }

  async function ensureAccounts() {
    // Kurulum kutuları için iki hesap kaydı her zaman var olsun.
    if (!accounts('chatgpt').length) await act('accounts:ensure', 'chatgpt');
    if (!accounts('claude').length) await act('accounts:ensure', 'claude');
  }

  // ---------- olaylar ----------
  function confirmInline(b) {
    if (b.dataset.armed) return true;
    b.dataset.armed = '1';
    const old = b.textContent;
    b.textContent = t('sure');
    setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = old; } }, 3000);
    return false;
  }

  document.addEventListener('click', async (e) => {
    const nav = e.target.closest('[data-nav]');
    if (nav) { view = nav.dataset.nav; drawer = null; animateNext = true; render(); $('.main').scrollTop = 0; return; }
    const f = e.target.closest('[data-filter]');
    if (f && f.tagName === 'BUTTON') { filter = f.dataset.filter; render(); return; }
    const sel = e.target.closest('[data-select]');
    if (sel) { sel.select(); return; }
    const b = e.target.closest('[data-act]');
    if (!b || b.tagName === 'INPUT') return;
    const { act: a, id } = b.dataset;
    switch (a) {
      case 'setLang': await act('settings:patch', { lang: b.dataset.lang }); animateNext = true; await refresh(); return;
      case 'lightbox': {
        const lb = $('#lightbox');
        lb.innerHTML = `<img src="${b.dataset.src}" alt=""><button class="close" data-act="closeLightbox" aria-label="${t('close')}">×</button>`;
        lb.classList.add('open');
        return;
      }
      case 'closeLightbox': $('#lightbox').classList.remove('open'); $('#lightbox').innerHTML = ''; return;
      case 'openJob': drawer = id; renderDrawer(); return;
      case 'closeDrawer': drawer = null; renderDrawer(); return;
      case 'selectSource': selected = id; filter = 'all'; animateNext = true; render(); return;
      case 'copyText': await act('clipboard:write', b.dataset.text); toast(t(b.dataset.toast || 'copied')); return;
      case 'job': await act('jobs:status', [id], b.dataset.status); return;
      case 'bulk': await act('jobs:status', b.dataset.ids.split(','), b.dataset.status); return;
      case 'accounts:add': await act('accounts:add', b.dataset.kind); return;
      case 'accounts:remove': if (!confirmInline(b)) return; await act('accounts:remove', id); await ensureAccounts(); return;
      case 'accounts:signOut': if (!confirmInline(b)) return; await act('accounts:signOut', id); toast(t('signedOutToast')); return;
      case 'accounts:check': {
        b.disabled = true;
        const r = await act('accounts:check', id).finally(() => { b.disabled = false; });
        toast(r && r.signedIn ? t('stillSignedIn') : t('notSignedIn'));
        return;
      }
      case 'sources:remove': if (!confirmInline(b)) return; await act('sources:remove', id); return;
      case 'collab:leave': if (!confirmInline(b)) return; await act('collab:leave'); return;
      case 'claude:status': claudeCli = await act('claude:status'); render(); return;
      case 'claude:registerMcp': await act('claude:registerMcp'); toast(t('mcpAdded')); return;
      case 'clipboard:mcpCommand': await act('clipboard:mcpCommand'); toast(t('copied')); return;
      case 'open:external': await act('open:external', b.dataset.url); return;
      default: await act(a, ...(id ? [id] : []));
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('#lightbox').classList.contains('open')) { $('#lightbox').classList.remove('open'); $('#lightbox').innerHTML = ''; return; }
    if (e.key === 'Escape' && drawer) { drawer = null; renderDrawer(); }
  });

  document.addEventListener('change', async (e) => {
    const el = e.target;
    if (el.dataset.act === 'sources:listen') { await act('sources:update', el.dataset.id, { listen: el.checked }); return; }
    if (el.dataset.setting) {
      const k = el.dataset.setting;
      const v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
      await act('settings:patch', { [k]: v });
      if (k === 'lang') refresh(); else toast(t('saved'));
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target.id !== 'q') return;
    query = e.target.value;
    const s = S.sources.find((x) => x.id === selected) || S.sources[0];
    if (s) setHTML($('#gridwrap'), productionGrid(jobsOf(s.id).sort((a, b) => a.no - b.no)));
  });

  document.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const data = Object.fromEntries(new FormData(f));
    if (f.id === 'cmdForm') {
      const text = String(data.q || '').trim();
      if (!text) return;
      const btn = f.querySelector('button');
      btn.disabled = true; btn.textContent = t('cmdWorking');
      try {
        const r = await act('command:run', text, selected);
        query = '';
        f.querySelector('input').value = '';
        f.querySelector('input').blur();
        toast(tl(r.message) || t('saved'));
      } finally { btn.disabled = false; btn.textContent = t('send'); }
      return;
    }
    if (f.id === 'addSource') {
      const s = await act('sources:add', { url: data.url, accountId: data.accountId });
      selected = s.id; filter = 'all';
      f.reset();
      f.querySelector('input')?.blur();
      toast(t('sourceAdded'));
    } else if (f.id === 'joinForm') {
      await act('collab:join', data.host, data.code, data.name);
      toast(t('joinedToast'));
    } else if (f.dataset.starturl) {
      await act('accounts:update', f.dataset.starturl, { startUrl: data.url });
      f.querySelector('input')?.blur();
      toast(t('saved'));
    }
  });

  pl.on('changed', () => refresh());
  pl.on('live', ({ id, text }) => {
    if (text) live[id] = text; else delete live[id];
    if (view === 'production' || view === 'collab') render(); else renderWorker();
  });

  setInterval(() => { if (view === 'production' || view === 'collab') render(); else renderWorker(); }, 30000);

  (async () => {
    S = await pl.call('state');
    await ensureAccounts().catch(() => {});
    await refresh();
  })();
})();
