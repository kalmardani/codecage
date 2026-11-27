# Changelog

The format follows Keep a Changelog, and the project uses semantic versioning. Versions below
1.0.0 make no stability promise.

## 0.1.0, 2026-11-27

### Added
- `codecage run`: python, node and sh programs in a fresh container per run, on images pinned
  by index digest, with input files and stdin copied in as a tar stream on stdin.
- Hardening flags, each mapped to the attack it stops: no network, read only root, size limited
  tmpfs work dir, memory with equal swap, pids and cpu limits, all capabilities dropped, no new
  privileges, user 65534, IPC off, file descriptor and core limits, no log driver, `--rm`, a
  random container name and a label, `--pull never`.
- A wall clock timeout that kills and removes the container through the runtime by name, then
  the client, plus a final removal for containers created after the stop. Output caps that stop
  the run. SIGINT and SIGTERM stop active containers.
- Runtime adapters for docker and podman through their CLI, runtime detection and
  `codecage doctor`. codecage refuses to run when the runtime does not report enforced memory,
  swap, pids and cpu limits on Linux.
- `codecage attack` with thirteen attack programs: host env key, host `.env`, internet, write
  outside the work dir, memory bomb, infinite loop, fork bomb, host paths, privilege
  escalation, runtime socket, disk exhaustion, kernel interfaces and output flood.
- `codecage mcp`, an MCP stdio server with `run_code` and `describe_sandbox`, and operator
  maximums an agent cannot exceed.
- A library API, `runCode`, `runAttacks`, `selectRuntime`.
- `codecage demo`, a model writes code for a task and codecage runs it, with the `openai`,
  `anthropic`, `claude-cli`, `codex-cli` and `fake` adapters, API key, OAuth (client
  credentials, PKCE, device grant) and own subscription through the official CLIs.
- `codecage pull` for the pinned images.

### Fixed
- On podman, `--read-only` comes with writable tmpfs mounts on `/tmp`, `/var/tmp` and `/run`, and
  the `write-outside-workdir` attack got through in CI. The podman run now adds
  `--read-only-tmpfs=false`, and the guard refuses any other value of that flag.
