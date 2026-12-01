'use strict';
// İş kuyruğu + ChatGPT işçisi. Her iş bir prompttur; işçi etkin ChatGPT
// hesabının profilinde 1-3 sekmeyle sırayla üretir ve dosyayı kaydeder.
const fs = require('fs');
const path = require('path');
const { fillTemplate, parseAspect, safeFileName } = require('./normalize');
const chatgpt = require('./chatgpt');
const quality = require('./quality');

let nativeImage = null;
try { ({ nativeImage } = require('electron')); } catch {}

const STATUSES = ['pending', 'queued', 'running', 'done', 'failed', 'skipped', 'changed', 'remote'];

function sourceDir(outputDir, source) {
  return path.join(outputDir, safeFileName(source.folder || source.title || source.id, source.id));
}

// Görseli hedef orana ortadan kırpar ve dosya uzantısına göre kodlar.
function encodeImage(buf, mime, { ext, aspect, crop }) {
  if (!nativeImage) return { buf, ext: mime.includes('jpeg') ? 'jpg' : mime.split('/')[1] || 'png' };
  let img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return { buf, ext: mime.split('/')[1] || 'png' };
  if (crop && aspect) {
    const { ratio } = parseAspect(aspect);
    const { width: w, height: h } = img.getSize();
    if (ratio && Math.abs(w / h - ratio) > 0.01) {
      let cw = w; let ch = Math.round(w / ratio);
      if (ch > h) { ch = h; cw = Math.round(h * ratio); }
      img = img.crop({ x: Math.floor((w - cw) / 2), y: Math.floor((h - ch) / 2), width: cw, height: ch });
    }
  }
  const e = (ext || '').toLowerCase();
  if (e === 'jpg' || e === 'jpeg') return { buf: img.toJPEG(92), ext: e };
  // WebP kodlayıcı yok: PNG olarak yazılır, uzantı dürüstçe .png olur.
  return { buf: img.toPNG(), ext: 'png' };
}

class Queue {
  constructor({ store, pool, accounts, emit }) {
    this.store = store;
    this.pool = pool;
    this.accounts = accounts;
    this.emit = emit;
    this.slots = new Map(); // slot -> page
    this.active = 0;
    this.live = new Map(); // jobId -> durum metni
    this.timer = null;
    this.slotBusy = new Set();
    this.hooks = { onJobDone: () => {} };
  }

  get jobs() { return this.store.data.jobs; }
  get settings() { return this.store.settings; }
  job(id) { return this.jobs.find((j) => j.id === id); }

  touch(job, patch) {
    Object.assign(job, patch, { updatedAt: Date.now() });
    this.store.save();
    this.emit('jobs', { id: job.id });
  }

  // Kaynağın öğelerini kuyrukla eşitler. Yeni öğe → iş; promptu değişen → "changed".
  upsertItems(source, items, { origin = 'local', status } = {}) {
    const existing = new Map(this.jobs.filter((j) => j.sourceId === source.id).map((j) => [j.key, j]));
    const dir = sourceDir(this.settings.outputDir, source);
    let added = 0; let changed = 0;
    for (const it of items) {
      const j = existing.get(it.key);
      if (!j) {
        const base = path.join(dir, it.file.replace(/\.[a-z0-9]{2,5}$/i, ''));
        const already = [path.join(dir, it.file), base + '.png', base + '.jpg'].find((f) => fs.existsSync(f)) || null;
        this.jobs.push({
          id: this.store.id('job'), sourceId: source.id, key: it.key, no: it.no,
          file: it.file, prompt: it.prompt, aspect: it.aspect, orientation: it.orientation,
          transparent: it.transparent, group: it.group, note: it.note, size: it.size,
          status: already ? 'done' : (status || (this.settings.autoQueue ? 'queued' : 'pending')),
          output: already, attempts: 0, error: '', origin,
          createdAt: Date.now(), updatedAt: Date.now(),
        });
        added++;
      } else if (j.prompt !== it.prompt && j.status !== 'running') {
        Object.assign(j, { prompt: it.prompt, aspect: it.aspect, orientation: it.orientation, transparent: it.transparent, updatedAt: Date.now() });
        if (j.status === 'done') j.status = 'changed';
        changed++;
      }
    }
    this.store.save();
    this.emit('jobs', {});
    this.kick();
    return { added, changed, total: items.length };
  }

  setStatus(ids, status) {
    if (!STATUSES.includes(status)) throw new Error('Geçersiz durum');
    for (const id of ids) {
      const j = this.job(id);
      if (!j || j.status === 'running' || j.status === 'remote') continue;
      Object.assign(j, { status, error: status === 'queued' ? '' : j.error, attempts: status === 'queued' ? 0 : j.attempts });
    }
    this.store.save();
    this.emit('jobs', {});
    this.kick();
  }

  removeSourceJobs(sourceId) {
    this.store.data.jobs = this.jobs.filter((j) => j.sourceId !== sourceId || j.status === 'running');
    this.store.save();
    this.emit('jobs', {});
  }

  start() { this.store.patchSettings({ workerRunning: true }); this.emit('worker'); this.kick(); }
  stop() { this.store.patchSettings({ workerRunning: false }); this.emit('worker'); }

  status() {
    const s = this.settings;
    return {
      running: s.workerRunning,
      pausedUntil: s.pausedUntil > Date.now() ? s.pausedUntil : 0,
      active: this.active,
      live: Object.fromEntries(this.live),
      account: this.accounts.get(s.activeChatgptId) || null,
    };
  }

  kick() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.pump(), 50);
  }

  pump() {
    const s = this.settings;
    if (!s.workerRunning) return;
    if (s.pausedUntil > Date.now()) { this.timer = setTimeout(() => this.pump(), Math.min(60000, s.pausedUntil - Date.now() + 500)); return; }
    const acc = this.accounts.get(s.activeChatgptId);
    if (!acc) return;
    const limit = Math.max(1, Math.min(3, s.concurrency | 0));
    while (this.active < limit) {
      const next = this.jobs
        .filter((j) => j.status === 'queued')
        .sort((a, b) => (a.priority || 0) - (b.priority || 0) || a.createdAt - b.createdAt || a.no - b.no)[0];
      if (!next) break;
      const slot = [...Array(limit).keys()].find((k) => !this.slotBusy.has(k));
      this.run(next, acc, slot ?? 0);
    }
  }

  async slotPage(acc, slot) {
    const key = `${acc.id}:${slot}`;
    let p = this.slots.get(key);
    if (!p || p.isClosed()) {
      p = slot === 0 ? await this.pool.page(acc.id) : await this.pool.newPage(acc.id);
      this.slots.set(key, p);
    }
    return p;
  }

  async run(job, acc, slot) {
    this.slotBusy.add(slot);
    this.active++;
    this.touch(job, { status: 'running', attempts: (job.attempts || 0) + 1, error: '', startedAt: Date.now() });
    const setLive = (t) => { this.live.set(job.id, t); this.emit('live', { id: job.id, text: t }); };
    try {
      setLive('ChatGPT açılıyor');
      const page = await this.slotPage(acc, slot);
      const prompt = fillTemplate(this.settings.promptTemplate, job);
      // Çamur/bulanık sonuçta yeni bir ChatGPT sohbeti açılıp yeniden üretilir;
      // denemelerin en keskini saklanır.
      const tries = Math.max(0, Math.min(5, this.settings.qualityRetries | 0));
      let best = null;
      for (let q = 0; q <= tries; q++) {
        if (q) setLive(`Görsel bulanık, yeni sohbette yeniden (${q}/${tries})`);
        let res;
        try {
          res = await chatgpt.generate(page, {
            startUrl: acc.startUrl, prompt, timeoutSec: this.settings.jobTimeoutSec, onStatus: setLive,
          });
        } catch (e) {
          if (!best) throw e;
          // Elde bulanık da olsa bir görsel var: onu kaybetme. Sınırsa kuyruğu yine duraklat.
          if (e.code === 'LIMIT') { this.store.patchSettings({ pausedUntil: e.retryAt }); this.emit('worker'); }
          break;
        }
        const images = res.images
          .map((im) => ({ ...im, quality: this.measure(im) }))
          .sort((a, b) => (a.quality.muddy - b.quality.muddy) || (b.quality.ratio - a.quality.ratio));
        const cand = { res, images, top: images[0].quality, round: q };
        if (!best || (best.top.muddy && !cand.top.muddy) || (best.top.muddy === cand.top.muddy && cand.top.ratio > best.top.ratio)) best = cand;
        if (!cand.top.muddy) break;
      }
      const saved = this.save(job, best.images);
      this.touch(job, {
        status: 'done', output: saved[0], extras: saved.slice(1), conversationUrl: best.res.conversationUrl, doneAt: Date.now(),
        quality: best.top.ratio, lowQuality: best.top.muddy,
        error: best.top.muddy ? `Tüm denemeler bulanık: ${best.top.reasons.join(', ')}` : '',
      });
      this.accounts.setStatus(acc.id, 'signed_in');
      this.hooks.onJobDone(job);
    } catch (e) {
      if (e.code === 'LIMIT') {
        this.touch(job, { status: 'queued', attempts: job.attempts - 1, error: e.message });
        this.store.patchSettings({ pausedUntil: e.retryAt });
        this.emit('worker');
      } else if (e.code === 'NOT_LOGGED_IN') {
        this.touch(job, { status: 'queued', attempts: job.attempts - 1, error: e.message });
        this.accounts.setStatus(acc.id, 'signed_out');
        this.stop();
      } else {
        const retry = e.code !== 'REFUSED' && job.attempts < this.settings.maxAttempts;
        this.touch(job, { status: retry ? 'queued' : 'failed', error: e.message, priority: retry ? 1 : 0 });
      }
    } finally {
      this.live.delete(job.id);
      this.emit('live', { id: job.id, text: null });
      this.active--;
      this.slotBusy.delete(slot);
      this.kick();
    }
  }

  // Keskinlik ölçümü; ölçülemezse görseli iyi say (işi engellemesin).
  measure(img) {
    const sensitivity = this.settings.blurSensitivity | 0;
    const minSide = this.settings.minImageSide | 0;
    const ok = { score: 0, ratio: 0, muddy: false, reasons: [] };
    if (!nativeImage || (!sensitivity && !minSide)) return ok;
    try {
      const im = nativeImage.createFromBuffer(Buffer.from(img.b64, 'base64'));
      const { width, height } = im.getSize();
      if (!width) return ok;
      const base = im.resize({ width: Math.min(1600, width), quality: 'good' });
      const z = base.getSize();
      const reblur = base.resize({ width: Math.max(1, Math.round(z.width / 2)), quality: 'good' })
        .resize({ width: z.width, height: z.height, quality: 'good' });
      return quality.assess({
        width, height, pixels: base.toBitmap(), reblur: reblur.toBitmap(), sampleWidth: z.width, sampleHeight: z.height,
      }, { sensitivity, minSide });
    } catch {
      return ok;
    }
  }

  save(job, images) {
    const source = this.store.data.sources.find((s) => s.id === job.sourceId) || { id: 'misc', title: 'misc' };
    const dir = sourceDir(this.settings.outputDir, source);
    fs.mkdirSync(dir, { recursive: true });
    const base = job.file.replace(/\.[a-z0-9]{2,5}$/i, '');
    const wantExt = (job.file.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || '';
    const ext = job.transparent ? 'png' : wantExt;
    return images.map((img, i) => {
      const enc = encodeImage(Buffer.from(img.b64, 'base64'), img.mime, { ext, aspect: job.aspect, crop: this.settings.cropToAspect });
      const name = `${base}${i ? `-alt${i}` : ''}.${enc.ext}`;
      const full = path.join(dir, name);
      fs.writeFileSync(full, enc.buf);
      return full;
    });
  }
}

module.exports = { Queue, sourceDir, encodeImage };
