'use strict';
// Claude Code köprüsü: 127.0.0.1 üzerinde küçük bir MCP sunucusu (Streamable HTTP,
// yalnızca JSON yanıt). Claude Code oturumu kendi Artifact aracıyla okuduğu
// promptları buraya gönderir; uygulama kuyruğa alır ve ChatGPT'de üretir.
const http = require('http');
const crypto = require('crypto');

const VERSION = require('../../package.json').version;

const INSTRUCTIONS = [
  'Promptloom generates images in the user\'s own ChatGPT account from prompt lists and saves them to a folder.',
  'When the user shares a claude.ai artifact that lists image prompts, read the artifact (and its data files such as prompts.json) with your Artifact tool,',
  'then call promptloom_enqueue_prompts with every prompt verbatim, its target file name and aspect ratio.',
  'Alternatively call promptloom_watch_artifact to let the app keep listening to the artifact for new prompts.',
].join(' ');

const TOOLS = [
  {
    name: 'promptloom_enqueue_prompts',
    description: 'Queue image prompts for generation in the user\'s ChatGPT account. Items with the same file name in the same list are updated, not duplicated. Pass prompts verbatim.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'List / project title; becomes the output sub-folder name.' },
        artifact_url: { type: 'string', description: 'claude.ai artifact URL the prompts came from, if any. Re-sending the same URL updates that list.' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              file: { type: 'string', description: 'Target file name, e.g. hero-sky-dawn.jpg' },
              prompt: { type: 'string', description: 'Full image prompt (min 40 chars).' },
              aspect: { type: 'string', description: 'Aspect ratio or size, e.g. "16:9" or "3840×2160 (16:9)".' },
              transparent: { type: 'boolean', description: 'True for a transparent PNG background.' },
              note: { type: 'string', description: 'Where the image is used.' },
            },
            required: ['prompt'],
          },
        },
      },
      required: ['title', 'items'],
    },
  },
  {
    name: 'promptloom_watch_artifact',
    description: 'Add a claude.ai artifact URL as a watched source. The app opens it with the connected Claude account, extracts its image prompts and re-checks it periodically for new ones.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' }, listen: { type: 'boolean', default: true } }, required: ['url'] },
  },
  {
    name: 'promptloom_status',
    description: 'Progress per source (done / queued / failed), worker state and output folder.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'promptloom_list_jobs',
    description: 'List jobs, optionally filtered by source id and status (pending, queued, running, done, failed, skipped, changed, remote).',
    inputSchema: { type: 'object', properties: { source_id: { type: 'string' }, status: { type: 'string' }, limit: { type: 'number' } } },
  },
  {
    name: 'promptloom_requeue',
    description: 'Put jobs back into the queue (e.g. failed or changed ones) by id.',
    inputSchema: { type: 'object', properties: { job_ids: { type: 'array', items: { type: 'string' } } }, required: ['job_ids'] },
  },
  {
    name: 'promptloom_worker',
    description: 'Start or pause the ChatGPT worker.',
    inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['start', 'pause'] } }, required: ['action'] },
  },
];

function summary(ctx) {
  const { store, queue } = ctx;
  return {
    worker: queue.status(),
    outputDir: store.settings.outputDir,
    sources: store.data.sources.map((s) => {
      const js = queue.jobs.filter((j) => j.sourceId === s.id);
      const c = (st) => js.filter((j) => j.status === st).length;
      return { id: s.id, title: s.title, url: s.url, listen: s.listen, total: js.length, done: c('done'), queued: c('queued') + c('running'), failed: c('failed'), lastError: s.lastError };
    }),
  };
}

async function callTool(ctx, name, args = {}) {
  const { sources, queue } = ctx;
  switch (name) {
    case 'promptloom_enqueue_prompts': {
      const r = sources.addList({ title: args.title, url: args.artifact_url || '', items: args.items, origin: 'claude-code' });
      return { source_id: r.source.id, added: r.added, changed: r.changed, total: r.total, worker_running: queue.status().running };
    }
    case 'promptloom_watch_artifact': {
      const s = sources.add({ url: args.url, listen: args.listen !== false, origin: 'claude-code' });
      return { source_id: s.id, note: 'Reading the artifact in the background; call promptloom_status in a minute.' };
    }
    case 'promptloom_status': return summary(ctx);
    case 'promptloom_list_jobs': {
      const list = queue.jobs
        .filter((j) => (!args.source_id || j.sourceId === args.source_id) && (!args.status || j.status === args.status))
        .slice(0, Math.min(500, args.limit || 100))
        .map(({ id, sourceId, no, file, status, error, output }) => ({ id, sourceId, no, file, status, error, output }));
      return { jobs: list };
    }
    case 'promptloom_requeue': queue.setStatus(args.job_ids || [], 'queued'); return { ok: true };
    case 'promptloom_worker': if (args.action === 'start') queue.start(); else queue.stop(); return queue.status();
    default: throw Object.assign(new Error('Unknown tool: ' + name), { rpc: -32602 });
  }
}

async function handleRpc(ctx, msg) {
  const { id, method, params } = msg;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    switch (method) {
      case 'initialize':
        return ok({
          protocolVersion: params?.protocolVersion || '2025-06-18',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'promptloom', version: VERSION },
          instructions: INSTRUCTIONS,
        });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': {
        try {
          const data = await callTool(ctx, params?.name, params?.arguments || {});
          return ok({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data });
        } catch (e) {
          if (e.rpc) return fail(e.rpc, e.message);
          return ok({ content: [{ type: 'text', text: e.message }], isError: true });
        }
      }
      default:
        return fail(-32601, 'Method not found: ' + method);
    }
  } catch (e) {
    return fail(-32603, e.message);
  }
}

function startMcp(ctx) {
  const { store } = ctx;
  const keyOk = (h) => {
    const a = crypto.createHash('sha256').update(String(h || '')).digest();
    const b = crypto.createHash('sha256').update(store.settings.mcpKey).digest();
    return crypto.timingSafeEqual(a, b);
  };
  const server = http.createServer(async (req, res) => {
    // Tarayıcı kaynaklı istekleri (DNS rebinding / CSRF) reddet.
    const origin = req.headers.origin;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) { res.writeHead(403); return res.end(); }
    if (!req.url.startsWith('/mcp')) { res.writeHead(404); return res.end(); }
    if (!keyOk(req.headers['x-promptloom-key'])) { res.writeHead(401); return res.end(); }
    if (req.method === 'GET') { res.writeHead(405, { allow: 'POST, DELETE' }); return res.end(); }
    if (req.method === 'DELETE') { res.writeHead(200); return res.end(); }
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    let raw = '';
    for await (const c of req) { raw += c; if (raw.length > 30e6) { res.writeHead(413); return res.end(); } }
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400); return res.end(); }
    const msgs = Array.isArray(body) ? body : [body];
    const replies = [];
    for (const m of msgs) if (m && m.method && m.id !== undefined && m.id !== null) replies.push(await handleRpc(ctx, m));
    if (!replies.length) { res.writeHead(202); return res.end(); }
    const headers = { 'content-type': 'application/json' };
    if (msgs.some((m) => m.method === 'initialize')) headers['mcp-session-id'] = crypto.randomUUID();
    res.writeHead(200, headers);
    res.end(JSON.stringify(Array.isArray(body) ? replies : replies[0]));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(store.settings.mcpPort, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { startMcp, handleRpc, TOOLS };
