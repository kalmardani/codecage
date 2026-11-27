// One case per row of "Decision table, result classification" in DEVELOPER.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../src/sandbox/classify.js';

const base = { started: true, exitCode: 0, stderr: '', killReason: null };
const pick = (c) => [c.status, c.limitHit, c.timedOut, c.exitCode];

test('row 1, the runtime client could not start', () => {
  const c = classify({ ...base, started: false, spawnError: 'docker was not found on PATH' });
  assert.deepEqual(pick(c), ['sandbox_error', null, false, null]);
  assert.match(c.error, /not found/);
});

test('row 2, the runtime or the bootstrap reported its own error', () => {
  assert.deepEqual(pick(classify({ ...base, exitCode: 125, stderr: 'docker: Error response from daemon: no such image.' })), ['sandbox_error', null, false, null]);
  assert.deepEqual(pick(classify({ ...base, exitCode: 125, stderr: 'Error: crun: something' })), ['sandbox_error', null, false, null]);
  assert.deepEqual(pick(classify({ ...base, exitCode: 121, stderr: 'codecage: could not unpack the input' })), ['sandbox_error', null, false, null]);
  // a program that exits 125 by itself, without a runtime error text, is a normal exit
  assert.deepEqual(pick(classify({ ...base, exitCode: 125, stderr: 'my own message' })), ['completed', null, false, 125]);
});

test('row 3, time ran out, also when output overflowed later', () => {
  assert.deepEqual(pick(classify({ ...base, exitCode: 137, killReason: 'time' })), ['timeout', 'time', true, null]);
});

test('row 4, an output stream went over its cap', () => {
  assert.deepEqual(pick(classify({ ...base, exitCode: 137, killReason: 'output' })), ['output_limit', 'output', false, null]);
});

test('row 5, SIGKILL that codecage did not send is read as the memory limit', () => {
  assert.deepEqual(pick(classify({ ...base, exitCode: 137 })), ['memory_limit', 'memory', false, 137]);
});

test('row 6, the program finished with its own exit code', () => {
  assert.deepEqual(pick(classify({ ...base, exitCode: 0 })), ['completed', null, false, 0]);
  assert.deepEqual(pick(classify({ ...base, exitCode: 3 })), ['completed', null, false, 3]);
});

test('row 7, the client ended by a signal codecage did not send', () => {
  const c = classify({ ...base, exitCode: null, signal: 'SIGTERM' });
  assert.deepEqual(pick(c), ['sandbox_error', null, false, null]);
  assert.match(c.error, /SIGTERM/);
});
