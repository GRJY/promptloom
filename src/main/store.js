'use strict';
// Tek JSON dosyasında tutulan uygulama durumu. Yazmalar atomik (tmp + rename)
// ve kısa bir gecikmeyle toplanır; çıkışta flush() çağrılır.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_TEMPLATE =
  'Create an image. {prompt}\n\nAspect ratio {aspect} ({orientation}).{transparent}';

function defaults(userData) {
  return {
    version: 2,
    settings: {
      outputDir: path.join(require('os').homedir(), 'Pictures', 'Promptloom'),
      pollMinutes: 5,
      jobTimeoutSec: 300,
      maxAttempts: 2,
      cropToAspect: false,
      autoStart: true,
      qualityRetries: 2,
      blurSensitivity: 100,
      minImageSide: 640,
      autoQueue: true,
      workerRunning: false,
      promptTemplate: DEFAULT_TEMPLATE,
      chromePath: '',
      lang: 'tr',
      mcpPort: 47821,
      mcpKey: crypto.randomBytes(18).toString('base64url'),
      collabPort: 47822,
      bridgePort: 47823,
      activeChatgptId: null,
      pausedUntil: 0,
    },
    accounts: [],
    sources: [],
    jobs: [],
    collab: { mode: 'off', host: '', token: '', peers: [] },
  };
}

class Store {
  constructor(userData) {
    this.file = path.join(userData, 'state.json');
    this.userData = userData;
    this.timer = null;
    const base = defaults(userData);
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = { ...base, ...raw, settings: { ...base.settings, ...(raw.settings || {}) } };
      this.data.collab = { ...base.collab, ...(raw.collab || {}) };
    } catch {
      this.data = base;
      // MCP anahtarı gibi üretilen değerler ilk açılışta kalıcı olsun.
      this.flush();
    }
    // Uygulama kapanırken "running" kalmış işler geri kuyruğa döner.
    for (const j of this.data.jobs) if (j.status === 'running') j.status = 'queued';
  }

  get settings() { return this.data.settings; }

  patchSettings(patch) {
    Object.assign(this.data.settings, patch);
    this.save();
    return this.data.settings;
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  flush() {
    clearTimeout(this.timer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  id(prefix) {
    return prefix + '_' + crypto.randomBytes(5).toString('hex');
  }
}

module.exports = { Store, DEFAULT_TEMPLATE };
