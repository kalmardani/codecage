// Validate a run request before anything touches the runtime. Everything a
// caller hands over is checked here: language, code, stdin, file names and
// sizes, env pairs, limits and an optional image override.
import { LANGUAGES, LANGUAGE_NAMES, imageRef } from './languages.js';
import { resolveLimits, LimitError } from './limits.js';

export const MAX_CODE_BYTES = 1024 * 1024;
export const MAX_STDIN_BYTES = 1024 * 1024;
export const MAX_FILES = 64;
export const MAX_FILES_BYTES = 8 * 1024 * 1024;
export const MAX_ENV = 32;
export const RESERVED_DIRS = ['.codecage', 'tmp'];

export class SpecError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = 'SpecError';
    this.field = field;
  }
}

const NAME_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
// Env keys codecage sets itself. A caller may not override them.
const FIXED_ENV = ['HOME', 'TMPDIR', 'LANG', 'PATH'];
// A container image reference. The first character must be alphanumeric so the
// value can never be read as a flag by the runtime CLI.
const IMAGE_RE = /^[a-z0-9][a-z0-9._/-]{0,200}(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(@sha256:[a-f0-9]{64})?$/;

/** Check one input file name. Returns the name or throws. */
export function checkFileName(name, mainFile) {
  if (typeof name !== 'string' || name.length === 0) throw new SpecError('file name must be a non empty string', 'files');
  if (Buffer.byteLength(name) > 100) throw new SpecError(`file name "${name.slice(0, 40)}..." is longer than 100 bytes`, 'files');
  if (!NAME_RE.test(name)) {
    throw new SpecError(`file name "${name.slice(0, 60)}" must be a relative path of letters, digits, dot, dash and underscore, separated by /`, 'files');
  }
  const parts = name.split('/');
  if (parts.some((p) => p === '.' || p === '..')) throw new SpecError(`file name "${name.slice(0, 60)}" may not contain . or .. segments`, 'files');
  if (RESERVED_DIRS.includes(parts[0])) throw new SpecError(`file name "${name.slice(0, 60)}" uses the reserved folder ${parts[0]}/`, 'files');
  if (name === mainFile) throw new SpecError(`file name "${name}" is reserved for the code itself`, 'files');
  return name;
}

function toBuffer(value, encoding, field) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value !== 'string') throw new SpecError(`${field} must be a string`, field);
  if (encoding === 'base64') {
    if (!/^[A-Za-z0-9+/\r\n]*={0,2}\s*$/.test(value)) throw new SpecError(`${field} is not valid base64`, field);
    return Buffer.from(value, 'base64');
  }
  if (encoding !== undefined && encoding !== 'utf8') throw new SpecError(`${field} encoding must be utf8 or base64`, field);
  return Buffer.from(value, 'utf8');
}

export function checkImage(image) {
  if (typeof image !== 'string' || !IMAGE_RE.test(image)) {
    throw new SpecError('image must be a lowercase reference such as docker.io/library/python:3.14-alpine, optionally with @sha256:<digest>', 'image');
  }
  return image;
}

/**
 * @param {object} req RunRequest, see DEVELOPER.md
 * @param {{limits?: {defaults?: object, max?: object}, allowImage?: boolean}} [policy]
 * @returns {{language: string, image: string, pinned: boolean, mainFile: string, command: string[], code: Buffer, stdin: Buffer, files: {name: string, data: Buffer}[], env: [string, string][], limits: object}}
 */
export function validateRequest(req, policy = {}) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw new SpecError('the request must be an object');
  const known = ['language', 'code', 'stdin', 'files', 'env', 'limits', 'image'];
  for (const k of Object.keys(req)) if (!known.includes(k)) throw new SpecError(`unknown request field "${String(k).slice(0, 40)}"`, k);

  const language = req.language;
  if (!LANGUAGE_NAMES.includes(language)) throw new SpecError(`language must be one of ${LANGUAGE_NAMES.join(', ')}`, 'language');
  const lang = LANGUAGES[language];

  // CRLF from a Windows editor breaks shell scripts and changes nothing for
  // python or node, so the code is always normalised to LF.
  const codeText = Buffer.isBuffer(req.code) ? req.code.toString('utf8') : req.code;
  if (typeof codeText !== 'string' || codeText.length === 0) throw new SpecError('code must be a non empty string', 'code');
  const code = Buffer.from(codeText.replace(/\r\n?/g, '\n'), 'utf8');
  if (code.length > MAX_CODE_BYTES) throw new SpecError(`code is larger than ${MAX_CODE_BYTES} bytes`, 'code');

  const stdin = req.stdin === undefined || req.stdin === null ? Buffer.alloc(0) : toBuffer(req.stdin, 'utf8', 'stdin');
  if (stdin.length > MAX_STDIN_BYTES) throw new SpecError(`stdin is larger than ${MAX_STDIN_BYTES} bytes`, 'stdin');

  const files = [];
  if (req.files !== undefined && req.files !== null) {
    if (!Array.isArray(req.files)) throw new SpecError('files must be an array', 'files');
    if (req.files.length > MAX_FILES) throw new SpecError(`at most ${MAX_FILES} files`, 'files');
    const seen = new Set();
    let total = 0;
    for (const f of req.files) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) throw new SpecError('each file must be an object with name and content', 'files');
      for (const k of Object.keys(f)) if (!['name', 'content', 'encoding'].includes(k)) throw new SpecError(`unknown file field "${String(k).slice(0, 40)}"`, 'files');
      const name = checkFileName(f.name, lang.file);
      if (seen.has(name)) throw new SpecError(`file "${name}" is given twice`, 'files');
      for (const other of seen) {
        if (other.startsWith(`${name}/`) || name.startsWith(`${other}/`)) throw new SpecError(`file "${name}" clashes with "${other}"`, 'files');
      }
      seen.add(name);
      const data = toBuffer(f.content ?? '', f.encoding, 'files.content');
      total += data.length;
      if (total > MAX_FILES_BYTES) throw new SpecError(`files are larger than ${MAX_FILES_BYTES} bytes together`, 'files');
      files.push({ name, data });
    }
  }

  const env = [];
  if (req.env !== undefined && req.env !== null) {
    if (typeof req.env !== 'object' || Array.isArray(req.env)) throw new SpecError('env must be an object of KEY: "value" pairs', 'env');
    const entries = Object.entries(req.env);
    if (entries.length > MAX_ENV) throw new SpecError(`at most ${MAX_ENV} env entries`, 'env');
    for (const [k, v] of entries) {
      if (!ENV_KEY_RE.test(k)) throw new SpecError(`env key "${String(k).slice(0, 40)}" must match [A-Z_][A-Z0-9_]*`, 'env');
      if (FIXED_ENV.includes(k)) throw new SpecError(`env key ${k} is set by codecage`, 'env');
      if (typeof v !== 'string') throw new SpecError(`env value for ${k} must be a string, codecage never copies values from the host`, 'env');
      if (v.length > 4096 || /[\0\r\n]/.test(v)) throw new SpecError(`env value for ${k} must be one line of at most 4096 chars`, 'env');
      env.push([k, v]);
    }
  }

  let limits;
  try {
    limits = resolveLimits(req.limits ?? {}, policy.limits);
  } catch (err) {
    if (err instanceof LimitError) throw new SpecError(err.message, `limits.${err.field ?? ''}`);
    throw err;
  }

  let image = imageRef(language);
  let pinned = true;
  if (req.image !== undefined && req.image !== null) {
    if (!policy.allowImage) throw new SpecError('choosing an image is not allowed here', 'image');
    image = checkImage(req.image);
    pinned = /@sha256:[a-f0-9]{64}$/.test(image);
  }

  return { language, image, pinned, mainFile: lang.file, command: [...lang.command], code, stdin, files, env, limits };
}
