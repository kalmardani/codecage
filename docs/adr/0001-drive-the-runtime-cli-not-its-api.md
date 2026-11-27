# ADR 0001. Drive the container runtime through its CLI, not its API socket

## Status
Accepted, 2026-11-27

## Context
codecage has to create, stop and remove containers on docker and podman, on Linux, macOS and
Windows, with zero dependencies. The runtimes offer an HTTP API on a socket and a command line
client. The client already knows how to find the daemon, a podman machine, a remote context or a
rootless socket, and how to attach stdin, stdout and stderr.

## Decision
Every runtime call is `spawn(<client>, [args], { shell: false })`. The client gets an allowlisted
environment (runtime settings, paths, proxies) and nothing else from the user's environment. The
run flags are built by one pure function (`src/sandbox/argv.js`); the two adapters differ only in
the binary and how `info` is requested and read (`src/runtime/adapters.js`, `detect.js`).

## Consequences
+ No socket path guessing, no HTTP client for a Unix socket or a Windows named pipe, no API
  version negotiation.
+ The argument array is a plain value that the tests check flag by flag.
- Each control call (kill, rm, ps, inspect) costs one process start, about 50 to 100 ms.
- CLI output formats can change between runtime versions. Only `--version`, `info` as JSON,
  `image inspect --format {{.Id}}` and `ps --format {{.Names}}` are parsed.

## Confirmation
`test/argv.test.js` and `test/detect.test.js`; the integration job in CI runs the real client.
