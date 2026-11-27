// Resource limits. Defaults, hard bounds, and the clamp that an operator can
// put on top (the MCP server uses it so an agent can lower a limit but never
// raise it beyond what the operator allowed).

export class LimitError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'LimitError';
    this.field = field;
  }
}

/** name: [default, min, max, integer?, unit for messages] */
const TABLE = {
  timeoutMs: [10_000, 1_000, 600_000, true, 'ms'],
  memoryMb: [256, 32, 8192, true, 'MiB'],
  cpus: [1, 0.1, 16, false, 'cpus'],
  pids: [64, 8, 4096, true, 'processes'],
  workDirMb: [64, 1, 2048, true, 'MiB'],
  outputBytes: [1_048_576, 1024, 67_108_864, true, 'bytes'],
};

export const LIMIT_NAMES = Object.keys(TABLE);

export const DEFAULT_LIMITS = Object.freeze(Object.fromEntries(LIMIT_NAMES.map((k) => [k, TABLE[k][0]])));

export const LIMIT_BOUNDS = Object.freeze(
  Object.fromEntries(LIMIT_NAMES.map((k) => [k, Object.freeze({ min: TABLE[k][1], max: TABLE[k][2], integer: TABLE[k][3], unit: TABLE[k][4] })])),
);

function check(field, value) {
  const [, min, max, integer, unit] = TABLE[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new LimitError(`${field} must be a number`, field);
  if (integer && !Number.isInteger(value)) throw new LimitError(`${field} must be an integer`, field);
  if (value < min || value > max) throw new LimitError(`${field} must be between ${min} and ${max} ${unit}, got ${value}`, field);
  return value;
}

/**
 * Resolve the limits for one run.
 * @param {object} requested any subset of the limit names
 * @param {{defaults?: object, max?: object}} [policy] defaults replace the built in
 *   ones, max is an operator ceiling. A request above the ceiling is rejected,
 *   not silently lowered, so the caller learns the rule.
 */
export function resolveLimits(requested = {}, policy = {}) {
  if (!requested || typeof requested !== 'object' || Array.isArray(requested)) throw new LimitError('limits must be an object', null);
  for (const k of Object.keys(requested)) {
    if (!(k in TABLE)) throw new LimitError(`unknown limit "${String(k).slice(0, 40)}", expected one of ${LIMIT_NAMES.join(', ')}`, k);
  }
  const defaults = { ...DEFAULT_LIMITS, ...(policy.defaults ?? {}) };
  const max = policy.max ?? {};
  const out = {};
  for (const k of LIMIT_NAMES) {
    const given = requested[k] !== undefined && requested[k] !== null;
    const value = check(k, given ? requested[k] : defaults[k]);
    if (given && max[k] !== undefined && value > max[k]) {
      throw new LimitError(`${k} ${value} is above the maximum ${max[k]} ${TABLE[k][4]} set by the operator`, k);
    }
    out[k] = value;
  }
  if (out.workDirMb >= out.memoryMb) {
    throw new LimitError(`workDirMb (${out.workDirMb}) must be smaller than memoryMb (${out.memoryMb}), the work dir lives in memory`, 'workDirMb');
  }
  return out;
}

/** Validate an operator ceiling (MCP server flags). Every value must itself be within bounds. */
export function validateCeiling(max = {}) {
  const out = {};
  for (const [k, v] of Object.entries(max)) {
    if (v === undefined) continue;
    if (!(k in TABLE)) throw new LimitError(`unknown limit "${k}"`, k);
    out[k] = check(k, v);
  }
  return out;
}
