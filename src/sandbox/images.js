// Image presence and pulling. The run itself uses --pull never, so the only
// place an image enters the host is here, and for the built in languages only
// by digest.
import os from 'node:os';
import { clientEnv } from '../runtime/adapters.js';
import { defaultRunner } from '../proc.js';

export class ImageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImageError';
  }
}

export async function imagePresent(adapter, ref, { runner = defaultRunner, env = process.env } = {}) {
  const r = await runner.run(adapter.bin, adapter.imageInspectArgs(ref), { timeoutMs: 30_000, env: clientEnv(env), cwd: os.tmpdir(), maxBytes: 64 * 1024 });
  return r.code === 0;
}

export async function pullImage(adapter, ref, { runner = defaultRunner, env = process.env, timeoutMs = 600_000 } = {}) {
  const r = await runner.run(adapter.bin, adapter.pullArgs(ref), { timeoutMs, env: clientEnv(env), cwd: os.tmpdir(), maxBytes: 256 * 1024 });
  if (r.timedOut) throw new ImageError(`pulling ${ref} timed out`);
  if (r.code !== 0) throw new ImageError(`pulling ${ref} failed: ${r.stderr.trim().split('\n').pop()?.slice(0, 300) ?? `exit ${r.code}`}`);
  return true;
}

/**
 * Make sure the image is there. Pulls it when missing and pulling is allowed.
 * @returns {Promise<'present'|'pulled'>}
 */
export async function ensureImage(adapter, ref, { pull = true, runner, env, onProgress } = {}) {
  if (await imagePresent(adapter, ref, { runner, env })) return 'present';
  if (!pull) throw new ImageError(`image ${ref} is not present and pulling is off. Run "codecage pull" first`);
  onProgress?.(`pulling ${ref}`);
  await pullImage(adapter, ref, { runner, env });
  return 'pulled';
}
