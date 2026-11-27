// Back of the envelope for codecage 0.1.0, kept as code so every number in
// DEVELOPER.md can be recomputed. Run with: node docs/envelope.mjs
const MiB = 1024 * 1024;
const KiB = 1024;
const out = (label, value) => console.log(`${label.padEnd(58)} ${value}`);

// Compressed image sizes, linux/amd64, read from the registry on 2026-11-27.
const images = { python: 17.8, node: 62.5, sh: 3.9 };
out('first pull of all images, MB', Object.values(images).reduce((a, b) => a + b, 0).toFixed(1));

// Largest tar stream: code, files, stdin, one 512 byte header per entry
// (files plus parent directories), padding and the end of archive record.
const code = 1 * MiB;
const files = 8 * MiB;
const stdin = 1 * MiB;
const entries = 64 + 64 + 2;
const tar = code + files + stdin + entries * 512 * 2 + 10240;
out('largest tar stream, MiB', (tar / MiB).toFixed(2));

// tmpfs pages are charged to the container memory cgroup.
const memoryMb = 256;
const workDirMb = 64;
out('memory left when /work is full, MiB', memoryMb - workDirMb);
for (const n of [1, 4, 8]) out(`${n} parallel runs, MiB and cpus`, `${n * memoryMb} MiB, ${n} cpus`);

// Output caps. JSON escaping turns one control byte into up to 6 chars (\u0000).
const cliCap = 1 * MiB;
const mcpCap = 16 * KiB;
out('CLI result worst case, MiB', ((2 * cliCap * 6) / MiB).toFixed(1));
out('MCP output in agent context, tokens at 4 chars per token', (2 * mcpCap) / 4);

// Attack suite: run time per attack in seconds, plus container start and the
// extra cost of the three attacks that end with a kill and remove.
const runs = { env: 0.2, dotenv: 0.2, net: 1.0, write: 0.2, mem: 1.5, loop: 3.0, fork: 1.5, hostpaths: 0.2, priv: 0.2, socket: 0.2, disk: 1.0, kernel: 0.2, flood: 0.5 };
const start = 0.8;
const killCost = 0.6;
const n = Object.keys(runs).length;
const suite = Object.values(runs).reduce((a, b) => a + b, 0) + start * n + killCost * 3;
out('attacks', n);
out('attack suite wall clock, s', suite.toFixed(1));

// Demo token cost. Assumed prices, check the provider page on the day.
const systemChars = 1800;
const taskChars = 400;
const outTokens = 450;
const feedbackChars = 4000;
const maxOut = 2048;
const priceIn = 3 / 1e6;
const priceOut = 15 / 1e6;
const call1In = (systemChars + taskChars) / 4;
const call2In = call1In + outTokens + feedbackChars / 4;
const typical = call1In * priceIn + outTokens * priceOut;
const worst = (call1In + call2In) * priceIn + 2 * maxOut * priceOut;
out('demo call 1 input tokens', Math.round(call1In));
out('demo call 2 input tokens', Math.round(call2In));
out('demo typical, USD', typical.toFixed(4));
out('demo worst case, USD', worst.toFixed(4));
out('100 demos typical, USD', (100 * typical).toFixed(2));
