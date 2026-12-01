'use strict';
// GitHub'daki son sürümü denetler. Yalnızca herkese açık release bilgisini okur;
// kullanıcıya ait hiçbir veri gönderilmez. İndirme kullanıcının tarayıcısında olur.
const REPO = 'GRJY/promptloom';

function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}

class Updates {
  constructor({ current, emit }) {
    this.current = current;
    this.emit = emit;
    this.state = { available: false, latest: '', url: `https://github.com/${REPO}/releases/latest`, checkedAt: 0 };
    this.timer = null;
  }

  async check() {
    try {
      const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'Promptloom' },
      });
      if (!r.ok) return this.state;
      const j = await r.json();
      const latest = String(j.tag_name || '').replace(/^v/, '');
      this.state = {
        available: !!latest && newer(latest, this.current),
        latest,
        url: j.html_url || this.state.url,
        checkedAt: Date.now(),
      };
      this.emit('update');
    } catch {}
    return this.state;
  }

  start() {
    setTimeout(() => this.check(), 5000);
    this.timer = setInterval(() => this.check(), 6 * 3600 * 1000);
  }

  stop() { clearInterval(this.timer); }
}

module.exports = { Updates, newer };
