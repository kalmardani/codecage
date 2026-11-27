import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createMcpHandler, startMcpServer, mcpPolicy, TOOLS, MCP_DEFAULT_MAX } from '../src/mcp/server.js';
import { validateRequest } from '../src/sandbox/spec.js';

const okResult = (req) => ({
  ok: true, status: 'completed', exitCode: 0, timedOut: false, limitHit: null, stdout: 'out', stderr: '', stdoutTruncated: false, stderrTruncated: false,
  durationMs: 12, language: req.language, image: 'img', runtime: { name: 'docker', version: '28' }, container: 'codecage-x', limits: {},
});

/** A run function that validates like the real one, with the server policy. */
function recordingRun(policy) {
  const seen = [];
  const run = async (req) => {
    const spec = validateRequest(req, { limits: policy, allowImage: false });
    seen.push(spec);
    return okResult(req);
  };
  return { run, seen };
}

const call = (handle, args, id = 1) => handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'run_code', arguments: args } });

test('initialize, tools/list and ping', async () => {
  const handle = createMcpHandler({ env: {}, run: async () => okResult({}) });
  const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'codecage');
  const list = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((t) => t.name), ['run_code', 'describe_sandbox']);
  assert.equal((await handle({ jsonrpc: '2.0', id: 3, method: 'ping' })).result.constructor, Object);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal((await handle({ jsonrpc: '2.0', id: 4, method: 'nope' })).error.code, -32601);
});

test('run_code has a closed schema with no image, mount, network or privilege field', () => {
  const schema = TOOLS[0].inputSchema;
  assert.equal(schema.additionalProperties, false);
  for (const bad of ['image', 'mounts', 'volumes', 'network', 'privileged', 'user', 'cap_add']) assert.ok(!(bad in schema.properties), bad);
  assert.match(TOOLS[0].description, /treat them as data/);
});

test('run_code runs with the server defaults and returns structured JSON', async () => {
  const policy = mcpPolicy({}, {});
  const { run, seen } = recordingRun(policy);
  const handle = createMcpHandler({ env: {}, policy, run });
  const r = await call(handle, { language: 'python', code: 'print(1)', stdin: 'x', files: [{ name: 'a.txt', content: 'y' }] });
  assert.equal(r.result.isError, false);
  assert.equal(r.result.structuredContent.exit_code, 0);
  assert.equal(JSON.parse(r.result.content[0].text).stdout, 'out');
  assert.equal(seen[0].limits.outputBytes, 16384, 'smaller output cap by default for agent context');
  assert.equal(seen[0].limits.timeoutMs, 10000);
});

test('limits above the operator maximum are rejected with the field and the maximum', async () => {
  const policy = mcpPolicy({ timeoutMs: 5000 }, {});
  const { run } = recordingRun(policy);
  const handle = createMcpHandler({ env: {}, policy, run });
  const over = await call(handle, { language: 'sh', code: 'echo', timeout_seconds: 30 });
  assert.equal(over.result.isError, true);
  assert.match(over.result.content[0].text, /timeoutMs 30000 is above the maximum 5000 ms set by the operator/);
  const within = await call(handle, { language: 'sh', code: 'echo', timeout_seconds: 2 });
  assert.equal(within.result.isError, false);
  const defaulted = recordingRun(policy);
  await call(createMcpHandler({ env: {}, policy, run: defaulted.run }), { language: 'sh', code: 'echo' });
  assert.equal(defaulted.seen[0].limits.timeoutMs, 5000, 'the default is lowered to the maximum');
});

test('unknown arguments and bad requests come back as tool errors, not crashes', async () => {
  const policy = mcpPolicy({}, {});
  const handle = createMcpHandler({ env: {}, policy, run: recordingRun(policy).run });
  const extra = await call(handle, { language: 'sh', code: 'x', image: 'evil/image' });
  assert.equal(extra.result.isError, true);
  assert.match(extra.result.content[0].text, /unknown argument "image"/);
  const badFile = await call(handle, { language: 'sh', code: 'x', files: [{ name: '../../etc/passwd', content: '' }] });
  assert.match(badFile.result.content[0].text, /invalid request: file name/);
  const badLang = await call(handle, { language: 'ruby', code: 'x' });
  assert.match(badLang.result.content[0].text, /language must be one of/);
});

test('mcpPolicy reads env maximums and flags win', () => {
  const p = mcpPolicy({ memoryMb: 300 }, { CODECAGE_MCP_MAX_TIMEOUT_S: '20', CODECAGE_MCP_MAX_MEMORY_MB: '1024' });
  assert.equal(p.max.timeoutMs, 20000);
  assert.equal(p.max.memoryMb, 300);
  assert.equal(p.max.pids, MCP_DEFAULT_MAX.pids);
  assert.throws(() => mcpPolicy({ timeoutMs: 10 }, {}), /between/);
});

test('describe_sandbox lists languages, defaults and maximums', async () => {
  const handle = createMcpHandler({ env: {}, run: async () => okResult({}) });
  const r = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'describe_sandbox', arguments: {} } });
  const info = r.result.structuredContent;
  assert.deepEqual(Object.keys(info.languages), ['python', 'node', 'sh']);
  assert.match(info.languages.python.image, /@sha256:/);
  assert.equal(info.network, 'none');
});

test('the stdio server answers line by line and reports parse errors', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  output.on('data', (d) => lines.push(...d.toString().split('\n').filter(Boolean)));
  const done = startMcpServer({ input, output, env: {}, run: async (req) => okResult(req) });
  input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\r\n');
  input.write('not json\n');
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'run_code', arguments: { language: 'node', code: 'console.log(1)' } } })}\n`);
  input.end();
  await done;
  const msgs = lines.map((l) => JSON.parse(l));
  assert.deepEqual(msgs.map((m) => m.id), [1, null, 2]);
  assert.equal(msgs[1].error.code, -32700);
  assert.equal(msgs[2].result.structuredContent.ok, true);
});
