// Classify a finished run. One function, one branch per row of the decision
// table in DEVELOPER.md ("Decision table, result classification").

// The runtime's own failures (daemon errors, missing image) come back as exit
// 125 with an error text on stderr. The bootstrap uses 121 when it cannot
// unpack the input.
const RUNTIME_ERROR = /(Error response from daemon|^Error: |^docker: |^error |unable to find image|no such image|could not unpack the input)/im;

/**
 * @param {{started: boolean, exitCode: number|null, stderr: string, killReason: null|'time'|'output', spawnError?: string}} r
 * @returns {{status: string, limitHit: string|null, timedOut: boolean, exitCode: number|null, error: string|null}}
 */
export function classify(r) {
  // Row 1. The runtime client could not be started at all.
  if (!r.started) return { status: 'sandbox_error', limitHit: null, timedOut: false, exitCode: null, error: r.spawnError ?? 'the runtime could not be started' };
  // Row 3. Time ran out. The first reason that fired wins.
  if (r.killReason === 'time') return { status: 'timeout', limitHit: 'time', timedOut: true, exitCode: null, error: null };
  // Row 4. An output stream went over its cap.
  if (r.killReason === 'output') return { status: 'output_limit', limitHit: 'output', timedOut: false, exitCode: null, error: null };
  // Row 2. The runtime or the bootstrap reported its own error.
  if ((r.exitCode === 125 || r.exitCode === 121) && RUNTIME_ERROR.test(r.stderr ?? '')) {
    const line = String(r.stderr).trim().split('\n').filter(Boolean).pop() ?? '';
    return { status: 'sandbox_error', limitHit: null, timedOut: false, exitCode: null, error: line.slice(0, 300) };
  }
  // Row 7. The client itself was ended by a signal that codecage did not send.
  if (r.exitCode === null || r.exitCode === undefined) {
    return { status: 'sandbox_error', limitHit: null, timedOut: false, exitCode: null, error: `the runtime client ended by signal ${r.signal ?? 'unknown'}` };
  }
  // Row 5. SIGKILL that codecage did not send, most likely the memory limit.
  if (r.exitCode === 137) return { status: 'memory_limit', limitHit: 'memory', timedOut: false, exitCode: 137, error: null };
  // Row 6. The program ran to its end, with whatever exit code it chose.
  return { status: 'completed', limitHit: null, timedOut: false, exitCode: r.exitCode, error: null };
}
