#!/usr/bin/env bun
// The development loop: the real TUI, on a home of its own, restarted the moment a file is saved.
//
// Why a loop and not a watcher inside the client: the client is one process that owns the terminal, and the
// daemon is another that outlives it. Restarting the client is enough for both — on every start the client
// compares the daemon's build stamp (the newest mtime under src/) with its own and stops an older daemon
// before it draws anything (src/freshen.ts). So: save a file, the TUI comes back on the new code, and the
// daemon behind it has already been replaced. A daemon with tasks running is left alone and says so.
//
//   bun scripts/dev.mjs [repo]     the TUI on ~/.briefy-dev, attached to <repo> (default: the cwd), on bun
//   bun scripts/dev.mjs --reload   reload the running TUI now, from any terminal (so does kill -HUP <its pid>)
//   bun scripts/dev.mjs --restart  the same, and the daemon with it
//   bun scripts/dev.mjs --stop     stop the dev daemon and leave
//   BRIEFY_DEV_HOME=... to put the dev home somewhere else.
//
// Every line this prints also goes to <home>/dev.log, which the watch window tails: the TUI owns the screen,
// so a note written here is under the alternate screen where nobody reads it. A save that changes nothing is
// said out loud too — "I saved and nothing happened" is otherwise indistinguishable from a broken watch.
//
// The owner's own daemon on ~/.briefy is never touched: a different home is a different socket, a different
// store and a different pid file (plan.md §23.4).
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const home = process.env.BRIEFY_DEV_HOME ?? join(homedir(), '.briefy-dev');
const args = process.argv.slice(2);
const repo = resolve(args.find((a) => !a.startsWith('-')) ?? process.cwd());
const passed = args.filter((a) => a.startsWith('-') && a !== '--stop');

const DEBOUNCE_MS = 250;
// Every mode the client asks the terminal for, handed back — the client does this itself on SIGTERM, and this
// is the net for the run where it cannot (a crash before it installed its handlers).
const HANDBACK = '\u001b[0m\u001b[?1000;1003;1006l\u001b[<u\u001b[?1004l\u001b[?2004l\u001b[?25h\u001b[?1049l';

// The owner's alone, as the daemon keeps every home (`makeHome`); it closes an older one at its own start.
mkdirSync(home, { recursive: true, mode: 0o700 });
const log = join(home, 'dev.log');
const note = (line) => {
  const stamped = `${new Date().toTimeString().slice(0, 8)} ${line}`;
  process.stdout.write(`\u001b[2m${stamped}\u001b[0m\n`);
  try {
    appendFileSync(log, `${stamped}\n`);
  } catch {
    // The log is a convenience; the loop keeps running without it.
  }
};

/** The loop's own pid, so `--reload` reaches it from any terminal; the running loop writes it at start. */
const pidFile = join(home, 'dev.pid');
const readPid = (file) => Number((existsSync(file) ? readFileSync(file, 'utf8') : '').trim());

const stop = () => {
  const pid = Number((existsSync(join(home, 'daemon.pid')) ? readFileSync(join(home, 'daemon.pid'), 'utf8') : '').trim());
  if (!Number.isInteger(pid) || pid <= 0) return note(`no dev daemon recorded in ${home}`);
  try {
    process.kill(pid, 'SIGTERM');
    note(`stopped the dev daemon (pid ${pid})`);
  } catch (e) {
    note(`no dev daemon to stop (${e.message})`);
  }
};

/** Whether the dev daemon is up right now. `--restart` stops it a beat before asking for the reload, so the
 *  loop cannot tell from its own bookkeeping what the client is about to do — it asks the pid file instead. */
const daemonUp = () => {
  const pid = readPid(join(home, 'daemon.pid'));
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Reload by hand: the same thing a save does, asked for from another terminal. */
const askReload = () => {
  const pid = readPid(pidFile);
  if (!Number.isInteger(pid) || pid <= 0) return note(`no dev loop is running on ${home}`);
  try {
    process.kill(pid, 'SIGHUP');
    note(`asked the dev loop (pid ${pid}) to reload`);
  } catch (e) {
    note(`no dev loop to reload (${e.message})`);
  }
};

if (args.includes('--stop') || args.includes('--reload') || args.includes('--restart')) {
  // `--restart` is `--reload` with the daemon gone too: the client finds no socket and boots a fresh one.
  if (!args.includes('--reload')) stop();
  if (!args.includes('--stop')) askReload();
  process.exit(0);
}

let child = null;
let reloading = false;
let quitting = false;
// Every file changed since the daemon last started. While they are all the client's own (src/ui), the daemon
// runs none of them and is left alone — the client's freshen check is told to skip, and the reload is the
// client's own start (586 ms) instead of the daemon's stop and start as well (1724 ms). Anything else in the
// set and the daemon is replaced exactly as it always was.
const UI = 'src/ui/';
const changed = new Set();
let keepDaemon = false;

const start = () => {
  if (!keepDaemon) changed.clear();
  child = spawn(process.execPath, [join(root, 'src', 'cli.ts'), ...passed], {
    stdio: 'inherit',
    cwd: repo,
    env: { ...process.env, BRIEFY_HOME: home, ...(keepDaemon ? { BRIEFY_DEV_KEEP_DAEMON: '1' } : {}) },
  });
  child.on('exit', (code) => {
    child = null;
    process.stdout.write(HANDBACK);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    if (quitting) process.exit(0);
    if (reloading) {
      reloading = false;
      return start();
    }
    // A clean exit is the developer quitting (`/exit`, `^C` in the room); a crash is a bug they are about to
    // fix, so the loop stays up and the next save brings it back.
    if (code === 0) {
      note('briefy exited — dev loop done');
      process.exit(0);
    }
    note(`briefy exited (code ${code}) — save a file to run it again, ^C to quit`);
  });
};

// Not watched at all: nothing under them is code this client runs.
const NOISE = /^(node_modules|\.git|dist|coverage|docs|relay\/node_modules|evals\/results|notes)\//u;
const CODE = /\.(ts|tsx|js|mjs|cjs)$/u;
/** Saved, and deliberately not acted on — said out loud so a quiet save is never mistaken for a dead watch. */
const SKIPPED = [
  { hit: (f) => /\.test\.tsx?$/u.test(f), why: 'a test — run `npm test`; the screen does not change' },
  { hit: (f) => f.startsWith('src/evals/'), why: 'an eval — run `scripts/evals.sh <name>`' },
  { hit: (f) => /^scripts\/dev.*\.(mjs|sh)$/u.test(f), why: 'the dev loop itself — quit and start it again to pick it up' },
  { hit: (f) => !CODE.test(f) && f !== 'package.json', why: 'not code the client runs' },
];

/** 'reload' · 'skipped' · null when it is not worth a word. */
const verdict = (file) => {
  const f = file.replaceAll('\\', '/');
  if (NOISE.test(f) || f.startsWith('.') || f.includes('/.')) return null;
  const skip = SKIPPED.find((s) => s.hit(f));
  if (skip === undefined) return { act: 'reload' };
  // A dotfile or a lock file saved by a tool is not something anybody typed: no word about those.
  if (!/\.(ts|tsx|md|json|mjs|sh)$/u.test(f) || f === 'package-lock.json') return null;
  return { act: 'skipped', why: skip.why };
};

let timer = null;
const reload = (why) => {
  if (quitting) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    keepDaemon = changed.size > 0 && [...changed].every((f) => f.startsWith(UI));
    // Asked for by hand with nothing saved, the daemon is replaced only if its own build is behind — that is
    // freshen's own first question, and the answer is usually no.
    const what = !daemonUp() ? 'the client, and a fresh daemon under it' : keepDaemon ? 'the client · the daemon keeps running' : changed.size === 0 ? 'the client · the daemon only if it is behind' : 'the client and the daemon';
    if (child !== null) {
      reloading = true;
      note(`⟳ ${why} — reloading ${what}`);
      child.kill('SIGTERM');
      return;
    }
    note(`⟳ ${why} — running ${what} again`);
    start();
  }, DEBOUNCE_MS);
};

watch(root, { recursive: true }, (_event, file) => {
  if (file === null || file === undefined) return;
  const said = verdict(file);
  if (said === null) return;
  if (said.act === 'reload') {
    changed.add(file.replaceAll('\\', '/'));
    reload(file);
  }
  else note(`· ${file} saved — ${said.why}`);
});

const quit = () => {
  quitting = true;
  try {
    rmSync(pidFile, { force: true });
  } catch {
    // Nothing to hand back: a stale pid file only costs the next `--reload` a word.
  }
  if (child === null) process.exit(0);
  child.kill('SIGTERM');
};
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
process.on('SIGHUP', () => reload('asked by hand'));

writeFileSync(pidFile, `${String(process.pid)}\n`);
note(`briefy dev · pid ${process.pid} · home ${home} · repo ${repo}`);
note('npm run dev:reload reloads it by hand · dev:restart takes the daemon with it');
note(`watching ${root} — save any .ts/.tsx and the TUI comes back on it`);
start();
