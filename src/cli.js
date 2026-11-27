// Command line interface. Every feature is reachable from here: run, attack,
// doctor, pull, demo, auth and the MCP server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runCode, getRuntime, VERSION } from './index.js';
import { stopAll } from './sandbox/execute.js';
import { RuntimeUnavailableError, probeRuntime } from './runtime/detect.js';
import { RUNTIME_NAMES, clientEnv } from './runtime/adapters.js';
import { LANGUAGES, LANGUAGE_NAMES, imageRef, imageLabel, languageFromFile } from './sandbox/languages.js';
import { imagePresent, pullImage, ImageError } from './sandbox/images.js';
import { SpecError, MAX_CODE_BYTES, MAX_STDIN_BYTES, MAX_FILES_BYTES } from './sandbox/spec.js';
import { ATTACKS, runAttacks } from './attacks/suite.js';
import { renderAttackTable, renderAttackList } from './attacks/report.js';
import { termText, cell } from './report/sanitize.js';
import { resolveProviderConfig, createProvider, ConfigError } from './model/provider.js';
import { runDemo } from './demo/agent.js';
import { authStatus, renderAuthStatus } from './auth/status.js';
import { loadOAuthConfig, validateOAuthConfig } from './auth/config.js';
import { createTokenCache, cacheKey } from './auth/token-cache.js';
import { login as oauthLogin } from './auth/oauth.js';
import { loginWithCli } from './auth/subscription.js';
import { openBrowser } from './auth/browser.js';
import { startMcpServer, mcpPolicy } from './mcp/server.js';
import { defaultRunner } from './proc.js';

/** Exit codes for every command except run. */
export const EXIT = { ok: 0, fail: 1, usage: 2, model: 3, runtime: 4 };
/** Exit codes of `codecage run` when the program did not simply finish. */
export const RUN_EXIT = { timeout: 124, output: 123, memory: 137, error: 125 };

const HELP = `codecage ${VERSION}, a locked sandbox for code an AI agent wrote

Usage
  codecage run <file|-> [options]          run a program in the sandbox
  codecage run --code "<source>" --language <lang>
  codecage attack [--only id,id] [--json]  run the attack suite, fails if anything gets through
  codecage attack --list                   list the attacks without running them
  codecage doctor [--json]                 show runtimes, limits support, images, leftovers
  codecage pull [lang ...]                 pull the pinned images
  codecage demo "<task>" [options]         a model writes code for the task, codecage runs it
  codecage auth login [claude|chatgpt]     sign in (OAuth, or a vendor CLI)
  codecage auth status [--json]            show every connection type
  codecage auth logout                     remove the cached OAuth token
  codecage mcp [--max-* ...]               MCP server on stdio with the run_code tool

Run options
  --language <lang>        python, node or sh (default from the file extension)
  --code <source>          the program as a string instead of a file
  --stdin <file|->         the program's standard input
  --file <path>            copy a file into /work, repeatable, name=path to rename
  --env KEY=VALUE          set a variable inside the sandbox, repeatable
  --timeout <s>            wall clock limit (default 10)
  --memory <MiB>           memory limit, swap included (default 256)
  --cpus <n>               cpu limit (default 1)
  --pids <n>               process limit (default 64)
  --workdir-size <MiB>     size of /work (default 64)
  --max-output <bytes>     cap per output stream (default 1048576)
  --runtime <name>         docker or podman (default the first ready one)
  --image <ref>            use another image for the language (not pinned by codecage)
  --no-pull                do not pull a missing image
  --json                   print the JSON result instead of the program output
  --raw                    pass the program output through without the control character filter
  --quiet                  no progress or summary line on stderr

Demo options
  --provider <name>        openai, anthropic, claude-cli, codex-cli, fake
  --auth <kind>            api-key, oauth, subscription, none (default fits provider)
  --model <id>             model id (required for openai and anthropic)
  --language <lang>        force the language
  --dry-run                show the program without running it

MCP options
  --max-timeout <s> --max-memory <MiB> --max-cpus <n> --max-pids <n>
  --max-workdir <MiB> --max-output <bytes>      ceilings for what an agent may ask for

Exit codes
  run      the program's exit code, 124 timeout, 123 output cap, 137 memory limit,
           125 codecage or runtime error
  others   0 ok, 1 failed (an attack got through, demo not solved), 2 usage,
           3 model failed, 4 no usable runtime
`;

const OPTIONS = {
  language: { type: 'string' },
  code: { type: 'string' },
  stdin: { type: 'string' },
  file: { type: 'string', multiple: true },
  env: { type: 'string', multiple: true },
  timeout: { type: 'string' },
  memory: { type: 'string' },
  cpus: { type: 'string' },
  pids: { type: 'string' },
  'workdir-size': { type: 'string' },
  'max-output': { type: 'string' },
  runtime: { type: 'string' },
  image: { type: 'string' },
  'no-pull': { type: 'boolean' },
  json: { type: 'boolean' },
  raw: { type: 'boolean' },
  quiet: { type: 'boolean' },
  only: { type: 'string' },
  list: { type: 'boolean' },
  provider: { type: 'string' },
  auth: { type: 'string' },
  model: { type: 'string' },
  'dry-run': { type: 'boolean' },
  'oauth-config': { type: 'string' },
  grant: { type: 'string' },
  'no-browser': { type: 'boolean' },
  'max-timeout': { type: 'string' },
  'max-memory': { type: 'string' },
  'max-cpus': { type: 'string' },
  'max-pids': { type: 'string' },
  'max-workdir': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};

class UsageError extends Error {}

function num(value, name) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new UsageError(`${name} must be a number`);
  return n;
}

function readFileCapped(file, max, what) {
  const abs = path.resolve(file);
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new UsageError(`${what} not found: ${file}`);
  }
  if (!st.isFile()) throw new UsageError(`${what} is not a regular file: ${file}`);
  if (st.size > max) throw new UsageError(`${what} ${file} is larger than ${max} bytes`);
  return fs.readFileSync(abs);
}

async function readAllStdin(max) {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    if (total > max) throw new UsageError(`stdin is larger than ${max} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function limitsFromFlags(v) {
  const l = {};
  if (v.timeout !== undefined) l.timeoutMs = Math.round(num(v.timeout, '--timeout') * 1000);
  if (v.memory !== undefined) l.memoryMb = num(v.memory, '--memory');
  if (v.cpus !== undefined) l.cpus = num(v.cpus, '--cpus');
  if (v.pids !== undefined) l.pids = num(v.pids, '--pids');
  if (v['workdir-size'] !== undefined) l.workDirMb = num(v['workdir-size'], '--workdir-size');
  if (v['max-output'] !== undefined) l.outputBytes = num(v['max-output'], '--max-output');
  return l;
}

/** Build a RunRequest from flags. Exported for tests. */
export async function requestFromFlags(positionals, v, io) {
  const source = positionals[0];
  if (v.code !== undefined && source !== undefined) throw new UsageError('give either a file or --code, not both');
  if (v.code === undefined && source === undefined) throw new UsageError('give a program file, - for stdin, or --code');
  let code;
  if (v.code !== undefined) code = v.code;
  else if (source === '-') {
    if (v.stdin === '-') throw new UsageError('the program and its stdin cannot both come from stdin');
    code = (await io.readStdin(MAX_CODE_BYTES)).toString('utf8');
  } else code = readFileCapped(source, MAX_CODE_BYTES, 'program file').toString('utf8');
  const language = v.language ?? (source && source !== '-' ? languageFromFile(source) : null);
  if (!language) throw new UsageError(`cannot tell the language, pass --language (${LANGUAGE_NAMES.join(', ')})`);

  let stdin;
  if (v.stdin === '-') stdin = await io.readStdin(MAX_STDIN_BYTES);
  else if (v.stdin !== undefined) stdin = readFileCapped(v.stdin, MAX_STDIN_BYTES, 'stdin file');

  const files = [];
  for (const spec of v.file ?? []) {
    const eq = spec.indexOf('=');
    const name = eq > 0 ? spec.slice(0, eq) : path.basename(spec);
    const file = eq > 0 ? spec.slice(eq + 1) : spec;
    files.push({ name: name.split(path.sep).join('/'), content: readFileCapped(file, MAX_FILES_BYTES, 'input file').toString('base64'), encoding: 'base64' });
  }
  const env = {};
  for (const pair of v.env ?? []) {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new UsageError(`--env needs KEY=VALUE, got "${pair.slice(0, 40)}". codecage never copies a value from the host environment`);
    env[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  const req = { language, code, files, env, limits: limitsFromFlags(v) };
  if (stdin) req.stdin = stdin.toString('utf8');
  if (v.image) req.image = v.image;
  return req;
}

async function cmdRun(positionals, v, io) {
  let req;
  try {
    req = await requestFromFlags(positionals, v, io);
  } catch (err) {
    io.stderr(`codecage: ${termText(err.message)}\n`);
    return RUN_EXIT.error;
  }
  let result;
  try {
    result = await io.runCode(req, { runtime: v.runtime, pull: !v['no-pull'], env: io.env, onProgress: io.progress });
  } catch (err) {
    io.stderr(`codecage: ${termText(err.message)}\n`);
    return RUN_EXIT.error;
  }
  if (v.json) io.stdout(`${JSON.stringify(result, null, 2)}\n`);
  else {
    io.stdout(v.raw ? result.stdout : termText(result.stdout));
    io.stderrRaw(v.raw ? result.stderr : termText(result.stderr));
  }
  if (!v.quiet && !v.json) {
    const what = result.status === 'completed' ? `exit ${result.exitCode}` : result.status.replace(/_/g, ' ');
    const trunc = result.stdoutTruncated || result.stderrTruncated ? ', output truncated' : '';
    io.stderr(`codecage: ${what} in ${(result.durationMs / 1000).toFixed(2)} s${trunc}${result.error ? `, ${termText(result.error)}` : ''}\n`);
  }
  switch (result.status) {
    case 'completed':
      return result.exitCode;
    case 'timeout':
      return RUN_EXIT.timeout;
    case 'output_limit':
      return RUN_EXIT.output;
    case 'memory_limit':
      return RUN_EXIT.memory;
    default:
      return RUN_EXIT.error;
  }
}

async function cmdAttack(v, io) {
  if (v.list) {
    io.stdout(v.json ? `${JSON.stringify(ATTACKS.map(({ id, title, door, language, program }) => ({ id, title, door, language, program })), null, 2)}\n` : renderAttackList(ATTACKS));
    return EXIT.ok;
  }
  let probe;
  try {
    probe = await getRuntime({ runtime: v.runtime, runner: io.runner, env: io.env });
  } catch (err) {
    io.stderr(`codecage: ${termText(err.message)}\n`);
    return EXIT.runtime;
  }
  const only = v.only ? v.only.split(',').map((s) => s.trim()).filter(Boolean) : null;
  const report = await io.runAttacks({ probe, only, env: io.env, runner: io.runner, pull: !v['no-pull'], onProgress: (m) => io.progress(`attack ${m}`) });
  if (v.json) io.stdout(`${JSON.stringify({ runtime: { name: probe.name, version: probe.version }, ...report }, null, 2)}\n`);
  else io.stdout(renderAttackTable(report.outcomes, { runtime: `${probe.name} ${probe.version ?? ''}`.trim() }));
  return report.ok ? EXIT.ok : EXIT.fail;
}

async function cmdDoctor(v, io) {
  const runner = io.runner ?? defaultRunner;
  const names = v.runtime ? [v.runtime] : RUNTIME_NAMES;
  for (const n of names) if (!RUNTIME_NAMES.includes(n)) throw new UsageError(`unknown runtime "${n}"`);
  const probes = [];
  for (const n of names) probes.push(await probeRuntime(n, { runner, env: io.env }));
  const selected = probes.find((p) => p.ready) ?? null;
  const images = {};
  const leftovers = [];
  if (selected) {
    for (const lang of LANGUAGE_NAMES) images[lang] = { image: imageLabel(lang), present: await imagePresent(selected.adapter, imageRef(lang), { runner, env: io.env }) };
    const r = await runner.run(selected.adapter.bin, selected.adapter.listArgs(), { timeoutMs: 15_000, env: clientEnv(io.env), cwd: os.tmpdir() });
    if (r.code === 0) leftovers.push(...r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  }
  const report = {
    version: VERSION,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    selected: selected?.name ?? null,
    runtimes: probes.map(({ adapter, ...p }) => p),
    images,
    leftovers,
  };
  if (v.json) {
    io.stdout(`${JSON.stringify(report, null, 2)}\n`);
    return selected ? EXIT.ok : EXIT.runtime;
  }
  const out = [`codecage ${VERSION} on ${report.platform}, node ${process.version}`, ''];
  for (const p of probes) {
    out.push(`${p.name.padEnd(7)} ${p.state.replace(/_/g, ' ')}${p.version ? `, server ${p.version}` : p.clientVersion ? `, ${cell(p.clientVersion, 60)}` : ''}`);
    if (p.reachable) {
      const lim = Object.entries(p.limits ?? {}).map(([k, val]) => `${k} ${val === true ? 'yes' : val === false ? 'no' : 'unknown'}`).join(', ');
      out.push(`        os ${p.osType}, cgroup v${p.cgroupVersion ?? '?'}, ${p.rootless ? 'rootless' : 'rootful'}, seccomp ${p.seccomp ? 'on' : 'off'}, oci runtime ${p.defaultRuntime ?? 'unknown'}`);
      out.push(`        limits supported: ${lim}`);
      if (p.host) out.push(`        host ${cell(p.host, 60)}`);
    } else if (p.detail && p.state !== 'not_found') out.push(`        ${cell(p.detail, 100)}`);
    for (const w of p.warnings ?? []) out.push(`        warning: ${cell(w, 100)}`);
    if (p.fix) out.push(`        fix: ${p.fix}`);
  }
  out.push('');
  if (selected) {
    out.push(`using ${selected.name}`);
    for (const [lang, i] of Object.entries(images)) out.push(`  ${lang.padEnd(7)} ${i.present ? 'present' : 'missing, run "codecage pull"'}  ${i.image}`);
    out.push(leftovers.length ? `leftover containers: ${leftovers.map((n) => cell(n, 40)).join(', ')} (remove with "${selected.bin} rm -f <name>")` : 'no leftover codecage containers');
  } else out.push('no usable runtime, codecage run and codecage attack will refuse to start');
  io.stdout(`${out.join('\n')}\n`);
  return selected ? EXIT.ok : EXIT.runtime;
}

async function cmdPull(positionals, v, io) {
  const langs = positionals.length ? positionals : LANGUAGE_NAMES;
  for (const l of langs) if (!LANGUAGES[l]) throw new UsageError(`unknown language "${l}", expected ${LANGUAGE_NAMES.join(', ')}`);
  let probe;
  try {
    probe = await getRuntime({ runtime: v.runtime, runner: io.runner, env: io.env });
  } catch (err) {
    io.stderr(`codecage: ${termText(err.message)}\n`);
    return EXIT.runtime;
  }
  for (const l of langs) {
    const ref = imageRef(l);
    if (await imagePresent(probe.adapter, ref, { runner: io.runner, env: io.env })) {
      io.stdout(`${l.padEnd(7)} present  ${imageLabel(l)}\n`);
      continue;
    }
    io.progress(`pulling ${imageLabel(l)}`);
    await pullImage(probe.adapter, ref, { runner: io.runner, env: io.env });
    io.stdout(`${l.padEnd(7)} pulled   ${imageLabel(l)}\n`);
  }
  return EXIT.ok;
}

async function cmdDemo(positionals, v, io) {
  const task = positionals.join(' ').trim();
  if (!task) throw new UsageError('give the task as text, for example codecage demo "print the first ten primes"');
  if (v.language && !LANGUAGES[v.language]) throw new UsageError(`unknown language "${v.language}"`);
  const cfg = resolveProviderConfig({ provider: v.provider, auth: v.auth, model: v.model, oauthConfig: v['oauth-config'] }, io.env);
  if (cfg.provider === 'none') throw new UsageError('the demo needs a model, choose a provider other than none');
  const provider = io.provider ?? createProvider(cfg, { env: io.env, fetch: io.fetch, runner: io.runner });
  const run = (req) => io.runCode({ ...req, limits: limitsFromFlags(v) }, { runtime: v.runtime, pull: !v['no-pull'], env: io.env, onProgress: io.progress });
  let summary;
  try {
    summary = await runDemo({ task, language: v.language, provider, run, dryRun: Boolean(v['dry-run']), onProgress: io.progress });
  } catch (err) {
    if (err instanceof RuntimeUnavailableError || err instanceof ImageError) {
      io.stderr(`codecage: ${termText(err.message)}\n`);
      return EXIT.runtime;
    }
    throw err;
  }
  if (v.json) {
    io.stdout(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    const out = [];
    summary.rounds.forEach((r, i) => {
      out.push(`--- attempt ${i + 1}, ${r.language} ---`, termText(r.code).replace(/\n?$/, '\n'));
      if (r.result) {
        out.push(`--- sandbox ${r.result.status}${r.result.status === 'completed' ? `, exit ${r.result.exitCode}` : ''}, ${(r.result.durationMs / 1000).toFixed(2)} s ---`);
        if (r.result.stdout) out.push(termText(r.result.stdout).replace(/\n?$/, ''));
        if (r.result.stderr) out.push(`[stderr]\n${termText(r.result.stderr).replace(/\n?$/, '')}`);
      }
    });
    out.push('', `${summary.status.replace(/_/g, ' ')}, ${summary.calls.length} model call(s) to ${summary.provider} (${cell(summary.model ?? 'unknown', 40)})${summary.error ? `, ${termText(summary.error)}` : ''}`);
    io.stdout(`${out.join('\n')}\n`);
  }
  if (summary.status === 'solved' || summary.status === 'dry_run') return EXIT.ok;
  if (summary.status === 'model_failed') return EXIT.model;
  return EXIT.fail;
}

async function cmdAuth(positionals, values, io) {
  const [action, target] = positionals;
  if (action === 'status' || action === undefined) {
    const status = await authStatus({ env: io.env, runner: io.runner, oauthConfigFile: values['oauth-config'] });
    io.stdout(values.json ? `${JSON.stringify(status, null, 2)}\n` : renderAuthStatus(status));
    return EXIT.ok;
  }
  if (action === 'login' && (target === 'claude' || target === 'chatgpt')) {
    const r = await loginWithCli(target, { runner: io.runner, env: io.env, print: io.progressAlways });
    io.stdout(`${r.message}\n`);
    return r.ok ? EXIT.ok : EXIT.fail;
  }
  if (action === 'login' || action === 'logout') {
    if (target) throw new UsageError(`unknown auth target "${target}", use claude, chatgpt, or nothing for OAuth`);
    const env = values.grant ? { ...io.env, CODECAGE_OAUTH_GRANT: values.grant } : io.env;
    const cfg = loadOAuthConfig({ file: values['oauth-config'], env });
    const cache = createTokenCache();
    if (action === 'logout') {
      const removed = cfg.tokenUrl && cfg.clientId ? cache.remove(cacheKey(cfg)) : false;
      io.stdout(removed ? 'removed the cached OAuth token\n' : 'no cached OAuth token for this configuration\n');
      io.stdout('Vendor CLIs keep their own sign in, use "claude auth logout" or "codex logout" for those.\n');
      return EXIT.ok;
    }
    const problems = validateOAuthConfig(cfg);
    if (problems.length) throw new ConfigError(`OAuth config incomplete: ${problems.join('; ')}`);
    const entry = await oauthLogin(cfg, cache, {
      fetch: io.fetch,
      print: io.progressAlways,
      openBrowser: values['no-browser'] ? undefined : (url) => openBrowser(url, { runner: io.runner }),
    });
    io.stdout(`signed in with the ${cfg.grant} grant${entry.expires_at ? `, token valid until ${new Date(entry.expires_at).toISOString()}` : ''}\n`);
    return EXIT.ok;
  }
  throw new UsageError(`unknown auth action "${action}"`);
}

function mcpFlags(v) {
  const max = {};
  if (v['max-timeout'] !== undefined) max.timeoutMs = Math.round(num(v['max-timeout'], '--max-timeout') * 1000);
  if (v['max-memory'] !== undefined) max.memoryMb = num(v['max-memory'], '--max-memory');
  if (v['max-cpus'] !== undefined) max.cpus = num(v['max-cpus'], '--max-cpus');
  if (v['max-pids'] !== undefined) max.pids = num(v['max-pids'], '--max-pids');
  if (v['max-workdir'] !== undefined) max.workDirMb = num(v['max-workdir'], '--max-workdir');
  if (v['max-output'] !== undefined) max.outputBytes = num(v['max-output'], '--max-output');
  return max;
}

let handlersInstalled = false;
function installSignalHandlers(io) {
  if (handlersInstalled || io.noSignals) return;
  handlersInstalled = true;
  const onSignal = (sig, code) => {
    process.stderr.write(`codecage: ${sig}, stopping the sandbox\n`);
    stopAll().finally(() => process.exit(code));
  };
  process.once('SIGINT', () => onSignal('SIGINT', 130));
  process.once('SIGTERM', () => onSignal('SIGTERM', 143));
}

/**
 * @param {string[]} argv arguments after the executable and script
 * @param {object} [ioOverrides] for tests
 */
export async function main(argv, ioOverrides = {}) {
  let quiet = false;
  const io = {
    env: process.env,
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    stderrRaw: (s) => process.stderr.write(s),
    readStdin: readAllStdin,
    runCode,
    runAttacks,
    fetch: undefined,
    runner: undefined,
    provider: undefined,
    ...ioOverrides,
  };
  io.progress = (msg) => {
    if (!quiet) io.stderr(`codecage: ${termText(msg)}\n`);
  };
  io.progressAlways = (msg) => io.stderr(`${termText(msg)}\n`);

  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    io.stderr(`codecage: ${err.message}\nRun "codecage --help" for usage.\n`);
    return argv[0] === 'run' ? RUN_EXIT.error : EXIT.usage;
  }
  const { values, positionals } = parsed;
  quiet = Boolean(values.quiet);
  if (values.version) {
    io.stdout(`${VERSION}\n`);
    return EXIT.ok;
  }
  const [command, ...rest] = positionals;
  if (values.help || !command || command === 'help') {
    io.stdout(HELP);
    return EXIT.ok;
  }
  if (values.runtime && !RUNTIME_NAMES.includes(values.runtime)) {
    io.stderr(`codecage: unknown runtime "${termText(values.runtime)}", expected docker or podman\n`);
    return command === 'run' ? RUN_EXIT.error : EXIT.usage;
  }
  if (['run', 'attack', 'demo'].includes(command)) installSignalHandlers(io);
  try {
    switch (command) {
      case 'run':
        return await cmdRun(rest, values, io);
      case 'attack':
        return await cmdAttack(values, io);
      case 'doctor':
        return await cmdDoctor(values, io);
      case 'pull':
        return await cmdPull(rest, values, io);
      case 'demo':
        return await cmdDemo(rest, values, io);
      case 'auth':
        return await cmdAuth(rest, values, io);
      case 'mcp': {
        const policy = mcpPolicy(mcpFlags(values), io.env);
        await startMcpServer({ env: io.env, policy, runtime: values.runtime, pull: !values['no-pull'], run: io.mcpRun, input: io.mcpInput, output: io.mcpOutput, stderr: io.stderr });
        return EXIT.ok;
      }
      default:
        throw new UsageError(`unknown command "${command}"`);
    }
  } catch (err) {
    if (err instanceof UsageError || err instanceof ConfigError || err instanceof SpecError || err.name === 'LimitError') {
      io.stderr(`codecage: ${termText(err.message)}\n`);
      return EXIT.usage;
    }
    if (err instanceof RuntimeUnavailableError || err instanceof ImageError) {
      io.stderr(`codecage: ${termText(err.message)}\n`);
      return EXIT.runtime;
    }
    if (['HttpError', 'OAuthError'].includes(err.name)) {
      io.stderr(`codecage: ${termText(err.message)}\n`);
      return EXIT.fail;
    }
    io.stderr(`codecage: unexpected error: ${termText(err.message)}\n`);
    if (io.env.CODECAGE_DEBUG) io.stderr(`${err.stack}\n`);
    return EXIT.fail;
  }
}
