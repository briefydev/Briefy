// The repo's own app, run from a checkout for the before/after video (row 1, step 10). Which app, the repo says:
// `.briefy.json` `app: { run, url }` (a web app) or `app: { terminal, build? }` (a program run in a terminal, row 5)
// where it declares one; else a package with a `bin` is a terminal app; else a `dev` script is a web app, its URL
// read off what the server prints; else a Rust, Go or Python program is a terminal app (`pr-program.ts`, row 7). A
// repo with none has nothing to film — its checks are its proof. A terminal app is not started here: it is typed
// into a shell (`terminal/hands.ts`).
//
// Each side runs in a checkout of its own — the base, then the branch — cut detached and thrown away after, with
// the repo's installed packages linked in (`throwaway.ts`). The branch's app is the worker's code, run on full-auto
// with nobody asked: a web app is served from the film's jail, the one a terminal app's shell runs in (`pr-term.ts`)
// — its checkout and its own home, loopback only, no secret from the daemon's environment. The same port both
// times, so the goal planned on the base is the same origin on the branch and replays without the model: a declared
// URL's own port, else one free port picked for the pair and handed as `PORT`. Whatever answers there must be this
// checkout's app — never the owner's own dev server, never the side before still going — or the film would show the
// wrong code.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { attempt, err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { sleep } from '../core/time.js';
import { forwardsOn } from '../workers/forward.js';
import { DECLARATION } from './checks.js';
import { killGroup } from './kill-group.js';
import { nodeProgram, otherProgram, type Program } from './pr-program.js';
import { filmShell } from './pr-term.js';

/** A web app is served and filmed in a tab; a terminal app is run in a shell and its screen filmed. */
export type WebApp = { readonly kind: 'web'; readonly run: string; readonly url: string };
export type App = WebApp | ({ readonly kind: 'terminal' } & Program);

const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d+[^\s'"]*/u;
/** How long an app may take to say where it listens, and then to answer there. */
const UP_MS = 60_000;
/** What of an app's output is kept to find its URL in: enough for a line cut across two chunks. */
const HEARD_CHARS = 4096;
/** How much of the app's last line an exit says. */
const LAST_CHARS = 200;
const POLL_MS = 250;
/** How long one knock on the app's door may take. */
const ASK_MS = 1000;
/** How long a stopped app has to let go of its port, asked nicely and then not. */
const STOP_MS = 5000;
const MS_PER_S = 1000;
const HTTPS_PORT = 443;
const HTTP_PORT = 80;

/** Where an app may be filmed: this machine's own loopback. A URL the branch declares or its app prints is where
 *  the owner's own browser is walked — never a site the worker names, however it is spelt (`localhost:1@evil.com`). */
const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);
const local = (url: string): boolean => {
  const u = attempt(() => new URL(url));
  return u.ok && /^https?:$/u.test(u.value.protocol) && LOOPBACK.has(u.value.hostname) && u.value.username === '' && u.value.password === '';
};

const json = (path: string): Record<string, unknown> | null => {
  if (!existsSync(path)) return null;
  const v = attempt((): unknown => JSON.parse(readFileSync(path, 'utf8')));
  return v.ok && isObject(v.value) ? v.value : null;
};

/** The app this checkout runs, or null when it has none: declared first; then a package's program — a `bin` is
 *  run in a terminal whatever else its scripts do (Briefy's own `dev` is its TUI's loop, not a server); then a
 *  `dev` script, its URL from its output; then a program in another language. */
export const appOf = (cwd: string): App | null => {
  const other = (): App | null => {
    const program = otherProgram(cwd);
    return program === null ? null : { kind: 'terminal', ...program };
  };
  return declaredApp(cwd) ?? packageApp(cwd) ?? other();
};

/** The app `.briefy.json` names: `terminal` a program's command line (and the `build` it needs first), `run` a
 *  server's (and its `url`). */
const declaredApp = (cwd: string): App | null => {
  const declared = json(join(cwd, DECLARATION))?.['app'];
  if (!isObject(declared)) return null;
  if (typeof declared['terminal'] === 'string') return { kind: 'terminal', run: declared['terminal'], ...(typeof declared['build'] === 'string' ? { build: declared['build'] } : {}) };
  return typeof declared['run'] === 'string' ? { kind: 'web', run: declared['run'], url: typeof declared['url'] === 'string' && local(declared['url']) ? declared['url'] : '' } : null;
};

const packageApp = (cwd: string): App | null => {
  const pkg = json(join(cwd, 'package.json'));
  if (pkg === null) return null;
  const program = nodeProgram(cwd, pkg);
  if (program !== null) return { kind: 'terminal', ...program };
  const scripts = pkg['scripts'];
  return isObject(scripts) && typeof scripts['dev'] === 'string' ? { kind: 'web', run: 'npm run dev', url: '' } : null;
};

export type Running = { readonly url: string; readonly stop: () => Promise<void> };

const answers = async (url: string): Promise<boolean> => {
  const r = await fetch(url, { signal: AbortSignal.timeout(ASK_MS) }).catch(() => null);
  return r !== null;
};

/** The port a URL names, its scheme's own where it names none. */
const portOf = (url: string): number => {
  const u = attempt(() => new URL(url));
  if (!u.ok) return 0;
  return u.value.port === '' ? (u.value.protocol === 'https:' ? HTTPS_PORT : HTTP_PORT) : Number(u.value.port);
};

/** Gone: its URL no longer answers — or, where it never said one, its process has ended. */
const gone = async (child: ChildProcess, url: string): Promise<boolean> => (url === '' ? child.exitCode !== null || child.signalCode !== null : !(await answers(url)));

const goneWithin = async (child: ChildProcess, url: () => string): Promise<boolean> => {
  for (const end = Date.now() + STOP_MS; Date.now() < end; ) {
    if (await gone(child, url())) return true;
    await sleep(POLL_MS);
  }
  return false;
};

/** The whole process group goes — a dev server is usually a tree (npm → node → esbuild) — and is waited for until
 *  its port is free: the next side asks for the same one. Asked with SIGTERM first, then SIGKILL — and SIGKILL
 *  last whatever it answered, for what is still on its way out (node flushing its compile cache): the side's
 *  home is removed next, and nothing of a side outlives it. */
const stopping = (child: ChildProcess, url: () => string) => async (): Promise<void> => {
  if (child.pid === undefined) return;
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    await killGroup(child, signal);
    if (await goneWithin(child, url)) break;
  }
  await killGroup(child, 'SIGKILL');
};

/** The app's own word goes with its exit: "exited (1)" alone was all run 4's PRs ever said of it, and its last line
 *  alone was `}` — the close of an error's dump (proof runs 13 and 15) — so the line that names the error is said. */
export const APP_EXITED = 'the app exited';
/** An error's headline — `Error: …`, `TypeError: …` — or else a line naming one, by its words or its code. */
const HEADLINE = /^(?:[A-Z]\w*)?Error\b/u;
const NAMES_ERROR = /\b(?:error|cannot|failed|not found|in use)\b/iu;
const ERROR_CODE = /\b(?:E[A-Z]{3,}|ERR_[A-Z_]+)\b/u;
const exited = (code: number, heard: string): string => {
  const lines = heard.trim().split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const told = (lines.findLast((l) => HEADLINE.test(l)) ?? lines.findLast((l) => NAMES_ERROR.test(l) || ERROR_CODE.test(l)) ?? lines.at(-1) ?? '').slice(0, LAST_CHARS);
  return `${APP_EXITED} (${String(code)}) before it answered${told === '' ? '' : `: ${told}`}`;
};

/** Each side's way in from the host, where the jail has a network of its own (Linux, `workers/forward.ts`). */
const forwards = forwardsOn();

/** Start the app in `dir` on `port`, in the film's jail, and wait until it answers: at its declared URL, or the
 *  first local URL it prints. A declared URL already answering before the app starts is someone else's server:
 *  nothing is filmed. */
export const startApp = async (dir: string, app: WebApp, port: number): Promise<Result<Running, string>> => {
  if (app.url !== '' && (await answers(app.url))) return err(`${app.url} already answers before the app starts — stop what runs there, or declare another app url in ${DECLARATION}`);
  const at = app.url === '' ? port : portOf(app.url);
  const shell = await filmShell(dir, at);
  if (!shell.ok) return shell;
  const way = `film-${String(at)}`;
  forwards.open(way, shell.value.jail.bridge);
  const jailed = shell.value.jail.wrapWorker('/bin/sh', ['-c', app.run]);
  const child = spawn(jailed.file, [...jailed.args], { cwd: dir, detached: true, env: { ...shell.value.env, PORT: String(at), BROWSER: 'none', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let printed = app.url;
  // Read without colour: `CI` turns a dev server's colours on (Vite paints the port bold), and a URL cut by an escape
  // matched nothing — every web film waited its 60 s for an app already up (the owner's run, 2026-09-25). Read
  // across chunks, too: a pipe may split the line mid-URL.
  let heard = '';
  const read = (b: Buffer): void => {
    heard = stripVTControlCharacters(`${heard}${b.toString()}`).slice(-HEARD_CHARS);
    const said = LOCAL_URL.exec(heard)?.[0] ?? '';
    if (printed === '' && local(said)) printed = said;
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  const halt = stopping(child, () => printed);
  const stop = async (): Promise<void> => {
    await halt();
    forwards.drop(way);
    await shell.value.drop();
  };
  for (const end = Date.now() + UP_MS; Date.now() < end && child.exitCode === null; ) {
    if (printed !== '' && (await answers(printed))) return ok({ url: printed, stop });
    await sleep(POLL_MS);
  }
  await stop();
  return err(child.exitCode === null ? `the app did not answer within ${String(UP_MS / MS_PER_S)} s` : exited(child.exitCode, heard));
};
