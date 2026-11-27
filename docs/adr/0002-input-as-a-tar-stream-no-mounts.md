# ADR 0002. Input travels as a tar stream on stdin, nothing is ever mounted

## Status
Accepted, 2026-11-27

## Context
The program needs its source, input files and its own stdin. A bind mount is the usual way, and
it is also the usual way a sandbox leaks. A mount of the project folder exposes `.env`, `.git`
and keys, a wrong path exposes the home folder, and a writable mount lets the code change files
on the host. `docker cp` does not work into a read only root or a tmpfs.

## Decision
codecage writes a small ustar archive in memory (`src/sandbox/tar.js`) with the code, the input
files, a `tmp/` folder and the program's stdin as `.codecage/stdin`. The container starts with
`/bin/sh -c <bootstrap>`, which unpacks the archive from stdin into the tmpfs at `/work` and then
`exec`s the program with its stdin redirected from the unpacked file. No `-v`, `--mount` or
`--volumes-from` flag exists in the code, and `assertSafeArgs` refuses them.

## Consequences
+ Nothing on the host is visible inside the container, whatever the caller passes.
+ The same mechanism works on every runtime and every host OS.
- Input is limited to what fits in memory (8 MiB of files, 1 MiB of stdin, 1 MiB of code).
- Output files written by the program are lost with the container; only stdout and stderr come
  back. Returning files is a candidate for a later version.
- The program reads stdin from a file, so it cannot be interactive.

## Confirmation
`test/tar.test.js` checks the archive against its own reader, the system tar and the real
bootstrap under a local shell. The host-dotenv and host-paths attacks check it in a container.
