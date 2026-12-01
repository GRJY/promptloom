'use strict';
// Komut kutusu. Kullanıcının yazdığı cümle ya bir sıra komutudur ("27'den
// itibaren üret", "başarısızları yeniden dene", "durdur") ya da ChatGPT'ye
// gidecek bir görsel promptudur. Sık komutlar yerelde anlaşılır; anlaşılmayanı
// Claude Code (abonelik) yorumlar.
const claudeCode = require('./claudeCode');

const nums = (s) => String(s).split(/[^\d]+/).filter(Boolean).map(Number);

function parseLocal(text) {
  const t = String(text || '').toLocaleLowerCase('tr').trim();
  if (!t) return null;
  let m;
  if ((m = t.match(/(\d+)\s*(?:[-–]|ile|ila|to)\s*(\d+)/)) && /üret|başla|yap|generate|start|arası/.test(t)) {
    return [{ type: 'range', from: +m[1], to: +m[2] }];
  }
  if ((m = t.match(/(\d+)\s*['’]?\s*(?:den|dan|ten|tan|numaradan|nolu|no'?dan)?\s*(?:itibaren|sonra|başla|başlat|devam|from|onward)/))) {
    return [{ type: 'start_from', n: +m[1] }];
  }
  if ((m = t.match(/(?:sadece|yalnız|yalnızca|only)\s+([\d,\s.ve-]+)/))) {
    return [{ type: 'only', nos: nums(m[1]) }];
  }
  if ((m = t.match(/^([\d,\s.ve]+?)\s*(?:numaralı|nolu|no)?(?:['’]?(?:yi|yı|u|ü|i|ı))?\s*(?:yeniden|tekrar)\s*(?:üret|yap)/))) {
    return [{ type: 'regenerate', nos: nums(m[1]) }];
  }
  if (/(hata|başarısız|failed|bulanık|blurry|çamur).*(yeniden|tekrar|retry)|(yeniden|tekrar|retry).*(hata|başarısız|failed|bulanık|blurry|çamur)/.test(t)) {
    return [{ type: 'retry_failed' }];
  }
  if (/^(durdur|duraklat|dur|bekle|pause|stop)\b/.test(t)) return [{ type: 'pause' }];
  if (/^(başlat|başla|devam( et)?|üret|start|resume|go)\b\.?$/.test(t)) return [{ type: 'start' }];
  return null;
}

// Komut gibi durmayan, betimleyici uzun metin: ChatGPT'ye görsel promptu.
function looksLikeImagePrompt(text) {
  const t = String(text || '').trim();
  if (t.length < 25) return false;
  return !/\b(üret|başlat|durdur|yeniden|tekrar|itibaren|sadece|atla|sil|kuyruk|sıra)\b/i.test(t) || t.length > 140;
}

const SCHEMA = {
  type: 'object',
  properties: {
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['start_from', 'range', 'only', 'regenerate', 'retry_failed', 'skip', 'pause', 'start', 'chatgpt_prompt'] },
          n: { type: 'number' }, from: { type: 'number' }, to: { type: 'number' },
          nos: { type: 'array', items: { type: 'number' } },
          prompt: { type: 'string' },
        },
        required: ['type'],
      },
    },
    reply: { type: 'string' },
  },
  required: ['actions'],
};

async function interpretWithClaude(text, context) {
  const instruction = [
    'You control Promptloom, an app that generates images one by one in the user\'s ChatGPT account from a numbered prompt list.',
    `Current list: "${context.title}", ${context.total} items numbered 1..${context.total}; done: ${context.done}, queued: ${context.queued}, failed: ${context.failed}.`,
    'Translate the user\'s instruction (usually Turkish) into actions:',
    'start_from{n} = generate from item n onward; range{from,to}; only{nos}; regenerate{nos}; retry_failed; skip{nos}; pause; start;',
    'chatgpt_prompt{prompt} = the user wants to send their own image prompt to ChatGPT (put the prompt text verbatim).',
    'reply = one short Turkish sentence saying what will happen. Return only the JSON.',
    `Instruction: ${text}`,
  ].join('\n');
  const out = await new Promise((resolve, reject) => {
    const { execFile } = require('child_process');
    const exe = claudeCode.findClaude();
    if (!exe) return reject(new Error('Claude Code kurulu değil.'));
    const env = { ...process.env }; delete env.ANTHROPIC_API_KEY; delete env.ELECTRON_RUN_AS_NODE;
    execFile(exe, ['-p', instruction, '--output-format', 'json', '--tools', '', '--json-schema', JSON.stringify(SCHEMA)],
      { env, timeout: 90000, maxBuffer: 8 * 1024 * 1024, shell: /\.cmd$/i.test(exe) }, (err, stdout) => (err && !stdout ? reject(err) : resolve(stdout)));
  });
  const res = JSON.parse(out);
  const data = res.structured_output || JSON.parse((String(res.result || '').match(/\{[\s\S]*\}/) || ['{}'])[0]);
  return { actions: Array.isArray(data.actions) ? data.actions : [], reply: data.reply || '' };
}

async function plan(text, context) {
  const local = parseLocal(text);
  if (local) return { actions: local, via: 'local' };
  if (looksLikeImagePrompt(text)) return { actions: [{ type: 'chatgpt_prompt', prompt: String(text).trim() }], via: 'local' };
  try {
    const r = await interpretWithClaude(text, context);
    if (r.actions.length) return { ...r, via: 'claude' };
  } catch {}
  return { actions: [{ type: 'chatgpt_prompt', prompt: String(text).trim() }], via: 'fallback' };
}

module.exports = { parseLocal, looksLikeImagePrompt, plan };
