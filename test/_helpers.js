// Shared test helpers. No network anywhere in the unit tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function tmpDir(prefix = 'codecage-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * A fake child process for execute(). `script(child, stdinBuffer)` decides what
 * the "runtime client" does once it has read the payload on stdin.
 */
export function fakeSpawn(script) {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = (sig) => {
      child.killed = sig;
      setImmediate(() => finish(null, sig));
      return true;
    };
    let done = false;
    const finish = (code, signal = null) => {
      if (done) return;
      done = true;
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('close', code, signal));
    };
    child.finish = finish;
    const chunks = [];
    child.stdin.on('data', (c) => chunks.push(c));
    child.stdin.on('end', () => script(child, Buffer.concat(chunks)));
    calls.push({ cmd, args, opts, child });
    return child;
  };
  return { spawnImpl, calls };
}

/** A runner that records control calls (kill, rm, ps, info) and answers from a table. */
export function fakeRunner(answer = () => ({ code: 0, stdout: '', stderr: '' })) {
  const calls = [];
  return {
    calls,
    async run(cmd, args, opts) {
      calls.push({ cmd, args: [...args], opts });
      const r = await answer(cmd, args, opts, calls);
      return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false, truncated: false, ms: 1, ...r };
    },
    async runInteractive() {
      return 0;
    },
  };
}

export const DOCKER_INFO_READY = {
  ServerVersion: '28.5.1',
  OSType: 'linux',
  CgroupVersion: '2',
  MemoryLimit: true,
  SwapLimit: true,
  PidsLimit: true,
  CpuCfsQuota: true,
  CpuCfsPeriod: true,
  SecurityOptions: ['name=apparmor', 'name=seccomp,profile=builtin', 'name=cgroupns'],
  DefaultRuntime: 'runc',
  Name: 'runner-host',
};

/** A probe object as returned by probeRuntime for a ready docker. */
export function readyProbe(adapter) {
  return { name: 'docker', bin: 'docker', adapter, ready: true, state: 'ready', version: '28.5.1' };
}
