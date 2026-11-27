# Contributing

Thank you for helping. Small, focused pull requests are easiest to review.

- Node.js 22.5 or newer. No runtime or dev dependencies, only the standard library.
- Run `node --test` before you open a pull request. Unit tests must not need a container runtime
  or the network. With docker or podman running, `CODECAGE_INTEGRATION=1 node --test
  test/integration.test.js` and `node bin/codecage.js attack` run the container tests.
- Code must run unchanged on Windows, macOS and Linux. Use `path.join`, spawn with argument
  arrays and `shell: false`, and `os.tmpdir()` for temp files.
- A new hardening flag goes into `src/sandbox/argv.js` with a line in its flag table, a test in
  `test/argv.test.js`, and an attack in `src/attacks/` that shows what it stops.
- A new attack is a program in `src/attacks/programs/` that prints `OPEN`, `SHUT`, `INFO` and
  `DONE` markers, plus an entry with a judge in `src/attacks/suite.js` and judge tests. Attack
  programs never print the content of a real credential file.
- A new language needs an image pinned by index digest in `src/sandbox/languages.js`, with `sh`
  and `tar` present in the image.
- A prompt change is a new versioned file in `src/prompts/` and a new `PROMPT_VERSION`.
- Decisions that are hard to reverse get an ADR in `docs/adr/`.
- Docs, comments and messages use plain sentences, no dash characters as punctuation, no emoji.
