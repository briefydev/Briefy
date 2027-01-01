// `^Z`: the inverse of the last destructive thing, computed from the log and performed only after it has
// said what it will do. Refuses rather than guesses. Out of `handlers.ts`, which is at its line cap, with the one
// inverse that is a door of its own: a line you sent, taken back whole.
import { z } from 'zod';
import { didOf, lastUndo, lineBack, saysTo, stopsSaid, type Stops, type Undo } from '../core/undo.js';
import { lineEvents, lineLog } from '../memory/line-log.js';
import { err, ok, valuesOf } from '../core/result.js';
import type { Booted } from './boot.js';
import { taking, type Handler } from './taking.js';
import type { UndoAsk } from '../tools/types.js';
import { bornBack, copiedBack, madeBack } from './made-back.js';
import { isOver } from '../memory/task-end.js';

export const UNDO_TAIL = 200;
/** The line a `line.undo` call names. */
const lineKey = (params: unknown): string => (typeof params === 'object' && params !== null && 'line' in params && typeof params.line === 'string' ? params.line : '');
/** The events an undo could be about; anything else is noise between them. */
const UNDOABLE: readonly string[] = ['task.merged', 'task.reverted', 'task.failed', 'task.created', 'line.undone', 'repo.initialised', 'files.copied', 'memory.forgotten', 'task.reviewed', 'goal.merged', 'repo.left', 'repo.joined', 'repo.renewed', 'decision.made', 'decision.reversed', 'chat.edited', 'chat.unedited', 'chat.ran', 'chat.unran'];

/** Said where the log moved on under the confirm: nothing is taken back on an answer to a question about the past. */
const NEWER = 'left as it is: something newer happened — press ^Z again';

/** **The last undo, with a line it offers read whole**: the window finds what is newest, and the line's own events,
 *  however old, say what its confirm names — the same read `line.undo` stops by, so no task is stopped unnamed. */
const lastOf = (b: Pick<Booted, 'store'>): Undo => {
  const tail = valuesOf(b.store.recent(UNDOABLE, UNDO_TAIL)), undo = lastUndo(tail);
  const line = undo.kind === 'call' && undo.method === 'line.undo' ? lineKey(undo.params) : '';
  if (line === '') return undo;
  const seen = new Set(tail.map((e) => e.seq));
  return lastUndo([...valuesOf(lineLog(b.store, line)).filter((e) => !seen.has(e.seq)), ...tail]);
};

/** **The confirm goes with the moment it was about**: your next line in this folder takes it down (`WITHDRAWN`), so a
 *  `y` long after never undoes something you no longer see. */
const confirmed = async (b: Pick<Booted, 'asker' | 'bus'>, confirm: string): Promise<boolean> => {
  const next = new AbortController();
  const off = b.bus.subscribe((e) => {
    if (e.type === 'turn.started' && e.kind !== 'event') next.abort();
  });
  try {
    const answer = await b.asker.ask(confirm, ['y', 'n'], { kind: 'question', signal: next.signal });
    return answer === 'y' || answer === 'allow';
  } finally {
    off();
  }
};

/** `^Z` itself: an inverse with a confirm is asked, and the log read again once it is answered — anything newer since,
 *  and nothing is taken back. */
/** A line undo says what it could not take back, and why (`lineUndo`): the card promised it, so it is never dropped. So
 *  does a snapshot's: what the person changed since is kept, and named (`snapshot.ts putProjectBack`). */
const alsoSaid = (method: string, value: unknown): string => ((method === 'line.undo' || method === 'chat.unrun') && typeof value === 'string' && value !== '' ? ` · ${value}` : '');

/** **The chat's own confirm** (`act undo`): asked on its turn of every undo, in place of the key's —
 *  a function, so it never comes over the wire, where `^Z` asks as it always has. What it reads back: `core/undo.ts saysTo`. */
const isAsk = (f: unknown): f is UndoAsk => typeof f === 'function';
const askedOf = (params: unknown): UndoAsk | undefined => (typeof params === 'object' && params !== null && 'asked' in params && isAsk(params.asked) ? params.asked : undefined);

export const undoHandler = (b: Pick<Booted, 'asker' | 'bus' | 'store'>, handlers: ReadonlyMap<string, Handler>): Handler => async (params, signal, who) => {
  const undo = lastOf(b);
  if (undo.kind === 'none') return ok(undo.says);
  const asked = askedOf(params), says = asked === undefined ? undo.says : await saysTo(undo, params, who);
  if (asked !== undefined || undo.confirm !== '') {
    if (!(await (asked === undefined ? confirmed(b, undo.confirm) : asked(undo)))) return ok(`nothing was undone, the answer was no: ${says}`);
    if (JSON.stringify(lastOf(b)) !== JSON.stringify(undo)) return ok(NEWER);
  }
  const run = handlers.get(undo.method);
  if (!run) return err(`nothing here can ${says}`);
  const done = await run(undo.params, signal, who);
  return done.ok ? ok(`undone: ${didOf(undo, says)}${alsoSaid(undo.method, done.value)}`) : done;
};

const lineParams = z.object({ line: z.string().min(1) });

/** What stopping each of the line's tasks came to: stopped, over before it as its row says, or still running, with the
 *  refusal's own words. A refused stop is not read as an ended task: `kill` refuses for other reasons too. */
const stopsOf = (b: Pick<Booted, 'tasks' | 'store'>, tasks: readonly string[]): Stops => {
  const stopped: string[] = [], ended: string[] = [], running: (readonly [string, string])[] = [];
  for (const id of tasks) {
    const stop = b.tasks.kill(id);
    if (stop.ok) stopped.push(id);
    else if (isOver(b.store, id)) ended.push(id);
    else running.push([id, stop.error]);
  }
  return { stopped, ended, running };
};

/** What the rows of the line's own tasks say in `field`, where they say anything: their checkouts, the only ones a line
 *  undo gives back (`made-back.ts`), and their branches, which hold its copy commit and go with the line (`copiedBack`). */
const ofTasks = (b: Pick<Booted, 'store'>, tasks: readonly string[], field: 'worktree' | 'branch'): readonly string[] =>
  tasks.flatMap((id) => {
    const row = b.store.task(id);
    const said = row.ok ? row.value?.[field] : undefined;
    return said ? [said] : [];
  });

/** **A line taken back** (`core/undo.ts lineInverse`): each task it filed is stopped, and `line.undone` spends the line
 *  and those stops, so no later `^Z` restarts them. A task already over has nothing to stop. A project Briefy made for
 *  the line goes too, only what Briefy made (`made-back.ts`), and a safety net set up for it — or each stays, and why is
 *  said. Its folder is on `line.undone`, so its next birth asks (cards2-10). **What it takes is read from the log**
 *  (`lineBack`), never from the request: only the line's key is taken from that. */
export const lineUndo = (b: Pick<Booted, 'bus' | 'tasks' | 'store'>): Handler => taking(lineParams, 'line.undo needs {line}', async (p) => {
  const found = lineEvents(b.store, p.line);
  if (!found.ok) return found;
  const line = lineBack(found.value, p.line), stops = stopsOf(b, line.tasks);
  if (stops.running.length > 0) {
    // A task still running keeps the line: the stops made are spent, the line is not, so `^Z` tries it again, and nothing
    // the running task works in (copies, the project, the safety net) is taken from under it.
    b.bus.emit({ type: 'line.undone', line: p.line, tasks: [...stops.stopped, ...stops.ended], left: stops.running.map(([id]) => id) });
    return ok([...stopsSaid(stops), 'the rest of the line stays while a task of it runs — ^Z tries again'].join(' · '));
  }
  b.bus.emit({ type: 'line.undone', line: p.line, tasks: [...line.tasks], ...(line.born === undefined ? {} : { folder: line.born.folder }) });
  return ok([...stopsSaid(stops), ...(await givenBack(b, line))].join(' · '));
});

/** What the line made beside its tasks, given back once none of them runs: its copies, the project made for it, the
 *  safety net set up for it, each said, and what stays of a checkout and why. */
const givenBack = async (b: Pick<Booted, 'store'>, line: ReturnType<typeof lineBack>): Promise<readonly string[]> => {
  const own = ofTasks(b, line.tasks, 'worktree');
  // Newest first: a later copy's commit is on top of an earlier one's.
  const copies: string[] = [];
  for (const c of [...line.copied].reverse()) copies.push(await copiedBack(c, own, ofTasks(b, line.tasks, 'branch')));
  // What was kept of the checkouts given back, and why one stays, said after the sentences, each where no other says it.
  const kept: string[] = [];
  const keep = (k: string): void => { kept.push(k); };
  const back = [...copies, ...(line.made === undefined ? [] : [await madeBack(line.made, own, keep)]), ...(line.born === undefined ? [] : [await bornBack(line.born, own, keep)])];
  return [...back, ...kept.filter((k) => ![...back, ...kept].some((b) => b !== k && b.includes(k)))];
};
