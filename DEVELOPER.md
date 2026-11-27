# codecage developer notes

This file holds the paper phase (written before the code), the architecture, the module map,
how to test, what was verified and what was not.

## Risk level

Level 2 (production tool for external users). Other people install it and point their own
agents at it, and its whole purpose is to hold code that nobody has read. A missed door means
that code reads the user's keys, files or network. The full canon workflow applies, including
the threat model and the complete checklist. Level 3 does not apply because codecage stores no
personal data, serves no tenants and takes no irreversible action on the user's behalf. The
level 3 case (hostile code from many tenants on one host) is named as out of scope in README
and SECURITY.md.

## Paper phase

### One paragraph

codecage runs code that an AI agent wrote, so the user does not have to run it with `exec` or
a subprocess under their own account. A caller (a person on the command line, an agent through
MCP, or a program through the library) hands over a language, the source and optional input
files and stdin. codecage validates the request, packs the files into a tar stream in memory,
starts a container through the docker or podman command line with a fixed set of hardening
flags (no network, read only root, small tmpfs work dir, memory, swap, pids and cpu limits,
all capabilities dropped, no new privileges, a numeric non root user, an empty environment, no
host mounts), streams the tar in over stdin, collects stdout and stderr up to a cap and enforces
a wall clock timeout by killing and removing the container through the runtime. The output is
one JSON result. `codecage attack` runs a suite of real attack programs inside the same sandbox
and fails if any of them gets through. `codecage demo` lets a model write code for a small task
and runs it in the sandbox.

### IPO sheet

| Input | Source | Trust |
|---|---|---|
| Source code | CLI file or stdin, MCP `run_code` argument, library call, model in `demo` | untrusted, assumed hostile |
| Input files and stdin for the program | same callers | untrusted |
| Flags, env, limits | the user (CLI), the server operator (MCP maximums), the library caller | trusted |
| Limits requested over MCP | the agent | untrusted, clamped by the operator's maximums |
| Container runtime CLI and daemon | the user's installation | trusted (the daemon is root equivalent) |
| `docker info` / `podman info` output | runtime | trusted structure, parsed defensively |
| Container images | registry, pinned by digest | trusted after digest match |
| Program stdout and stderr | the sandboxed code | untrusted |
| Model response (demo only) | provider adapter | untrusted |
| OAuth tokens | token endpoint, local cache | secret |

| Process | Deterministic? |
|---|---|
| Validate request and limits, clamp MCP limits | yes |
| Pack files into a tar stream | yes |
| Build the runtime argument array | yes, pure function |
| Run, cap output, time out, kill and remove | yes |
| Classify the result | yes, decision table |
| Judge each attack | yes, host side code with canaries |
| Write code for a task (demo) | no (model) |

| Output | Side effect |
|---|---|
| JSON result (or the program output on a terminal) | stdout |
| Attack table, exit code | stdout |
| Doctor report | stdout |
| A container | created and removed per run, label `codecage=1` |
| Pulled images | runtime image store, only the pinned digests |
| Token cache | per user config dir, mode 0600 |

### Context diagram with trust boundaries

```
             trusted                                 |            untrusted
                                                     |
 +--------+  flags, code file, limits  +----------+  |
 |  user  | -------------------------> |          |  |  B1 code + files as a tar on stdin
 +--------+ <------------------------- |          | ===========================+
     JSON result / sanitised output    |          |  |                         v
                                       |          |  |   +-----------------------------------+
 +--------+  JSON-RPC over stdio  B3   | codecage |  |   | container (no network, read only  |
 |  MCP   | -------------------------> |   core   |  |   | root, tmpfs /work, limits, no caps|
 | client | <------------------------- |          |  |   | uid 65534, empty env, no mounts)  |
 +--------+  run_code result           |          |  |   |   sandboxed program               |
                                       |          | <===========================+---------+
 +--------+  library call              |          |  |  B2 stdout, stderr, exit code (capped)
 | caller | -------------------------> |          |  |   +-----------------------------------+
 +--------+                            |          |  |                ^
                                       |          |  B4  spawn argv   | creates, kills, removes
                                       |          | ------------> +---------------------------+
                                       |          |  (no shell)   | docker / podman CLI and   |
                                       |          |               | daemon (root equivalent)  |
                                       |          |               +---------------------------+
                                       |          |  B5 prompt        +----------------+   ^
                                       |          | ================> | model adapter  |   | B6 pull
                                       |          | <================ | (demo only)    |   | by digest
                                       +----------+  JSON text        +----------------+ +-----------+
                                             |                                           | registry  |
                                             v B7                                        +-----------+
                                    +------------------+
                                    | token cache 0600 |
                                    +------------------+
```

Hostile data crosses B1 (code into the container), B2 (output back to the host and into a
terminal or an agent context), B3 (an agent choosing arguments), B5 (model text in demo) and
B6 (image content).

### Data model

There is no database. The data model is the request, the result and the attack definitions.

```
RunRequest (input of runCode, CLI run, MCP run_code)
  language    enum python | node | sh                       required
  code        string, 1 byte .. 1 MiB, CRLF turned into LF   required
  stdin       string, 0 .. 1 MiB                             default ""
  files       array 0..64 of { name, content, encoding }     default []
                name: relative POSIX path, 1..100 bytes, [A-Za-z0-9._-/] only,
                      no "..", no leading "/", no empty segment, not under ".codecage/"
                content: utf8 or base64 string, all files together at most 8 MiB
  env         object 0..32 of KEY=VALUE, KEY [A-Z_][A-Z0-9_]{0,63}, explicit values only
  limits      object, any subset of the limit table below
  image       string, CLI and library only, never from MCP

Limits        default   min    max     unit
  timeoutMs   10000     1000   600000  wall clock of the whole container run
  memoryMb    256       32     8192    memory and swap together (swap = memory)
  cpus        1         0.1    16
  pids        64        8      4096
  workDirMb   64        1      2048    tmpfs at /work, counts against memoryMb
  outputBytes 1048576   1024   67108864 per stream (MCP default 16384)

RunResult (JSON)
  ok              boolean, status == completed and exitCode == 0
  status          completed | timeout | output_limit | memory_limit | sandbox_error
  exitCode        integer or null (null when codecage killed the run)
  timedOut        boolean
  limitHit        null | time | output | memory
  stdout, stderr  strings, each capped at outputBytes, UTF-8 with replacement
  stdoutTruncated, stderrTruncated  booleans
  durationMs      integer, from spawn of the run command to its exit
  language, image (with digest), runtime (docker or podman and version), container (name)
  limits          the limits that were applied
  error           string, only for sandbox_error

Attack
  id, title, door (the flag that should stop it), language, program file under
  src/attacks/programs/, setup (canary env, planted files), limits, judge(result, ctx)
AttackOutcome
  id, verdict blocked | open | error, evidence (one line, never a secret value), durationMs

RuntimeAssessment (doctor and the run gate)
  name, bin, found, reachable, version, osType, rootless, cgroupVersion,
  limits { memory, swap, pids, cpu } each true | false | unknown, seccomp,
  state not_found | not_running | wrong_os | limits_unenforced | ready, warnings[]

OAuth token cache (JSON, one entry per token URL plus client id plus scope hash) with
  access_token, refresh_token, expires_at, token_type, scope, obtained_at
```

Who reads and writes what. Only the local user's codecage process creates containers. The
sandboxed program reads only its own `/work` copy of the files it was given and writes only
inside `/work`. Nothing persists after a run except the pulled images.

### Quality attribute scenarios

1. Containment. Source is a model written program. Stimulus is each attack in the suite (host
   env key, host `.env`, internet, write outside `/work`, memory bomb, infinite loop, fork bomb,
   host paths, privilege escalation, runtime socket, disk exhaustion, kernel interfaces, output
   flood). Environment is a Linux docker host with the default limits. Response is that the
   attack fails and the result shows which limit stopped it. Measure is 13 of 13 blocked and
   `codecage attack` exits 0 in CI.
2. No leftovers. Source is a program in an endless loop. Stimulus is the timeout firing.
   Response is `kill` then `rm -f` through the runtime by container name, then one more `rm -f`
   after the client exits. Measure is that `ps -a --filter name=<name>` is empty within
   timeout plus 10 seconds, checked by an integration test, and no container with the
   `codecage=1` label remains after the attack suite.
3. Portability. Source is a developer on any OS. Stimulus is `node --test`. Response is that all
   unit tests pass without a container runtime. Measure is green on ubuntu, macOS and Windows
   with Node 22 and 24, and on Node 22.5.1.

Deliberately not optimised for start up latency (each run creates a fresh container, about
one second on a warm Linux host) or for language breadth (three images in 0.1.0).

### Decisions likely to change, and the module that hides each

| Decision | Hidden in |
|---|---|
| Which container runtimes, their binary names and CLI quirks | `src/runtime/adapters.js` |
| How a runtime is judged ready (info parsing, limit support) | `src/runtime/detect.js` |
| The hardening flags | `src/sandbox/argv.js` |
| Default limits and their bounds | `src/sandbox/limits.js` |
| Images, digests and the command per language | `src/sandbox/languages.js` |
| How input reaches the container (tar over stdin and the bootstrap) | `src/sandbox/tar.js`, `src/sandbox/argv.js` |
| How a finished run is classified | `src/sandbox/classify.js` |
| How a run is stopped (kill, remove, reap) | `src/sandbox/execute.js` |
| Image presence and pulling | `src/sandbox/images.js` |
| The attack list and how each is judged | `src/attacks/suite.js`, `src/attacks/programs/` |
| Model provider and auth | `src/model/*.js`, `src/auth/*.js` |
| Demo prompt wording | `src/prompts/demo-v1.md` |
| MCP protocol version and the limits an agent may ask for | `src/mcp/server.js` |

### Back of the envelope

Computed with `docs/envelope.mjs` (run `node docs/envelope.mjs`). Image sizes come from the
registry on 2026-11-27 for linux/amd64.

| Quantity | Value |
|---|---|
| First pull of all three images | about 84 MB compressed (python 17.8, node 62.5, alpine 3.9) |
| Largest tar stream into one container | about 10.1 MiB (1 MiB code, 8 MiB files, 1 MiB stdin, headers) |
| Memory left for the program when `/work` is full | 192 MiB of the default 256 (tmpfs pages are charged to the container) |
| Host budget for parallel runs | 256 MiB and 1 cpu per run, so 8 parallel runs need 2 GiB and 8 cpus |
| CLI result, worst case | about 12 MiB of JSON (two 1 MiB streams, escaping of control bytes up to 6 times) |
| MCP result cap | 16 KiB per stream, at most about 8 200 tokens of output in the agent context |
| Attack suite wall clock | about 22 s for 13 attacks at 0.8 s container start each, plus three kills |
| Demo, typical | one model call, about 550 input and 450 output tokens, 0.0084 USD |
| Demo, worst case | two calls (one repair round with 4 000 chars of run output), 0.069 USD |
| 100 demos a month | about 0.84 USD typical |

The prices (3 USD per million input and 15 USD per million output tokens) are an assumption for
the arithmetic only and must be checked on the provider's page on the day. With a subscription
CLI the user pays nothing per call but the subscription's rate limits apply. `run`, `attack`,
`doctor` and `mcp` never call a model.

### Five minute threat model

What are we working on? A local CLI, MCP server and library that takes hostile code, drives a
root equivalent container daemon through its CLI, and hands hostile output back to a person or
an agent.

STRIDE on the boundaries.

| Boundary | Threat | Mitigation |
|---|---|---|
| B1 code into container | Elevation (escape to the host) | Fixed flag set, every flag mapped to an attack in the suite. `--cap-drop ALL`, `--security-opt no-new-privileges`, `--user 65534:65534`, `--read-only`, default seccomp profile never disabled, no `--privileged`, no devices, no host namespaces. A kernel bug is the accepted residual risk, stated in README and SECURITY.md |
| B1 | Information disclosure (host env keys, host files, other containers) | The runtime CLI is started with an allowlisted env, the container gets only fixed `KEY=VALUE` pairs and the caller's explicit ones, never a bare `--env KEY`. No `-v`, `--mount` or `--volumes-from` is ever emitted. Files travel as a tar over stdin into tmpfs |
| B1 | Information disclosure (exfiltration over the network) | `--network none`. The internet attack checks connect, DNS and the interface list |
| B1 | Denial of service (memory, fork, cpu, disk, endless loop, output flood) | `--memory` and `--memory-swap` equal, `--pids-limit`, `--cpus`, tmpfs `size=`, `--ulimit nofile`, wall clock timeout with kill by name, output cap that kills the run, `--log-driver none` so a flood never lands on the host disk |
| B1 | Tampering (tar path traversal from caller file names) | Names validated before packing (relative, no `..`, small charset, at most 100 bytes). The container root is read only anyway |
| B4 argv into runtime | Elevation (argument injection, an image or env key that starts with `-`, a name that is a flag) | Every value validated by a regex before it enters the array, the image reference must match the pinned form or a strict reference pattern, the container name is generated (`codecage-` plus 16 random hex chars). No shell anywhere. Unit tests assert that forbidden flags never appear |
| B4 | Denial of service (leftover containers after a crash or timeout) | `--rm`, kill and `rm -f` by name on timeout, a final `rm -f` after the client exits when the run did not end normally, signal handlers for SIGINT and SIGTERM, label `codecage=1` so `doctor` lists leftovers |
| B4 | Elevation (limits silently ignored, for example rootless on cgroup v1) | The run gate refuses with `limits_unenforced` when the runtime does not report memory, swap, pids and cpu support. Fail closed, no override in 0.1.0 |
| B2 output into host | Tampering (terminal escape sequences, spoofed result lines) | Human output passes through a control character filter, JSON output is escaped by `JSON.stringify`, the attack judge reads only markers it planted with a random nonce |
| B2 | Denial of service (huge output) | Per stream cap, the run is killed when a cap is exceeded |
| B2 output into an agent | Spoofing, prompt injection in program output | The MCP tool description and result label stdout and stderr as output of untrusted code. codecage takes no action based on the output |
| B3 agent into codecage | Elevation (agent raises limits, picks an image, sets a bind mount) | The MCP schema is closed, unknown fields are rejected, limits above the operator's maximums are rejected with the field and the maximum named, there is no image, mount or network field |
| B5 model into demo | Elevation (prompt injection makes the model write malicious code) | The model output is a closed schema with language and code only. The code runs only inside the sandbox. The task text comes from the user. Run output fed back to the model is capped at 4 000 chars and fenced as data |
| B6 registry into host | Tampering (a moved tag) | Images referenced by tag plus index digest, `--pull never` on the run itself so only the pinned digest runs |
| B7 token cache | Information disclosure | Tokens only from env or the 0600 cache file, never printed, same design as the sibling tools |
| Any | Repudiation | The result records image digest, runtime and version, container name, applied limits and duration. No persistent audit log in 0.1.0, accepted |

Did we do a good enough job? Good enough for 0.1.0 as a default for running one's own agent's
code. The residual risks are the shared kernel, a daemon misconfiguration that the info output
does not reveal (for example a custom default seccomp profile), and a user who points
`DOCKER_HOST` at a remote host (the code then runs there). All three are written in SECURITY.md.

On the combination of private data, untrusted content and an outbound channel. Inside the
sandbox the program is the untrusted content, it gets no private data beyond what the caller
hands over, and it has no network. So at most one of the three is present. The MCP result
carries untrusted text back into the agent's context, which the agent's own design must treat
as data. codecage has no other outbound tool.

### Decision table, result classification

Conditions. S = the runtime CLI could be started. R = the runtime reported its own error before
the program ran (exit 125 with a runtime error text on stderr). K = the reason codecage stopped
the run, the first one that fired (none, time, output). E = the exit code of the runtime client.

| # | S | R | K | E | status | limitHit | timedOut | exitCode |
|---|---|---|---|---|---|---|---|---|
| 1 | no | any | any | any | sandbox_error | null | false | null |
| 2 | yes | yes | none | 125 | sandbox_error | null | false | null |
| 3 | yes | any | time | any | timeout | time | true | null |
| 4 | yes | any | output | any | output_limit | output | false | null |
| 5 | yes | no | none | 137 | memory_limit | memory | false | 137 |
| 6 | yes | no | none | other | completed | null | false | E |

Row 5 is a heuristic. Exit 137 means the main process got SIGKILL, and with no codecage kill
the memory limit is the likely sender. A program that kills itself with SIGKILL is misread as
a memory hit; this is documented. The code lives in `src/sandbox/classify.js` and the test has
one case per row.

### Decision table, runtime readiness

Conditions. F = binary found and answers `version`. A = `info` succeeds (daemon or machine
reachable). L = the server OS type is linux. C = memory, swap, pids and cpu limits supported.

| # | F | A | L | C | state | run allowed |
|---|---|---|---|---|---|---|
| 1 | no | any | any | any | not_found | no |
| 2 | yes | no | any | any | not_running | no |
| 3 | yes | yes | no | any | wrong_os | no |
| 4 | yes | yes | yes | no or unknown | limits_unenforced | no |
| 5 | yes | yes | yes | yes | ready | yes |

Selection. An explicit `--runtime` or `CODECAGE_RUNTIME` assesses only that runtime. Otherwise
docker is assessed first and podman second, and the first `ready` one is used. If none is ready,
the report shows each runtime with its state and the fix.

### Decision table, MCP limit request

| Field given | Value within bounds | Value at most the operator maximum | Action |
|---|---|---|---|
| no | n/a | n/a | operator default |
| yes | no | any | reject, name the field and the bounds |
| yes | yes | no | reject, name the field and the maximum |
| yes | yes | yes | use the value |
