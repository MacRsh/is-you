import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Bank } from '../dist/bank.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'is-you-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function connect(t, dir) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['dist/index.js'],
    env: { ...process.env, IS_YOU_OFFLINE: '1', IS_YOU_DATA_DIR: dir }
  }));
  t.after(() => client.close());
  return client;
}

test('stdio: discovery, prompts, offline mode and input checks', async t => {
  const c = await connect(t, await fixture(t));
  assert.equal(c.getServerVersion().name, 'is-you');
  assert.deepEqual((await c.listTools()).tools.map(tool => tool.name).sort(), ['analyze', 'probe', 'status', 'update']);
  const names = (await c.listPrompts()).prompts.map(p => p.name).sort();
  assert.deepEqual(names, ['analyze', 'check', 'probe', 'status', 'update']);
  for (const name of names) {
    const text = (await c.getPrompt({ name })).messages[0].content.text;
    assert.match(text, name === 'check' ? /probe.*analyze/s : new RegExp(name));
  }
  const call = (name, args = {}) => c.callTool({ name, arguments: args });
  assert.equal((await call('status')).structuredContent.ready, false);
  assert.equal((await call('update')).isError, true);
  const { questions } = (await call('probe')).structuredContent;
  assert.equal(new Set(questions.map(q => q.expected_count)).size, 3);
  const sample = { expected_count: 300, text: '1,2,3' };
  const duplicate = await call('analyze', { answers: [sample, sample] });
  assert.match(duplicate.content[0].text, /Duplicate/);
  assert.equal((await call('analyze', { answers: [] })).isError, true);
});

test('reject invalid detector before activation', async t => {
  const dir = await fixture(t);
  const b = new Bank(dir, false);
  const bytes = zstdCompressSync(Buffer.from('bad'));
  const bundle = {
    schema: 'lmfpd-data-v1', detector_schema: 'shared-detector-v2',
    built_at: new Date().toISOString(), models: [{ id: 'x', family: 'y' }],
    files: { 'shared_detector.bin': {
      bytes: bytes.length, sha256: '0'.repeat(64), parts: ['shared_detector.bin.a.0.zst']
    } }
  };
  t.mock.method(globalThis, 'fetch', async url =>
    url.endsWith('bundle.json') ? Response.json(bundle) : new Response(bytes));
  await assert.rejects(b.update(), /SHA-256/);
  assert.equal(b.status().ready, false);
  await assert.rejects(readFile(join(dir, 'current.json')), { code: 'ENOENT' });
});

test('live install, unchanged bank, failure recovery and offline scoring', {
  skip: process.env.IS_YOU_LIVE !== '1'
}, async t => {
  const dir = await fixture(t);
  const bank = new Bank(dir, false);
  assert.equal(await bank.update(), 'installed');
  assert.equal(await bank.update(), 'unchanged');
  t.mock.method(globalThis, 'fetch', async () => { throw Error('simulated outage'); });
  await assert.rejects(bank.update(), /outage/);
  assert.equal(bank.status().ready, true);
  const c = await connect(t, dir);
  const status = (await c.callTool({ name: 'status', arguments: { list_models: true } })).structuredContent;
  assert.equal(status.models.length, status.model_count);
  // Synthetic samples exercise the scoring path only.
  const answers = [300, 310, 320].map((n, i) => ({
    expected_count: n,
    text: Array.from({ length: n }, (_, j) => 1 + (j * 157 + i * 17) % 355).join(',')
  }));
  const score = async samples => (await c.callTool({
    name: 'analyze', arguments: { answers: samples, top: 3 }
  })).structuredContent;
  assert.equal((await score(answers.slice(0, 1))).decision, 'partial');
  const r = await score(answers);
  assert.equal(r.decision, 'scored');
  assert.equal(r.candidates.length, 3);
  assert.equal(r.bank, status.built_at);
});
