// A terminal app's side of the video (row 5; the owner: "build the terminal app recorder too"). A shell on a
// pseudo-terminal in the app's own throwaway checkout — jailed to it, with loopback only, no secret from the
// daemon's environment and a home of its own, where its temp files and local sockets live too, so a program that
// writes its config or starts its own daemon (Briefy's among them) does it there and never in the owner's — its screen served as a page (`terminal/mirror.ts`) and that page filmed in a
// background tab like any app's. The goal is driven by the driver a page and a phone use (`drive/drive.ts`), on
// the terminal's hands: planned once on the branch, where the change is, and the base side that flow's steps with no
// model at all (`pr-video.ts`).
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Backend } from '../browser/backend.js';
import { storeSeed } from '../browser/goals.js';
import { removeTree } from '../core/files.js';
import { log } from '../core/log.js';
import { promisify } from 'node:util';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { driveGoal, type DriveDeps, type Outcome } from '../drive/drive.js';
import type { Flows } from '../drive/flows.js';
import type { Store } from '../memory/store.js';
import { openTerminal, SIZE } from '../terminal/hands.js';
import { openMirror } from '../terminal/mirror.js';
import { TERMINAL_WORDS } from '../terminal/words.js';
import { demoWords, type Demo } from './pr-demo.js';
import { workerEnv } from '../workers/env.js';
import { detectedJail, type Jail } from '../workers/jail.js';
import type { Once } from './answerer.js';
import { toolchainEnv } from './pr-program.js';

const run = promisify(execFile);

/** What a filmed walk hands its goal: the recorder's link, the deadline, the model doors held to it, and where each
 *  batch of steps is told as it starts, for the film's captions. */
export type Walking = { readonly link: Backend; readonly late: AbortSignal; readonly once: Once; readonly cheap: Once; readonly stepping: NonNullable<DriveDeps['stepping']>; /** A worker-owned film keeps that worker's permission channels, on both sides. */ readonly policy?: Pick<DriveDeps, 'ownCalls' | 'profile' | 'card' | 'question'> };
/** `build`: what the program needs before it runs — a compile, never filmed (`pr-program.ts`). */
export type TerminalSide = { readonly store: Store; readonly repo: string; readonly dir: string; readonly command: string; readonly build?: string; readonly line: string; readonly caller: string; /** Walked to use the change, or only to reach it (`pr-walk.ts`). */ readonly use: boolean; /** What to show, and the words to name. */ readonly demo: Demo; /** The film's own flows: what the branch side kept, the base side runs. */ readonly flows: Flows; /** The base side: the kept steps and nothing else. */ readonly keptOnly: boolean };

/** The goal the terminal is walked to: the task's own line, used or only reached, and how the app is run. */
const goalOf = (o: Pick<TerminalSide, 'line' | 'command' | 'use' | 'demo'>): string =>
  `${o.use ? 'In this terminal, show this change working the way a reviewer would check it — run it and use what it adds, a few steps — and stop with the result on the screen' : 'In this terminal, show where this change can be seen and stop there'}: ${o.line}. The app runs with: ${o.command}.${o.use ? demoWords(o.demo) : ''}`;

/** The shell's world: the daemon's environment with every secret struck (`workers/env.ts`), a home of the film's
 *  own — its prompt a plain `$ `, read from the rc file `sh` reads when `ENV` names one — and each language's
 *  tools where the owner keeps them (`pr-program.ts`). No history file: the shell wrote `.bash_history` into the
 *  home as it closed, while `drop` was taking the home away (ENOTEMPTY, 2026-09-26). */
const envOf = (home: string, dir: string): Record<string, string> => {
  const base = workerEnv();
  return { ...base, ...toolchainEnv({ real: homedir(), home, dir, path: base['PATH'] ?? '' }), HOME: home, BRIEFY_HOME: join(home, '.briefy'), TMPDIR: join(home, 'tmp'), ENV: join(home, '.shrc'), HISTFILE: '', TERM: 'xterm-256color', COLUMNS: String(SIZE.cols), LINES: String(SIZE.rows) };
};

/** The shell a film runs in, for the checkout at `dir`: its jail, its environment, its home — gone with `drop`. A
 *  web app's side runs in one too (`pr-app.ts startApp`): `port` is the one it serves on, which on Linux is carried
 *  across the jail's own network (`workers/forward.ts`). */
export type FilmShell = { readonly jail: Jail; readonly env: Readonly<Record<string, string>>; readonly home: string; readonly drop: () => Promise<void> };

export const filmShell = async (dir: string, port?: number): Promise<Result<FilmShell, string>> => {
  const home = await mkdtemp(join(tmpdir(), 'briefy-film-home-'));
  const drop = (): Promise<void> => removeTree(home);
  const jail = detectedJail({ worktree: dir, writable: [home], net: 'loopback', sockets: [home], home: homedir(), denied: [], guarded: [], vendor: [], ...(port === undefined ? {} : { port }) });
  if (!jail.ok) {
    await drop();
    return err(`no jail to run the app in — ${jail.error}`);
  }
  await mkdir(join(home, 'tmp'));
  await writeFile(join(home, '.shrc'), "PS1='$ '\n");
  return ok({ jail: jail.value, env: envOf(home, dir), home, drop });
};

/** How long a build may take before the film: a compile is not the change, and its minutes would eat the walk's. */
const BUILD_MS = 300_000;
const BUILD_BUFFER = 8_388_608;
const TAIL_LINES = 3;

/** The program built before the film, in the film's own jail and world, never filmed: the last lines it said when
 *  it failed. */
export const built = async (shell: FilmShell, dir: string, build: string): Promise<Result<void, string>> => {
  const cmd = shell.jail.wrap('/bin/sh', ['-c', build]);
  const made = await tryCatch(() => run(cmd.file, [...cmd.args], { cwd: dir, env: shell.env, timeout: BUILD_MS, maxBuffer: BUILD_BUFFER }));
  if (made.ok) return ok(undefined);
  const e: unknown = made.error;
  const said = typeof e === 'object' && e !== null && 'stderr' in e && typeof e.stderr === 'string' ? e.stderr : made.error.message;
  return err(`the build failed (${build}): ${said.trim().split('\n').slice(-TAIL_LINES).join(' ')}`);
};

/** The terminal walked to the change, its screen on a page in the recorder's tab. */
export const inTerminal = async (w: Walking, o: TerminalSide): Promise<Result<Outcome, string>> => {
  const shell = await filmShell(o.dir);
  if (!shell.ok) return shell;
  const ready = o.build === undefined ? ok(undefined) : await built(shell.value, o.dir, o.build);
  if (!ready.ok) {
    await shell.value.drop();
    return ready;
  }
  const mirror = await openMirror();
  try {
    const tab = await w.link.ask({ type: 'navigate', url: mirror.url, caller: o.caller });
    if (!tab.ok) return tab;
    const { env, jail } = shell.value;
    const open = (): ReturnType<typeof openTerminal> => openTerminal({ cwd: o.dir, env, jail, where: o.command, late: w.late, show: mirror.show });
    const seed = storeSeed(o.store, o.repo, Date.now());
    return await driveGoal({ ...seed, flows: o.flows, ...(o.keptOnly ? { keptOnly: true } : {}), open, words: TERMINAL_WORDS, replay: null, sites: null, workflows: null, once: w.once, cheap: w.cheap, stepping: w.stepping, profile: () => 'full-auto', card: () => Promise.resolve(true), question: () => Promise.resolve(''), log, ...w.policy }, { goal: goalOf(o), start: `terminal:${o.command}`, kind: 'do', mode: 'browse' });
  } finally {
    await mirror.close();
    await shell.value.drop();
  }
};
