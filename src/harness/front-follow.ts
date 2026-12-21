// **The chat hears the end of the work it handed out** (2026-12-16). News only ever reached it with the next typed line,
// so on full-auto it slept in a shell to wait for a worker, or stopped halfway through what was asked until somebody
// typed. Once everything its answers handed out has come to rest, it takes one turn of its own to go on or to say how it
// ended: on full-auto alone, and never for news it has already read.
import { goalIn, taskIn, type Store } from '../memory/store.js';

const GOING: ReadonlySet<string> = new Set(['planning', 'queued', 'running', 'waiting', 'blocked']);

/** The line that turn answers: drawn as news until its answer stands in its place (`ui/screens/news-said.ts`). */
export const FOLLOWS = 'the work you handed out has ended: go on with what the user asked for, or say in a few lines how it ended';
/** …and the turn a worker's question takes while it runs: the chat knows the request, Briefy's safe line does not. */ export const ANSWERS = 'a worker of the work you handed out asked what nobody was there to answer: tell it your answer from what you know of the request (/tell), or that you do not know';

export type Handed = { readonly add: (ids: readonly string[]) => void; readonly any: () => boolean; /** True once, when all of it has come to rest. */ readonly rested: () => boolean; readonly drop: () => void };
export const handedOut = (o: { readonly store: Pick<Store, 'task' | 'goal'> }): Handed => {
  const out = new Set<string>();
  const going = (id: string): boolean => {
    const row = taskIn(o.store, id);
    return row !== undefined && GOING.has(((row.goalId ?? '') === '' ? undefined : goalIn(o.store, row.goalId ?? ''))?.state ?? row.state);
  };
  return {
    add: (ids) => { for (const id of ids) out.add(id); },
    any: () => out.size > 0,
    rested: () => {
      if (out.size === 0 || [...out].some(going)) return false;
      out.clear();
      return true;
    },
    drop: () => { out.clear(); },
  };
};
