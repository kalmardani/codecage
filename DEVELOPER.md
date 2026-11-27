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
and fails if any of them gets through. With `codecage demo` a model writes code for a small task
and codecage runs it in the sandbox.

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
| The hardening flags, including flags only one runtime needs (`RUNTIME_FLAGS`) | `src/sandbox/argv.js` |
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
| B1 code into container | Elevation (escape to the host) | Fixed flag set, every flag mapped to an attack in the suite. `--cap-drop ALL`, `--security-opt no-new-privileges`, `--user 65534:65534`, `--read-only` (on podman with `--read-only-tmpfs=false`, see below), default seccomp profile never disabled, no `--privileged`, no devices, no host namespaces. A kernel bug is the accepted residual risk, stated in README and SECURITY.md |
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
| 2 | yes | yes | none | 125 or 121 | sandbox_error | null | false | null |
| 3 | yes | any | time | any | timeout | time | true | null |
| 4 | yes | any | output | any | output_limit | output | false | null |
| 5 | yes | no | none | 137 | memory_limit | memory | false | 137 |
| 6 | yes | no | none | other | completed | null | false | E |
| 7 | yes | no | none | none (client ended by a signal) | sandbox_error | null | false | null |

Exit 121 is the bootstrap's own code when it cannot unpack the input (row 2 needs its message on
stderr). Row 7 was added during coding, when the case of a client killed from outside turned up.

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

## Architecture

See `docs/adr/` for the decisions. One process, one deployable (a modular monolith in the
canon's terms). The steps of a run happen in a fixed order chosen by code. Nothing in `run`,
`attack`, `doctor` or `mcp` calls a model. In `demo` the model is one step that proposes a
program; code validates its shape and the sandbox runs it.

```
request -> validateRequest (spec, limits, policy) -> selectRuntime (info, readiness table)
        -> ensureImage (inspect, pull by digest) -> packPayload (tar in memory)
        -> buildRunArgs (hardening flags, assertSafeArgs) -> spawn runtime client, tar on stdin
        -> collect stdout/stderr up to the cap | timer | cap -> kill + rm -f by name -> reap
        -> classify (decision table) -> RunResult JSON
```

The MCP protocol versions accepted are 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05, the
newest is offered by default (`src/mcp/server.js`).

### Agent card for `codecage demo`

| Item | Value |
|---|---|
| Task | write one program for a user given task, run it in the sandbox |
| Why not a single call | it is a single call plus at most one repair call; the shape is a fixed workflow, not an open loop |
| Pattern against prompt injection | action selector with a closed output (language and code); the code can only run in the sandbox |
| Inputs and trust | task text from the user (trusted author, fenced anyway), sandbox output (untrusted, capped at 4 000 chars, fenced) |
| Tools | none for the model. codecage runs the code |
| Private data, untrusted content, outbound channel | the sandboxed code has no private data and no network; the model sees only the task, its own code and the capped output |
| Limits | two model calls, the provider timeout, the sandbox limits, `CODECAGE_MAX_BUDGET_USD` for the claude CLI |
| Memory | none |
| Log | the JSON summary records provider, model, prompt version, per call tokens and time, every round with its result |
| Eval | none yet, see "Not verified" |

## Module map

| Module | Responsibility |
|---|---|
| `bin/codecage.js` | entry point |
| `src/cli.js` | argument parsing, commands (run, attack, doctor, pull, demo, auth, mcp), exit codes, signal handlers |
| `src/index.js` | library API, runtime selection cache, `runCode` |
| `src/sandbox/spec.js` | request validation, sizes, file names, env pairs, image references |
| `src/sandbox/limits.js` | defaults, bounds, operator ceilings |
| `src/sandbox/languages.js` | images by digest, commands, file names |
| `src/sandbox/tar.js` | ustar writer and reader, the payload layout |
| `src/sandbox/argv.js` | the hardening flags, the bootstrap, the forbidden flag guard |
| `src/sandbox/execute.js` | spawn, stream, caps, timeout, kill and remove by name, reap, active container registry |
| `src/sandbox/classify.js` | the result decision table |
| `src/sandbox/images.js` | image presence and pull |
| `src/runtime/adapters.js` | docker and podman adapters, the client env allowlist |
| `src/runtime/detect.js` | probing, info parsing, the readiness table, selection |
| `src/attacks/suite.js` | attack definitions, bait, judges, the suite runner |
| `src/attacks/programs/` | the thirteen attack programs |
| `src/attacks/report.js` | the attack table |
| `src/report/sanitize.js` | terminal control character filter |
| `src/mcp/server.js` | MCP stdio server, `run_code`, `describe_sandbox`, operator policy |
| `src/demo/agent.js`, `schema.js`, `src/prompts/demo-v1.md` | the demo loop, its answer schema, the versioned prompt |
| `src/model/*.js` | provider adapters (`openai`, `anthropic`, `claude-cli`, `codex-cli`, `fake`) and their resolution |
| `src/auth/*.js` | OAuth grants, token cache, OAuth config, subscription CLIs, `auth status`, browser opening |
| `src/http.js`, `src/proc.js` | fetch with timeout and retries, the process runner |

The import graph has no cycles. `cli` and `mcp` import `index`, `index` imports `sandbox`,
`runtime` and `attacks`, `attacks` imports `sandbox` and `runtime`, the model and auth modules
are imported only by `cli` and `demo`. Nothing imports `cli`.

What stays in code and what goes to the model (demo only).

| Code | Model |
|---|---|
| every flag, limit, image and the decision to run | the program text and its language |
| the answer schema, the number of calls, what output is fed back | the correction after a failed run |

## How to test

```
node --test
```

120 tests. Without a container runtime 114 pass and the 6 integration tests skip with the reason.
No network, no secrets. The unit tests use a fake runtime client (`test/_helpers.js`) that reads
the tar payload and plays a sealed container, a fake runner that records every control call
(kill, rm, ps, info), recorded `docker info` and `podman info` documents, local fake OAuth and
chat servers on 127.0.0.1, and the `fake` model adapter. In addition, the tar test unpacks the payload
with the system `tar` and runs the real bootstrap under a local `sh` with `/work` replaced by a
temp folder, where those exist.

With docker or podman running Linux containers:

```
CODECAGE_INTEGRATION=1 node --test test/integration.test.js
node bin/codecage.js attack
```

`CODECAGE_INTEGRATION=0` skips the integration file, `1` makes it fail without a ready runtime,
unset runs it when a runtime is ready. CI sets `0` for the unit matrix and `1` for the
integration jobs.

## Desk check

Trace table for the stop path in `execute` (values printed by running the code against the
fake runtime, timeout lowered for the run).

| Input | Control calls through the runtime | Client SIGKILL | status | exitCode | timedOut | limitHit |
|---|---|---|---|---|---|---|
| A, program exits 0 | none (`--rm` removes the container) | no | completed | 0 | false | null |
| B, endless program, timer fires, container exists | `kill <name>`, `rm -f <name>`, then the reap `rm -f <name>` | no, the client exits after the kill | timeout | null | true | time |
| C, boundary, timer fires before the container exists (kill and rm find nothing) | `kill <name>`, `rm -f <name>`, reap `rm -f <name>` after the client exits | yes, after the grace period | timeout | null | true | time |

Trace table for the limits with an MCP operator ceiling of 5 000 ms (`mcpPolicy` then
`resolveLimits`).

| Request | timeoutMs | memoryMb | workDirMb | outputBytes | Outcome |
|---|---|---|---|---|---|
| `{}` | 5000 | 256 | 64 | 16384 | the default 10 000 is lowered to the ceiling, the agent default output cap applies |
| `{ timeoutMs: 6000 }` | | | | | rejected, "timeoutMs 6000 is above the maximum 5000 ms set by the operator" |
| `{ memoryMb: 64, workDirMb: 64 }` (boundary) | | | | | rejected, "workDirMb (64) must be smaller than memoryMb (64), the work dir lives in memory" |

Reader pass, in my own words. codecage checks the request before it touches anything and wants
a known language, code under 1 MiB, file names that are plain relative paths, explicit env
values, and limits within bounds and under the operator's ceiling. Docker is asked for `info`
first, podman second, and the first one that says Linux and reports memory, swap, pids and cpu
support is used. Once the pinned image is present, code, files and stdin go into a tar in
memory. The runtime client starts with a fixed set of flags and an environment that only holds
runtime settings, and the tar is piped into it. Inside, a shell line unpacks the tar into the
tmpfs and replaces itself with the program. Output is collected up to a cap. When the cap or the
clock runs out, codecage kills and removes the container by name, kills the client if it is
still there, and removes the name once more after the client is gone. Every exit is then sorted
into one of five statuses. The attack suite runs thirteen programs this way, plants random fake
secrets beforehand and checks the output and the measured numbers afterwards. This paraphrase
matches the intent.

Divergences found during the pass and fixed. The kernel interface attack treated a path that
the runtime masks with `/dev/null` as open, because opening it succeeds; it now checks the
device number and reads at most one byte. A canary judge crashed when a test called it
without bait; missing bait now counts as empty. Also, a client killed by a signal from outside
fell through to `completed` with a null exit code; it is now row 7 of the result table.

## Verified

- 2026-11-27, macOS (Darwin 24.6, x64), Node 24.22.1: `node --test` ran 117 tests, 111 passed,
  6 integration tests skipped (no container runtime on this machine).
- 2026-11-27, same machine, Node 22.5.1 (the minimum in `engines`): `node --test` ran 117 tests,
  111 passed, 6 skipped.
- 2026-11-28, after the podman fix, `node --test` ran 120 tests on Node 24.22.1 and on Node
  22.5.1, 114 passed and 6 skipped on each.
- 2026-11-27, `CODECAGE_INTEGRATION=1 node --test test/integration.test.js` fails with "a
  container runtime is required" when no runtime is present, as intended.
- 2026-11-27 16:56 UTC, real smoke test with the `claude-cli` adapter (Claude Code CLI 2.1.329,
  subscription sign in, model reported as `claude-fable-5-2`), run from an empty scratch folder:

  ```
  node bin/codecage.js demo --provider claude-cli --dry-run --json \
    "print the first ten prime numbers, one per line"
  ```

  Exit 0, status `dry_run`, one model call (5.6 s), a valid closed schema answer with a python
  program for the first ten primes (shown in README). The CLI reported 12 354 input and 135
  output tokens and an API equivalent of 0.20 USD. codecage's own prompt for this task is 1 333
  characters (system prompt plus task message, measured by code), about 330 tokens, so about 97
  percent of the input is context the `claude` CLI adds by itself (for example the user's own
  instruction files). Nothing ran in a sandbox, because this machine has no container runtime.
- 2026-11-27, `codecage mcp --max-timeout 30` over stdio by hand. `initialize` answered with
  protocol 2025-11-25, a `run_code` call with `timeout_seconds: 120` was rejected with the field
  and the maximum, a valid call reported "no usable container runtime" as a tool error.
- 2026-11-27, `codecage doctor` and `codecage run` without a runtime gave exit 4 and exit 125 with
  the fix lines shown in README.
- Image digests. The three index digests were read from the registry API on 2026-11-27 and
  checked to include linux/amd64 and linux/arm64.
- Action pins. actions/checkout v7.0.1 (`3d3c42e5...`) and actions/setup-node v7.1.0
  (`949feb24...`) are the latest releases on 2026-11-27, read from the GitHub API.

**Container behaviour is verified only by CI.** This machine has no docker and no podman. Every
statement about what happens inside a real container (the flags are accepted, the bootstrap
unpacks with the image's tar, each attack is blocked, the timeout removes the container, killing
only the client leaves docker's container running, the memory and output limits produce the
documented statuses) rests on the `integration-docker` and `integration-podman` jobs and their
`codecage attack` steps in `.github/workflows/ci.yml`.

- 2026-11-27, CI run 1 on commit 534defe. All six unit jobs (ubuntu, macOS, Windows, Node 22
  and 24) and `node-minimum` (Node 22.5.1) passed. `integration-docker` passed on docker 29.4.2,
  the integration tests and 13 of 13 attacks blocked, no leftover container.
  `integration-podman` on podman 5.7.0 passed `doctor`, `pull` and the integration tests, and
  12 of 13 attacks were blocked, among them the memory bomb (killed after 112 MiB of a 128 MiB
  limit) and the fork bomb (fork failed after 63 children, limit 64). `write-outside-workdir`
  got through, it wrote `/tmp/codecage-probe` and `/var/tmp/codecage-probe`.

### The podman read only finding

Podman's `--read-only` comes with `--read-only-tmpfs=true` by default, which mounts writable
tmpfs on `/tmp`, `/var/tmp` and `/run` and leaves `/dev` and `/dev/shm` writable. Docker has no
such default, which is why the docker job stayed green. With the fix, `RUNTIME_FLAGS` in
`src/sandbox/argv.js` makes the podman run add `--read-only-tmpfs=false` (one argument, since a
separate `false` would be taken as the image), right after `--read-only`. Podman documents this
flag for versions 4 and 5. `assertSafeArgs` refuses any other value of the flag, `test/argv.test.js`
checks the podman argument list against the docker one, and `test/execute.test.js` checks that
the podman adapter passes the flag. The `write-outside-workdir` program already tries `/run`,
`/dev` and `/dev/shm` besides `/tmp` and `/var/tmp`, so the next podman run checks all of them.

Because rootless podman on the runner enforces the limits (the readiness gate passed and the
limit attacks were stopped), `integration-podman` is now a required job like the docker one.

## Not verified

- The podman fix itself until the CI run on the fixed commit is green.
- Container behaviour on any other host than the ubuntu runner (docker 29.4.2, podman 5.7.0),
  for example Docker Desktop on macOS or Windows, rootful podman, or podman 4.
- The attack judges on other runtimes or hosts than the CI runner. A false "got through" is
  possible where a runtime mounts something the host-paths allowlist does not know, or exposes
  a device the kernel attack does not expect.
- The podman info parsing against a recorded document; the unit test uses a hand written one,
  and the CI run showed only that the real podman 5.7.0 output was read as ready.
- The `openai` and `anthropic` adapters against the real hosted APIs (local fake servers only).
- The `codex-cli` adapter with the real `codex exec`, and `auth login claude|chatgpt` end to
  end (both CLIs were already signed in, the interactive path ran only against a fake runner).
- OAuth against a real identity provider, and opening the browser.
- The demo with a real run of the generated program (no runtime here), and demo quality in
  general. There is no eval set with a threshold.
- The wall clock overhead of a run (about one second is an estimate) and the 22 s estimate for
  the attack suite.
- `CODECAGE_OCI_RUNTIME` with any alternative OCI runtime.
- SIGINT and SIGTERM handling during a run (`stopAll`), which is only exercised indirectly.

## Known gaps

- If codecage itself is killed with SIGKILL during a run, the container can outlive it.
  `codecage doctor` lists leftovers by label; there is no cleanup command yet.
- Files the program writes are not returned.
- Exit 137 without a codecage stop is reported as the memory limit even when the program killed
  itself.
- The runtime selection is cached for the life of the process, so a long running MCP server
  does not notice a runtime that stops later; the run then fails as a sandbox error.
- The MCP server handles one request at a time.
- The ISO compliance templates of the canon (`docs/compliance/`) were not copied. They include
  bash scripts, which the platform rule forbids in the product. The owner decides whether a
  compliance folder belongs in an open source tool.
- Model prices are not known to the tool, so cost appears only when a provider reports it.
