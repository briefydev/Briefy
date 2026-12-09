// A terminal, driven (row 5): the terminal's hands (`drive/hands.ts`) — a shell on a pseudo-terminal
// (`workers/pty.ts`) in the app's own checkout, its screen read back by Briefy's own terminal (`core/vt.ts`) — read
// as rows of words, handed a program of keys to run with no round trip, and closed by ending all it started. Every
// change of the screen is shown to whoever watches (`show`): the mirror a video films. Past `late` every call is
// refused and the shell is ended, so a walk that overruns stops at once.
import { GOAL } from '../core/budgets.js';
import { renderGrid, type Grid, type Size } from '../core/cell.js';
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import { talkingTerminal } from '../core/vt.js';
import { DARK_GROUND } from '../core/vt-talk.js';
import type { Hands, Look, Ran } from '../drive/hands.js';
import type { RunStep } from '../drive/plan.js';
import { WAIT_DEFAULT_MS } from '../drive/steps.js';
import { createTrees } from '../drive/tree.js';
import type { Jail } from '../workers/jail.js';
import { spawnPty, type Pty } from '../workers/pty.js';
import { treeCpuMs } from './busy.js';
import { keyOf } from './keys.js';
import { terminalStep, type TerminalStep } from './words.js';

/** The screen unchanged this long, and its programs' CPU clock still over a window this long, is quiet: the prompt
 *  drawn, or the program's screen waiting for a key (`busy.ts`). */
const IDLE_MS = 300;
const WINDOW_MS = 250;
/** CPU used across a window above this is a program still working — measured: 0–20 ms waiting, 340+ starting. */
const BUSY_MS = 60;
const POLL_MS = 50;
const ID = 1;
const LATE = 'the terminal ran out of time';
/** The terminal every film is made at: wide enough for a CLI's table, short enough to read in a PR. */
export const SIZE: Size = { cols: 100, rows: 30 };

/** The shell a film types into: an interactive one, with job control. Ctrl+C reaches what it runs and it has its
 *  pty as its terminal on both jails — `spawnPty` and `wrapOnTty` see to both (2026-09-26); this file carried its
 *  own perl and `setsid -c` for them until then. */
const SHELL = { file: '/bin/sh', args: ['-i'] } as const;

export type Cursor = { readonly row: number; readonly col: number; readonly visible: boolean };

export type TerminalOptions = {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly jail: Jail;
  /** What the terminal is for, on the goal's line: the app's command. */
  readonly where: string;
  readonly late: AbortSignal;
  /** Each change of the screen, with the cursor where it stands. */
  readonly show?: (grid: Grid, cursor: Cursor) => void;
};

/** The screen as the planner reads it: its rows, trailing blanks struck, the blank rows under the last one gone. */
const screenText = (grid: Grid): string => {
  const rows = renderGrid(grid).map((r) => r.trimEnd());
  return rows.slice(0, rows.findLastIndex((r) => r !== '') + 1).join('\n');
};

/** Words compared as a reader compares them: case and spacing aside, a line the terminal wrapped still read whole. */
const has = (screen: string, words: string): boolean => screen.replace(/\s+/gu, ' ').toLowerCase().includes(words.replace(/\s+/gu, ' ').trim().toLowerCase());

type On = { readonly pty: Pty; readonly text: () => string; readonly quiet: (ms: number) => Promise<boolean>; readonly gone: () => string };

/** Until `done` holds or `ms` pass — the shell's end is an answer too. */
const until = async (on: On, ms: number, done: () => boolean): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end && on.gone() === ''; ) {
    if (done()) return true;
    await sleep(POLL_MS);
  }
  return done();
};

/** A wait: its signal came, or what did not and — where the shell is gone — why. */
const waited = async (on: On, w: Extract<TerminalStep, { step: 'wait' }>): Promise<string | null> => {
  const ms = w.timeoutMs ?? WAIT_DEFAULT_MS;
  const came = w.signal === 'idle' ? await on.quiet(ms) : await until(on, ms, () => has(on.text(), w.value ?? ''));
  if (came) return null;
  const gone = on.gone();
  return `${w.signal}${w.value === undefined ? '' : ` ${w.value}`} did not come within ${String(ms)} ms${gone === '' ? '' : ` — ${gone}`}`;
};

/** One step: what went wrong, or null. */
const oneStep = async (on: On, s: TerminalStep): Promise<string | null> => {
  switch (s.step) {
    case 'type':
      on.pty.write(s.text);
      return null;
    case 'key': {
      const bytes = keyOf(s.text);
      if (bytes === '') return `no key is called "${s.text}"`;
      on.pty.write(bytes);
      return null;
    }
    case 'wait':
      return waited(on, s);
    case 'expect':
      return has(on.text(), s.value) ? null : `expected text ${s.value}, and it does not hold`;
  }
};

/** The page's settle is the terminal's quiet: the one step the driver asks of every hands. */
const asTerminal = (s: RunStep): TerminalStep | null => {
  const shaped = terminalStep.safeParse(s.step === 'wait' && s.signal === 'quiet' ? { ...s, signal: 'idle' } : s);
  return shaped.success ? shaped.data : null;
};

/** The program, step by step, to its end or its first failure. */
const runOn = async (on: On, late: AbortSignal, steps: readonly RunStep[]): Promise<Result<Ran, string>> => {
  let done = 0;
  for (const s of steps) {
    if (late.aborted) return err(LATE);
    const step = asTerminal(s);
    const failed = step === null ? 'not a step a terminal runs' : await oneStep(on, step);
    if (failed !== null) return ok({ done, error: `step ${String(done + 1)} ${s.step}: ${failed}` });
    done += 1;
  }
  return ok({ done, error: '' });
};

/** The hands on a shell: started, and read once its prompt is drawn — or `GOAL.settleMs`, as it stands. */
export const openTerminal = async (o: TerminalOptions): Promise<Result<Hands, string>> => {
  // What a filmed program asks its terminal is answered, as a real one would (`vt-talk.ts`): a program that waits
  // on the cursor's place before it draws would otherwise film a blank screen.
  const { term, answerInto } = talkingTerminal(SIZE, DARK_GROUND);
  let changed = Date.now();
  let gone = '';
  const heard: string[] = [];
  const shown = (): void => o.show?.(term.grid(), term.cursor());
  const pty = spawnPty({
    ...SHELL, cwd: o.cwd, env: o.env, jail: o.jail, size: SIZE,
    onData: (bytes) => {
      term.write(bytes);
      changed = Date.now();
      shown();
    },
    onExit: (code, said) => {
      gone = `the shell ended (${String(code)})${said === '' ? '' : `: ${said}`}`;
      heard.push(gone);
    },
  });
  if (!pty.ok) return pty;
  answerInto(pty.value.write);
  const end = (): void => {
    void pty.value.kill();
  };
  o.late.addEventListener('abort', end, { once: true });
  const text = (): string => screenText(term.grid());
  /** Still: the screen for `IDLE_MS`, and the processes' clock over the last full window. */
  const quiet = (ms: number): Promise<boolean> => {
    let window = { at: Date.now(), cpu: treeCpuMs(pty.value.pid) };
    return until(on, ms, () => {
      if (Date.now() - changed < IDLE_MS || Date.now() - window.at < WINDOW_MS) return false;
      const now = { at: Date.now(), cpu: treeCpuMs(pty.value.pid) };
      const still = now.cpu - window.cpu <= BUSY_MS;
      window = now;
      return still;
    });
  };
  const on: On = { pty: pty.value, text, gone: () => gone, quiet };
  await on.quiet(GOAL.settleMs);
  shown();
  const trees = createTrees();
  const look = (): Promise<Result<Look, string>> => {
    if (o.late.aborted) return Promise.resolve(err(LATE));
    const now = text();
    const took = trees.took(ID, { of: 'snapshot', refs: [], text: now, more: 0 });
    return Promise.resolve(ok({ kept: took.kept, diff: took.diff, text: now, title: o.where, where: `terminal · ${o.where}` }));
  };
  return ok({
    where: () => `terminal · ${o.where}`,
    own: true,
    navigate: () => Promise.resolve(err('a terminal has no URL — type the command that shows it instead')),
    look,
    run: (steps) => runOn(on, o.late, steps),
    facts: () => [...heard],
    close: () => {
      o.late.removeEventListener('abort', end);
      end();
    },
  });
};
