import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRequest, checkFileName, SpecError, MAX_FILES_BYTES } from '../src/sandbox/spec.js';
import { resolveLimits, DEFAULT_LIMITS, LimitError, validateCeiling } from '../src/sandbox/limits.js';
import { languageFromFile, LANGUAGES } from '../src/sandbox/languages.js';

const ok = (extra = {}) => validateRequest({ language: 'sh', code: 'echo hi', ...extra });

test('a minimal request gets the defaults and the pinned image', () => {
  const s = ok();
  assert.equal(s.language, 'sh');
  assert.equal(s.mainFile, 'main.sh');
  assert.deepEqual(s.limits, DEFAULT_LIMITS);
  assert.equal(s.pinned, true);
  assert.equal(s.stdin.length, 0);
  assert.deepEqual(s.files, []);
});

test('CRLF in the code becomes LF, stdin and files keep their bytes', () => {
  const s = ok({ code: 'echo a\r\necho b\r', stdin: 'x\r\ny', files: [{ name: 'in.txt', content: 'p\r\nq' }] });
  assert.equal(s.code.toString(), 'echo a\necho b\n');
  assert.equal(s.stdin.toString(), 'x\r\ny');
  assert.equal(s.files[0].data.toString(), 'p\r\nq');
});

test('file names must be plain relative paths', () => {
  for (const bad of ['../x', '/etc/passwd', 'a/../b', './a', 'a//b', 'a\\b', 'a b', '', 'C:/x', '.codecage/stdin', 'tmp/x', 'main.sh', 'x'.repeat(101), 'a/\u202e.txt']) {
    assert.throws(() => checkFileName(bad, 'main.sh'), SpecError, JSON.stringify(bad));
  }
  for (const good of ['data.csv', 'sub/dir/file-1.txt', '.hidden', 'a_b.json']) assert.equal(checkFileName(good, 'main.sh'), good);
});

test('duplicate and clashing files are rejected, base64 is decoded', () => {
  assert.throws(() => ok({ files: [{ name: 'a', content: '' }, { name: 'a', content: '' }] }), /given twice/);
  assert.throws(() => ok({ files: [{ name: 'a', content: '' }, { name: 'a/b', content: '' }] }), /clashes/);
  assert.equal(ok({ files: [{ name: 'b.bin', content: Buffer.from([0, 1, 2]).toString('base64'), encoding: 'base64' }] }).files[0].data.length, 3);
  assert.throws(() => ok({ files: [{ name: 'b', content: '!!!', encoding: 'base64' }] }), /not valid base64/);
  assert.throws(() => ok({ files: [{ name: 'b', content: 'x', mode: 0o777 }] }), /unknown file field/);
});

test('sizes are capped', () => {
  assert.throws(() => ok({ code: 'x'.repeat(1024 * 1024 + 1) }), /code is larger/);
  assert.throws(() => ok({ stdin: 'x'.repeat(1024 * 1024 + 1) }), /stdin is larger/);
  const big = 'x'.repeat(MAX_FILES_BYTES / 2 + 1);
  assert.throws(() => ok({ files: [{ name: 'a', content: big }, { name: 'b', content: big }] }), /files are larger/);
  assert.throws(() => ok({ files: Array.from({ length: 65 }, (_, i) => ({ name: `f${i}`, content: '' })) }), /at most 64 files/);
  assert.throws(() => ok({ code: '' }), /non empty/);
});

test('env pairs need explicit values and cannot override fixed keys', () => {
  assert.deepEqual(ok({ env: { MODE: 'a' } }).env, [['MODE', 'a']]);
  assert.throws(() => ok({ env: { HOME: '/' } }), /set by codecage/);
  assert.throws(() => ok({ env: { PATH: '/x' } }), /set by codecage/);
  assert.throws(() => ok({ env: { lower: 'a' } }), /must match/);
  assert.throws(() => ok({ env: { '-e': 'a' } }), /must match/);
  assert.throws(() => ok({ env: { KEY: true } }), /never copies values from the host/);
  assert.throws(() => ok({ env: { KEY: 'a\nb' } }), /one line/);
});

test('unknown fields, languages and image overrides without permission are rejected', () => {
  assert.throws(() => validateRequest({ language: 'ruby', code: 'x' }), /language must be one of/);
  assert.throws(() => ok({ network: 'host' }), /unknown request field "network"/);
  assert.throws(() => ok({ mounts: ['/'] }), /unknown request field/);
  assert.throws(() => ok({ image: 'docker.io/library/alpine:3' }), /not allowed here/);
});

test('limits: defaults, bounds, unknown names and the work dir rule', () => {
  assert.deepEqual(resolveLimits({}), DEFAULT_LIMITS);
  assert.equal(resolveLimits({ timeoutMs: 1000 }).timeoutMs, 1000);
  assert.throws(() => resolveLimits({ timeoutMs: 999 }), /between 1000 and 600000/);
  assert.throws(() => resolveLimits({ pids: 7 }), /between 8 and 4096/);
  assert.throws(() => resolveLimits({ pids: 8.5 }), /integer/);
  assert.throws(() => resolveLimits({ cpus: 'two' }), /number/);
  assert.throws(() => resolveLimits({ network: 1 }), /unknown limit/);
  assert.throws(() => resolveLimits({ memoryMb: 64, workDirMb: 64 }), /smaller than memoryMb/);
  assert.throws(() => validateCeiling({ timeoutMs: 10 }), LimitError);
});

test('limits: decision table for an operator ceiling (MCP)', () => {
  const policy = { max: { timeoutMs: 5000, memoryMb: 256 }, defaults: { timeoutMs: 3000 } };
  // row 1, not given, operator default
  assert.equal(resolveLimits({}, policy).timeoutMs, 3000);
  // row 2, outside the hard bounds
  assert.throws(() => resolveLimits({ timeoutMs: 1 }, policy), /between/);
  // row 3, within bounds but above the ceiling
  assert.throws(() => resolveLimits({ timeoutMs: 6000 }, policy), /above the maximum 5000 ms set by the operator/);
  // row 4, allowed
  assert.equal(resolveLimits({ timeoutMs: 4000 }, policy).timeoutMs, 4000);
});

test('the language follows the file extension', () => {
  assert.equal(languageFromFile('a/b/job.py'), 'python');
  assert.equal(languageFromFile('x.MJS'), 'node');
  assert.equal(languageFromFile('run.sh'), 'sh');
  assert.equal(languageFromFile('x.rb'), null);
  for (const l of Object.values(LANGUAGES)) assert.match(l.digest, /^sha256:[a-f0-9]{64}$/);
});
