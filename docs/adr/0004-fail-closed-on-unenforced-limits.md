# ADR 0004. Refuse to run when the runtime cannot enforce the limits

## Status
Accepted, 2026-11-27

## Context
Some setups accept `--memory`, `--pids-limit` and `--cpus` and then ignore them, for example
rootless podman on cgroup v1, or docker without swap accounting. The run would look normal and
the memory bomb or fork bomb would reach the host.

## Decision
Before a run, codecage reads `info` and requires that memory, swap, pids and cpu limits are
reported as supported, and that the server OS is Linux. Unknown counts as unsupported. The state
`limits_unenforced` stops `run`, `attack` and the MCP tool with a fix hint. There is no override
flag in 0.1.0.

## Consequences
+ A green run means the limits were in force, as far as the runtime reports them.
- Hosts that could run code safely enough for some users are refused.
- The check trusts the runtime's own report. A daemon with a custom default seccomp profile or
  other changes that `info` does not show is not detected.

## Confirmation
`test/detect.test.js`, one case per row of the readiness table.
