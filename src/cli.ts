// `briefy`: the word is read first, and only that verb's modules are loaded (task row 128). Every verb used to load
// the client, the daemon's door and the store's shapes before it read its word — `--version` took 184 ms where a Go
// binary answers in 13 — so this file imports nothing but the line's reader, and each verb its own code. No logic
// here (R25): the client is `open.ts`, the daemon's door `start.ts`, and every other verb lives in its own module.
import { writeSync } from 'node:fs';
import { built } from './core/build-info.js';
import { failed, HELP, oneLine, parseVerb, USAGE_EXIT, type Verb } from './verbs.js';

/** Where a verb's own words start: `briefy browser pair` is `[node, cli, browser, pair]`. */
const SUBVERB_AT = 3;

/** An answer straight to its descriptor, for the words that answer and end (`--version`, `--help`, a word briefy has
 *  not got): `process.stdout` builds its stream on first use, 3.5 ms of a 10 ms `--version` (task row 128). A reader
 *  that has gone (`| head -1`) ends the answer, never the program with a stack. */
const STDOUT = 1;
const STDERR = 2;
const answer = (fd: typeof STDOUT | typeof STDERR, text: string): void => {
  const bytes = Buffer.from(text);
  try {
    for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at);
  } catch {
    // The reader went away: nothing is left to say it to.
  }
};

/** `briefy --version`: the one question an install answers without a home, a daemon or a screen. A bare
 *  `briefy` opens the client, so a script that probed an install with it hung and left orphans (2026-09-14);
 *  this is the probe, answered before anything of Briefy's is touched. The binary carries its version; a checkout
 *  reads its manifest, which is the only reason the manifest's reader is loaded. */
const showVersion = async (): Promise<void> => {
  if (built.version !== null) {
    answer(STDOUT, `${built.version}\n`);
    return;
  }
  const [{ runningFrom, runningVersion }, { join }] = await Promise.all([import('./harness/install.js'), import('node:path')]);
  const version = runningVersion();
  if (version === null) return failed(`no version to report: ${join(runningFrom(), 'package.json')} is missing, or is not a manifest`);
  process.stdout.write(`${version}\n`);
};

/** `briefy memory export [file]` / `briefy memory import <file>` (`clients/memory-verb.ts`). */
const portable = async (): Promise<void> => {
  const [, , , verb, file] = process.argv;
  const done = await (await import('./clients/memory-verb.js')).memoryVerb(verb, file);
  const usage = verb !== 'export' && verb !== 'import';
  (usage ? process.stderr : process.stdout).write(done.ok ? done.value : done.error);
  if (!done.ok) process.exitCode = usage ? USAGE_EXIT : 1;
};

/** `briefy install` / `briefy uninstall`: hand the daemon to launchd (macOS) or systemd --user (Linux) and leave. */
const managed = async (command: 'install' | 'uninstall'): Promise<void> => {
  const linux = process.platform === 'linux';
  if (!linux && process.platform !== 'darwin') {
    process.stdout.write('briefy install keeps the daemon alive with launchd (macOS) or systemd --user (Linux); on this platform run `briefy` and it starts the daemon itself\n');
    process.exitCode = 1;
    return;
  }
  const r = linux
    ? await import('./systemd.js').then((m) => (command === 'install' ? m.installUnit(process.cwd()) : m.uninstallUnit()))
    : await import('./launchd.js').then((m) => (command === 'install' ? m.installDaemon(process.cwd()) : m.uninstallDaemon()));
  // The lid is the one thing an install cannot settle by itself: it needs the admin password (`lid.ts`).
  const hint = r.ok && command === 'install' && !linux ? '\nwork stops when the lid closes: briefy lid on keeps it running (one admin prompt)' : '';
  process.stdout.write(`${r.ok ? r.value : r.error}${hint}\n`);
  process.exitCode = r.ok ? 0 : 1;
};

/** The terminal's columns, which a table is folded to (`markdown.ts foldRow`); none where the output is a pipe or a file. */
const termCols = (): number | undefined => (process.stdout.isTTY ? process.stdout.columns : undefined);

/** Whatever was piped in, so `briefy keys < /dev/tty` can show a terminal its own bytes. */
const readAll = async (stream: NodeJS.ReadStream): Promise<string> => {
  const chunks: string[] = [];
  stream.setEncoding('utf8');
  for await (const chunk of stream) chunks.push(String(chunk));
  return chunks.join('');
};

// `briefy keys`: what every key does here, and — with bytes piped in — what a terminal actually sent. The one
// answer to "is this key broken or is my terminal not sending it?" (§12 phase 0).
const showKeys = async (): Promise<void> => {
  const [{ capsOf }, { bytesReport, keyReport }] = await Promise.all([import('./ui/caps.js'), import('./ui/key-report.js')]);
  const caps = capsOf(process.env, { tty: process.stdout.isTTY });
  // Reading stdin is asked for, never assumed: `briefy keys` in a pipeline must not hang waiting for EOF.
  const piped = process.argv.includes('-') ? await readAll(process.stdin) : '';
  process.stdout.write(`${[...keyReport(caps, termCols()), ...(piped === '' ? [] : ['', 'what your terminal sent:', ...bytesReport(piped)])].join('\n')}\n`);
};

/** `doctor` reaches every provider and the agent SDK: loaded when it is asked for, not on every start — it was 160 ms
 *  of `--help`'s 220, and past the 400 ms line on a CI runner (E106, 2026-10-02). */
const showDoctor = async (): Promise<void> => {
  const [{ briefLines, doctor, doctorLines }, { driftLines }, { cliReleases }] = await Promise.all([import('./harness/doctor.js'), import('./providers/cli-news.js'), import('./workers/index.js')]);
  const checks = await doctor(process.cwd());
  const drift = await driftLines(cliReleases());
  process.stdout.write(`${[...(process.argv.includes('--brief') ? briefLines : doctorLines)(checks, termCols()), ...drift].join('\n')}\n`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
};

const stopOrRestart = async (verb: 'stop' | 'restart'): Promise<void> => {
  const [{ stopCommand }, { connectOrStart }] = await Promise.all([import('./stop.js'), import('./start.js')]);
  return oneLine(stopCommand({ verb, force: process.argv.includes('--force'), ifNoCard: process.argv.includes('--if-no-card'), start: connectOrStart, told: (line) => process.stdout.write(`${line}\n`) }));
};

/** The paired Chrome (T3, T33): the daemon holds the door, so the daemon is asked for the line. `browser host` is
 *  the browser running the native messaging host: the daemon asked on its socket and never started from here. */
const browser = async (): Promise<void> => {
  if (process.argv[SUBVERB_AT] === 'host') {
    const [{ hostVerb }, { connect }, { paths }] = await Promise.all([import('./clients/browser-host.js'), import('./ui/client.js'), import('./core/paths.js')]);
    return hostVerb({ input: process.stdin, output: process.stdout, connect: () => connect(paths.socket) });
  }
  const { browserStdio, browserVerb } = await import('./clients/browser-pair.js');
  const args = process.argv.slice(SUBVERB_AT);
  const [verb, option, ...rest] = args;
  if (verb === 'act' && option === '--stdio' && rest.length === 0) {
    const result = await browserStdio(process.stdin, process.stdout);
    if (!result.ok) await failed(result.error);
    return;
  }
  return oneLine(browserVerb(args, async () => (await import('./start.js')).connectOrStart()));
};

/** Every verb, once (`verbs.ts` reads the line), each loading its own modules when it runs (task row 128). */
const RUN: Readonly<Record<Verb, (p: { readonly host?: string }) => Promise<void> | void>> = {
  open: async (p) => (await import('./engine/launch.js')).launchClient(p),
  pick: async (p) => (await import('./engine/launch.js')).launchClient(p),
  socket: async () => (await import('./open.js')).showSocket(),
  help: () => {
    answer(STDOUT, `${HELP}\n`);
  },
  version: showVersion,
  keys: showKeys,
  // Every screen in the spec, drawn with the client's own renderers (§4a).
  screens: async () => {
    const { showScreens } = await import('./ui/screens/show.js');
    showScreens(process.argv, process.env);
  },
  doctor: showDoctor,
  setup: async () => (await import('./setup-browser.js')).setupBrowser(),
  install: () => managed('install'),
  uninstall: () => managed('uninstall'),
  lid: async () => oneLine((await import('./lid.js')).lidVerb(process.argv.slice(SUBVERB_AT))),
  memory: portable,
  relay: async () => (await import('./pair.js')).relayCommand(),
  pair: async () => (await import('./pair.js')).pairCommand(),
  update: async () => oneLine((await import('./clients/update.js')).updateVerb()),
  stop: () => stopOrRestart('stop'),
  menu: async () => {
    const [{ menuVerb }, { paths }] = await Promise.all([import('./clients/menu-bar.js'), import('./core/paths.js')]);
    const done = await menuVerb(process.argv[SUBVERB_AT], paths.home);
    (done.ok ? process.stdout : process.stderr).write(done.said);
    if (!done.ok) process.exitCode = USAGE_EXIT;
  },
  restart: () => stopOrRestart('restart'),
  browser,
  device: async () => oneLine((await import('./clients/browser-pair.js')).deviceVerb(process.argv.slice(SUBVERB_AT))),
  outside: async () => oneLine((await import('./clients/browser-pair.js')).outsideVerb(process.argv.slice(SUBVERB_AT))),
  // One line to the front from a shell (T26): the daemon started when none is, as the client starts it.
  say: async () => {
    const [{ sayVerb }, { connectOrStart }] = await Promise.all([import('./clients/say.js'), import('./start.js')]);
    process.exitCode = await sayVerb(process.argv.slice(SUBVERB_AT), () => connectOrStart({ to: process.stderr }));
  },
  // Sign in with ChatGPT for Briefy (task row 106): OpenAI's flow on this terminal, the daemon keeps what it issued.
  login: async () => {
    const [{ loginVerb }, { connectOrStart }] = await Promise.all([import('./clients/login.js'), import('./start.js')]);
    process.exitCode = await loginVerb(process.argv.slice(SUBVERB_AT), { connect: () => connectOrStart({ to: process.stderr }), say: (line) => process.stdout.write(`${line}\n`) });
  },
  // Briefy as an MCP server on stdio (plan step 2b): stdout is the protocol's alone, so a boot line goes to stderr.
  mcp: async () => {
    const [{ served, serveStdio }, { connectHere, connectOrStart }] = await Promise.all([import('./clients/mcp.js'), import('./start.js')]);
    await serveStdio(await served({ connect: () => connectOrStart({ to: process.stderr }), reach: connectHere, cwd: process.cwd() }), { input: process.stdin, output: process.stdout });
  },
  // The program's own two (T13): each is a module that runs on import, reached by its verb because the compiled
  // binary has no file of either to hand a runtime.
  daemon: async () => {
    await import('./daemon.js');
  },
  keeper: async () => (await import('./workers/keeper-host.js')).serveKeeper(),
  'site-eval': async () => {
    await import('./browser/site-eval.js');
  },
};

/** The verbs that live — the client, the daemon, the relay: each hands its exported keys over before anything reads
 *  them (`core/env-handoff.ts`). A verb that answers and ends is gone before a worker could ask, and pays no second
 *  start. */
const LIVES: ReadonlySet<Verb> = new Set(['open', 'pick', 'daemon', 'relay']);

const main = async (): Promise<void> => {
  const [, , ...args] = process.argv;
  const parsed = parseVerb(args);
  if (parsed.kind === 'verb' && LIVES.has(parsed.verb)) {
    const [{ handOff }, { isSecret }] = await Promise.all([import('./core/env-handoff.js'), import('./workers/env.js')]);
    await handOff(isSecret);
  }
  if (parsed.kind === 'verb') return RUN[parsed.verb](parsed);
  answer(STDERR, `no such command: ${parsed.word}\n\n${HELP}\n`);
  process.exitCode = USAGE_EXIT;
};

await main();
