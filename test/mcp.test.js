'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { handleRpc } = require('../src/main/mcp');

function fakeCtx() {
  const calls = [];
  return {
    calls,
    store: { settings: { outputDir: '/tmp/out' }, data: { sources: [] } },
    queue: { jobs: [], status: () => ({ running: false }), setStatus: () => {}, start: () => {}, stop: () => {} },
    sources: {
      addList: (args) => { calls.push(args); return { source: { id: 'src_1' }, added: args.items.length, changed: 0, total: args.items.length }; },
      add: () => ({ id: 'src_2' }),
    },
  };
}

test('initialize advertises tools and echoes protocol version', async () => {
  const r = await handleRpc(fakeCtx(), { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.strictEqual(r.result.protocolVersion, '2025-06-18');
  assert.ok(r.result.capabilities.tools);
  assert.strictEqual(r.result.serverInfo.name, 'promptloom');
});

test('tools/list returns the enqueue tool', async () => {
  const r = await handleRpc(fakeCtx(), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.ok(r.result.tools.some((t) => t.name === 'promptloom_enqueue_prompts'));
});

test('enqueue passes items to sources.addList', async () => {
  const ctx = fakeCtx();
  const r = await handleRpc(ctx, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'promptloom_enqueue_prompts', arguments: { title: 'T', items: [{ prompt: 'p'.repeat(50), file: 'a.jpg' }] } } });
  assert.strictEqual(r.result.structuredContent.added, 1);
  assert.strictEqual(ctx.calls[0].origin, 'claude-code');
});

test('unknown method returns JSON-RPC error', async () => {
  const r = await handleRpc(fakeCtx(), { jsonrpc: '2.0', id: 4, method: 'nope' });
  assert.strictEqual(r.error.code, -32601);
});
