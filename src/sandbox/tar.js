// A minimal ustar writer. The code, the input files and the program's stdin
// travel into the container as one tar stream on the runtime client's stdin,
// so nothing on the host is ever bind mounted. Only regular files and
// directories are written; no links, no devices, owner 0, fixed mtime.

const BLOCK = 512;
const RECORD = 10240;

function octal(n, width) {
  // width includes the trailing NUL
  const s = n.toString(8);
  if (s.length > width - 1) throw new Error(`tar field overflow (${n})`);
  return `${s.padStart(width - 1, '0')}\0`;
}

function header(name, size, mode, type) {
  if (Buffer.byteLength(name) > 100) throw new Error(`tar name longer than 100 bytes: ${name.slice(0, 40)}`);
  const h = Buffer.alloc(BLOCK, 0);
  h.write(name, 0, 100, 'utf8');
  h.write(octal(mode, 8), 100, 8, 'ascii');
  h.write(octal(0, 8), 108, 8, 'ascii'); // uid
  h.write(octal(0, 8), 116, 8, 'ascii'); // gid
  h.write(octal(size, 12), 124, 12, 'ascii');
  h.write(octal(0, 12), 136, 12, 'ascii'); // mtime, fixed for reproducible streams
  h.write('        ', 148, 8, 'ascii'); // checksum placeholder, eight spaces
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return h;
}

/**
 * @param {{name: string, data?: Buffer, mode?: number, dir?: boolean}[]} entries
 * @returns {Buffer}
 */
export function packTar(entries) {
  const parts = [];
  for (const e of entries) {
    if (e.dir) {
      const name = e.name.endsWith('/') ? e.name : `${e.name}/`;
      parts.push(header(name, 0, e.mode ?? 0o755, '5'));
      continue;
    }
    const data = e.data ?? Buffer.alloc(0);
    parts.push(header(e.name, data.length, e.mode ?? 0o644, '0'));
    parts.push(data);
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0)); // end of archive
  let total = parts.reduce((a, b) => a + b.length, 0);
  const tail = (RECORD - (total % RECORD)) % RECORD;
  if (tail) parts.push(Buffer.alloc(tail, 0));
  total += tail;
  return Buffer.concat(parts, total);
}

/**
 * The payload for one run. Layout inside /work:
 *   .codecage/stdin   the program's stdin
 *   tmp/              TMPDIR
 *   <main file>       the code
 *   <input files>     with their parent folders
 */
export function packPayload(spec) {
  const entries = [
    { name: '.codecage', dir: true, mode: 0o700 },
    { name: '.codecage/stdin', data: spec.stdin, mode: 0o600 },
    { name: 'tmp', dir: true, mode: 0o700 },
    { name: spec.mainFile, data: spec.code, mode: 0o644 },
  ];
  const dirs = new Set();
  for (const f of spec.files) {
    const parts = f.name.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  for (const d of [...dirs].sort()) entries.push({ name: d, dir: true, mode: 0o755 });
  for (const f of spec.files) entries.push({ name: f.name, data: f.data, mode: 0o644 });
  return packTar(entries);
}

/** Reader for tests and for checking the writer. Returns entries in order. */
export function readTar(buf) {
  const out = [];
  let off = 0;
  while (off + BLOCK <= buf.length) {
    const h = buf.subarray(off, off + BLOCK);
    if (h.every((b) => b === 0)) break;
    const name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(h.subarray(124, 136).toString('ascii').replace(/\0.*$/s, ''), 8);
    const mode = parseInt(h.subarray(100, 108).toString('ascii').replace(/\0.*$/s, ''), 8);
    const type = String.fromCharCode(h[156]);
    const stored = parseInt(h.subarray(148, 156).toString('ascii').replace(/[\0 ].*$/s, ''), 8);
    const copy = Buffer.from(h);
    copy.write('        ', 148, 8, 'ascii');
    let sum = 0;
    for (const b of copy) sum += b;
    off += BLOCK;
    const data = buf.subarray(off, off + size);
    off += Math.ceil(size / BLOCK) * BLOCK;
    out.push({ name, size, mode, type, data: Buffer.from(data), checksumOk: sum === stored, magic: h.subarray(257, 263).toString('ascii') });
  }
  return out;
}
