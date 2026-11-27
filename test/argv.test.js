// The hardening flags. These tests are the contract between the flag table in
// src/sandbox/argv.js and the attack suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRunArgs, assertSafeArgs, BOOTSTRAP, FORBIDDEN, RUNTIME_FLAGS } from '../src/sandbox/argv.js';
import { validateRequest } from '../src/sandbox/spec.js';
import { imageRef } from '../src/sandbox/languages.js';

const NAME = 'codecage-0123456789abcdef';

function spec(extra = {}) {
  return validateRequest({ language: 'python', code: 'print(1)', ...extra }, { allowImage: true });
}

function flagValue(args, flag) {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

function allValues(args, flag) {
  const out = [];
  args.forEach((a, i) => {
    if (a === flag) out.push(args[i + 1]);
  });
  return out;
}

test('every hardening flag is present with the default limits', () => {
  const args = buildRunArgs(spec(), { name: NAME });
  assert.equal(args[0], 'run');
  for (const f of ['--rm', '--interactive', '--read-only']) assert.ok(args.includes(f), f);
  assert.equal(flagValue(args, '--network'), 'none');
  assert.equal(flagValue(args, '--name'), NAME);
  assert.equal(flagValue(args, '--label'), 'codecage=1');
  assert.equal(flagValue(args, '--pull'), 'never');
  assert.equal(flagValue(args, '--tmpfs'), '/work:rw,nosuid,nodev,noexec,size=64m,mode=1777');
  assert.equal(flagValue(args, '--workdir'), '/work');
  assert.equal(flagValue(args, '--memory'), '256m');
  assert.equal(flagValue(args, '--memory-swap'), '256m', 'swap equal to memory means no swap');
  assert.equal(flagValue(args, '--cpus'), '1');
  assert.equal(flagValue(args, '--pids-limit'), '64');
  assert.equal(flagValue(args, '--cap-drop'), 'ALL');
  assert.equal(flagValue(args, '--security-opt'), 'no-new-privileges');
  assert.equal(flagValue(args, '--user'), '65534:65534');
  assert.equal(flagValue(args, '--ipc'), 'none');
  assert.deepEqual(allValues(args, '--ulimit'), ['nofile=256:256', 'core=0']);
  assert.equal(flagValue(args, '--log-driver'), 'none');
  assert.equal(flagValue(args, '--entrypoint'), '/bin/sh');
});

test('limits flow into the flags', () => {
  const args = buildRunArgs(spec({ limits: { memoryMb: 512, cpus: 0.5, pids: 16, workDirMb: 8 } }), { name: NAME });
  assert.equal(flagValue(args, '--memory'), '512m');
  assert.equal(flagValue(args, '--memory-swap'), '512m');
  assert.equal(flagValue(args, '--cpus'), '0.5');
  assert.equal(flagValue(args, '--pids-limit'), '16');
  assert.match(flagValue(args, '--tmpfs'), /size=8m/);
});

test('image, bootstrap and command come last, as separate arguments', () => {
  const args = buildRunArgs(spec(), { name: NAME });
  const at = args.indexOf(imageRef('python'));
  assert.ok(at > 0);
  assert.deepEqual(args.slice(at), [imageRef('python'), '-c', BOOTSTRAP, 'codecage', 'python3', '-u', '-B', 'main.py']);
  assert.match(imageRef('python'), /^docker\.io\/library\/python@sha256:[a-f0-9]{64}$/);
});

test('no host mount, privilege or namespace flag is ever emitted', () => {
  const args = buildRunArgs(spec({ env: { MODE: 'x' }, files: [{ name: 'd/a.txt', content: 'x' }] }), { name: NAME, ociRuntime: 'runsc' });
  const flags = args.slice(0, args.indexOf(imageRef('python')));
  for (const f of FORBIDDEN) assert.ok(!flags.some((a) => a === f || a.startsWith(`${f}=`)), f);
  assert.equal(flagValue(args, '--runtime'), 'runsc');
});

test('the environment only ever gets explicit KEY=VALUE pairs', () => {
  const args = buildRunArgs(spec({ env: { MODE: 'fast', EMPTY: '' } }), { name: NAME });
  const envs = allValues(args, '--env');
  assert.deepEqual(envs, ['HOME=/work', 'TMPDIR=/work/tmp', 'LANG=C.UTF-8', 'MODE=fast', 'EMPTY=']);
  for (const e of envs) assert.match(e, /^[A-Z_][A-Z0-9_]*=/);
  assert.ok(!envs.some((e) => /API_KEY|TOKEN|SECRET/.test(e)));
});

test('assertSafeArgs refuses bare env, other networks, extra security options and mounts', () => {
  const base = buildRunArgs(spec(), { name: NAME });
  const image = imageRef('python');
  const insert = (...extra) => {
    const a = [...base];
    a.splice(a.indexOf(image), 0, ...extra);
    return a;
  };
  assert.throws(() => assertSafeArgs(insert('--env', 'OPENAI_API_KEY')), /explicit KEY=VALUE/);
  assert.throws(() => assertSafeArgs(insert('-v', '/:/host')), /refusing/);
  assert.throws(() => assertSafeArgs(insert('--mount', 'type=bind,src=/,dst=/h')), /refusing/);
  assert.throws(() => assertSafeArgs(insert('--privileged')), /refusing/);
  assert.throws(() => assertSafeArgs(insert('--cap-add', 'SYS_ADMIN')), /refusing/);
  assert.throws(() => assertSafeArgs(insert('--security-opt', 'seccomp=unconfined')), /unexpected --security-opt/);
  const net = [...base];
  net[net.indexOf('--network') + 1] = 'host';
  assert.throws(() => assertSafeArgs(net), /network must be none/);
  assert.equal(assertSafeArgs(base), true);
});

test('names, OCI runtimes and images that could act as flags are rejected', () => {
  assert.throws(() => buildRunArgs(spec(), { name: '--privileged' }), /container name/);
  assert.throws(() => buildRunArgs(spec(), { name: 'codecage-xyz' }), /container name/);
  assert.throws(() => buildRunArgs(spec(), { name: NAME, ociRuntime: '--privileged' }), /OCI runtime/);
  assert.throws(() => spec({ image: '--privileged' }), /image must be/);
  assert.throws(() => spec({ image: 'Ubuntu' }), /image must be/);
  assert.throws(() => spec({ image: 'alpine;rm -rf /' }), /image must be/);
  assert.equal(spec({ image: 'ghcr.io/me/py:3.14' }).image, 'ghcr.io/me/py:3.14');
});

test('the bootstrap unpacks from stdin and execs the program with stdin from the payload', () => {
  assert.match(BOOTSTRAP, /tar -x -f -/);
  assert.match(BOOTSTRAP, /exec "\$@" < \/work\/\.codecage\/stdin$/);
  assert.doesNotMatch(BOOTSTRAP, /\$\{?[A-Za-z]/, 'no variable from the environment is expanded');
});

test('podman gets --read-only-tmpfs=false right after --read-only, docker does not', () => {
  const podman = buildRunArgs(spec(), { name: NAME, runtime: 'podman' });
  const at = podman.indexOf('--read-only');
  assert.equal(podman[at + 1], '--read-only-tmpfs=false', 'one argument, a separate false would be read as the image');
  assert.equal(podman.filter((a) => a.startsWith('--read-only-tmpfs')).length, 1);
  assert.deepEqual(RUNTIME_FLAGS.podman, ['--read-only-tmpfs=false']);
  const docker = buildRunArgs(spec(), { name: NAME, runtime: 'docker' });
  assert.ok(!docker.some((a) => a.startsWith('--read-only-tmpfs')), 'docker does not know the flag');
  // everything else is the same on both runtimes
  assert.deepEqual(podman.filter((a) => a !== '--read-only-tmpfs=false'), docker);
  assert.throws(() => buildRunArgs(spec(), { name: NAME, runtime: 'lxc' }), /unknown runtime/);
});

test('assertSafeArgs refuses a writable read only tmpfs on podman', () => {
  const args = buildRunArgs(spec(), { name: NAME, runtime: 'podman' });
  for (const bad of ['--read-only-tmpfs=true', '--read-only-tmpfs']) {
    const a = args.map((x) => (x === '--read-only-tmpfs=false' ? bad : x));
    assert.throws(() => assertSafeArgs(a), /--read-only-tmpfs must be false/, bad);
  }
});
