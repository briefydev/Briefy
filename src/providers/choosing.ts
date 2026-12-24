// Which of several routes to one model a line that named none of them takes: any where none can bill the person's key,
// theirs to say where one can, or where what it bills is not known.
import { severalCalled } from './front.js';
import { AGENTS_KEY, YOUR_KEY } from './index.js';

type Route = { readonly id: string; readonly pays: string | undefined };

/** The list to choose from, or null where there is nothing to ask. `pick`: the command that takes one id of it. */
export const choosing = (word: string, routes: readonly Route[], pick: string): string | null => {
  const [, second] = routes;
  if (second === undefined || !routes.some((r) => [undefined, '', YOUR_KEY, AGENTS_KEY].includes(r.pays))) return null;
  return severalCalled(word, routes.map((r) => ({ id: r.id, paid: r.pays === undefined || r.pays === '' ? 'what pays is not known here' : r.pays })), `\`${pick}\``);
};
