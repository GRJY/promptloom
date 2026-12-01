'use strict';
/* global pl, I18N */
(() => {
  let S = null;            // son durum
  let view = 'sources';
  let filter = { source: 'all', status: 'all', q: '' };
  const open = new Set();  // açık iş satırları
  const live = {};         // jobId -> canlı durum
  const loginLog = {};     // accountId -> claude auth login çıktısı
  const claudeStatus = {}; // accountId -> auth status
  let firstPaint = true;

  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const t = (k, v) => {
    const lang = S?.settings?.lang === 'en' ? 'en' : 'tr';
    let s = (I18N[lang] && I18N[lang][k]) ?? I18N.tr[k] ?? k;
    if (v) s = s.replace(/\{(\w+)\}/g, (m, x) => (x in v ? v[x] : m));
    return s;
  };
  const img = (p) => `plimg://f/?p=${encodeURIComponent(p)}`;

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
    toastTimer = setTimeout(() => { el.className = 'toast'; }, kind === 'error' ? 6000 : 2600);
  }

  async function act(channel, ...args) {
    try { return await pl.call(channel, ...args); }
    catch (e) { toast(e.message, 'error'); throw e; }
  }

  async function refresh() {
    S = await pl.call('state');
    document.documentElement.lang = S.settings.lang === 'en' ? 'en' : 'tr';
    render();
  }

  // ---------- yardımcılar ----------
  const jobsOf = (sid) => S.jobs.filter((j) => j.sourceId === sid);
  const count = (list, st) => list.filter((j) => j.status === st).length;
  const accLabel = (id) => S.accounts.find((a) => a.id === id)?.label || '—';

  function statusPill(j) {
    const st = j.status === 'remote' ? 'remote' : j.status;
    const text = live[j.id] || (j.status === 'remote' ? t('st_remote_' + (j.remoteStatus || 'queued')) : t('st_' + st));
    const low = j.status === 'done' && j.lowQuality ? ` <span class="pill warn" title="${esc(j.error)}">${t('blurry')}</span>` : '';
    return `<span class="pill ${st}">${esc(text)}</span>${low}`;
  }

  function progress(done, total) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    // CSP satır içi style'ı engeller; genişlik render sonrası CSSOM ile verilir.
    return `<div class="meter" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i data-pct="${pct}"></i></div>`;
  }

  // ---------- gezinme ----------
  function renderNav() {
    const q = S.jobs.filter((j) => j.status === 'queued' || j.status === 'running' || j.status === 'remote').length;
    const done = count(S.jobs, 'done');
    const items = [
      ['sources', t('nav_sources'), S.sources.length],
      ['queue', t('nav_queue'), q || ''],
      ['gallery', t('nav_gallery'), done || ''],
      ['accounts', t('nav_accounts'), ''],
      ['collab', t('nav_collab'), S.collab.mode === 'off' ? '' : (S.collab.mode === 'host' ? t('host_short') : t('join_short'))],
      ['settings', t('nav_settings'), ''],
    ];
    $('#nav').innerHTML = items.map(([id, label, n]) =>
      `<button class="nav-item" data-nav="${id}" aria-current="${view === id ? 'page' : 'false'}"><span>${esc(label)}</span><small>${esc(n)}</small></button>`).join('');
  }

  function renderWorker() {
    const w = S.worker;
    const acc = w.account;
    let line; let btn;
    if (!acc) { line = t('w_noAccount'); btn = `<button class="btn small" data-nav="accounts">${t('connect')}</button>`; }
    else if (w.pausedUntil) { line = t('w_limit', { time: clock(w.pausedUntil) }); btn = `<button class="btn small ghost" data-act="worker:resume">${t('w_tryNow')}</button>`; }
    else if (w.running) {
      const q = count(S.jobs, 'queued');
      line = w.active ? t('w_running', { n: w.active, q }) : (q ? t('w_starting') : t('w_idle'));
      btn = `<button class="btn small ghost" data-act="worker:stop">${t('pause')}</button>`;
    } else { line = t('w_stopped'); btn = `<button class="btn small" data-act="worker:start">${t('start')}</button>`; }
    const dot = !acc ? 'off' : w.pausedUntil ? 'warn' : w.running ? 'on' : 'off';
    $('#worker').innerHTML = `
      <div class="worker-head"><span class="dot ${dot}"></span><span>${esc(acc ? acc.label : 'ChatGPT')}</span></div>
      <p class="worker-line">${esc(line)}</p>${btn}`;
  }

  // ---------- görünümler ----------
  function header(title, sub, actions = '') {
    return `<header class="vh"><div><h1>${esc(title)}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div><div class="vh-actions">${actions}</div></header>`;
  }

  function onboarding() {
    const cl = S.accounts.some((a) => a.kind === 'claude');
    const gp = S.accounts.some((a) => a.kind === 'chatgpt');
    const steps = [
      [cl, t('ob1'), t('ob1d'), `<button class="btn small" data-act="accounts:addConnect" data-kind="claude">${t('connectClaude')}</button>`],
      [gp, t('ob2'), t('ob2d'), `<button class="btn small" data-act="accounts:addConnect" data-kind="chatgpt">${t('connectChatgpt')}</button>`],
      [S.sources.length > 0, t('ob3'), t('ob3d'), ''],
    ];
    if (steps.every((s) => s[0])) return '';
    return `<ol class="steps">${steps.map(([ok, title, d, b], i) => `
      <li class="${ok ? 'ok' : ''}"><span class="num">${ok ? '✓' : i + 1}</span><div><b>${esc(title)}</b><p>${esc(d)}</p></div>${ok ? '' : b}</li>`).join('')}</ol>`;
  }

  function viewSources() {
    const claudes = S.accounts.filter((a) => a.kind === 'claude');
    const form = `
      <form class="add" id="addSource">
        <input name="url" type="url" placeholder="https://claude.ai/artifact/…" aria-label="${t('artifactUrl')}" required>
        ${claudes.length > 1 ? `<select name="accountId" aria-label="${t('claudeAccount')}">${claudes.map((a) => `<option value="${a.id}">${esc(a.label)}</option>`).join('')}</select>` : ''}
        <button class="btn" type="submit" ${claudes.length ? '' : 'disabled'}>${t('add')}</button>
      </form>`;
    const rows = S.sources.map((s) => {
      const js = jobsOf(s.id);
      const done = count(js, 'done');
      const total = js.length || s.itemCount;
      const syncing = S.syncing[s.id];
      const origin = s.origin === 'claude-code' ? t('fromClaudeCode') : String(s.origin || '').startsWith('peer:') ? t('fromPeer', { name: s.origin.slice(5) }) : accLabel(s.accountId);
      let state;
      if (syncing) state = `<span class="spin"></span>${esc(syncing)}`;
      else if (s.lastError) state = `<span class="err">${esc(s.lastError)}</span>`;
      else if (s.kind === 'artifact') state = s.listen ? t('listening', { ago: ago(s.lastSyncAt) }) : t('synced', { ago: ago(s.lastSyncAt) });
      else state = t('received', { ago: ago(s.lastSyncAt) });
      return `
      <article class="src">
        <div class="src-main">
          <button class="src-title" data-act="filterSource" data-id="${s.id}">${esc(s.title)}</button>
          <div class="src-meta"><span>${esc(origin)}</span>${s.url ? `<button class="link mono" data-act="sources:openUrl" data-id="${s.id}">${esc(s.url.replace('https://', ''))}</button>` : ''}</div>
          <div class="src-state">${state}</div>
        </div>
        <div class="src-progress">
          <div class="num-big"><b>${done}</b><span>/ ${total}</span></div>
          ${progress(done, total)}
          <small>${t('generated')}</small>
        </div>
        <div class="src-actions">
          ${s.kind === 'artifact' ? `<label class="switch" title="${t('listenHint')}"><input type="checkbox" data-act="sources:listen" data-id="${s.id}" ${s.listen ? 'checked' : ''}><span>${t('listen')}</span></label>
          <button class="btn small ghost" data-act="sources:sync" data-id="${s.id}" ${syncing ? 'disabled' : ''}>${t('syncNow')}</button>` : ''}
          <button class="btn small ghost" data-act="sources:open" data-id="${s.id}">${t('folder')}</button>
          <button class="btn small ghost danger" data-act="sources:remove" data-id="${s.id}" aria-label="${t('remove')}">${t('remove')}</button>
        </div>
      </article>`;
    }).join('');
    return header(t('nav_sources'), t('sourcesSub')) + onboarding() + form +
      (rows ? `<div class="list">${rows}</div>` : `<p class="empty">${t('noSources')}</p>`);
  }

  function filteredJobs() {
    const q = filter.q.toLowerCase();
    return S.jobs.filter((j) =>
      (filter.source === 'all' || j.sourceId === filter.source) &&
      (filter.status === 'all' || j.status === filter.status || (filter.status === 'queued' && j.status === 'running')) &&
      (!q || `${j.file} ${j.note} ${j.prompt}`.toLowerCase().includes(q)))
      .sort((a, b) => (a.sourceId === b.sourceId ? (a.no - b.no) : a.createdAt - b.createdAt));
  }

  function sourceSelect() {
    return `<select data-filter="source" aria-label="${t('source')}"><option value="all">${t('allSources')}</option>${S.sources.map((s) => `<option value="${s.id}" ${filter.source === s.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select>`;
  }

  function viewQueue() {
    const base = S.jobs.filter((j) => filter.source === 'all' || j.sourceId === filter.source);
    const tabs = ['all', 'pending', 'queued', 'done', 'failed', 'changed', 'remote', 'skipped']
      .map((st) => [st, st === 'all' ? base.length : st === 'queued' ? count(base, 'queued') + count(base, 'running') : count(base, st)])
      .filter(([st, n]) => st === 'all' || n || filter.status === st);
    const list = filteredJobs();
    const pending = base.filter((j) => j.status === 'pending').map((j) => j.id);
    const failed = base.filter((j) => j.status === 'failed' || j.status === 'changed').map((j) => j.id);
    const actions = [
      pending.length ? `<button class="btn small" data-act="bulk" data-status="queued" data-ids="${pending.join(',')}">${t('queueAll', { n: pending.length })}</button>` : '',
      failed.length ? `<button class="btn small ghost" data-act="bulk" data-status="queued" data-ids="${failed.join(',')}">${t('retryAll', { n: failed.length })}</button>` : '',
    ].join('');
    const rows = list.map((j) => {
      const isOpen = open.has(j.id);
      const thumb = j.status === 'done' && j.output ? `<img src="${img(j.output)}" alt="" loading="lazy">` : '';
      const btns = [];
      if (['pending', 'failed', 'changed', 'skipped'].includes(j.status)) btns.push(`<button class="btn small ghost" data-act="job" data-status="queued" data-id="${j.id}">${j.status === 'pending' ? t('enqueue') : t('regenerate')}</button>`);
      if (j.status === 'done') btns.push(`<button class="btn small ghost" data-act="job" data-status="queued" data-id="${j.id}">${t('regenerate')}</button>`, `<button class="btn small ghost" data-act="jobs:reveal" data-id="${j.id}">${t('show')}</button>`);
      if (j.status === 'queued' || j.status === 'pending') btns.push(`<button class="btn small ghost" data-act="job" data-status="skipped" data-id="${j.id}">${t('skip')}</button>`);
      if (j.conversationUrl) btns.push(`<button class="btn small ghost" data-act="jobs:chat" data-id="${j.id}">${t('chat')}</button>`);
      return `
      <div class="job ${isOpen ? 'open' : ''}">
        <button class="job-row" data-act="toggle" data-id="${j.id}" aria-expanded="${isOpen}">
          <span class="mono no">${String(j.no).padStart(2, '0')}</span>
          <span class="thumb">${thumb}</span>
          <span class="job-name"><b class="mono">${esc(j.file)}</b><small>${esc(j.note || j.group || '')}</small></span>
          <span class="mono aspect">${esc(j.aspect || '—')}${j.transparent ? ' · α' : ''}</span>
          ${statusPill(j)}
        </button>
        ${isOpen ? `<div class="job-detail">
          <p class="prompt">${esc(j.prompt)}</p>
          ${j.error ? `<p class="err">${esc(j.error)}</p>` : ''}
          <div class="row">${btns.join('')}<span class="muted mono">${j.attempts ? t('attempts', { n: j.attempts }) : ''}</span></div>
        </div>` : ''}
      </div>`;
    }).join('');
    return header(t('nav_queue'), t('queueSub'), actions) + `
      <div class="toolbar">
        ${sourceSelect()}
        <div class="seg">${tabs.map(([st, n]) => `<button data-filter-status="${st}" aria-pressed="${filter.status === st}">${t(st === 'all' ? 'all' : 'st_' + st)}<small>${n}</small></button>`).join('')}</div>
        <input type="search" data-filter="q" value="${esc(filter.q)}" placeholder="${t('search')}" aria-label="${t('search')}">
      </div>
      ${rows ? `<div class="jobs">${rows}</div>` : `<p class="empty">${t('noJobs')}</p>`}`;
  }

  function viewGallery() {
    const done = S.jobs.filter((j) => j.status === 'done' && j.output && (filter.source === 'all' || j.sourceId === filter.source))
      .sort((a, b) => (b.doneAt || b.updatedAt) - (a.doneAt || a.updatedAt));
    const tiles = done.map((j) => `
      <figure class="tile">
        <button data-act="jobs:open" data-id="${j.id}" title="${t('openFile')}"><img src="${img(j.output)}" alt="${esc(j.note || j.file)}" loading="lazy"></button>
        <figcaption><span class="mono">${esc(j.output.split(/[\\/]/).pop())}</span><button class="link" data-act="jobs:reveal" data-id="${j.id}">${t('show')}</button></figcaption>
      </figure>`).join('');
    return header(t('nav_gallery'), esc(S.settings.outputDir), `<div class="row">${sourceSelect()}<button class="btn small ghost" data-act="settings:openOutput">${t('openFolder')}</button></div>`) +
      (tiles ? `<div class="gallery">${tiles}</div>` : `<p class="empty">${t('noImages')}</p>`);
  }

  function accountRow(a) {
    const st = { new: t('a_new'), connecting: t('a_connecting'), signed_in: t('a_in'), signed_out: t('a_out'), unknown: t('a_unknown') }[a.status] || a.status;
    const dot = a.status === 'signed_in' ? 'on' : a.status === 'signed_out' ? 'bad' : a.status === 'connecting' ? 'warn' : 'off';
    let extra = '';
    if (a.kind === 'claude') {
      const cs = claudeStatus[a.id];
      const csText = !S.claudeCli ? t('cc_missing') : !cs ? t('cc_unknown') : cs.loggedIn ? t('cc_in', { email: cs.email || cs.method }) : t('cc_out');
      const log = loginLog[a.id];
      extra = `
        <div class="acc-cc">
          <span class="label">Claude Code</span><span class="muted">${esc(csText)}</span>
          <div class="row">
            <button class="btn small ghost" data-act="claude:status" data-id="${a.id}" ${S.claudeCli ? '' : 'disabled'}>${t('check')}</button>
            ${cs && !cs.loggedIn ? `<button class="btn small ghost" data-act="claude:login" data-id="${a.id}">${t('ccLogin')}</button>` : ''}
            <button class="btn small ghost" data-act="claude:registerMcp" data-id="${a.id}" ${S.claudeCli ? '' : 'disabled'}>${t('ccMcp')}</button>
          </div>
          ${a.claudeConfigDir ? `<p class="muted mono small">CLAUDE_CONFIG_DIR=${esc(a.claudeConfigDir)}</p>` : `<p class="muted small">${t('ccDefault')}</p>`}
          ${log ? `<pre class="log">${esc(log.text.slice(-1200))}</pre>${log.done ? '' : `<form class="add slim" data-login="${a.id}"><input name="line" placeholder="${t('pasteCode')}"><button class="btn small" type="submit">${t('send')}</button></form>`}` : ''}
        </div>`;
    } else {
      const active = S.settings.activeChatgptId === a.id;
      extra = `
        <div class="acc-cc">
          <span class="label">${t('startUrl')}</span>
          <form class="add slim" data-starturl="${a.id}"><input name="url" value="${esc(a.startUrl || 'https://chatgpt.com/')}" aria-label="${t('startUrl')}"><button class="btn small ghost" type="submit">${t('save')}</button></form>
          <p class="muted small">${t('startUrlHint')}</p>
          ${active ? `<p class="small"><span class="dot on"></span> ${t('activeWorker')}</p>` : `<button class="btn small ghost" data-act="accounts:activeChatgpt" data-id="${a.id}">${t('makeActive')}</button>`}
        </div>`;
    }
    return `
      <article class="acc">
        <div class="acc-head">
          <span class="dot ${dot}"></span>
          <input class="acc-label" data-label="${a.id}" value="${esc(a.label)}" aria-label="${t('name')}">
          <span class="muted">${esc(st)}</span>
          <div class="row end">
            <button class="btn small" data-act="accounts:connect" data-id="${a.id}">${a.status === 'signed_in' ? t('openWindow') : t('signIn')}</button>
            <button class="btn small ghost" data-act="accounts:close" data-id="${a.id}">${t('closeWindow')}</button>
            <button class="btn small ghost danger" data-act="accounts:remove" data-id="${a.id}">${t('remove')}</button>
          </div>
        </div>
        ${extra}
      </article>`;
  }

  function viewAccounts() {
    const cl = S.accounts.filter((a) => a.kind === 'claude');
    const gp = S.accounts.filter((a) => a.kind === 'chatgpt');
    const chrome = S.chrome ? '' : `<p class="notice">${t('noChrome')}</p>`;
    return header(t('nav_accounts'), t('accountsSub')) + chrome + `
      <section class="block">
        <div class="block-head"><h2>Claude</h2><button class="btn small ghost" data-act="accounts:addConnect" data-kind="claude">${t('addClaude')}</button></div>
        <p class="muted">${t('claudeExplain')}</p>
        ${cl.map(accountRow).join('') || `<p class="empty">${t('noClaude')}</p>`}
      </section>
      <section class="block">
        <div class="block-head"><h2>ChatGPT</h2><button class="btn small ghost" data-act="accounts:addConnect" data-kind="chatgpt">${t('addChatgpt')}</button></div>
        <p class="muted">${t('chatgptExplain')}</p>
        ${gp.map(accountRow).join('') || `<p class="empty">${t('noChatgpt')}</p>`}
      </section>
      <section class="block">
        <div class="block-head"><h2>${t('mcpTitle')}</h2><button class="btn small ghost" data-act="clipboard:mcpCommand">${t('copyCommand')}</button></div>
        <p class="muted">${t('mcpExplain')}</p>
        <p class="mono small">${esc(S.mcpUrl)}</p>
      </section>`;
  }

  function viewCollab() {
    const c = S.collab;
    let body;
    if (c.mode === 'host') {
      body = `
        <section class="block">
          <div class="block-head"><h2>${t('hosting')}</h2><button class="btn small ghost danger" data-act="collab:leave">${t('stopHosting')}</button></div>
          <div class="pair"><span class="label">${t('pairCode')}</span><b class="mono code">${esc(c.code || '—')}</b></div>
          <p class="muted">${t('hostAddresses')}</p>
          <ul class="mono addr">${c.addresses.map((a) => `<li>${esc(a)}</li>`).join('') || `<li>${t('noLan')}</li>`}</ul>
          <h3>${t('peers')}</h3>
          ${c.peers.length ? `<ul class="peers">${c.peers.map((p) => `<li><span>${esc(p.name)}</span><span class="muted">${ago(p.lastSeen)}</span><button class="btn small ghost danger" data-act="collab:removePeer" data-id="${p.id}">${t('remove')}</button></li>`).join('')}</ul>` : `<p class="empty">${t('noPeers')}</p>`}
        </section>`;
    } else if (c.mode === 'join') {
      body = `
        <section class="block">
          <div class="block-head"><h2>${t('joined', { name: c.hostName || c.host })}</h2><button class="btn small ghost danger" data-act="collab:leave">${t('leave')}</button></div>
          <p class="mono small">${esc(c.host)}</p>
          <p class="muted">${t('joinedExplain')}</p>
          ${c.error ? `<p class="err">${esc(c.error)}</p>` : ''}
        </section>`;
    } else {
      body = `
        <div class="two">
          <section class="block">
            <h2>${t('beHost')}</h2>
            <p class="muted">${t('beHostExplain')}</p>
            <button class="btn" data-act="collab:host">${t('startHosting')}</button>
          </section>
          <section class="block">
            <h2>${t('joinHost')}</h2>
            <p class="muted">${t('joinExplain')}</p>
            <form class="stack" id="joinForm">
              <input name="host" placeholder="http://192.168.1.20:${S.settings.collabPort}" required aria-label="${t('hostAddress')}">
              <input name="code" placeholder="${t('pairCode')}" required autocomplete="off" aria-label="${t('pairCode')}">
              <input name="name" placeholder="${t('yourName')}" aria-label="${t('yourName')}">
              <button class="btn" type="submit">${t('join')}</button>
            </form>
          </section>
        </div>
        ${c.error ? `<p class="err">${esc(c.error)}</p>` : ''}`;
    }
    return header(t('nav_collab'), t('collabSub')) + body + `<p class="muted small foot">${t('collabNote')}</p>`;
  }

  function viewSettings() {
    const s = S.settings;
    const num = (k, min, max) => `<input type="number" data-setting="${k}" value="${s[k]}" min="${min}" max="${max}">`;
    return header(t('nav_settings'), '') + `
      <div class="form">
        <label><span>${t('outputDir')}</span><div class="row"><span class="mono small grow">${esc(s.outputDir)}</span><button class="btn small ghost" data-act="settings:chooseOutput">${t('change')}</button></div></label>
        <label><span>${t('pollMinutes')}</span>${num('pollMinutes', 1, 1440)}<small>${t('pollHint')}</small></label>
        <label><span>${t('concurrency')}</span>${num('concurrency', 1, 3)}<small>${t('concurrencyHint')}</small></label>
        <label><span>${t('timeout')}</span>${num('jobTimeoutSec', 60, 1800)}</label>
        <label><span>${t('maxAttempts')}</span>${num('maxAttempts', 1, 5)}</label>
        <label class="check"><input type="checkbox" data-setting="autoQueue" ${s.autoQueue ? 'checked' : ''}><span>${t('autoQueue')}</span></label>
        <label class="check"><input type="checkbox" data-setting="cropToAspect" ${s.cropToAspect ? 'checked' : ''}><span>${t('crop')}</span></label>
        <label><span>${t('qualityRetries')}</span>${num('qualityRetries', 0, 5)}<small>${t('qualityRetriesHint')}</small></label>
        <label><span>${t('blurSensitivity')}</span>${num('blurSensitivity', 0, 200)}<small>${t('blurSensitivityHint')}</small></label>
        <label><span>${t('minImageSide')}</span>${num('minImageSide', 0, 4000)}<small>${t('minImageSideHint')}</small></label>
        <label><span>${t('template')}</span><textarea data-setting="promptTemplate" rows="4" spellcheck="false">${esc(s.promptTemplate)}</textarea><small>${t('templateHint')}</small></label>
        <label><span>${t('browser')}</span><div class="row"><span class="mono small grow">${esc(S.chrome || t('notFound'))}</span><button class="btn small ghost" data-act="settings:chooseChrome">${t('change')}</button></div></label>
        <label><span>${t('language')}</span><select data-setting="lang"><option value="tr" ${s.lang !== 'en' ? 'selected' : ''}>Türkçe</option><option value="en" ${s.lang === 'en' ? 'selected' : ''}>English</option></select></label>
      </div>
      <p class="muted small foot">Promptloom ${esc(S.version)} · MIT · <button class="link" data-act="open:external" data-url="https://github.com/GRJY/promptloom">github.com/GRJY/promptloom</button></p>`;
  }

  // Kullanıcı bir form alanına yazarken arka plandaki güncellemeler alanı silmesin.
  let deferred = false;
  function typingInForm() {
    const a = document.activeElement;
    return a && a.closest('#view form, #view .form') && a.matches('input:not([type=checkbox]),textarea,select');
  }
  document.addEventListener('focusout', () => setTimeout(() => { if (deferred && !typingInForm()) { deferred = false; render(); } }, 0));

  function render() {
    if (!S) return;
    renderNav();
    renderWorker();
    if (typingInForm()) { deferred = true; return; }
    const focused = document.activeElement;
    const keep = focused && focused.matches('input[type=search],textarea,input[data-setting]') ? { sel: focused.dataset.filter ? `[data-filter="${focused.dataset.filter}"]` : focused.dataset.setting ? `[data-setting="${focused.dataset.setting}"]` : null, pos: focused.selectionStart } : null;
    const html = { sources: viewSources, queue: viewQueue, gallery: viewGallery, accounts: viewAccounts, collab: viewCollab, settings: viewSettings }[view]();
    const el = $('#view');
    el.innerHTML = html;
    for (const bar of el.querySelectorAll('.meter i[data-pct]')) bar.style.width = bar.dataset.pct + '%';
    if (firstPaint) { el.classList.add('enter'); firstPaint = false; }
    if (keep && keep.sel) { const f = $(keep.sel); if (f) { f.focus(); try { f.setSelectionRange(keep.pos, keep.pos); } catch {} } }
  }

  // ---------- olaylar ----------
  document.addEventListener('click', async (e) => {
    const nav = e.target.closest('[data-nav]');
    if (nav) { view = nav.dataset.nav; firstPaint = true; render(); $('#view').scrollTop = 0; return; }
    const fs = e.target.closest('[data-filter-status]');
    if (fs) { filter.status = fs.dataset.filterStatus; render(); return; }
    const b = e.target.closest('[data-act]');
    if (!b || b.tagName === 'INPUT') return;
    const { act: a, id } = b.dataset;
    switch (a) {
      case 'toggle': open.has(id) ? open.delete(id) : open.add(id); render(); return;
      case 'filterSource': filter = { ...filter, source: id, status: 'all' }; view = 'queue'; render(); return;
      case 'job': await act('jobs:status', [id], b.dataset.status); return;
      case 'bulk': await act('jobs:status', b.dataset.ids.split(','), b.dataset.status); return;
      case 'accounts:addConnect': {
        const acc = await act('accounts:add', b.dataset.kind);
        await act('accounts:connect', acc.id);
        toast(t('loginWindowOpened'));
        if (acc.kind === 'claude') checkClaude(acc.id);
        return;
      }
      case 'accounts:connect': b.disabled = true; await act('accounts:connect', id).finally(() => { b.disabled = false; }); return;
      case 'accounts:remove': if (!confirmInline(b)) return; await act('accounts:remove', id); return;
      case 'sources:remove': if (!confirmInline(b)) return; await act('sources:remove', id); return;
      case 'claude:status': await checkClaude(id); return;
      case 'claude:login': loginLog[id] = { text: '', done: false }; render(); await act('claude:login', id); return;
      case 'claude:registerMcp': await act('claude:registerMcp', id); toast(t('mcpAdded')); return;
      case 'clipboard:mcpCommand': await act('clipboard:mcpCommand'); toast(t('copied')); return;
      case 'collab:host': await act('collab:host'); return;
      case 'collab:leave': if (!confirmInline(b)) return; await act('collab:leave'); return;
      case 'open:external': await act('open:external', b.dataset.url); return;
      case 'sources:sync': await act('sources:sync', id); return;
      default: await act(a, ...(id ? [id] : []));
    }
  });

  // Silme gibi işlemler için ikinci tıklamada onay (modal yok).
  function confirmInline(b) {
    if (b.dataset.armed) return true;
    b.dataset.armed = '1';
    const old = b.textContent;
    b.textContent = t('sure');
    setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = old; } }, 3000);
    return false;
  }

  async function checkClaude(id) {
    claudeStatus[id] = await act('claude:status', id);
    render();
  }

  document.addEventListener('change', async (e) => {
    const el = e.target;
    if (el.dataset.act === 'sources:listen') { await act('sources:update', el.dataset.id, { listen: el.checked }); return; }
    if (el.dataset.filter === 'source') { filter.source = el.value; render(); return; }
    if (el.dataset.setting) {
      const k = el.dataset.setting;
      const v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
      await act('settings:patch', { [k]: v });
      if (k === 'lang') refresh();
      else toast(t('saved'));
      return;
    }
    if (el.dataset.label) { await act('accounts:update', el.dataset.label, { label: el.value }); }
  });

  document.addEventListener('input', (e) => {
    if (e.target.dataset.filter === 'q') { filter.q = e.target.value; render(); }
  });

  document.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const data = Object.fromEntries(new FormData(f));
    if (f.id === 'addSource') {
      await act('sources:add', { url: data.url, accountId: data.accountId });
      f.reset();
      toast(t('sourceAdded'));
    } else if (f.id === 'joinForm') {
      await act('collab:join', data.host, data.code, data.name);
      toast(t('joinedToast'));
    } else if (f.dataset.login) {
      await act('claude:loginInput', f.dataset.login, data.line);
      f.reset();
    } else if (f.dataset.starturl) {
      await act('accounts:update', f.dataset.starturl, { startUrl: data.url });
      toast(t('saved'));
    }
  });

  pl.on('changed', () => refresh());
  pl.on('live', ({ id, text }) => {
    if (text) live[id] = text; else delete live[id];
    if (view === 'queue') render(); else renderWorker();
  });
  pl.on('claude-login', ({ id, text, done }) => {
    const l = loginLog[id] || (loginLog[id] = { text: '', done: false });
    if (text) l.text += text;
    if (done) { l.done = true; checkClaude(id); }
    if (view === 'accounts') render();
  });

  // Göreli zamanları tazele.
  setInterval(() => { if (view === 'sources' || view === 'collab') render(); else renderWorker(); }, 30000);

  refresh();
})();
