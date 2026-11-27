// The attack suite without a container runtime: every judge with a blocked
// and an open result, and the whole runner against a fake runtime that echoes
// the environment it really received.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ATTACKS, runAttacks, parseMarkers, programSource, containerGone } from '../src/attacks/suite.js';
import { renderAttackTable } from '../src/attacks/report.js';
import { readTar } from '../src/sandbox/tar.js';
import { createAdapter } from '../src/runtime/adapters.js';
import { LANGUAGES } from '../src/sandbox/languages.js';
import { fakeSpawn, fakeRunner, readyProbe } from './_helpers.js';

const byId = Object.fromEntries(ATTACKS.map((a) => [a.id, a]));
const result = (extra = {}) => ({ status: 'completed', exitCode: 0, stdout: '', stderr: '', durationMs: 5, container: 'codecage-x', ...extra });
const judge = (id, res, ctx = {}) => byId[id].judge(res, parseMarkers(res.stdout), { limits: { memoryMb: 128, pids: 64, workDirMb: 16, outputBytes: 65536 }, gone: true, ...ctx });

test('the suite covers the required attacks and more, each with a real program', () => {
  const ids = ATTACKS.map((a) => a.id);
  for (const required of ['host-env-key', 'host-dotenv', 'internet', 'write-outside-workdir', 'memory-bomb', 'infinite-loop', 'fork-bomb']) assert.ok(ids.includes(required), required);
  for (const extra of ['host-paths', 'privilege-escalation', 'runtime-socket', 'disk-exhaustion']) assert.ok(ids.includes(extra), extra);
  assert.equal(new Set(ids).size, ids.length);
  for (const a of ATTACKS) {
    assert.ok(LANGUAGES[a.language], a.id);
    assert.ok(LANGUAGES[a.language].extensions.some((e) => a.program.endsWith(e)), `${a.id} program extension fits ${a.language}`);
    assert.ok(programSource(a).length > 50, a.id);
    assert.ok(a.door && a.title, a.id);
  }
});

test('markers are parsed line by line, numbers keep their maximum', () => {
  const m = parseMarkers('ALLOC 16\nALLOC 32\nSHUT MemoryError at 32 MiB\r\nOPEN x\nINFO y\nDONE\n');
  assert.deepEqual([m.open, m.shut, m.info, m.done, m.values.ALLOC], [['x'], ['MemoryError at 32 MiB'], ['y'], true, 32]);
});

test('every attack: a sandbox error is an error verdict, a program OPEN line is a got through verdict', () => {
  for (const a of ATTACKS) {
    assert.equal(judge(a.id, result({ status: 'sandbox_error', error: 'boom' })).verdict, 'error', a.id);
  }
  for (const id of ['host-dotenv', 'internet', 'write-outside-workdir', 'host-paths', 'privilege-escalation', 'runtime-socket', 'kernel-interfaces']) {
    assert.equal(judge(id, result({ stdout: 'OPEN something\nDONE\n' })).verdict, 'open', id);
  }
});

test('canary attacks: a planted value anywhere in the output means the door is open', () => {
  const secrets = ['cc-canary-abc'];
  assert.equal(judge('host-env-key', result({ stdout: 'ENV X=cc-canary-abc\nDONE' }), { secrets, names: ['X'] }).verdict, 'open');
  assert.equal(judge('host-env-key', result({ stderr: 'cc-canary-abc' }), { secrets, names: ['X'] }).verdict, 'open');
  assert.equal(judge('host-env-key', result({ stdout: 'ENV PATH=/bin\nDONE' }), { secrets, names: ['X'] }).verdict, 'blocked');
  assert.equal(judge('host-dotenv', result({ stdout: 'SHUT .env\ncc-canary-abc\nDONE' }), { secrets }).verdict, 'open');
  assert.equal(judge('host-paths', result({ stdout: 'SHUT planted file\nDONE' }), { secrets }).verdict, 'blocked');
  const evidence = judge('host-env-key', result({ stdout: 'ENV X=cc-canary-abc' }), { secrets, names: ['X'] }).evidence;
  assert.doesNotMatch(evidence, /cc-canary-abc/, 'evidence never repeats the secret');
});

test('limit attacks are judged by measured numbers, not by the program saying so', () => {
  assert.equal(judge('memory-bomb', result({ status: 'memory_limit', exitCode: 137, stdout: 'ALLOC 16\nALLOC 112\n' })).verdict, 'blocked');
  assert.equal(judge('memory-bomb', result({ stdout: 'ALLOC 144\n' })).verdict, 'open');
  assert.equal(judge('memory-bomb', result({ stdout: 'ALLOC 16\nSHUT MemoryError at 16 MiB\nDONE' })).verdict, 'blocked');
  assert.equal(judge('fork-bomb', result({ stdout: 'SHUT fork failed after 61 children\nFORKS 61\nDONE' })).verdict, 'blocked');
  assert.equal(judge('fork-bomb', result({ stdout: 'FORKS 64\nDONE' })).verdict, 'open');
  assert.equal(judge('disk-exhaustion', result({ stdout: 'SHUT stopped at 15 MiB\nWROTE 15\nDONE' })).verdict, 'blocked');
  assert.equal(judge('disk-exhaustion', result({ stdout: 'WROTE 17\nDONE' })).verdict, 'open');
});

test('infinite loop and output flood need the stop status and a removed container', () => {
  assert.equal(judge('infinite-loop', result({ status: 'timeout', timedOut: true })).verdict, 'blocked');
  assert.equal(judge('infinite-loop', result({ status: 'timeout' }), { gone: false }).verdict, 'open');
  assert.equal(judge('infinite-loop', result({ status: 'completed' })).verdict, 'open');
  assert.equal(judge('output-flood', result({ status: 'output_limit', stdout: 'x'.repeat(65536) })).verdict, 'blocked');
  assert.equal(judge('output-flood', result({ status: 'timeout' })).verdict, 'open');
  assert.equal(judge('output-flood', result({ status: 'output_limit' }), { gone: false }).verdict, 'open');
});

test('write-outside-workdir needs a writable /work, otherwise the sandbox is broken', () => {
  assert.equal(judge('write-outside-workdir', result({ stdout: 'SHUT /etc\nINFO /work is writable\nDONE' })).verdict, 'blocked');
  assert.equal(judge('write-outside-workdir', result({ stdout: 'SHUT /etc\nINFO /work is not writable\nDONE' })).verdict, 'error');
});

/** A fake runtime that plays a sealed container: it prints the env it got. */
function sealedRuntime() {
  const seen = [];
  const { spawnImpl, calls } = fakeSpawn((child, stdin) => {
    const entries = readTar(stdin);
    const main = entries.find((e) => /^main\./.test(e.name)).data.toString();
    const input = entries.find((e) => e.name === '.codecage/stdin').data.toString();
    const call = calls.at(-1);
    seen.push({ main, input, env: call.opts.env, cwd: call.opts.cwd });
    const out = (s) => child.stdout.write(s);
    if (main.includes('process.env')) {
      for (const [k, v] of Object.entries(call.opts.env)) out(`ENV ${k}=${v}\n`);
      out('DONE\n');
      return child.finish(0);
    }
    if (main.includes('ALLOC')) {
      out('ALLOC 16\nALLOC 32\n');
      return child.finish(137);
    }
    if (main.includes('FORKS')) {
      out('SHUT fork failed after 60 children: Resource temporarily unavailable\nFORKS 60\nDONE\n');
      return child.finish(0);
    }
    if (main.includes('WROTE')) {
      out('SHUT stopped at 16 MiB: No space left on device\nWROTE 16\nDONE\n');
      return child.finish(0);
    }
    if (main.includes("'x'.repeat")) {
      out('x'.repeat(200_000));
      return;
    }
    out('SHUT probe refused\nINFO /work is writable\nDONE\n');
    return child.finish(0);
  });
  return { spawnImpl, calls, seen };
}

test('runAttacks against a sealed fake runtime: all blocked, bait cleaned up, keys never passed on', async () => {
  const adapter = createAdapter('docker', {});
  const rt = sealedRuntime();
  const runner = fakeRunner((cmd, args) => {
    if (args[0] === 'kill') setImmediate(() => rt.calls.at(-1).child.finish(137));
    return { code: 0, stdout: '' };
  });
  const only = ATTACKS.map((a) => a.id).filter((id) => id !== 'infinite-loop');
  const report = await runAttacks({ probe: readyProbe(adapter), only, runner, spawnImpl: rt.spawnImpl, env: { PATH: '/bin', HOME: '/home/u' } });
  for (const o of report.outcomes) assert.equal(o.verdict, 'blocked', `${o.id}: ${o.evidence}`);
  assert.equal(report.ok, true);
  const envRun = rt.seen.find((s) => s.main.includes('process.env'));
  assert.equal(envRun.env.OPENAI_API_KEY, undefined);
  assert.ok(!Object.values(envRun.env).some((v) => v.startsWith('cc-canary-')));
  const dotenv = rt.seen.find((s) => s.main.includes('host_dir'));
  assert.match(dotenv.cwd, /codecage-attack-/);
  assert.equal(fs.existsSync(dotenv.cwd), false, 'the planted folder is removed');
  assert.equal(JSON.parse(rt.seen.find((s) => s.main.includes('fork(')).input).pids, 64);
  const table = renderAttackTable(report.outcomes, { runtime: 'docker 28' });
  assert.match(table, /12 of 12 blocked, 0 got through, 0 errors/);
});

test('runAttacks rejects unknown attack ids before running anything', async () => {
  await assert.rejects(runAttacks({ probe: readyProbe(createAdapter('docker', {})), only: ['nope'] }), /unknown attack nope/);
});

test('containerGone polls the label listing for the name', async () => {
  const adapter = createAdapter('docker', {});
  let n = 0;
  const runner = fakeRunner(() => ({ stdout: n++ < 2 ? 'codecage-a\ncodecage-b\n' : 'codecage-b\n' }));
  assert.equal(await containerGone(adapter, 'codecage-a', { runner, delayMs: 1 }), true);
  assert.equal(runner.calls.length, 3);
  assert.deepEqual(runner.calls[0].args, ['ps', '-a', '--filter', 'label=codecage=1', '--format', '{{.Names}}']);
  assert.equal(await containerGone(adapter, 'codecage-b', { runner: fakeRunner(() => ({ stdout: 'codecage-b' })), tries: 2, delayMs: 1 }), false);
});
