import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { main, RUN_EXIT, EXIT, requestFromFlags } from '../src/cli.js';
import { createFakeAdapter } from '../src/model/fake.js';
import { tmpDir, fakeRunner } from './_helpers.js';

function io(extra = {}) {
  const out = [];
  const err = [];
  return {
    out,
    err,
    io: {
      env: {},
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      stderrRaw: (s) => err.push(s),
      readStdin: async () => Buffer.from(''),
      noSignals: true,
      ...extra,
    },
  };
}

const result = (extra = {}) => ({
  ok: true, status: 'completed', exitCode: 0, timedOut: false, limitHit: null, stdout: 'hello\n', stderr: '', stdoutTruncated: false, stderrTruncated: false,
  durationMs: 840, language: 'python', image: 'img', runtime: { name: 'docker', version: '28' }, container: 'codecage-x', limits: {}, ...extra,
});

test('run: program file, flags become the request, exit code passes through', async () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'job.py'), 'print("hello")\r\n');
    fs.writeFileSync(path.join(dir, 'data.csv'), 'a,b\n');
    let seen;
    const t = io({ runCode: async (req, opts) => ((seen = { req, opts }), result({ exitCode: 3, ok: false })) });
    const code = await main(['run', path.join(dir, 'job.py'), '--file', path.join(dir, 'data.csv'), '--file', `in/x.csv=${path.join(dir, 'data.csv')}`, '--env', 'MODE=fast', '--timeout', '2.5', '--memory', '128', '--runtime', 'podman', '--no-pull'], t.io);
    assert.equal(code, 3);
    assert.equal(seen.req.language, 'python');
    assert.deepEqual(seen.req.files.map((f) => f.name), ['data.csv', 'in/x.csv']);
    assert.deepEqual(seen.req.env, { MODE: 'fast' });
    assert.deepEqual(seen.req.limits, { timeoutMs: 2500, memoryMb: 128 });
    assert.equal(seen.opts.runtime, 'podman');
    assert.equal(seen.opts.pull, false);
    assert.equal(t.out.join(''), 'hello\n');
    assert.match(t.err.join(''), /codecage: exit 3 in 0\.84 s/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('run: exit codes for timeout, output cap, memory and sandbox errors', async () => {
  const cases = [
    [{ status: 'timeout', exitCode: null, timedOut: true, limitHit: 'time' }, RUN_EXIT.timeout],
    [{ status: 'output_limit', exitCode: null, limitHit: 'output' }, RUN_EXIT.output],
    [{ status: 'memory_limit', exitCode: 137, limitHit: 'memory' }, RUN_EXIT.memory],
    [{ status: 'sandbox_error', exitCode: null, error: 'x' }, RUN_EXIT.error],
  ];
  for (const [r, want] of cases) {
    const t = io({ runCode: async () => result({ ok: false, ...r }) });
    assert.equal(await main(['run', '--code', 'x', '--language', 'sh', '--quiet'], t.io), want, r.status);
  }
  const failing = io({ runCode: async () => { throw new Error('no usable container runtime. docker: not found'); } });
  assert.equal(await main(['run', '--code', 'x', '--language', 'sh'], failing.io), RUN_EXIT.error);
  assert.match(failing.err.join(''), /no usable container runtime/);
});

test('run: escape sequences from the program are filtered unless --raw, --json prints the result', async () => {
  const evil = result({ stdout: 'ok\x1b]0;pwned\x07\x1b[2J\n' });
  const t = io({ runCode: async () => evil });
  await main(['run', '--code', 'x', '--language', 'sh', '--quiet'], t.io);
  assert.equal(t.out.join(''), 'ok]0;pwned[2J\n');
  const raw = io({ runCode: async () => evil });
  await main(['run', '--code', 'x', '--language', 'sh', '--quiet', '--raw'], raw.io);
  assert.equal(raw.out.join(''), evil.stdout);
  const j = io({ runCode: async () => evil });
  await main(['run', '--code', 'x', '--language', 'sh', '--json'], j.io);
  assert.equal(JSON.parse(j.out.join('')).stdout, evil.stdout);
});

test('run: usage errors exit 125 and say how to fix', async () => {
  const t = io({ runCode: async () => result() });
  assert.equal(await main(['run'], t.io), RUN_EXIT.error);
  assert.equal(await main(['run', 'x.rb'], t.io), RUN_EXIT.error);
  assert.equal(await main(['run', '--code', 'x', '--language', 'sh', '--env', 'OPENAI_API_KEY'], t.io), RUN_EXIT.error);
  assert.match(t.err.join(''), /never copies a value from the host environment/);
  assert.equal(await main(['run', '--bogus'], t.io), RUN_EXIT.error);
  assert.equal(await main(['run', '--code', 'x', '--language', 'sh', '--runtime', 'lxc'], t.io), RUN_EXIT.error);
});

test('run: the program and its stdin cannot both come from stdin', async () => {
  await assert.rejects(requestFromFlags(['-'], { stdin: '-', language: 'sh' }, { readStdin: async () => Buffer.from('') }), /cannot both come from stdin/);
  const req = await requestFromFlags(['-'], { language: 'sh' }, { readStdin: async () => Buffer.from('echo hi') });
  assert.equal(req.code, 'echo hi');
});

test('attack: list works without a runtime, the run reports and sets the exit code', async () => {
  const t = io();
  assert.equal(await main(['attack', '--list'], t.io), EXIT.ok);
  assert.match(t.out.join(''), /host-env-key +node +read a planted fake API key/);
  const noRuntime = io({ runner: fakeRunner(() => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }) });
  assert.equal(await main(['attack', '--runtime', 'docker'], noRuntime.io), EXIT.runtime);
  assert.match(noRuntime.err.join(''), /no usable container runtime/);
});

test('doctor: exit 4 and a fix line when no runtime answers', async () => {
  const runner = fakeRunner(() => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; });
  const t = io({ runner });
  assert.equal(await main(['doctor'], t.io), EXIT.runtime);
  const text = t.out.join('');
  assert.match(text, /docker +not found/);
  assert.match(text, /podman +not found/);
  assert.match(text, /fix: install docker/);
  const j = io({ runner });
  await main(['doctor', '--json'], j.io);
  const report = JSON.parse(j.out.join(''));
  assert.equal(report.selected, null);
  assert.equal(report.runtimes.length, 2);
});

test('demo: a fake model writes code, the sandbox runs it', async () => {
  const provider = createFakeAdapter({ responses: [{ language: 'python', code: 'print(sum(range(10)))' }] });
  let ran;
  const t = io({ provider, runCode: async (req) => ((ran = req), result({ stdout: '45\n' })) });
  const code = await main(['demo', 'sum', 'of', '0..9', '--provider', 'fake'], t.io);
  assert.equal(code, EXIT.ok);
  assert.equal(ran.code, 'print(sum(range(10)))');
  assert.match(t.out.join(''), /--- attempt 1, python ---/);
  assert.match(t.out.join(''), /45/);
  assert.match(t.out.join(''), /solved, 1 model call\(s\) to fake/);
});

test('help, version and unknown commands', async () => {
  const t = io();
  assert.equal(await main(['--help'], t.io), EXIT.ok);
  assert.match(t.out.join(''), /codecage run <file\|->/);
  assert.equal(await main(['--version'], t.io), EXIT.ok);
  assert.equal(await main(['nope'], t.io), EXIT.usage);
});
