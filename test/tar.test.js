// The payload writer, checked against its own reader, against the system tar
// where one exists, and with the real bootstrap under a local shell (the
// container side cannot run here, so this is the closest local check).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { packTar, packPayload, readTar } from '../src/sandbox/tar.js';
import { validateRequest } from '../src/sandbox/spec.js';
import { BOOTSTRAP } from '../src/sandbox/argv.js';
import { tmpDir } from './_helpers.js';

const spec = () =>
  validateRequest({
    language: 'sh',
    code: 'read line; echo "got $line"; cat data/in.txt; ls tmp >/dev/null && echo tmp-ok\n',
    stdin: 'hello from stdin\n',
    files: [{ name: 'data/in.txt', content: 'file content\n' }],
  });

test('ustar headers have valid checksums, sizes and padding', () => {
  const buf = packTar([{ name: 'a.txt', data: Buffer.from('abc') }, { name: 'dir', dir: true }]);
  assert.equal(buf.length % 10240, 0);
  const entries = readTar(buf);
  assert.deepEqual(entries.map((e) => [e.name, e.type, e.size, e.checksumOk, e.magic]), [
    ['a.txt', '0', 3, true, 'ustar\0'],
    ['dir/', '5', 0, true, 'ustar\0'],
  ]);
  assert.equal(entries[0].data.toString(), 'abc');
  assert.throws(() => packTar([{ name: 'x'.repeat(101), data: Buffer.alloc(0) }]), /longer than 100 bytes/);
});

test('the payload holds stdin, tmp, the code and the files with parent folders first', () => {
  const entries = readTar(packPayload(spec()));
  assert.deepEqual(entries.map((e) => e.name), ['.codecage/', '.codecage/stdin', 'tmp/', 'main.sh', 'data/', 'data/in.txt']);
  assert.equal(entries[1].data.toString(), 'hello from stdin\n');
  assert.ok(entries.every((e) => e.checksumOk));
  assert.ok(!entries.some((e) => e.type === '1' || e.type === '2'), 'no links');
});

test('the payload is byte for byte reproducible', () => {
  assert.ok(packPayload(spec()).equals(packPayload(spec())));
});

const hasTar = spawnSync('tar', ['--version'], { encoding: 'utf8' }).status === 0;

test('the system tar unpacks the payload', { skip: hasTar ? false : 'no tar on PATH' }, () => {
  const dir = tmpDir();
  try {
    const r = spawnSync('tar', ['-x', '-f', '-'], { cwd: dir, input: packPayload(spec()) });
    assert.equal(r.status, 0, String(r.stderr));
    assert.equal(fs.readFileSync(path.join(dir, 'data', 'in.txt'), 'utf8'), 'file content\n');
    assert.equal(fs.readFileSync(path.join(dir, '.codecage', 'stdin'), 'utf8'), 'hello from stdin\n');
    assert.ok(fs.statSync(path.join(dir, 'tmp')).isDirectory());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const hasSh = process.platform !== 'win32' && spawnSync('sh', ['-c', 'exit 0']).status === 0;

test('the bootstrap unpacks, wires stdin and execs the command', { skip: hasSh && hasTar ? false : 'needs sh and tar' }, () => {
  const dir = tmpDir();
  try {
    const boot = BOOTSTRAP.replaceAll('/work', dir);
    const r = spawnSync('sh', ['-c', boot, 'codecage', 'sh', 'main.sh'], { input: packPayload(spec()), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'got hello from stdin\nfile content\ntmp-ok\n');
    const broken = spawnSync('sh', ['-c', boot, 'codecage', 'sh', 'main.sh'], { input: Buffer.from('not a tar archive at all'), encoding: 'utf8' });
    assert.equal(broken.status, 121);
    assert.match(broken.stderr, /codecage: could not unpack the input/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
