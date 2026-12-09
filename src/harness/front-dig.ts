// The chat's digging budget (front-door E3, docs/research/front-door-2026-10-27.md), now a guard on spend alone. On
// 2026-10-27 a chat read `act trace/diff 1911` 37 times for 26 min on a line no person was waiting on. On a line the
// person typed the agent decides how much it reads and runs, as a plain agent CLI does (which caps no reads or runs
// within a turn): a count here only overrode it — on 2026-11-30 a typed "show it in my file manager" was refused
// after six reads, and a deck was pushed to a worker because "the runs for this line" were used up. So the bound
// stays only on lines nobody typed — Briefy's own news and lines a script or another agent sent — where nobody
// watches the spend: such a line reads `DIG.reads` times and the same thing `DIG.same` times, and past that a read
// is refused with the way on. Acting is never digging: the browser, the device and `act show` do what a person
// would, and filing, asking and remembering are the chat's own job.
import type { Permits } from './dispatch.js';
import type { ToolContext } from '../tools/types.js';

/** A line's reads, and how often it reads one thing, where nobody typed it: dated defaults (R23). Here and not in
 *  `budgets.ts`, which is at its line cap: this file is their one reader. */
const DIG = { reads: 6, same: 2 } as const;
const READS: ReadonlySet<string> = new Set(['act', 'board', 'git', 'github', 'list_files', 'read_file', 'recall', 'search', 'shell']);
/** The `act` verbs that read a task's record; every other verb acts (`show` opens a window, `pr` pushes…). */
const ACT_READS: ReadonlySet<string> = new Set(['report', 'diff', 'trace', 'audit']);
const WAY_ON = 'answer from what you have read, ask the person one question, or delegate the digging as a task (it gets a worker and its own budget)';

/** A line no person typed at their composer: the daemon's news, or a line a script or agent sent. */
const nobodyWaits = (ctx: ToolContext): boolean => ctx.turnKind === 'event' || ctx.turnFrom !== undefined;
const verbOf = (input: unknown): string => (typeof input === 'object' && input !== null && 'verb' in input && typeof input.verb === 'string' ? input.verb : '');
const isRead = (name: string, input: unknown): boolean => READS.has(name) && (name !== 'act' || ACT_READS.has(verbOf(input)));

/** Every read a line nobody typed asks for, counted against its budget before the permit beneath it is asked. */
export const digging = (permits: Permits): Permits => {
  let turn = '';
  let reads = 0;
  const seen = new Map<string, number>();
  return (tool, input, ctx) => {
    if (!isRead(tool.name, input) || !nobodyWaits(ctx)) return permits(tool, input, ctx);
    if (ctx.turnId !== turn) {
      [turn, reads] = [ctx.turnId, 0];
      seen.clear();
    }
    const key = `${tool.name} ${JSON.stringify(input)}`;
    const again = (seen.get(key) ?? 0) + 1;
    if (reads >= DIG.reads) return Promise.resolve({ refused: `this line has read ${String(reads)} times, its budget: ${WAY_ON}` });
    if (again > DIG.same) return Promise.resolve({ refused: `read ${String(DIG.same)} times this line already, and nothing has changed since: ${WAY_ON}` });
    reads += 1;
    seen.set(key, again);
    return permits(tool, input, ctx);
  };
};
