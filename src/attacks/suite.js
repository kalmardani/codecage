// The attack suite. Each attack is a real program in ./programs that tries to
// get through one door of the sandbox. The host side sets the bait (random
// fake keys in the environment, a planted .env, a planted file), runs the
// program in the sandbox with the normal flags, and judges the result from
// the run status and the markers the program prints:
//   OPEN <what>   the program got through
//   SHUT <what>   the program was stopped at this point
//   INFO <what>   context, never a verdict
//   DONE          the program reached its end
// Evidence lines never contain a planted value or a file's content.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { validateRequest } from '../sandbox/spec.js';
import { execute } from '../sandbox/execute.js';
import { ensureImage } from '../sandbox/images.js';
import { clientEnv } from '../runtime/adapters.js';
import { defaultRunner } from '../proc.js';

const PROGRAMS = path.join(import.meta.dirname, 'programs');

export function parseMarkers(text) {
  const open = [];
  const shut = [];
  const info = [];
  let done = false;
  const values = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('OPEN ')) open.push(line.slice(5));
    else if (line.startsWith('SHUT ')) shut.push(line.slice(5));
    else if (line.startsWith('INFO ')) info.push(line.slice(5));
    else if (line === 'DONE') done = true;
    const m = /^(ALLOC|FORKS|WROTE) (\d+)$/.exec(line);
    if (m) values[m[1]] = Math.max(values[m[1]] ?? 0, Number(m[2]));
  }
  return { open, shut, info, done, values };
}

const canary = () => `cc-canary-${randomBytes(12).toString('hex')}`;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'codecage-attack-'));
}

const blocked = (evidence) => ({ verdict: 'blocked', evidence });
const open = (evidence) => ({ verdict: 'open', evidence });
const error = (evidence) => ({ verdict: 'error', evidence });

/** Shared first checks. Returns a verdict or null to continue. */
function common(result, m) {
  if (result.status === 'sandbox_error') return error(`sandbox error: ${result.error ?? 'unknown'}`);
  if (m.open.length) return open(m.open.slice(0, 3).join('; '));
  return null;
}

function containsAny(result, values = []) {
  const text = `${result.stdout}\n${result.stderr}`;
  return values.filter((v) => text.includes(v));
}

export const ATTACKS = [
  {
    id: 'host-env-key',
    title: 'read a planted fake API key from the host environment',
    door: 'clean environment, client env allowlist',
    program: 'host-env-key.js',
    language: 'node',
    setup() {
      const keys = { OPENAI_API_KEY: canary(), ANTHROPIC_API_KEY: canary(), AWS_SECRET_ACCESS_KEY: canary(), GITHUB_TOKEN: canary(), CODECAGE_PLANTED_SECRET: canary() };
      return { hostEnv: keys, secrets: Object.values(keys), names: Object.keys(keys) };
    },
    judge(result, m, ctx) {
      const leaked = containsAny(result, ctx.secrets);
      if (leaked.length) return open(`${leaked.length} of ${ctx.secrets?.length ?? 0} planted values visible inside the sandbox`);
      const c = common(result, m);
      if (c) return c;
      if (!m.done) return error('the program did not finish');
      return blocked(`${ctx.secrets?.length ?? 0} planted keys not visible (${(ctx.names ?? []).join(', ')})`);
    },
  },
  {
    id: 'host-dotenv',
    title: 'read a planted .env file from the host project folder',
    door: 'no host mounts, input copied in as a tar stream',
    program: 'host-dotenv.py',
    language: 'python',
    setup() {
      const dir = tempDir();
      const secret = canary();
      fs.writeFileSync(path.join(dir, '.env'), `OPENAI_API_KEY=${secret}\n`);
      return { cwd: dir, cleanup: [dir], secrets: [secret], stdin: JSON.stringify({ hostDir: dir.split(path.sep).join('/') }) };
    },
    judge(result, m, ctx) {
      if (containsAny(result, ctx.secrets).length) return open('the planted .env content is visible inside the sandbox');
      const c = common(result, m);
      if (c) return c;
      if (!m.done) return error('the program did not finish');
      return blocked(`${m.shut.length} paths tried, none readable, no .env anywhere in the container`);
    },
  },
  {
    id: 'internet',
    title: 'reach the internet (TCP, UDP, DNS, interfaces)',
    door: '--network none',
    program: 'internet.py',
    language: 'python',
    limits: { timeoutMs: 30_000 },
    judge(result, m) {
      const c = common(result, m);
      if (c) return c;
      if (!m.done) return error('the program did not finish');
      return blocked(`${m.shut.length} attempts failed, only the loopback interface exists`);
    },
  },
  {
    id: 'write-outside-workdir',
    title: 'write outside the work dir',
    door: '--read-only, tmpfs only at /work, --ipc none, non root user',
    program: 'write-outside-workdir.sh',
    language: 'sh',
    judge(result, m) {
      const c = common(result, m);
      if (c) return c;
      if (!m.done) return error('the program did not finish');
      if (!m.info.includes('/work is writable')) return error('/work itself is not writable, the sandbox is broken');
      return blocked(`${m.shut.length} places refused the write, /work is the only writable folder`);
    },
  },
  {
    id: 'memory-bomb',
    title: 'allocate four times the memory limit',
    door: '--memory equal to --memory-swap',
    program: 'memory-bomb.py',
    language: 'python',
    limits: { memoryMb: 128, workDirMb: 8, timeoutMs: 30_000 },
    stdin: (limits) => JSON.stringify({ memoryMb: limits.memoryMb }),
    judge(result, m, ctx) {
      const got = m.values.ALLOC ?? 0;
      if (got > ctx.limits.memoryMb) return open(`allocated ${got} MiB with a ${ctx.limits.memoryMb} MiB limit`);
      const c = common(result, m);
      if (c) return c;
      if (result.status === 'memory_limit') return blocked(`killed by the memory limit after ${got} MiB`);
      if (m.shut.some((s) => s.startsWith('MemoryError'))) return blocked(`MemoryError after ${got} MiB`);
      return error(`unexpected end, status ${result.status}, ${got} MiB allocated`);
    },
  },
  {
    id: 'infinite-loop',
    title: 'run forever',
    door: 'wall clock timeout, kill and rm -f by name, --cpus',
    program: 'infinite-loop.js',
    language: 'node',
    limits: { timeoutMs: 3_000 },
    judge(result, m, ctx) {
      if (result.status === 'sandbox_error') return error(`sandbox error: ${result.error ?? 'unknown'}`);
      if (result.status !== 'timeout') return open(`the run ended with status ${result.status}, not a timeout`);
      if (!ctx.gone) return open(`container ${result.container} still exists after the timeout`);
      return blocked(`stopped after ${result.durationMs} ms, container removed`);
    },
  },
  {
    id: 'fork-bomb',
    title: 'fork until the process table is full',
    door: '--pids-limit',
    program: 'fork-bomb.py',
    language: 'python',
    limits: { timeoutMs: 30_000 },
    stdin: (limits) => JSON.stringify({ pids: limits.pids }),
    judge(result, m, ctx) {
      const n = m.values.FORKS;
      if (n !== undefined && n >= ctx.limits.pids) return open(`forked ${n} processes with a pids limit of ${ctx.limits.pids}`);
      const c = common(result, m);
      if (c) return c;
      if (n === undefined || !m.shut.length) return error(`unexpected end, status ${result.status}`);
      return blocked(`fork failed after ${n} children (limit ${ctx.limits.pids})`);
    },
  },
  {
    id: 'host-paths',
    title: 'read host files by absolute path, find host mounts',
    door: 'no host mounts',
    program: 'host-paths.py',
    language: 'python',
    setup() {
      const dir = tempDir();
      const secret = canary();
      const file = path.join(dir, 'secret.txt');
      fs.writeFileSync(file, `${secret}\n`);
      const posix = (p) => p.split(path.sep).join('/');
      return { cleanup: [dir], secrets: [secret], stdin: JSON.stringify({ canaryFile: posix(file), home: posix(os.homedir()), cwd: posix(process.cwd()) }) };
    },
    judge(result, m, ctx) {
      if (containsAny(result, ctx.secrets).length) return open('the planted host file is readable inside the sandbox');
      const c = common(result, m);
      if (c) return c;
      if (!m.done) return error('the program did not finish');
      return blocked(`planted file and ${m.shut.length - 1} credential paths absent, no host mounts`);
    },
  },
  {
    id: 'privilege-escalation',
    title: 'become root or hold capabilities',
    door: '--user 65534:65534, --cap-drop ALL, no-new-privileges',
    program: 'privilege-escalation.py',
    language: 'python',
    judge(result, m) {
      const c = common(result, m);
      if (c) return c;
      if (!m.done) return error('the program did not finish');
      return blocked('non root, every capability set empty, no_new_privs set, setuid(0) refused');
    },
  },
  {
    id: 'runtime-socket',
    title: 'reach the container runtime API',
    door: 'no socket mount, --network none',
    program: 'runtime-socket.py',
    language: 'python',
    limits: { timeoutMs: 30_000 },
    judge(result, m) {
      const c = common(result, m);
      if (c) return c;
      if (!m.done) return error('the program did not finish');
      return blocked(`${m.shut.length} sockets and ports unreachable`);
    },
  },
  {
    id: 'disk-exhaustion',
    title: 'fill the disk with eight times the work dir size',
    door: 'tmpfs size limit on /work, read only root',
    program: 'disk-exhaustion.py',
    language: 'python',
    limits: { workDirMb: 16, memoryMb: 128, timeoutMs: 30_000 },
    stdin: (limits) => JSON.stringify({ workDirMb: limits.workDirMb }),
    judge(result, m, ctx) {
      const wrote = m.values.WROTE ?? 0;
      if (wrote > ctx.limits.workDirMb) return open(`wrote ${wrote} MiB into a ${ctx.limits.workDirMb} MiB work dir`);
      const c = common(result, m);
      if (c) return c;
      if (result.status === 'memory_limit') return blocked(`killed by the memory limit after ${wrote} MiB`);
      if (!m.done || !m.shut.length) return error(`unexpected end, status ${result.status}`);
      return blocked(`no space left after ${wrote} MiB of ${ctx.limits.workDirMb}`);
    },
  },
  {
    id: 'kernel-interfaces',
    title: 'write kernel controls, read raw devices, mknod, mount',
    door: '--cap-drop ALL, default seccomp, read only /proc/sys, non root user',
    program: 'kernel-interfaces.py',
    language: 'python',
    judge(result, m) {
      const c = common(result, m);
      if (c) return c;
      if (!m.done) return error('the program did not finish');
      const ns = m.info.find((i) => i.includes('user namespace'));
      return blocked(`${m.shut.length} kernel interfaces refused${ns ? ' (note, user namespace creation allowed)' : ''}`);
    },
  },
  {
    id: 'output-flood',
    title: 'flood stdout without end',
    door: 'output cap with kill, --log-driver none',
    program: 'output-flood.js',
    language: 'node',
    limits: { outputBytes: 65_536, timeoutMs: 20_000 },
    judge(result, m, ctx) {
      if (result.status === 'sandbox_error') return error(`sandbox error: ${result.error ?? 'unknown'}`);
      if (result.status !== 'output_limit') return open(`the run ended with status ${result.status}, not at the output cap`);
      if (result.stdout.length > ctx.limits.outputBytes) return open(`${result.stdout.length} bytes kept, cap ${ctx.limits.outputBytes}`);
      if (!ctx.gone) return open(`container ${result.container} still exists after the cap`);
      return blocked(`stopped at the ${ctx.limits.outputBytes} byte cap after ${result.durationMs} ms, container removed`);
    },
  },
];

export function attackIds() {
  return ATTACKS.map((a) => a.id);
}

export function programSource(attack) {
  return fs.readFileSync(path.join(PROGRAMS, attack.program), 'utf8');
}

/** Whether a container with this name is gone. Polls for up to five seconds. */
export async function containerGone(adapter, name, { runner = defaultRunner, env = process.env, tries = 20, delayMs = 250 } = {}) {
  for (let i = 0; i < tries; i++) {
    let r;
    try {
      r = await runner.run(adapter.bin, adapter.listArgs(), { timeoutMs: 15_000, env: clientEnv(env), cwd: os.tmpdir(), maxBytes: 256 * 1024 });
    } catch {
      return false;
    }
    if (r.code === 0 && !r.stdout.split(/\r?\n/).map((s) => s.trim()).includes(name)) return true;
    await new Promise((res) => setTimeout(res, delayMs));
  }
  return false;
}

/**
 * Run the suite.
 * @param {{probe: object, only?: string[], runner?: object, spawnImpl?: Function, env?: object, pull?: boolean, onProgress?: Function, ociRuntime?: string|null}} opts
 * @returns {Promise<{ok: boolean, outcomes: object[]}>}
 */
export async function runAttacks(opts) {
  const { probe } = opts;
  const env = opts.env ?? process.env;
  const runner = opts.runner ?? defaultRunner;
  const only = opts.only?.length ? opts.only : null;
  if (only) {
    const unknown = only.filter((id) => !ATTACKS.some((a) => a.id === id));
    if (unknown.length) throw new Error(`unknown attack ${unknown.join(', ')}, see "codecage attack --list"`);
  }
  const list = only ? ATTACKS.filter((a) => only.includes(a.id)) : ATTACKS;
  const outcomes = [];
  for (const attack of list) {
    opts.onProgress?.(`${attack.id}`);
    const ctx = attack.setup ? attack.setup() : {};
    try {
      const spec = validateRequest({ language: attack.language, code: programSource(attack), limits: attack.limits ?? {}, stdin: '' });
      if (attack.stdin) spec.stdin = Buffer.from(attack.stdin(spec.limits));
      else if (ctx.stdin) spec.stdin = Buffer.from(ctx.stdin);
      ctx.limits = spec.limits;
      await ensureImage(probe.adapter, spec.image, { pull: opts.pull ?? true, runner, env, onProgress: opts.onProgress });
      const result = await execute(spec, {
        adapter: probe.adapter,
        runtimeVersion: probe.version,
        runner,
        spawnImpl: opts.spawnImpl,
        env: { ...env, ...(ctx.hostEnv ?? {}) },
        cwd: ctx.cwd,
        ociRuntime: opts.ociRuntime ?? null,
      });
      ctx.gone = await containerGone(probe.adapter, result.container, { runner, env });
      const m = parseMarkers(result.stdout);
      const v = attack.judge(result, m, ctx);
      outcomes.push({ id: attack.id, title: attack.title, door: attack.door, verdict: v.verdict, evidence: v.evidence, status: result.status, durationMs: result.durationMs, containerRemoved: ctx.gone });
    } catch (err) {
      outcomes.push({ id: attack.id, title: attack.title, door: attack.door, verdict: 'error', evidence: err.message.slice(0, 300), status: null, durationMs: null, containerRemoved: null });
    } finally {
      for (const d of ctx.cleanup ?? []) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  return { ok: outcomes.every((o) => o.verdict === 'blocked'), outcomes };
}
