// **One conversation at a time on a local model.** A model server on this machine keeps one conversation's prompt in
// its cache: two conversations sent to one model at once took it in turns request by request, each pushing the
// other's prompt out, so every request read its whole prompt again. Conversations on the same server and model take
// turns instead, a whole turn each — the chat's turn, a worker's leg — in the order they asked, and the one waiting
// says so. Keyed by the server and model a path says it sends to (`Provider.local`), never by a model's name.
import { turnOf } from '../core/serialize.js';
import type { Provider } from './types.js';

/** What a conversation waiting its turn says, after the model's name. */
export const WAITS_FOR_MODEL = 'waiting for the model: another conversation on it goes first';

/** The turn once it comes, or — where `signal` ends the wait first — at once, with nothing to give back: the turn, when
 *  it comes, is given straight back, and the stopped conversation's next request ends as stopped. */
const untilStopped = (taken: Promise<() => void>, signal: AbortSignal | undefined): Promise<() => void> => {
  if (signal === undefined) return taken;
  return new Promise((resolve) => {
    const stop = (): void => {
      resolve(() => undefined);
      void taken.then((giveBack) => { giveBack(); });
    };
    if (signal.aborted) { stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    void taken.then((giveBack) => {
      signal.removeEventListener('abort', stop);
      resolve(giveBack);
    });
  });
};

/** **A conversation's turn on `model`**: `busy` where another conversation holds or awaits it, and `taken`, the
 *  function that gives the turn back once it is this one's. At once, with nothing to give back, on a path that is no
 *  server on this machine. */
export const modelTurn = (path: Pick<Provider, 'local'>, model: string, signal?: AbortSignal): { readonly busy: boolean; readonly taken: Promise<() => void> } => {
  if (path.local === undefined) return { busy: false, taken: Promise.resolve(() => undefined) };
  const turn = turnOf(`model:${path.local.server}\0${path.local.named(model)}`);
  return { busy: turn.busy, taken: untilStopped(turn.taken, signal) };
};
