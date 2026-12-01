'use strict';
// Claude Code CLI köprüsü. Her Claude hesabı kendi CLAUDE_CONFIG_DIR'ini kullanır;
// giriş `claude auth login` ile abonelik (claude.ai) üzerinden yapılır, API anahtarı yok.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const EXES = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];

function findClaude() {
  const home = os.homedir();
  const extra = process.platform === 'win32'
    ? [path.join(home, '.local', 'bin', 'claude.exe'), path.join(process.env.APPDATA || '', 'npm', 'claude.cmd')]
    : [path.join(home, '.local/bin/claude'), path.join(home, '.claude/local/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/usr/bin/claude'];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  // GUI uygulamaları kabuğun PATH'ini almaz; bilinen konumlara da bak.
  for (const p of [...dirs.flatMap((d) => EXES.map((x) => path.join(d, x))), ...extra]) {
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}

function env(configDir) {
  const e = { ...process.env };
  delete e.ELECTRON_RUN_AS_NODE;
  if (configDir) e.CLAUDE_CONFIG_DIR = configDir; else delete e.CLAUDE_CONFIG_DIR;
  // Abonelik girişi kullanılsın: ortamdan sızan API anahtarı önceliği almasın.
  delete e.ANTHROPIC_API_KEY;
  return e;
}

function run(args, { configDir, input, timeout = 120000 } = {}) {
  const exe = findClaude();
  if (!exe) return Promise.reject(Object.assign(new Error('Claude Code (claude) bulunamadı. https://claude.com/claude-code adresinden kur.'), { code: 'NO_CLAUDE' }));
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, { env: env(configDir), timeout, maxBuffer: 32 * 1024 * 1024, shell: /\.cmd$/i.test(exe) }, (err, stdout, stderr) => {
      if (err && !stdout) return reject(new Error((stderr || err.message).trim().slice(0, 600)));
      resolve(stdout);
    });
    if (input != null) { child.stdin.write(input); }
    child.stdin.end();
  });
}

async function authStatus(configDir) {
  try {
    const out = await run(['auth', 'status'], { configDir, timeout: 20000 });
    const s = JSON.parse(out);
    return { installed: true, loggedIn: !!s.loggedIn, method: s.authMethod || '', email: s.email || '', configDir: s.configDirectory || configDir || '' };
  } catch (e) {
    return { installed: e.code !== 'NO_CLAUDE', loggedIn: false, error: e.message };
  }
}

// `claude auth login` tarayıcıyı açar; çıktıyı arayüze aktarırız. Bazı sürümler
// tarayıcıdaki kodun yapıştırılmasını ister: writeLine ile stdin'e yazılır.
function login(configDir, onOutput) {
  const exe = findClaude();
  if (!exe) throw Object.assign(new Error('Claude Code bulunamadı.'), { code: 'NO_CLAUDE' });
  if (configDir) fs.mkdirSync(configDir, { recursive: true });
  const child = spawn(exe, ['auth', 'login'], { env: env(configDir), shell: /\.cmd$/i.test(exe) });
  const emit = (d) => onOutput(String(d));
  child.stdout.on('data', emit);
  child.stderr.on('data', emit);
  return {
    done: new Promise((resolve) => child.on('close', (code) => resolve(code))),
    writeLine: (s) => child.stdin.write(s + '\n'),
    cancel: () => child.kill(),
  };
}

const EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          prompt: { type: 'string' },
          aspect: { type: 'string' },
          transparent: { type: 'boolean' },
          note: { type: 'string' },
        },
        required: ['prompt'],
      },
    },
  },
  required: ['items'],
};

// Bilinen bir JSON biçimi bulunamadığında sayfa metnini Claude'a verip
// görsel promptlarını yapılandırılmış liste olarak çıkartır.
async function extractPrompts(pageText, configDir) {
  const instruction = [
    'The text on stdin is the rendered content of a Claude artifact that lists image-generation prompts.',
    'Extract every image prompt exactly as written (do not shorten, translate or rewrite it).',
    'For each one also return: file (the target file name if the page gives one, else empty),',
    'aspect (e.g. "16:9" or "3840×2160", else empty), transparent (true if a transparent background/PNG alpha is requested), note (where it is used, short).',
    'If a shared style block is said to be appended to every prompt but is not already inside each prompt, append it.',
    'Return only the JSON object.',
  ].join(' ');
  const out = await run(
    ['-p', instruction, '--output-format', 'json', '--tools', '', '--json-schema', JSON.stringify(EXTRACT_SCHEMA)],
    { configDir, input: pageText.slice(0, 350000), timeout: 300000 },
  );
  const res = JSON.parse(out);
  if (res.is_error) throw new Error(String(res.result || 'Claude Code hata döndü').slice(0, 400));
  let data = res.structured_output;
  if (!data) {
    const m = String(res.result || '').match(/\{[\s\S]*\}/);
    data = m ? JSON.parse(m[0]) : { items: [] };
  }
  return Array.isArray(data.items) ? data.items : [];
}

// Uygulamanın MCP sunucusunu bu hesabın Claude Code yapılandırmasına ekler.
async function registerMcp(configDir, port, key) {
  try { await run(['mcp', 'remove', 'promptloom', '-s', 'user'], { configDir, timeout: 20000 }); } catch {}
  await run([
    'mcp', 'add', '--scope', 'user', '--transport', 'http', 'promptloom',
    `http://127.0.0.1:${port}/mcp`, '--header', `X-Promptloom-Key: ${key}`,
  ], { configDir, timeout: 20000 });
  return true;
}

module.exports = { findClaude, authStatus, login, extractPrompts, registerMcp };
