// **What the chat has been told of the news**: each line once to each of its sessions — in a turn's opening state, or while
// it answers, beside the answer to its next call.
import { AsyncLocalStorage } from 'node:async_hooks';
import { cancellationSignal } from '../core/abort.js';
import type { Stamped } from '../core/events.js';
import type { Launch } from '../providers/types.js';
import type { Dispatcher } from './dispatch.js';
import type { FrontOptions } from './front.js';
import { digested, EVENT_PREFIX, type Act, type Digest } from './front-state.js';
import { workLabel } from '../core/goal.js';
import { plural } from '../core/words.js';

/** The news that says what an act did, which the act's own answer has said. An alert says what did not happen: always news. */
const DID: ReadonlySet<Stamped['type']> = new Set(['task.merged', 'goal.merged', 'goal.dropped', 'task.failed']);
const workOf = (e: Stamped): string => ('goalId' in e && e.type.startsWith('goal.') ? String(e.goalId) : 'taskId' in e ? String(e.taskId) : '');
const BESIDE = '[From Briefy itself, while you work: not part of the answer above, and nothing the user said]\n';

/** What gave way unheard: every piece of work it named, once, and a count of what named none, said as one line. */
type Gone = Digest[number] & { readonly ids: ReadonlySet<string>; readonly unnamed: number };
const gaveWay = (ids: ReadonlySet<string>, unnamed: number): Gone => {
  const said = [...(ids.size === 0 ? [] : [`${[...ids].map(workLabel).join(', ')} · /report <id> has each`]), ...(unnamed === 0 ? [] : [`${plural(unnamed, 'line')} naming no work`])];
  return { ids, unnamed, routine: true, told: new WeakSet(), line: said.length === 0 ? '' : `news that gave way: ${said.join(' · ')}` };
};
/** Whether a piece of work is what a turn may hear of. */
type Of = ((id: string) => boolean) | undefined;
type Turn = { readonly signal: AbortSignal; readonly of: Of; readonly whole: Of; readonly opening: Digest; undo: readonly (() => void)[] };
type Told = {
  /** `of`: only what is about that work alone; a line that names no work is not. */
  readonly unheard: (launch?: Launch, of?: Of) => Digest;
  /** Whether a turn was answered on that session as it is now. */
  readonly answered: (launch: Launch) => boolean;
  readonly lands: (said: Parameters<typeof digested>[1]) => void;
  /** A turn begun: `opening` is what its own message tells it. `bare`: a CLI's own command, sent with no news. `whole`: the work
   *  whose news it is told in full; of other work, in brief. A line that names no work is Briefy's own, and whole. `wentOn`: the
   *  model did, so the answers it was given arrived, and the news beside them. */
  readonly turn: (signal: AbortSignal, how: { readonly bare: boolean; readonly of?: Of; readonly whole?: Of }) => { readonly opening: readonly string[]; readonly wentOn: () => void; readonly ended: (how: { readonly ok: boolean }) => void };
  readonly through: (d: Dispatcher) => Dispatcher;
  readonly doing: <T extends Pick<FrontOptions, 'bus' | 'tasks'>>(via: T, callId: string | undefined, line: string) => T;
  readonly by: (e: Stamped) => Act | undefined;
};

/** `threadOf`: what stands for a session of the chat's; a new one has been told nothing. `seat`: the one its turn is on.
 *  `brief`: a piece of work's news in brief, by its id (`front-state.ts workInBrief`). */
export const createTold = (threadOf: (launch?: Launch) => object, seat: () => Launch | undefined, brief: (id: string) => string): Told => {
  const thread = (): object => threadOf(seat()), spoken = new WeakSet(), heard = (n: Digest[number], to: object): boolean => n.told.has(to) || n.by?.told.has(to) === true;
  let news: Digest = [], gone = gaveWay(new Set(), 0);
  let turn: Turn | null = null;
  /** The call whose command is speaking on the bus. */
  const acting = new AsyncLocalStorage<Act>();
  const calls = new Map<string, Act>();
  const isOf = (n: Digest[number], of: Of): boolean => of === undefined || (n.about !== undefined && n.about.length > 0 && n.about.every((a) => of(a.taskId ?? a.goalId ?? '')));
  /** The lines as the turn is told them. One finish can be several lines: in brief it is said once. */
  const worded = (lines: Digest, whole: Of): readonly string[] => lines.reduce<readonly string[]>((out, n) => {
    const ids = (n.about ?? []).map((a) => a.taskId ?? a.goalId ?? '').filter((id) => id !== '');
    return [...out, ...(whole === undefined || ids.every(whole) ? [n.line] : [...new Set(ids.map(brief))].filter((line) => !out.includes(line)))];
  }, []);
  const unheard: Told['unheard'] = (launch, of) => {
    const to = threadOf(launch);
    return [...(gone.line === '' ? [] : [gone]), ...news].filter((n) => !heard(n, to) && isOf(n, of));
  };
  const fresh = (at: Turn): Digest => unheard(seat(), at.of).filter((n) => !at.opening.includes(n));
  const beside = (at: Turn): string | undefined => {
    const lines = fresh(at), to = thread();
    if (lines.length === 0) return undefined;
    for (const n of lines) n.told.add(to);
    at.undo = [...at.undo, ...lines.map((n) => () => { n.told.delete(to); })];
    return `${BESIDE}${EVENT_PREFIX}${worded(lines, at.whole).join('\n')}`;
  };
  return {
    unheard,
    answered: (launch) => spoken.has(threadOf(launch)),
    // What gave way unheard stays named beside the news until the seated thread has heard it.
    lands: (said) => {
      const d = digested(news, said, (n) => heard(n, thread())), held = gone.told.has(thread()) ? gaveWay(new Set(), 0) : gone;
      news = d.kept;
      gone = d.gave.length + d.unnamed === 0 ? held : gaveWay(new Set([...held.ids, ...d.gave]), held.unnamed + d.unnamed);
    },
    turn: (signal, { bare, of, whole }) => {
      const mine: Turn = { signal, of, whole, opening: bare ? [] : unheard(seat(), of), undo: [] };
      turn = mine;
      return {
        opening: worded(mine.opening, whole),
        wentOn: () => { mine.undo = []; },
        // A turn that failed is told its opening again, and what rode on an answer it never went on from.
        ended: ({ ok }) => {
          if (turn === mine) turn = null;
          if (ok && !bare) spoken.add(thread());
          if (ok) for (const n of mine.opening) n.told.add(thread());
          else for (const undo of mine.undo) undo();
        },
      };
    },
    /** The chat's calls, each answer offering what the chat has not heard to whoever hands it back. Never a failed one's:
     *  a CLI may keep only the first block of an error. */
    through: (d) => ({ ...d, call: async (callId, name, input, parent) => {
      const act: Act = { names: new Set(), over: false, told: new WeakSet() }, at = turn, stop = cancellationSignal();
      const goesBack = (): boolean => at === turn && at?.signal.aborted === false && stop?.aborted !== true;
      calls.set(callId, act);
      const r = await d.call(callId, name, input, parent).finally(() => {
        calls.delete(callId);
        act.over = true;
      });
      if (!r.ok || at === null || !goesBack()) return r;
      act.told.add(thread());
      return fresh(at).length === 0 ? r : { ...r, news: () => (goesBack() ? beside(at) : undefined) };
    } }),
    /** A call's command, its own doing marked as it is said: on the bus it was handed, and by the stops it makes. */
    doing: (via, callId, line) => {
      const act = calls.get(callId ?? '');
      if (act === undefined) return via;
      for (const word of line.split(/\s+/u)) act.names.add(word);
      const kill: typeof via.tasks.kill = (id, by, door) => {
        act.names.add(id);
        return acting.run(act, () => via.tasks.kill(id, by, door));
      };
      const inject: typeof via.bus.inject = (e) => { acting.run(act, () => { via.bus.inject(e); }); };
      return { ...via, bus: { ...via.bus, inject, emit: (e, how) => acting.run(act, () => via.bus.emit(e, how)) }, tasks: { ...via.tasks, kill } };
    },
    /** The call an event says the doing of, read as it is said: never what another part did on hearing it. */
    by: (e) => {
      const act = acting.getStore();
      return act?.over === false && DID.has(e.type) && act.names.has(workOf(e)) ? act : undefined;
    },
  };
};
