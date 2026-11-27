// Runtime detection with recorded info outputs. One case per row of
// "Decision table, runtime readiness" in DEVELOPER.md, plus selection order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { assessDockerInfo, assessPodmanInfo, decideState, probeRuntime, selectRuntime, RuntimeUnavailableError } from '../src/runtime/detect.js';
import { clientEnv, createAdapter } from '../src/runtime/adapters.js';
import { fakeRunner, DOCKER_INFO_READY } from './_helpers.js';

const PODMAN_ROOTLESS_V2 = {
  version: { Version: '5.4.2' },
  host: { os: 'linux', cgroupVersion: 'v2', cgroupControllers: ['cpu', 'io', 'memory', 'pids'], security: { rootless: true, seccompEnabled: true }, ociRuntime: { name: 'crun' }, hostname: 'box' },
};

test('docker info of a normal Linux host is ready', () => {
  const a = assessDockerInfo(DOCKER_INFO_READY);
  assert.deepEqual(a.limits, { memory: true, swap: true, pids: true, cpu: true });
  assert.equal(a.osType, 'linux');
  assert.equal(a.seccomp, true);
  assert.equal(a.rootless, false);
  assert.equal(decideState({ found: true, reachable: true, ...a }), 'ready');
});

test('docker without swap accounting is not used (fail closed)', () => {
  const a = assessDockerInfo({ ...DOCKER_INFO_READY, SwapLimit: false, CgroupVersion: '1' });
  assert.equal(decideState({ found: true, reachable: true, ...a }), 'limits_unenforced');
  assert.ok(a.warnings.includes('cgroup v1 host'));
  const missing = assessDockerInfo({ ServerVersion: '1', OSType: 'linux' });
  assert.equal(decideState({ found: true, reachable: true, ...missing }), 'limits_unenforced', 'unknown counts as not enforced');
});

test('docker in Windows container mode is the wrong OS', () => {
  const a = assessDockerInfo({ ...DOCKER_INFO_READY, OSType: 'windows' });
  assert.equal(decideState({ found: true, reachable: true, ...a }), 'wrong_os');
});

test('an unconfined default seccomp profile is reported', () => {
  const a = assessDockerInfo({ ...DOCKER_INFO_READY, SecurityOptions: ['name=seccomp,profile=unconfined', 'name=rootless'] });
  assert.equal(a.seccomp, false);
  assert.equal(a.rootless, true);
  assert.ok(a.warnings.some((w) => /unconfined/.test(w)));
});

test('podman: rootless on cgroup v2 with delegated controllers is ready, on cgroup v1 it is not', () => {
  const a = assessPodmanInfo(PODMAN_ROOTLESS_V2);
  assert.equal(decideState({ found: true, reachable: true, ...a }), 'ready');
  assert.equal(a.version, '5.4.2');
  const noPids = assessPodmanInfo({ ...PODMAN_ROOTLESS_V2, host: { ...PODMAN_ROOTLESS_V2.host, cgroupControllers: ['memory'] } });
  assert.equal(decideState({ found: true, reachable: true, ...noPids }), 'limits_unenforced');
  const v1 = assessPodmanInfo({ ...PODMAN_ROOTLESS_V2, host: { ...PODMAN_ROOTLESS_V2.host, cgroupVersion: 'v1' } });
  assert.equal(decideState({ found: true, reachable: true, ...v1 }), 'limits_unenforced');
  const v1root = assessPodmanInfo({ ...PODMAN_ROOTLESS_V2, host: { ...PODMAN_ROOTLESS_V2.host, cgroupVersion: 'v1', security: { rootless: false, seccompEnabled: true } } });
  assert.equal(decideState({ found: true, reachable: true, ...v1root }), 'ready');
});

test('readiness rows 1 and 2, not found and not running', () => {
  assert.equal(decideState({ found: false }), 'not_found');
  assert.equal(decideState({ found: true, reachable: false }), 'not_running');
});

test('probeRuntime runs only --version and info, with the client env allowlist', async () => {
  const runner = fakeRunner((cmd, args) => (args[0] === '--version' ? { stdout: 'Docker version 28.5.1\n' } : { stdout: JSON.stringify(DOCKER_INFO_READY) }));
  const p = await probeRuntime('docker', { runner, env: { PATH: '/bin', OPENAI_API_KEY: 'sk-secret', DOCKER_HOST: 'unix:///x.sock' } });
  assert.equal(p.state, 'ready');
  assert.equal(p.version, '28.5.1');
  assert.deepEqual(runner.calls.map((c) => c.args), [['--version'], ['info', '--format', '{{json .}}']]);
  for (const c of runner.calls) {
    assert.equal(c.opts.env.OPENAI_API_KEY, undefined);
    assert.equal(c.opts.env.DOCKER_HOST, 'unix:///x.sock');
  }
});

test('probeRuntime reports a daemon that does not answer', async () => {
  const runner = fakeRunner((cmd, args) =>
    args[0] === '--version' ? { stdout: 'Docker version 28\n' } : { code: 1, stdout: JSON.stringify({ ServerErrors: ['Cannot connect to the Docker daemon at unix:///var/run/docker.sock'] }) },
  );
  const p = await probeRuntime('docker', { runner, env: {} });
  assert.equal(p.state, 'not_running');
  assert.match(p.detail, /Cannot connect/);
  assert.match(p.fix, /start the docker daemon/);
});

test('selection: docker first, podman second, first ready wins; explicit name probes only that one', async () => {
  const answer = (cmd, args) => {
    if (cmd === 'docker') {
      const e = new Error('spawn docker ENOENT');
      e.code = 'ENOENT';
      throw e;
    }
    return args[0] === '--version' ? { stdout: 'podman version 5.4.2\n' } : { stdout: JSON.stringify(PODMAN_ROOTLESS_V2) };
  };
  const auto = await selectRuntime({ runner: fakeRunner(answer), env: {} });
  assert.equal(auto.selected.name, 'podman');
  assert.deepEqual(auto.probes.map((p) => p.state), ['not_found', 'ready']);
  const only = await selectRuntime({ runtime: 'docker', runner: fakeRunner(answer), env: {} });
  assert.equal(only.selected, null);
  assert.equal(only.probes.length, 1);
  const err = new RuntimeUnavailableError(only.probes);
  assert.match(err.message, /docker: not found .*fix: install docker/);
  await assert.rejects(selectRuntime({ runtime: 'lxc', env: {} }), /unknown runtime/);
});

test('the client env allowlist keeps runtime settings and drops secrets, case insensitive', () => {
  const env = clientEnv({ Path: 'C:\\bin', OPENAI_API_KEY: 'x', AWS_SECRET_ACCESS_KEY: 'y', GITHUB_TOKEN: 'z', DOCKER_CONTEXT: 'ctx', XDG_RUNTIME_DIR: '/run/user/1', NPM_TOKEN: 'n', HOME: '/home/u' });
  assert.deepEqual(Object.keys(env).sort(), ['DOCKER_CONTEXT', 'HOME', 'Path', 'XDG_RUNTIME_DIR']);
});

test('adapters: same verbs, podman reads info as json, bin override', () => {
  const d = createAdapter('docker', {});
  const p = createAdapter('podman', { CODECAGE_PODMAN_BIN: '/opt/podman/bin/podman' });
  assert.deepEqual(d.killArgs('n'), ['kill', 'n']);
  assert.deepEqual(d.removeArgs('n'), ['rm', '-f', 'n']);
  assert.deepEqual(p.infoArgs(), ['info', '--format', 'json']);
  assert.equal(p.bin, '/opt/podman/bin/podman');
  assert.throws(() => createAdapter('lxc'), /unknown runtime/);
});
