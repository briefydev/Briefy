import { describe, expect, it } from 'vitest';
import { LIFECYCLE } from '../core/lifecycle.js';
import { offers, type TaskFacts } from '../core/task-takes.js';
import { COMMANDS } from '../core/commands.js';
import { specFor } from '../ui/command-spec.js';
import { fakeDone } from './completion-fixture.js';
import { mustBoot, NO_AUTH } from '../evals/scripted.js';
import { quietWorker } from '../evals/kit.js';
import { tempRepo } from '../workers/fixture.js';
import type { Booted } from './boot.js';

const STATES = Object.keys(LIFECYCLE.task.moves);
const BRANCH = 'briefy/takes';
/** Every mix of the facts the table reads, over every state. */
const FACTS: readonly TaskFacts[] = STATES.flatMap((row) => [true, false].flatMap((room) => ['', 'g1'].flatMap((goal) => ['implement', 'review'].flatMap((mode) => ['', BRANCH].map((branch) => ({ row, goal, mode, branch, room }))))));
const SLOTTED = COMMANDS.map((c) => c.name).filter((name) => specFor(name)?.operations.some((o) => o.fields.some((f) => f.key === 'task')) === true);
/** The commands whose pickers the table narrows: some task is not offered. */
const NARROWED = SLOTTED.filter((command) => FACTS.some((t) => !offers(command, t)));

/** Taken by the daemon and left out of the picker on purpose: still reached by typing the id. */
const HIDDEN: Readonly<Record<string, readonly string[]>> = {
  // A typed resume queues finished or running work again (`task-stop.ts resumeTaskRow`); the picker offers what waits.
  '/resume': ['queued', 'running', 'verifying', 'done', 'merged'],
  // A bare `/into` only shows where the task lands (`lands-on.ts intoSaid`); naming a branch is what refuses merged work.
  '/into': ['merged'],
};
/** Offered, and refused here only for a fact the client cannot see. */
const DAEMON_ONLY: Readonly<Record<string, readonly string[]>> = {
  // No worker is running it: `tasks.ts interrupt`, "is not running".
  '/pause': ['running', 'verifying'],
  // No worker is running it, and a finished task takes words only where its session was kept (`tell-card.ts keptHere`).
  '/tell': ['running', 'verifying', 'done'],
  // Only a task waiting for a slot moves ahead (`gate.ts first`), and no row filed here asked for one.
  '/first': ['queued'],
};
/** Commands with a task slot that this test does not run, and why: each answer turns on more than the row's state. */
const NOT_RUN: Readonly<Record<string, string>> = {
  '/pin': 'it first looks up the name in the chat model list (`role-command.ts namedNow`), before it reads the state',
  '/switch': 'the typed door returns a refusal as a plain line (`switch-door.ts switchSaid`), and the switch needs a live worker in every state',
  '/diff': 'the typed door returns a refusal as a plain line (`front-commands.ts asDiff`)',
  '/merge': 'it needs the branch in git, and one still running after `TAKEN_MS` is answered as taken (`front-actions.ts`)',
  '/pr': 'opening a pull request publishes: it asks a card and the network (`pr-open.ts prTask`)',
};
const OFFERS_ALL: ReadonlySet<string> = new Set(['/drop', '/report', '/trace', '/rename', '/review', '/done', '/turns', '/undo', '/again', '/dismiss', '/recheck', '/why']);
/** The line each command is run with: a whole one, so a bare id's usage line is not read as taken. */
const lineOf = (command: string, id: string): string => (command === '/tell' ? `/tell ${id} hello` : `${command} ${id}`);
/** The legal moves to each state from queued (`LIFECYCLE`); done only through its receipt (`fakeDone`). */
const PATH: Readonly<Record<string, readonly string[]>> = { queued: [], verifying: ['running', 'verifying'] };

const rowIn = (b: Booted, state: string, brief: string): string => {
  const filed = b.store.addTask(brief, 'implement');
  if (!filed.ok) throw filed.error;
  const moved = state === 'done' ? fakeDone(b.store, filed.value, { branch: BRANCH })
    : (PATH[state] ?? [state]).reduce((last, step) => (last.ok ? b.store.updateTask(filed.value, { state: step, branch: BRANCH }) : last), b.store.updateTask(filed.value, { branch: BRANCH }));
  if (!moved.ok) throw moved.error;
  return filed.value;
};

/** `command` run on a fresh row in `state`, and what differs between the daemon's answer and the picker's offer
 *  without a named reason: nothing, or the one line that says so, with the daemon's own words. */
const unnamed = async (b: Booted, command: string, state: string): Promise<readonly string[]> => {
  const id = rowIn(b, state, `${command} while ${state}`);
  const answer = await b.front.run(lineOf(command, id));
  const offered = offers(command, { row: state, goal: '', mode: 'implement', branch: BRANCH, room: false });
  const named = (answer.ok ? HIDDEN : DAEMON_ONLY)[command]?.includes(state) === true;
  return answer.ok === offered || named ? [] : [`${command} ${state}: ${answer.ok ? 'taken, not offered' : 'refused, offered'} — ${answer.ok ? answer.value.text : answer.error}`];
};

describe('what a task picker offers, held to what the daemon takes', () => {
  it('names every command with a task slot: narrowed by the table, or offering every task', () => {
    expect(SLOTTED.filter((name) => !NARROWED.includes(name) && !OFFERS_ALL.has(name))).toEqual([]);
  });

  it('offers what the daemon takes, and hides it only where a named reason says so', async () => {
    const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'cold', adapters: [quietWorker()], preferred: 'unsealed:m' });
    const differs: string[] = [];
    try {
      for (const command of NARROWED.filter((c) => NOT_RUN[c] === undefined)) for (const state of STATES) differs.push(...await unnamed(b, command, state));
    } finally { await b.stop(); }
    expect(differs).toEqual([]);
  });

  it('offers for a state the client has never heard of', () => {
    expect(SLOTTED.every((command) => offers(command, { row: 'archived', goal: 'g1', mode: 'review', branch: '', room: false }))).toBe(true);
  });
});
