// The hardening flags, in one pure function. Every flag below closes one door,
// and the attack suite (src/attacks) has a program that walks up to that door.
// Values are validated before they enter the array, and nothing here ever
// copies a value from the host environment.
//
//   flag                                     door it closes                      attack
//   --network none                           internet, local network, exfil       internet, runtime-socket
//   --read-only                              writes to the image root             write-outside-workdir
//   --read-only-tmpfs=false (podman only)    podman's writable tmpfs on /tmp,     write-outside-workdir
//                                            /var/tmp and /run under --read-only
//   --tmpfs /work:...,size=N                 the only writable place, size capped disk-exhaustion
//   --memory N --memory-swap N               memory bomb, no swap escape          memory-bomb
//   --pids-limit N                           fork bomb                            fork-bomb
//   --cpus N                                 cpu starvation of the host           infinite-loop
//   wall clock timeout (execute.js)          endless run                          infinite-loop
//   --cap-drop ALL                           mount, raw sockets, chown, mknod     kernel-interfaces, privilege-escalation
//   --security-opt no-new-privileges         setuid binaries                      privilege-escalation
//   --user 65534:65534                       root inside the container            privilege-escalation
//   --env K=V only, client env allowlist     host API keys                        host-env-key
//   no -v, --mount, --volumes-from           host files, runtime socket           host-dotenv, host-paths, runtime-socket
//   --ipc none                               shared memory outside /work          write-outside-workdir
//   --ulimit nofile, core                    fd exhaustion, core dumps on disk    (defence in depth)
//   --log-driver none                        output flood landing on host disk    output-flood
//   output cap (execute.js)                  output flood in memory               output-flood
//   --rm, --name codecage-<random>, label    leftovers, kill by name              infinite-loop
//   --pull never                             a run fetching another image         (supply chain)

export const WORK_DIR = '/work';
export const SANDBOX_USER = '65534:65534';
export const LABEL = 'codecage=1';

// Bootstrap inside the container. Unpack the tar from stdin into /work, then
// replace the shell with the program, its stdin taken from the unpacked file.
// "$@" carries the command as separate arguments, so nothing is re-parsed.
export const BOOTSTRAP =
  'cd /work || exit 121; tar -x -f - || { echo "codecage: could not unpack the input" >&2; exit 121; }; exec "$@" < /work/.codecage/stdin';

// Flags one runtime needs and the other does not know. Podman's --read-only
// mounts writable tmpfs on /tmp, /var/tmp and /run (and leaves /dev and
// /dev/shm writable) unless --read-only-tmpfs=false is given. The attack suite
// caught this on the podman of the CI runner. The flag must be one argument,
// a separate "false" would be read as the image name. Docker has no such
// default.
export const RUNTIME_FLAGS = Object.freeze({
  docker: Object.freeze([]),
  podman: Object.freeze(['--read-only-tmpfs=false']),
});

const NAME_RE = /^codecage-[a-f0-9]{16}$/;
const OCI_RUNTIME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// Flags that must never appear. Checked by assertSafeArgs and by the tests.
export const FORBIDDEN = [
  '-v', '--volume', '--mount', '--volumes-from', '--privileged', '--device', '--cap-add',
  '--pid', '--uts', '--userns', '--cgroupns', '--env-file', '--add-host', '-p', '--publish', '-P', '--publish-all',
  '--group-add', '--security-opt=seccomp=unconfined', '-t', '--tty',
];

function mb(n) {
  return `${Math.round(n)}m`;
}

function cpus(n) {
  return String(Math.round(n * 100) / 100);
}

/**
 * Build the argument array for `<runtime> run`.
 * @param {object} spec validated request (spec.js)
 * @param {{name: string, ociRuntime?: string|null, runtime?: 'docker'|'podman'}} opts
 * @returns {string[]}
 */
export function buildRunArgs(spec, { name, ociRuntime = null, runtime = 'docker' }) {
  if (!NAME_RE.test(name)) throw new Error('container name must be codecage- plus 16 hex chars');
  const runtimeFlags = RUNTIME_FLAGS[runtime];
  if (!runtimeFlags) throw new Error(`unknown runtime "${runtime}"`);
  const l = spec.limits;
  const args = [
    'run',
    '--rm',
    '--interactive',
    '--name', name,
    '--label', LABEL,
    '--pull', 'never',
    '--network', 'none',
    '--read-only',
    ...runtimeFlags,
    '--tmpfs', `${WORK_DIR}:rw,nosuid,nodev,noexec,size=${mb(l.workDirMb)},mode=1777`,
    '--workdir', WORK_DIR,
    '--memory', mb(l.memoryMb),
    '--memory-swap', mb(l.memoryMb),
    '--cpus', cpus(l.cpus),
    '--pids-limit', String(l.pids),
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--user', SANDBOX_USER,
    '--ipc', 'none',
    '--ulimit', 'nofile=256:256',
    '--ulimit', 'core=0',
    '--log-driver', 'none',
    '--hostname', 'sandbox',
    '--entrypoint', '/bin/sh',
    '--env', `HOME=${WORK_DIR}`,
    '--env', `TMPDIR=${WORK_DIR}/tmp`,
    '--env', 'LANG=C.UTF-8',
  ];
  for (const [k, v] of spec.env) args.push('--env', `${k}=${v}`);
  if (ociRuntime) {
    if (!OCI_RUNTIME_RE.test(ociRuntime)) throw new Error('OCI runtime name must be lowercase letters, digits, dot, dash or underscore');
    args.push('--runtime', ociRuntime);
  }
  if (!/^[a-z0-9]/.test(spec.image)) throw new Error('image reference must start with a letter or digit');
  args.push(spec.image, '-c', BOOTSTRAP, 'codecage', ...spec.command);
  assertSafeArgs(args);
  return args;
}

/** Fail closed if a forbidden flag or a bare --env KEY ever slips in. */
export function assertSafeArgs(args) {
  const imageAt = args.findIndex((a, i) => i > 0 && !a.startsWith('-') && !isFlagValue(args, i));
  const flags = imageAt === -1 ? args : args.slice(0, imageAt);
  for (let i = 0; i < flags.length; i++) {
    const a = flags[i];
    const bare = a.split('=')[0];
    if (FORBIDDEN.includes(a) || FORBIDDEN.includes(bare)) throw new Error(`refusing to pass ${a} to the runtime`);
    if ((a === '--env' || a === '-e') && !/^[A-Z_][A-Z0-9_]*=/.test(flags[i + 1] ?? '')) throw new Error('every --env needs an explicit KEY=VALUE');
    if (a === '--network' && flags[i + 1] !== 'none') throw new Error('network must be none');
    if (a === '--security-opt' && !['no-new-privileges'].includes(flags[i + 1])) throw new Error('unexpected --security-opt');
    if (bare === '--read-only-tmpfs' && a !== '--read-only-tmpfs=false') throw new Error('--read-only-tmpfs must be false');
  }
  return true;
}

const TAKES_VALUE = new Set([
  '--name', '--label', '--pull', '--network', '--tmpfs', '--workdir', '--memory', '--memory-swap', '--cpus', '--pids-limit',
  '--cap-drop', '--security-opt', '--user', '--ipc', '--ulimit', '--log-driver', '--hostname', '--entrypoint', '--env', '--runtime',
]);

function isFlagValue(args, i) {
  return TAKES_VALUE.has(args[i - 1]);
}
