// Runtime detection and the readiness gate. The info parsing is pure so it can
// be tested with recorded outputs; probing runs the client through the runner.
// The states and their order follow "Decision table, runtime readiness" in
// DEVELOPER.md. A runtime that cannot prove it enforces memory, swap, pids
// and cpu limits is not used: the run fails closed.
import os from 'node:os';
import { createAdapter, clientEnv, RUNTIME_NAMES } from './adapters.js';
import { defaultRunner } from '../proc.js';

export const FIX = {
  not_found: (n) => `install ${n}, or point CODECAGE_${n.toUpperCase()}_BIN at its client`,
  not_running: (n) => (n === 'docker' ? 'start the docker daemon (or Docker Desktop) and check "docker info"' : 'start the podman service or machine ("podman machine start") and check "podman info"'),
  wrong_os: (n) => `switch ${n} to Linux containers`,
  limits_unenforced: (n) =>
    n === 'podman'
      ? 'use cgroup v2 with the memory, pids and cpu controllers delegated to your user, or run podman as root'
      : 'enable cgroup memory and swap accounting (cgroup v2 does this by default)',
};

const tri = (v) => (v === true ? true : v === false ? false : 'unknown');

/** Read `docker info --format '{{json .}}'`. */
export function assessDockerInfo(info) {
  const sec = Array.isArray(info.SecurityOptions) ? info.SecurityOptions.map(String) : [];
  const seccompOpt = sec.find((s) => s.startsWith('name=seccomp'));
  const limits = {
    memory: tri(info.MemoryLimit),
    swap: tri(info.SwapLimit),
    pids: tri(info.PidsLimit),
    cpu: tri(info.CpuCfsQuota),
  };
  const warnings = [];
  if (seccompOpt && /profile=unconfined/.test(seccompOpt)) warnings.push('the daemon default seccomp profile is unconfined');
  if (!seccompOpt) warnings.push('the daemon reports no seccomp support');
  if (info.CgroupVersion === '1') warnings.push('cgroup v1 host');
  return {
    version: typeof info.ServerVersion === 'string' ? info.ServerVersion : null,
    osType: typeof info.OSType === 'string' ? info.OSType : null,
    rootless: sec.some((s) => s === 'name=rootless'),
    cgroupVersion: info.CgroupVersion ? String(info.CgroupVersion) : null,
    seccomp: seccompOpt ? !/profile=unconfined/.test(seccompOpt) : false,
    defaultRuntime: typeof info.DefaultRuntime === 'string' ? info.DefaultRuntime : null,
    host: typeof info.Name === 'string' ? info.Name : null,
    limits,
    warnings,
  };
}

/** Read `podman info --format json`. */
export function assessPodmanInfo(info) {
  const host = info.host ?? {};
  const security = host.security ?? {};
  const cg = host.cgroupVersion ? String(host.cgroupVersion).replace(/^v/, '') : null;
  const rootless = security.rootless === true;
  const controllers = Array.isArray(host.cgroupControllers) ? host.cgroupControllers.map(String) : null;
  let limits;
  if (cg === '2' && controllers) {
    const has = (c) => controllers.includes(c);
    limits = { memory: has('memory'), swap: has('memory'), pids: has('pids'), cpu: has('cpu') };
  } else if (cg === '1' && !rootless) {
    limits = { memory: true, swap: true, pids: true, cpu: true };
  } else if (cg === '1' && rootless) {
    // Rootless podman on cgroup v1 ignores every resource limit.
    limits = { memory: false, swap: false, pids: false, cpu: false };
  } else {
    limits = { memory: 'unknown', swap: 'unknown', pids: 'unknown', cpu: 'unknown' };
  }
  const warnings = [];
  if (security.seccompEnabled === false) warnings.push('podman reports seccomp disabled');
  if (cg === '1') warnings.push('cgroup v1 host');
  return {
    version: typeof info.version?.Version === 'string' ? info.version.Version : null,
    osType: typeof host.os === 'string' ? host.os : null,
    rootless,
    cgroupVersion: cg,
    seccomp: security.seccompEnabled === true,
    defaultRuntime: typeof host.ociRuntime?.name === 'string' ? host.ociRuntime.name : null,
    host: typeof host.hostname === 'string' ? host.hostname : null,
    limits,
    warnings,
  };
}

/** Apply the readiness table to what was probed. Pure. */
export function decideState({ found, reachable, osType, limits }) {
  if (!found) return 'not_found';
  if (!reachable) return 'not_running';
  if (osType !== 'linux') return 'wrong_os';
  if (!limits || Object.values(limits).some((v) => v !== true)) return 'limits_unenforced';
  return 'ready';
}

/** Probe one runtime. Never throws. */
export async function probeRuntime(name, { runner = defaultRunner, env = process.env } = {}) {
  const adapter = createAdapter(name, env);
  const opts = { timeoutMs: 20_000, env: clientEnv(env), cwd: os.tmpdir(), maxBytes: 4 * 1024 * 1024 };
  const base = { name, bin: adapter.bin, adapter, found: false, reachable: false, clientVersion: null, version: null, osType: null, rootless: null, cgroupVersion: null, seccomp: null, defaultRuntime: null, host: null, limits: null, warnings: [], detail: null };
  let v;
  try {
    v = await runner.run(adapter.bin, adapter.versionArgs(), opts);
  } catch (err) {
    return finalize({ ...base, detail: err.code === 'ENOENT' ? `${adapter.bin} not found` : err.message });
  }
  if (v.code !== 0) return finalize({ ...base, detail: `${adapter.bin} --version exited with ${v.code}` });
  const withClient = { ...base, found: true, clientVersion: v.stdout.trim().split('\n')[0].slice(0, 120) };
  let r;
  try {
    r = await runner.run(adapter.bin, adapter.infoArgs(), opts);
  } catch (err) {
    return finalize({ ...withClient, detail: err.message });
  }
  let info = null;
  try {
    info = JSON.parse(r.stdout);
  } catch {}
  const serverErrors = info && Array.isArray(info.ServerErrors) && info.ServerErrors.length > 0;
  if (r.code !== 0 || !info || typeof info !== 'object' || serverErrors) {
    const detail = (serverErrors ? info.ServerErrors.join(' ') : r.stderr || r.stdout).trim().split('\n').pop()?.slice(0, 300) ?? null;
    return finalize({ ...withClient, detail });
  }
  const assessed = name === 'docker' ? assessDockerInfo(info) : assessPodmanInfo(info);
  return finalize({ ...withClient, reachable: true, ...assessed });
}

function finalize(a) {
  const state = decideState(a);
  return { ...a, state, ready: state === 'ready', fix: state === 'ready' ? null : FIX[state](a.name) };
}

/**
 * Pick a runtime. An explicit name (flag or CODECAGE_RUNTIME) probes only that
 * one; otherwise docker first, then podman, first ready wins.
 * @returns {Promise<{selected: object|null, probes: object[]}>}
 */
export async function selectRuntime({ runtime, runner, env = process.env } = {}) {
  const wanted = runtime ?? env.CODECAGE_RUNTIME ?? null;
  if (wanted && !RUNTIME_NAMES.includes(wanted)) throw new Error(`unknown runtime "${wanted}", expected docker or podman`);
  const order = wanted ? [wanted] : RUNTIME_NAMES;
  const probes = [];
  for (const n of order) {
    const p = await probeRuntime(n, { runner, env });
    probes.push(p);
    if (p.ready) return { selected: p, probes };
  }
  return { selected: null, probes };
}

export class RuntimeUnavailableError extends Error {
  constructor(probes) {
    const lines = probes.map((p) => `${p.name}: ${p.state.replace(/_/g, ' ')}${p.detail ? ` (${p.detail})` : ''}, fix: ${p.fix}`);
    super(`no usable container runtime. ${lines.join('; ')}`);
    this.name = 'RuntimeUnavailableError';
    this.probes = probes;
  }
}
