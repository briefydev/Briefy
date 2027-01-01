import { describe, expect, it } from 'vitest';
import { LIFECYCLE } from '../core/lifecycle.js';
import { offers, type TaskFacts } from '../core/task-takes.js';
import { COMMANDS } from '../core/commands.js';
import { specFor } from '../ui/command-spec.js';
import { offlineFront } from './fixture.js';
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
  // A bare `/into` only shows where the task lands; naming a branch is what refuses merged work (`lands-on.ts`).
  '/into': ['merged'],
};
/** Offered, and refused here only for a fact the client cannot see: no live worker, no slot wait, no real branch. */
const DAEMON_ONLY: Readonly<Record<string, readonly string[]>> = {
  '/pause': ['running', 'verifying'],
  '/switch': ['running', 'verifying'],
  '/tell': ['running', 'verifying', 'done'],
  '/first': ['queued'],
  '/merge': ['done'],
  '/pr': STATES,
  '/diff': STATES,
};
/** Commands with a task slot whose picker the table does not narrow, or that this test cannot run offline. */
const NOT_RUN: Readonly<Record<string, string>> = {
  '/pin': 'a pin names an installed worker, and the offline front has none',
};
const OFFERS_ALL: ReadonlySet<string> = new Set(['/drop', '/report', '/trace', '/rename', '/review', '/done', '/turns', '/undo', '/again', '/dismiss', '/recheck', '/why']);

/** `command` run on a fresh row in `state`, and what differs between the daemon's answer and the picker's offer
 *  without a named reason: nothing, or the one line that says so. */
const unnamed = async (b: Booted, command: string, state: string): Promise<readonly string[]> => {
  const filed = b.store.addTask(`${command} while ${state}`, 'implement');
  if (!filed.ok) throw filed.error;
  b.store.updateTask(filed.value, { state, branch: BRANCH });
  const taken = (await b.front.run(`${command} ${filed.value}`)).ok;
  const offered = offers(command, { row: state, goal: '', mode: 'implement', branch: BRANCH, room: false });
  const named = (taken ? HIDDEN : DAEMON_ONLY)[command]?.includes(state) === true;
  return taken === offered || named ? [] : [`${command} ${state}: ${taken ? 'taken, not offered' : 'refused, offered'}`];
};

describe('what a task picker offers, held to what the daemon takes', () => {
  it('names every command with a task slot: narrowed by the table, or offering every task', () => {
    expect(SLOTTED.filter((name) => !NARROWED.includes(name) && !OFFERS_ALL.has(name))).toEqual([]);
  });

  it('offers what the daemon takes, and hides it only where a named reason says so', async () => {
    const b = await offlineFront();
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
