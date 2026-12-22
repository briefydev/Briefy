// **The chat hears the end of the work it handed out.** Once everything its answers handed out has come to rest, it takes
// one turn of its own to go on or to say how it ended: on full-auto alone, and never for news it has already read.
import { isGoalId } from '../core/goal.js';
import { goalIn, taskIn, type Store } from '../memory/store.js';

const GOING: ReadonlySet<string> = new Set(['planning', 'queued', 'running', 'waiting', 'blocked']);

/** The line that turn answers: drawn as news until its answer stands in its place (`ui/screens/news-said.ts`). */
export const FOLLOWS = 'the work you handed out has ended: go on with what the user asked for, or say in a few lines how it ended';
/** …and the turn a worker's question takes while it runs: the chat knows the request, Briefy's safe line does not. */ export const ANSWERS = 'a worker of the work you handed out asked what nobody was there to answer: tell it your answer from what you know of the request (/tell), or that you do not know';

export type Handed = { readonly add: (ids: readonly string[]) => void; /** A turn whose filings keep its id: its tasks and its goals, read off their rows, so a goal filed with no task yet is followed too. */ readonly by: (turn: string) => void; readonly any: () => boolean; /** True once, when all of it has come to rest. */ readonly rested: () => boolean; readonly drop: () => void };
export const handedOut = (o: { readonly store: Pick<Store, 'task' | 'goal' | 'workFrom'> }): Handed => {
  const out = new Set<string>(), turns = new Set<string>();
  const all = (): readonly string[] => [...out, ...[...turns].flatMap((turn) => { const filed = o.store.workFrom(turn); return filed.ok ? filed.value : []; })];
  const going = (id: string): boolean => {
    const row = isGoalId(id) ? undefined : taskIn(o.store, id), goal = isGoalId(id) ? id : row?.goalId ?? '';
    return GOING.has((goal === '' ? undefined : goalIn(o.store, goal))?.state ?? row?.state ?? '');
  };
  const dropped = (): true => { out.clear(); turns.clear(); return true; };
  return {
    add: (ids) => { for (const id of ids) out.add(id); },
    by: (turn) => { turns.add(turn); },
    any: () => all().length > 0,
    rested: () => all().length > 0 && !all().some(going) && dropped(),
    drop: () => { dropped(); },
  };
};
