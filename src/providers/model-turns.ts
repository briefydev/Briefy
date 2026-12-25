// **One conversation at a time on a local model.** A model server on this machine keeps one conversation's prompt in
// its cache: two conversations sent to one model at once took it in turns request by request, each pushing the
// other's prompt out, so every request read its whole prompt again. Conversations on the same server and model take
// turns instead, a whole turn each — the chat's turn with its restart account, a worker's leg, the picker's question —
// in the order they asked, and the one waiting says so. Keyed by the server and model a path says it sends to (`Provider.local`), never by a model's name.
import { RAW } from '../core/budgets.js';
import { turnOf } from '../core/serialize.js';
import type { Provider, StreamEvent } from './types.js';

/** What a conversation waiting its turn says, after the model's name. */
export const WAITS_FOR_MODEL = 'waiting for the model: another conversation on it goes first';
/** What it says once its turn comes, so a wait said is never left standing as news after it ended. */
export const HAS_THE_MODEL = 'its turn on the model came';

/** What a chat turn says once the model is its own, until its first word or call: a server on this machine sends nothing
 *  while it loads the model and reads what it was sent, which can take minutes. */
export const NO_WORD_YET = 'no word yet — it loads if needed, reads the conversation and may think first';
/** …where the server said it does not hold the model: true to the first word, since no server says when a load ends. */
export const LOADS_FIRST = 'loading the model first, then it reads the conversation';
/** …and where it said it does. */
export const READS_CHAT = 'reading the conversation — the model is loaded, and may think first';

/** What a turn on `path` says until its first word: which of the two it waits on, asked once before the request is
 *  sent — the request itself loads the model — or null where it is no server on this machine. */
export const untilFirstWord = async (path: Pick<Provider, 'local' | 'slowToStart'>, model: string): Promise<string | null> => {
  if (path.local === undefined && path.slowToStart !== true) return null;
  const loaded = (await path.local?.loaded?.(model)) ?? null;
  return loaded === null ? NO_WORD_YET : loaded ? READS_CHAT : LOADS_FIRST;
};

const S_MS = 1000;
const timeSaid = (ms: number): string => (ms < RAW.wordWaitEveryMs ? `${String(ms / S_MS)} s` : `${String(ms / RAW.wordWaitEveryMs)} min`);
const news = (reason: string, more: { readonly again?: true } = {}): StreamEvent => ({ type: 'retry', attempt: null, of: null, inMs: null, reason, ...more });

/** **`events`, and until the first of them what it waits on**, `words`, with the time waited so far: after ten seconds,
 *  then each minute, so a server that hangs is seen for what it is, and once more when the word comes. After
 *  the first it is the same wait said `again`, its words the same up to the ` · `. */
export async function* saidUntilFirst(events: AsyncIterable<StreamEvent>, words: Promise<string | null>): AsyncGenerator<StreamEvent> {
  const from = events[Symbol.asyncIterator](), first = from.next(), since = Date.now(), says = words.then((said) => said ?? NO_WORD_YET);
  let timer: ReturnType<typeof setTimeout> | undefined, waited = 0, begun = false;
  const heardBy = (at: number): Promise<boolean> => Promise.race([first.then(() => true), new Promise<false>((resolve) => { timer = setTimeout(() => { resolve(false); }, since + at - Date.now()); })]);
  try {
    for (let at: number = RAW.wordWaitFirstMs; !(await heardBy(at)); at = at < RAW.wordWaitEveryMs ? RAW.wordWaitEveryMs : at + RAW.wordWaitEveryMs) {
      yield news(`${await says} · ${timeSaid(at)} so far`, waited > 0 ? { again: true } : {});
      waited = at;
    }
    let got = await first;
    begun = true;
    if (waited > 0 && got.done !== true && got.value.type !== 'error') yield news(`${await says} · its first word came after ${timeSaid(waited)}`, { again: true });
    for (; got.done !== true; got = await from.next()) yield got.value;
  } finally {
    clearTimeout(timer);
    // Left before its first word, the stream closes once that word is in: nobody waits for it here.
    const closed = Promise.resolve(from.return?.());
    if (begun) await closed;
    else closed.catch(() => undefined);
  }
}

/** A conversation's turn on a model: `busy` where another conversation held or awaited it when asked, and `taken`, the
 *  function that gives the turn back once it is this one's. */
export type ModelTurn = { readonly busy: boolean; readonly taken: Promise<() => void> };
/** Gives `turn` back however its holder ended, a holder that stopped waiting included: a turn that comes after is given
 *  straight back. */
export const givenBack = (turn: ModelTurn): void => { void turn.taken.then((giveBack) => { giveBack(); }); };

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

/** **A conversation's turn on `model`** (`ModelTurn`). At once, with nothing to give back, on a path that is no server
 *  on this machine. */
export const modelTurn = (path: Pick<Provider, 'local'>, model: string, signal?: AbortSignal): ModelTurn => {
  if (path.local === undefined) return { busy: false, taken: Promise.resolve(() => undefined) };
  const turn = turnOf(`model:${path.local.server}\0${path.local.named(model)}`);
  return { busy: turn.busy, taken: untilStopped(turn.taken, signal) };
};
