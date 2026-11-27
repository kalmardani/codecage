// The run loop with a fake runtime client. The point of these tests is the
// stop path: when time or output runs out, the CONTAINER is killed and
// removed through the runtime by name, not only the client process.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { execute, activeContainers } from '../src/sandbox/execute.js';
import { validateRequest } from '../src/sandbox/spec.js';
import { readTar } from '../src/sandbox/tar.js';
import { createAdapter } from '../src/runtime/adapters.js';
import { fakeSpawn, fakeRunner } from './_helpers.js';

const adapter = createAdapter('docker', {});
const NAME = 'codecage-00000000000000aa';

function spec(limits = {}) {
  const s = validateRequest({ language: 'python', code: 'print("hi")', stdin: 'in' });
  Object.assign(s.limits, limits);
  return s;
}

test('a normal run streams the tar on stdin and returns the program output', async () => {
  let payload;
  const { spawnImpl, calls } = fakeSpawn((child, stdin) => {
    payload = stdin;
    child.stdout.write('hi\n');
    child.stderr.write('warn\n');
    child.finish(0);
  });
  const runner = fakeRunner();
  const r = await execute(spec(), { adapter, spawnImpl, runner, name: NAME, env: { PATH: '/bin', OPENAI_API_KEY: 'sk-planted' }, runtimeVersion: '28' });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'completed');
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, 'hi\n');
  assert.equal(r.stderr, 'warn\n');
  assert.equal(r.container, NAME);
  assert.deepEqual(r.runtime, { name: 'docker', version: '28' });
  const c = calls[0];
  assert.equal(c.cmd, 'docker');
  assert.equal(c.args[0], 'run');
  assert.equal(c.opts.shell, false);
  assert.equal(c.opts.cwd, os.tmpdir());
  assert.equal(c.opts.env.OPENAI_API_KEY, undefined, 'the planted key never reaches the client');
  assert.equal(c.opts.env.PATH, '/bin');
  assert.deepEqual(readTar(payload).map((e) => e.name), ['.codecage/', '.codecage/stdin', 'tmp/', 'main.py']);
  assert.equal(runner.calls.length, 0, 'no kill or rm after a clean exit, --rm removes the container');
  assert.deepEqual(activeContainers(), []);
});

test('timeout: kill and rm -f the container by name, then reap, then report a timeout', async () => {
  const { spawnImpl, calls } = fakeSpawn(() => {}); // never finishes by itself
  const runner = fakeRunner((cmd, args) => {
    // the runtime stops the container, so the attached client exits with 137
    if (args[0] === 'kill') setImmediate(() => calls[0].child.finish(137));
    return { code: 0 };
  });
  const r = await execute(spec({ timeoutMs: 50 }), { adapter, spawnImpl, runner, name: NAME, env: {} });
  assert.equal(r.status, 'timeout');
  assert.equal(r.timedOut, true);
  assert.equal(r.limitHit, 'time');
  assert.equal(r.exitCode, null);
  assert.deepEqual(runner.calls.map((c) => c.args), [['kill', NAME], ['rm', '-f', NAME], ['rm', '-f', NAME]]);
  assert.equal(calls[0].child.killed, false, 'the client exited by itself once the container was killed');
  assert.deepEqual(activeContainers(), []);
});

test('timeout before the container exists: the client is killed after the grace period and the reap removes a late container', async () => {
  const { spawnImpl, calls } = fakeSpawn(() => {});
  const runner = fakeRunner((cmd, args) => (args[0] === 'kill' || args[0] === 'rm' ? { code: 1, stderr: `Error: No such container: ${NAME}` } : {}));
  const r = await execute(spec({ timeoutMs: 30 }), { adapter, spawnImpl, runner, name: NAME, env: {}, clientGraceMs: 20 });
  assert.equal(r.status, 'timeout');
  assert.equal(calls[0].child.killed, 'SIGKILL');
  assert.deepEqual(runner.calls.map((c) => c.args), [['kill', NAME], ['rm', '-f', NAME], ['rm', '-f', NAME]]);
});

test('output cap: the stream is cut at the cap and the container is stopped', async () => {
  const { spawnImpl, calls } = fakeSpawn((child) => {
    child.stdout.write(Buffer.alloc(3000, 'x'));
  });
  const runner = fakeRunner((cmd, args) => {
    if (args[0] === 'kill') setImmediate(() => calls[0].child.finish(137));
    return {};
  });
  const r = await execute(spec({ outputBytes: 1024 }), { adapter, spawnImpl, runner, name: NAME, env: {} });
  assert.equal(r.status, 'output_limit');
  assert.equal(r.limitHit, 'output');
  assert.equal(r.stdout.length, 1024);
  assert.equal(r.stdoutTruncated, true);
  assert.deepEqual(runner.calls[0].args, ['kill', NAME]);
});

test('a runtime error (exit 125) is a sandbox error and the name is reaped', async () => {
  const { spawnImpl } = fakeSpawn((child) => {
    child.stderr.write('docker: Error response from daemon: No such image: x.\n');
    child.finish(125);
  });
  const runner = fakeRunner();
  const r = await execute(spec(), { adapter, spawnImpl, runner, name: NAME, env: {} });
  assert.equal(r.status, 'sandbox_error');
  assert.match(r.error, /No such image/);
  assert.deepEqual(runner.calls.map((c) => c.args), [['rm', '-f', NAME]]);
});

test('memory kill (137 without a codecage stop) is reported as the memory limit', async () => {
  const { spawnImpl } = fakeSpawn((child) => child.finish(137));
  const r = await execute(spec(), { adapter, spawnImpl, runner: fakeRunner(), name: NAME, env: {} });
  assert.equal(r.status, 'memory_limit');
  assert.equal(r.exitCode, 137);
});

test('a missing runtime binary is a sandbox error, not a crash', async () => {
  const throwing = () => {
    throw new Error('spawn EINVAL');
  };
  const r = await execute(spec(), { adapter, spawnImpl: throwing, runner: fakeRunner(), name: NAME, env: {} });
  assert.equal(r.status, 'sandbox_error');
  assert.match(r.error, /EINVAL/);
  const { spawnImpl } = fakeSpawn(() => {});
  const p = execute(spec(), { adapter, spawnImpl: (...a) => {
    const child = spawnImpl(...a);
    setImmediate(() => child.emit('error', Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' })));
    return child;
  }, runner: fakeRunner(), name: NAME, env: {} });
  const r2 = await p;
  assert.equal(r2.status, 'sandbox_error');
  assert.match(r2.error, /docker was not found on PATH/);
});

test('the podman adapter passes its runtime flag to the run', async () => {
  const { spawnImpl, calls } = fakeSpawn((child) => child.finish(0));
  await execute(spec(), { adapter: createAdapter('podman', {}), spawnImpl, runner: fakeRunner(), name: NAME, env: {} });
  assert.equal(calls[0].cmd, 'podman');
  assert.ok(calls[0].args.includes('--read-only-tmpfs=false'));
  const d = fakeSpawn((child) => child.finish(0));
  await execute(spec(), { adapter, spawnImpl: d.spawnImpl, runner: fakeRunner(), name: NAME, env: {} });
  assert.ok(!d.calls[0].args.some((a) => a.startsWith('--read-only-tmpfs')));
});
