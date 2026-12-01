'use strict';
// İş kuyruğu + ChatGPT işçisi. Her iş bir prompttur; işçi etkin ChatGPT
// hesabının bağlı olduğu Chrome profilinde (eklenti üzerinden) 1-3 sekmeyle
// sırayla üretir ve dosyayı kaydeder.
const fs = require('fs');
const path = require('path');
const { fillTemplate, parseAspect, safeFileName } = require('./normalize');
const quality = require('./quality');

let nativeImage = null;
try { ({ nativeImage } = require('electron')); } catch {}

const STATUSES = ['pending', 'queued', 'running', 'done', 'failed', 'skipped', 'changed', 'remote'];

function sourceDir(outputDir, source) {
  return path.join(outputDir, safeFileName(source.folder || source.title || source.id, source.id));
}

// Dosya türünü baytlardan okur (ChatGPT'nin bildirdiği türden daha güvenilir).
function sniffExt(buf, mime = '') {
  if (buf.length >= 12) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
    if (buf.toString('ascii', 4, 12) === 'ftypavif') return 'avif';
  }
  const m = String(mime).toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('webp')) return 'webp';
  return 'png';
}

// İsteğe bağlı: hedef orana ortadan kırpılmış AYRI bir kopya (kayıpsız PNG).
// Özgün dosyaya asla dokunulmaz.
function cropCopy(buf, aspect) {
  if (!nativeImage || !aspect) return null;
  const { ratio } = parseAspect(aspect);
  if (!ratio) return null;
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return null;
  const { width: w, height: h } = img.getSize();
  if (Math.abs(w / h - ratio) <= 0.01) return null;
  let cw = w; let ch = Math.round(w / ratio);
  if (ch > h) { ch = h; cw = Math.round(h * ratio); }
  return img.crop({ x: Math.floor((w - cw) / 2), y: Math.floor((h - ch) / 2), width: cw, height: ch }).toPNG();
}

class Queue {
  constructor({ store, bridge, emit }) {
    this.store = store;
    this.bridge = bridge;
    this.emit = emit;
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
        const already = [path.join(dir, it.file), base + '.png', base + '.jpg', base + '.webp'].find((f) => fs.existsSync(f)) || null;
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
    // Otomatik: yeni prompt gelince üretim kendiliğinden başlar.
    if (added && origin !== 'remote' && this.settings.autoStart && !this.settings.workerRunning) this.start();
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

  // Komut kutusundan gelen eylemleri uygular; kullanıcıya gösterilecek cümleyi döner.
  apply(sourceId, actions) {
    const js = this.jobs.filter((j) => j.sourceId === sourceId);
    const locked = (j) => ['running', 'remote', 'done'].includes(j.status);
    const queue = (j, front) => { Object.assign(j, { status: 'queued', attempts: 0, error: '', priority: front ? -1 : 0, updatedAt: Date.now() }); };
    const msgs = [];
    let run = false;
    for (const a of actions || []) {
      if (a.type === 'start_from' || a.type === 'range') {
        const from = a.type === 'start_from' ? a.n : a.from;
        const to = a.type === 'range' ? a.to : Infinity;
        let n = 0;
        for (const j of js) {
          if (locked(j)) continue;
          if (j.no >= from && j.no <= to) { queue(j); n++; }
          else if (j.status === 'queued' || j.status === 'pending') j.status = 'skipped';
        }
        msgs.push(a.type === 'range' ? `${from}–${to} arası ${n} görsel sırada.` : `${from}. görselden itibaren ${n} görsel sırada.`);
        run = true;
      } else if (a.type === 'only') {
        const set = new Set(a.nos || []);
        for (const j of js) {
          if (set.has(j.no)) { if (j.status !== 'running') queue(j, true); }
          else if (j.status === 'queued' || j.status === 'pending') j.status = 'skipped';
        }
        msgs.push(`Yalnızca ${[...set].join(', ')} üretilecek.`);
        run = true;
      } else if (a.type === 'regenerate') {
        const set = new Set(a.nos || []);
        for (const j of js) if (set.has(j.no) && j.status !== 'running') queue(j, true);
        msgs.push(`${[...set].join(', ')} yeniden üretilecek.`);
        run = true;
      } else if (a.type === 'skip') {
        const set = new Set(a.nos || []);
        for (const j of js) if (set.has(j.no) && !locked(j)) j.status = 'skipped';
        msgs.push(`${[...set].join(', ')} atlandı.`);
      } else if (a.type === 'retry_failed') {
        let n = 0;
        for (const j of js) if (j.status === 'failed' || j.status === 'changed' || j.lowQuality) { queue(j); n++; }
        msgs.push(`${n} görsel yeniden üretilecek.`);
        run = true;
      } else if (a.type === 'pause') {
        this.stop(); msgs.push('Üretim duraklatıldı.');
      } else if (a.type === 'start') {
        run = true; msgs.push('Üretim başladı.');
      } else if (a.type === 'chatgpt_prompt' && a.prompt) {
        const src = this.freeSource();
        const no = this.jobs.filter((j) => j.sourceId === src.id).length + 1;
        this.jobs.push({
          id: this.store.id('job'), sourceId: src.id, key: `free-${Date.now()}`, no, file: `serbest-${String(no).padStart(3, '0')}.png`,
          prompt: String(a.prompt), raw: true, aspect: '', orientation: '', transparent: false, group: '', note: 'Komut kutusundan',
          status: 'queued', priority: -1, attempts: 0, error: '', origin: 'manual', createdAt: Date.now(), updatedAt: Date.now(),
        });
        msgs.push('Prompt ChatGPT’ye gönderilmek üzere sıranın başına alındı.');
        run = true;
      }
    }
    this.store.save();
    this.emit('jobs', {});
    if (run) this.start();
    this.kick();
    return msgs.join(' ');
  }

  freeSource() {
    let s = this.store.data.sources.find((x) => x.id === 'src_free');
    if (!s) {
      s = { id: 'src_free', kind: 'list', url: '', title: 'Serbest promptlar', folder: 'Serbest', origin: 'manual', listen: false, itemCount: 0, lastSyncAt: Date.now(), lastError: '', createdAt: Date.now() };
      this.store.data.sources.push(s);
      this.emit('sources');
    }
    return s;
  }
  stop() { this.store.patchSettings({ workerRunning: false }); this.emit('worker'); }

  status() {
    const s = this.settings;
    return {
      running: s.workerRunning,
      pausedUntil: s.pausedUntil > Date.now() ? s.pausedUntil : 0,
      active: this.active,
      live: Object.fromEntries(this.live),
      account: (this.bridge && this.bridge.view().find((a) => a.id === s.activeChatgptId)) || null,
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
    const acc = this.bridge.get(s.activeChatgptId);
    // Hesap çevrimdışıysa bekle; bağlanınca main.js kuyruğu yeniden dürter.
    if (!acc || !this.bridge.isOnline(acc.id)) return;
    // Sıkı sıra: bir görsel bitip kaydedilmeden sıradaki başlamaz.
    const limit = 1;
    while (this.active < limit) {
      const next = this.jobs
        .filter((j) => j.status === 'queued')
        .sort((a, b) => (a.priority || 0) - (b.priority || 0) || a.createdAt - b.createdAt || a.no - b.no)[0];
      if (!next) break;
      const slot = [...Array(limit).keys()].find((k) => !this.slotBusy.has(k));
      this.run(next, acc, slot ?? 0);
    }
  }

  async run(job, acc, slot) {
    this.slotBusy.add(slot);
    this.active++;
    this.touch(job, { status: 'running', attempts: (job.attempts || 0) + 1, error: '', startedAt: Date.now() });
    const setLive = (t) => { this.live.set(job.id, t); this.emit('live', { id: job.id, text: t }); };
    try {
      setLive('ChatGPT açılıyor');
      const prompt = job.raw ? job.prompt : fillTemplate(this.settings.promptTemplate, job);
      // Çamur/bulanık sonuçta yeni bir ChatGPT sohbeti açılıp yeniden üretilir;
      // denemelerin en keskini saklanır.
      const tries = Math.max(0, Math.min(5, this.settings.qualityRetries | 0));
      let best = null;
      for (let q = 0; q <= tries; q++) {
        if (q) setLive(`Görsel bulanık, yeni sohbette yeniden (${q}/${tries})`);
        let res;
        try {
          res = await this.bridge.call(acc.id, 'generate', {
            startUrl: acc.startUrl, prompt, timeoutSec: this.settings.jobTimeoutSec, slot,
          }, { onProgress: setLive, timeoutMs: (this.settings.jobTimeoutSec + 180) * 1000 });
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
      if (acc.signedIn !== true) { acc.signedIn = true; this.emit('accounts'); }
      this.hooks.onJobDone(job);
    } catch (e) {
      if (e.code === 'LIMIT') {
        this.touch(job, { status: 'queued', attempts: job.attempts - 1, error: e.message });
        this.store.patchSettings({ pausedUntil: e.retryAt });
        this.emit('worker');
      } else if (e.code === 'NOT_LOGGED_IN') {
        this.touch(job, { status: 'queued', attempts: job.attempts - 1, error: e.message });
        acc.signedIn = false;
        this.emit('accounts');
        this.stop();
      } else if (e.code === 'NOT_CONNECTED') {
        // Chrome kapandı ya da eklenti koptu: iş sıraya döner, bağlantı gelince sürer.
        this.touch(job, { status: 'queued', attempts: job.attempts - 1, error: '' });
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

  // Görsel ChatGPT'den geldiği gibi, bayt bayt kaydedilir: yeniden kodlama,
  // sıkıştırma ya da boyutlandırma yok. Uzantı gerçek dosya türüne göre seçilir.
  save(job, images) {
    const source = this.store.data.sources.find((s) => s.id === job.sourceId) || { id: 'misc', title: 'misc' };
    const dir = sourceDir(this.settings.outputDir, source);
    fs.mkdirSync(dir, { recursive: true });
    const base = job.file.replace(/\.[a-z0-9]{2,5}$/i, '');
    return images.map((img, i) => {
      const buf = Buffer.from(img.b64, 'base64');
      const name = `${base}${i ? `-alt${i}` : ''}.${sniffExt(buf, img.mime)}`;
      const full = path.join(dir, name);
      fs.writeFileSync(full, buf);
      if (this.settings.cropToAspect && i === 0) {
        try {
          const c = cropCopy(buf, job.aspect);
          if (c) {
            fs.mkdirSync(path.join(dir, 'kirpilmis'), { recursive: true });
            fs.writeFileSync(path.join(dir, 'kirpilmis', `${base}.png`), c);
          }
        } catch {}
      }
      return full;
    });
  }
}

module.exports = { Queue, sourceDir, sniffExt };
