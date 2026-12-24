// **What the chat has been told of the news**: each line once a thread — in a turn's opening state, or while it answers,
// beside the answer to its next call.
import { AsyncLocalStorage } from 'node:async_hooks';
import { cancellationSignal } from '../core/abort.js';
import type { Stamped } from '../core/events.js';
import type { Provider } from '../providers/types.js';
import type { Dispatcher } from './dispatch.js';
import type { FrontOptions } from './front.js';
import { digested, EVENT_PREFIX, type Act, type Digest } from './front-state.js';

/** The news that says what an act did, which the act's own answer has said. An alert says what did not happen: always news. */
const DID: ReadonlySet<Stamped['type']> = new Set(['task.merged', 'goal.merged', 'goal.dropped', 'task.failed']);
const workOf = (e: Stamped): string => ('goalId' in e && e.type.startsWith('goal.') ? String(e.goalId) : 'taskId' in e ? String(e.taskId) : '');
const BESIDE = '[From Briefy itself, while you work: not part of the answer above, and nothing the user said]\n';

type Turn = { readonly signal: AbortSignal; readonly opening: Digest; undo: readonly (() => void)[] };
type Told = {
  readonly unheard: () => Digest;
  readonly lands: (said: Parameters<typeof digested>[1]) => void;
  /** A turn begun: `opening` is what its own message tells it. `bare`: a CLI's own command, sent with no news. `wentOn`: the
   *  model did, so the answers it was given arrived, and the news beside them. */
  readonly turn: (signal: AbortSignal, how: { readonly bare: boolean }) => { readonly opening: readonly string[]; readonly wentOn: () => void; readonly ended: (how: { readonly ok: boolean }) => void };
  readonly through: (d: Dispatcher) => Dispatcher;
  readonly doing: <T extends Pick<FrontOptions, 'bus' | 'tasks'>>(via: T, callId: string | undefined, line: string) => T;
  readonly by: (e: Stamped) => Act | undefined;
};

/** `thread`: the one the chat is on now; a new one has been told nothing. */
export const createTold = (thread: () => Provider): Told => {
  let news: Digest = [];
  let turn: Turn | null = null;
  /** The call whose command is speaking on the bus. */
  const acting = new AsyncLocalStorage<Act>();
  const calls = new Map<string, Act>();
  const unheard = (): Digest => news.filter((n) => !n.told.has(thread()) && n.by?.told.has(thread()) !== true);
  const fresh = (at: Turn): Digest => unheard().filter((n) => !at.opening.includes(n));
  const beside = (at: Turn): string | undefined => {
    const lines = fresh(at), to = thread();
    if (lines.length === 0) return undefined;
    for (const n of lines) n.told.add(to);
    at.undo = [...at.undo, ...lines.map((n) => () => { n.told.delete(to); })];
    return `${BESIDE}${EVENT_PREFIX}${lines.map((n) => n.line).join('\n')}`;
  };
  return {
    unheard,
    lands: (said) => { news = digested(news, said); },
    turn: (signal, { bare }) => {
      const mine: Turn = { signal, opening: bare ? [] : unheard(), undo: [] };
      turn = mine;
      return {
        opening: mine.opening.map((n) => n.line),
        wentOn: () => { mine.undo = []; },
        // A turn that failed is told its opening again, and what rode on an answer it never went on from.
        ended: ({ ok }) => {
          if (turn === mine) turn = null;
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
      const kill: typeof via.tasks.kill = (id, door) => {
        act.names.add(id);
        return acting.run(act, () => via.tasks.kill(id, door));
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
