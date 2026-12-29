// What the browser goals of one turn of a chat did to the site, for the next goal of that turn: a page that starts fresh no
// longer shows it, and a second goal for the same line would do it again.
import type { Took } from './took.js';

export type TurnTook = { readonly add: (took: readonly Took[]) => void; readonly all: () => readonly Took[] };

/** By the chat's run, its newest turn's alone. */
const newest = new Map<string, { readonly turnId: string; took: readonly Took[] }>();

export const tookInTurn = ({ run = '', turnId }: { readonly run?: string | undefined; readonly turnId: string }): TurnTook => {
  const known = newest.get(run), mine = known?.turnId === turnId ? known : { turnId, took: [] };
  newest.set(run, mine);
  // Held by the turn's own calls: a goal that reports after its turn ended tells the next turn nothing.
  return { add: (took) => { mine.took = [...mine.took, ...took]; }, all: () => mine.took };
};
