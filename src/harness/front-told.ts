// **What the chat has been told of the news**: each line once a thread — in a turn's opening state, between two rounds
// where Briefy runs the tools, or beside the answer to its next call where the model's own program runs them.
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

type Telling = { readonly opening: readonly string[]; readonly landed: () => readonly string[]; readonly wentOn: () => void; readonly ended: (how: { readonly ok: boolean }) => void };
type Told = {
  readonly unheard: () => Digest;
  readonly lands: (said: Parameters<typeof digested>[1]) => void;
  readonly turn: (signal: AbortSignal, how: { readonly bare: boolean }) => Telling;
  readonly through: (d: Dispatcher) => Dispatcher;
  readonly doing: <T extends Pick<FrontOptions, 'bus' | 'tasks'>>(via: T, callId: string | undefined, line: string) => T;
  readonly by: (e: Stamped) => Act | undefined;
};

/** `thread`: the one the chat is on now; a new one has been told nothing. */
export const createTold = (thread: () => Provider): Told => {
  let news: Digest = [];
  let turn: { readonly signal: AbortSignal; readonly fresh: () => Digest; readonly beside: () => string } | null = null;
  /** The call whose command is speaking on the bus this instant. */
  let acting: Act | undefined;
  const calls = new Map<string, Act>(), heard = new WeakMap<Provider, Digest>();
  const unheard = (): Digest => news.filter((n) => n.by?.told !== thread() && heard.get(thread())?.includes(n) !== true);
  const hears = (told: Digest): void => { heard.set(thread(), [...(heard.get(thread()) ?? []), ...told].filter((n) => news.includes(n))); };
  const worded = (lines: Digest): string => `${EVENT_PREFIX}${lines.map((n) => n.line).join('\n')}`;
  return {
    unheard,
    lands: (said: Parameters<typeof digested>[1]): void => { news = digested(news, said); },
    /** A turn begun: `opening` is what its own message tells it. `bare`: a CLI's own command, sent with no news. */
    turn: (signal: AbortSignal, { bare }: { readonly bare: boolean }): Telling => {
      const opening = bare ? [] : unheard();
      let unsure: (() => void)[] = [];
      const fresh = (): Digest => (signal.aborted ? [] : unheard().filter((n) => !opening.includes(n)));
      const mine = turn = { signal, fresh, beside: () => {
        const lines = fresh(), to = thread();
        hears(lines);
        unsure.push(() => { heard.set(to, (heard.get(to) ?? []).filter((n) => !lines.includes(n))); });
        return `${BESIDE}${worded(lines)}`;
      } };
      return {
        opening: opening.map((n) => n.line),
        /** What landed since, for a turn whose tools Briefy runs. */
        landed: (): readonly string[] => { const lines = fresh(); hears(lines); return lines.length === 0 ? [] : [worded(lines)]; },
        /** The model went on: the answers it was given arrived, and the news beside them. */
        wentOn: (): void => { unsure = []; },
        /** Over: a turn that failed is told its opening again, and what rode on an answer it never went on from. */
        ended: ({ ok }: { readonly ok: boolean }): void => {
          if (turn === mine) turn = null;
          if (ok) hears(opening);
          else for (const undo of unsure) undo();
        },
      };
    },
    /** The chat's calls, each answer offering what the chat has not heard to whoever hands it back. Never a failed one's:
     *  a CLI may keep only the first block of an error. */
    through: (d: Dispatcher): Dispatcher => ({ ...d, call: async (callId, name, input, parent) => {
      const act: Act = { names: new Set(), over: false }, at = turn, stop = cancellationSignal();
      const gone = (): boolean => at === null || at !== turn || at.signal.aborted || stop?.aborted === true;
      calls.set(callId, act);
      const r = await d.call(callId, name, input, parent).finally(() => { calls.delete(callId); act.over = true; });
      if (!r.ok || at === null || gone()) return r;
      act.told = thread();
      return at.fresh().length === 0 ? r : { ...r, news: () => (gone() || at.fresh().length === 0 ? undefined : at.beside()) };
    } }),
    /** A call's command, its own doing marked as it is said: on the bus it was handed, and by the stops it makes. */
    doing: <T extends Pick<FrontOptions, 'bus' | 'tasks'>>(via: T, callId: string | undefined, line: string): T => {
      const act = calls.get(callId ?? '');
      if (act === undefined) return via;
      for (const word of line.split(/\s+/u)) act.names.add(word);
      const under = <T>(run: () => T): T => { const was = acting; acting = act; try { return run(); } finally { acting = was; } };
      return { ...via, bus: { ...via.bus, emit: (e, how) => under(() => via.bus.emit(e, how)), inject: (e) => { under(() => { via.bus.inject(e); }); } }, tasks: { ...via.tasks, kill: (id, door) => { act.names.add(id); return under(() => via.tasks.kill(id, door)); } } };
    },
    /** The call an event says the doing of, read as it is said: never what another part did on hearing it. */
    by: (e: Stamped): Act | undefined => (acting !== undefined && !acting.over && DID.has(e.type) && acting.names.has(workOf(e)) ? acting : undefined),
  };
};
