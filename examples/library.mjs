// The library API. From a clone: node examples/library.mjs
import { runCode } from '../src/index.js';

const result = await runCode({
  language: 'python',
  code: 'import sys\nprint(sum(int(x) for x in sys.stdin.read().split()))',
  stdin: '1 2 3 4',
  limits: { timeoutMs: 5000, memoryMb: 128 },
});
console.log(JSON.stringify({ status: result.status, exitCode: result.exitCode, stdout: result.stdout, durationMs: result.durationMs }, null, 2));
