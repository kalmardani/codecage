// Run one validated spec in a fresh container and stop it correctly.
//
// Killing only the runtime client (`docker run`) does not stop the container:
// the daemon keeps it running. So every stop goes through the runtime by
// container name, `kill` then `rm -f`, and after the client has exited one
// more `rm -f` removes a container that was still being created when the stop
// fired. The client is killed last, after a short grace period.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { buildRunArgs } from './argv.js';
import { packPayload } from './tar.js';
import { classify } from './classify.js';
import { clientEnv } from '../runtime/adapters.js';
import { defaultRunner } from '../proc.js';

const CONTROL_TIMEOUT_MS = 15_000;
const CLIENT_GRACE_MS = 3_000;

/** Containers that are running right now, for signal handlers. name -> adapter */
const active = new Map();

export function newContainerName() {
  return `codecage-${randomBytes(8).toString('hex')}`;
}

/** Kill and remove a container by name through the runtime. Errors are ignored, the call is idempotent. */
export async function stopContainer(adapter, name, runner = defaultRunner, env = process.env) {
  const opts = { timeoutMs: CONTROL_TIMEOUT_MS, env: clientEnv(env), cwd: os.tmpdir(), maxBytes: 64 * 1024 };
  const out = { kill: null, remove: null };
  try {
    out.kill = (await runner.run(adapter.bin, adapter.killArgs(name), opts)).code;
  } catch {}
  try {
    out.remove = (await runner.run(adapter.bin, adapter.removeArgs(name), opts)).code;
  } catch {}
  return out;
}

/** Stop every container this process started and that is still active. */
export async function stopAll(runner = defaultRunner) {
  const list = [...active.entries()];
  await Promise.all(list.map(([name, adapter]) => stopContainer(adapter, name, runner)));
  return list.map(([name]) => name);
}

export function activeContainers() {
  return [...active.keys()];
}

/**
 * @param {object} spec validated request
 * @param {{adapter: object, runtimeVersion?: string, runner?: object, spawnImpl?: Function, env?: object, cwd?: string, name?: string, ociRuntime?: string|null, clientGraceMs?: number}} deps
 * @returns {Promise<object>} RunResult
 */
export async function execute(spec, deps) {
  const { adapter } = deps;
  const runner = deps.runner ?? defaultRunner;
  const env = deps.env ?? process.env;
  const name = deps.name ?? newContainerName();
  const args = buildRunArgs(spec, { name, ociRuntime: deps.ociRuntime ?? null, runtime: adapter.name });
  const payload = packPayload(spec);
  const cap = spec.limits.outputBytes;
  const started = performance.now();

  let child;
  let spawnError = null;
  try {
    child = (deps.spawnImpl ?? spawn)(adapter.bin, args, {
      cwd: deps.cwd ?? os.tmpdir(),
      env: clientEnv(env),
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    spawnError = err.message;
  }
  if (!child) return finish({ started: false, spawnError, exitCode: null, stderr: '', killReason: null }, null);

  active.set(name, adapter);
  const out = { chunks: [], len: 0, truncated: false };
  const err = { chunks: [], len: 0, truncated: false };
  let killReason = null;
  let stopping = null;
  let clientTimer = null;

  const stop = (reason) => {
    if (killReason) return stopping;
    killReason = reason;
    stopping = (async () => {
      clientTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      }, deps.clientGraceMs ?? CLIENT_GRACE_MS);
      await stopContainer(adapter, name, runner, env);
    })();
    return stopping;
  };

  const collect = (target) => (chunk) => {
    if (target.len + chunk.length > cap) {
      const room = cap - target.len;
      if (room > 0) target.chunks.push(chunk.subarray(0, room));
      target.len = cap;
      target.truncated = true;
      stop('output');
      return;
    }
    target.chunks.push(chunk);
    target.len += chunk.length;
  };
  child.stdout.on('data', collect(out));
  child.stderr.on('data', collect(err));

  const timer = setTimeout(() => stop('time'), spec.limits.timeoutMs);

  const closed = new Promise((resolve) => {
    child.on('error', (e) => {
      spawnError = e.code === 'ENOENT' ? `${adapter.bin} was not found on PATH` : e.message;
      resolve({ code: null, signal: null, failedToStart: true });
    });
    child.on('close', (code, signal) => resolve({ code, signal, failedToStart: false }));
  });

  child.stdin.on('error', () => {});
  child.stdin.end(payload);

  const exit = await closed;
  clearTimeout(timer);
  if (stopping) await stopping;
  if (clientTimer) clearTimeout(clientTimer);
  // The reap. A stop that fired while the container was still being created
  // finds nothing to kill; the container may appear afterwards. A client that
  // died by a signal or reported a runtime error may also leave one behind.
  if (killReason || exit.signal || exit.code === 125 || exit.code === null) {
    try {
      await runner.run(adapter.bin, adapter.removeArgs(name), { timeoutMs: CONTROL_TIMEOUT_MS, env: clientEnv(env), cwd: os.tmpdir(), maxBytes: 64 * 1024 });
    } catch {}
  }
  active.delete(name);

  const stderrText = Buffer.concat(err.chunks).toString('utf8');
  return finish(
    {
      started: !exit.failedToStart,
      spawnError,
      exitCode: killReason ? null : exit.code,
      signal: exit.signal,
      stderr: stderrText,
      killReason,
    },
    { stdout: Buffer.concat(out.chunks).toString('utf8'), stderr: stderrText, stdoutTruncated: out.truncated, stderrTruncated: err.truncated },
  );

  function finish(raw, streams) {
    const c = classify(raw);
    return {
      ok: c.status === 'completed' && c.exitCode === 0,
      status: c.status,
      exitCode: c.exitCode,
      timedOut: c.timedOut,
      limitHit: c.limitHit,
      stdout: streams?.stdout ?? '',
      stderr: streams?.stderr ?? '',
      stdoutTruncated: streams?.stdoutTruncated ?? false,
      stderrTruncated: streams?.stderrTruncated ?? false,
      durationMs: Math.round(performance.now() - started),
      language: spec.language,
      image: spec.image,
      runtime: { name: adapter.name, version: deps.runtimeVersion ?? null },
      container: name,
      limits: { ...spec.limits },
      ...(c.error ? { error: c.error } : {}),
    };
  }
}
