# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub's "Report a vulnerability" form on the
repository's Security tab, not in a public issue. A sandbox escape, a planted value that becomes
visible inside the sandbox, a limit that does not hold, or a container that survives its timeout
all count. Include the version, the runtime and its version (`codecage doctor --json`), the
program and the command you ran. You will get an answer within a week.

## Supported versions

Only the latest 0.x release gets fixes.

## What codecage protects against

codecage runs code that nobody has read, typically written by an AI agent, so that the code does
not run with your account, your keys, your files and your network.

| Risk | What codecage does |
|---|---|
| The code reads API keys from the environment | The runtime client starts with an allowlisted environment, the container gets only fixed variables and explicit `KEY=VALUE` pairs. Tested by the `host-env-key` attack with planted fake keys |
| The code reads `.env`, SSH keys or other host files | Nothing is mounted. Code and input files travel as a tar stream on stdin into a tmpfs. Tested by `host-dotenv` and `host-paths` |
| The code sends data out or downloads more code | `--network none`. Tested by `internet` |
| The code takes over the host through the runtime | No socket is mounted, no network. Tested by `runtime-socket` |
| The code becomes root or uses kernel interfaces | Non root numeric user, all capabilities dropped, no new privileges, default seccomp profile, read only root. Tested by `privilege-escalation`, `kernel-interfaces`, `write-outside-workdir` |
| The code exhausts memory, processes, disk, cpu or output, or never ends | Memory and swap limit, pids limit, tmpfs size, cpu limit, output cap with kill, wall clock timeout that kills and removes the container by name. Tested by `memory-bomb`, `fork-bomb`, `disk-exhaustion`, `output-flood`, `infinite-loop` |
| Limits that the runtime silently ignores | codecage refuses to run unless the runtime reports memory, swap, pids and cpu support on Linux |
| Argument injection into the runtime CLI | Spawn with argument arrays and no shell, every value validated, a guard that refuses mount, privilege and namespace flags |
| Terminal escape sequences in the output | Removed in human readable output; JSON output is escaped |
| An agent asking for more through MCP | Closed schema without image, mount or network fields, limits capped by the operator |
| Model written code in `codecage demo` | It runs only in the sandbox; the model fills a closed JSON shape with language and code only |
| Secrets of the model connection | API keys and OAuth tokens are never printed, the token cache is mode 0600, subscriptions are used only through the official vendor CLIs, which run from an empty temporary folder |

## Known limits

Containers share the host kernel. codecage is a strong default for running your own agent's code,
not a boundary for hostile code from many tenants on one host. A kernel or runtime bug can break
out of a container. For hostile multi tenant code use a sandbox built on hardware virtualisation
(one small virtual machine per run); codecage can use such a runtime through
`CODECAGE_OCI_RUNTIME` if your container runtime offers it.

The runtime daemon is root equivalent. Anyone who can use codecage on a machine can already start
containers there.

codecage trusts the runtime's `info` output. If `DOCKER_HOST` or a runtime context points at a
remote machine, the code runs on that machine. A daemon with a changed default seccomp profile is
not detected unless it reports the profile as unconfined.

The suite reports user namespace creation inside the sandbox as information, not as a failure.
It widens the kernel surface but grants nothing on the host by itself.

Container behaviour is verified by the CI workflow against docker and podman on Linux. On
podman, `--read-only` alone leaves `/tmp`, `/var/tmp` and `/run` writable; codecage adds
`--read-only-tmpfs=false`, found by the attack suite in CI.
