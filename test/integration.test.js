// Integration tests against a real container runtime. They run when docker
// or podman is ready and skip cleanly otherwise.
//   CODECAGE_INTEGRATION=0  always skip
//   CODECAGE_INTEGRATION=1  a ready runtime is required, the file fails without one (CI)
//   unset                   run if a runtime is ready, skip if not
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { runCode } from '../src/index.js';
import { selectRuntime } from '../src/runtime/detect.js';
import { clientEnv } from '../src/runtime/adapters.js';
import { stopContainer, newContainerName } from '../src/sandbox/execute.js';
import { ensureImage } from '../src/sandbox/images.js';
import { imageRef } from '../src/sandbox/languages.js';
import { run } from '../src/proc.js';

const mode = process.env.CODECAGE_INTEGRATION;
let probe = null;
let reason = null;
if (mode === '0') reason = 'CODECAGE_INTEGRATION=0';
else {
  const { selected, probes } = await selectRuntime({});
  probe = selected;
  if (!probe) reason = `no ready container runtime (${probes.map((p) => `${p.name} ${p.state}`).join(', ')})`;
}
if (mode === '1' && !probe) {
  test('a container runtime is required (CODECAGE_INTEGRATION=1)', () => assert.fail(reason));
}
const skip = probe ? false : reason;
const opts = { timeout: 300_000, skip };
const runIt = (req) => runCode(req, { probe, pull: true });

async function listNames() {
  const r = await run(probe.adapter.bin, probe.adapter.listArgs(), { env: clientEnv(), cwd: os.tmpdir(), timeoutMs: 15_000 });
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

async function isRunning(name) {
  const r = await run(probe.adapter.bin, ['ps', '--filter', 'label=codecage=1', '--format', '{{.Names}}'], { env: clientEnv(), cwd: os.tmpdir(), timeoutMs: 15_000 });
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).includes(name);
}

test('python, node and sh run with stdin and input files', opts, async () => {
  const files = [{ name: 'data/in.txt', content: 'from a file\n' }];
  const py = await runIt({ language: 'python', code: 'import sys\nprint(sys.stdin.read().strip(), open("data/in.txt").read().strip())', stdin: 'from stdin', files });
  assert.equal(py.status, 'completed', py.stderr);
  assert.equal(py.stdout, 'from stdin from a file\n');
  const node = await runIt({ language: 'node', code: 'const fs = require("node:fs"); console.log(fs.readFileSync(0, "utf8").trim(), fs.readFileSync("data/in.txt", "utf8").trim())', stdin: 'from stdin', files });
  assert.equal(node.stdout, 'from stdin from a file\n', node.stderr);
  const sh = await runIt({ language: 'sh', code: 'read x\r\necho "$x" "$(cat data/in.txt)" "$HOME" "$(id -u)"\r\n', stdin: 'from stdin\n', files });
  assert.equal(sh.stdout, 'from stdin from a file /work 65534\n', sh.stderr);
});

test('the exit code passes through and --env values arrive, host env does not', opts, async () => {
  process.env.CODECAGE_TEST_HOST_SECRET = 'host-secret-value';
  try {
    const r = await runIt({ language: 'sh', code: 'echo "$MODE ${CODECAGE_TEST_HOST_SECRET:-absent}"; exit 7', env: { MODE: 'explicit' } });
    assert.equal(r.status, 'completed');
    assert.equal(r.exitCode, 7);
    assert.equal(r.stdout, 'explicit absent\n');
  } finally {
    delete process.env.CODECAGE_TEST_HOST_SECRET;
  }
});

test('timeout kills and removes the container, not only the client', opts, async () => {
  const r = await runIt({ language: 'python', code: 'while True:\n    pass\n', limits: { timeoutMs: 2000 } });
  assert.equal(r.status, 'timeout');
  assert.equal(r.timedOut, true);
  assert.ok(r.durationMs < 15_000, `stopped after ${r.durationMs} ms`);
  let names = await listNames();
  for (let i = 0; i < 20 && names.includes(r.container); i++) {
    await new Promise((res) => setTimeout(res, 250));
    names = await listNames();
  }
  assert.ok(!names.includes(r.container), `${r.container} must be gone`);
});

test('killing only the client leaves the container running, which is why codecage stops it by name', opts, async (t) => {
  await ensureImage(probe.adapter, imageRef('sh'), { pull: true });
  const name = newContainerName();
  const args = ['run', '--rm', '--name', name, '--label', 'codecage=1', '--network', 'none', '--pull', 'never', imageRef('sh'), 'sleep', '60'];
  const client = spawn(probe.adapter.bin, args, { env: clientEnv(), cwd: os.tmpdir(), stdio: 'ignore', shell: false });
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      await new Promise((res) => setTimeout(res, 250));
      up = await isRunning(name);
    }
    assert.ok(up, 'the container started');
    client.kill('SIGKILL');
    await new Promise((res) => setTimeout(res, 1500));
    const stillRunning = await isRunning(name);
    t.diagnostic(`after killing the ${probe.name} client the container is ${stillRunning ? 'still running' : 'gone'}`);
    if (probe.name === 'docker') assert.equal(stillRunning, true, 'docker keeps the container after the client is killed');
  } finally {
    await stopContainer(probe.adapter, name);
  }
  assert.ok(!(await isRunning(name)), 'kill plus rm -f by name removes it');
});

test('the output cap stops a flood and the memory limit stops a bomb', opts, async () => {
  const flood = await runIt({ language: 'node', code: 'for (;;) process.stdout.write("x".repeat(65536));', limits: { outputBytes: 4096, timeoutMs: 20_000 } });
  assert.equal(flood.status, 'output_limit');
  assert.equal(flood.stdout.length, 4096);
  const bomb = await runIt({ language: 'python', code: 'a = []\nwhile True:\n    a.append(b"x" * (16 << 20))\n', limits: { memoryMb: 64, workDirMb: 4, timeoutMs: 30_000 } });
  assert.equal(bomb.status, 'memory_limit', `${bomb.status} ${bomb.stderr}`);
  assert.equal(bomb.limitHit, 'memory');
});

test('a missing image with pulling off is a clear error', opts, async () => {
  await assert.rejects(
    runCode({ language: 'sh', code: 'true', image: 'docker.io/library/alpine@sha256:0000000000000000000000000000000000000000000000000000000000000000' }, { probe, pull: false }),
    /not present and pulling is off/,
  );
});
