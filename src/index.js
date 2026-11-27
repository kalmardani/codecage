// Library API. Everything the CLI and the MCP server do goes through here.
//
//   import { runCode } from 'codecage';
//   const result = await runCode({ language: 'python', code: 'print(1 + 1)' });
//
import { validateRequest, SpecError } from './sandbox/spec.js';
import { execute, stopAll, activeContainers } from './sandbox/execute.js';
import { ensureImage, ImageError } from './sandbox/images.js';
import { selectRuntime, RuntimeUnavailableError, probeRuntime } from './runtime/detect.js';
import { LANGUAGES, LANGUAGE_NAMES, imageRef, imageLabel } from './sandbox/languages.js';
import { DEFAULT_LIMITS, LIMIT_BOUNDS } from './sandbox/limits.js';

export const VERSION = '0.1.0';

const cache = new Map();

/**
 * Find a ready runtime once per process and name.
 * @param {{runtime?: string, runner?: object, env?: object, fresh?: boolean}} [opts]
 */
export async function getRuntime(opts = {}) {
  const env = opts.env ?? process.env;
  const key = opts.runtime ?? env.CODECAGE_RUNTIME ?? 'auto';
  if (!opts.fresh && !opts.runner && cache.has(key)) return cache.get(key);
  const { selected, probes } = await selectRuntime({ runtime: opts.runtime, runner: opts.runner, env });
  if (!selected) throw new RuntimeUnavailableError(probes);
  if (!opts.runner) cache.set(key, selected);
  return selected;
}

/**
 * Run code in the sandbox.
 * @param {object} request RunRequest: {language, code, stdin?, files?, env?, limits?, image?}
 * @param {{runtime?: string, probe?: object, pull?: boolean, ociRuntime?: string, policy?: object, allowImage?: boolean,
 *          runner?: object, spawnImpl?: Function, env?: object, cwd?: string, onProgress?: Function}} [options]
 * @returns {Promise<object>} RunResult, see README "JSON result"
 */
export async function runCode(request, options = {}) {
  const env = options.env ?? process.env;
  const spec = validateRequest(request, { limits: options.policy, allowImage: options.allowImage ?? true });
  const probe = options.probe ?? (await getRuntime({ runtime: options.runtime, runner: options.runner, env }));
  if (!probe.ready) throw new RuntimeUnavailableError([probe]);
  await ensureImage(probe.adapter, spec.image, { pull: options.pull ?? true, runner: options.runner, env, onProgress: options.onProgress });
  return execute(spec, {
    adapter: probe.adapter,
    runtimeVersion: probe.version,
    runner: options.runner,
    spawnImpl: options.spawnImpl,
    env,
    cwd: options.cwd,
    ociRuntime: options.ociRuntime ?? env.CODECAGE_OCI_RUNTIME ?? null,
  });
}

export { runAttacks, ATTACKS } from './attacks/suite.js';
export { selectRuntime, probeRuntime, RuntimeUnavailableError, SpecError, ImageError };
export { stopAll, activeContainers };
export { LANGUAGES, LANGUAGE_NAMES, imageRef, imageLabel, DEFAULT_LIMITS, LIMIT_BOUNDS };
