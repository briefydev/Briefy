// **A filing door that waits for its folder to grow into a repo** (item 17): the git card's yes makes the folder a repo,
// the attachment swaps the repo's body in under the same front (`boot.ts grow`), and the call that asked files its line
// there in the same turn (`delegated.ts moved`). A stop ends the wait, never the growth.
import { cancellationSignal, createCancellation, onAbort, type CancellationScope } from '../core/abort.js';
import { err, ok, type Result } from '../core/result.js';
import { CANCELLED } from './dispatch.js';
import type { Filing } from './delegated.js';
import type { FrontOptions } from './front-options.js';

/** The growth, or the call's stop first: a turn stopped while its folder grows answers `tool call cancelled`. */
const raced = (growth: Promise<Result<unknown, string>>, signal?: AbortSignal): Promise<Result<unknown, string>> => {
  if (signal === undefined) return growth;
  if (signal.aborted) return Promise.resolve(err(CANCELLED));
  return new Promise((done) => {
    const stop = (): void => { done(err(CANCELLED)); };
    signal.addEventListener('abort', stop, { once: true });
    void growth.then((r) => { signal.removeEventListener('abort', stop); done(r); });
  });
};

/** The door as the call took it, and `moved`: the same door read again once the folder has grown — the repo's store,
 *  tasks and offer by then. The folder is read again whoever made it a repo: the card, full-auto, or `git init` by hand
 *  (the offer's `''`), joining the growth the birth set going. Nothing to grow under, the door as it stands. */
export const growingDoor = (made: () => Filing, growth: FrontOptions['growth'], signal?: AbortSignal): Filing => {
  // The turn's stop holds on the door the line is filed through, the grown one too (`delegated.ts stopped`).
  const stopped = (): boolean => signal?.aborted === true;
  return {
    ...made(),
    stopped,
    moved: async () => {
      const grown = growth === undefined ? ok(undefined) : await raced(growth.grow(), signal);
      return grown.ok ? ok({ ...made(), stopped }) : grown;
    },
  };
};

/** What a tool call waits on before its context is built: a growth in flight (or the turn's stop), so a call beside the
 *  one that asked reads the repo, not the bare folder. Null where nothing grows: the call goes on in the same tick. */
export const grownFirst = (growth: FrontOptions['growth'], signal: () => AbortSignal | undefined) => (): Promise<unknown> | null => {
  const now = growth?.now() ?? null;
  return now === null ? null : raced(now, signal());
};

/** **A `+` box line gets its own stop** (the owner, 2026-11-30): it files with no model turn, so Esc — which stopped only
 *  the model's turn — reached nothing, and the ⚠ card its folder's setup raised stayed up. Each line runs in a stop of its
 *  own, which Esc (`stop`, by the turn it names or every one) and the attachment's own stop both reach. */
export type BoxStops = {
  readonly line: <T>(turnId: string, work: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  /** How many lines it stopped. */
  readonly stop: (only?: string) => number;
};

export const createBoxStops = (): BoxStops => {
  const lines = new Map<string, CancellationScope>();
  return {
    line: (turnId, work) => {
      const scope = createCancellation();
      const detach = onAbort(cancellationSignal(), () => { scope.stop(); });
      lines.set(turnId, scope);
      return scope.enter(() => work(scope.signal)).finally(() => { detach(); lines.delete(turnId); });
    },
    stop: (only) => {
      const stopped = [...lines].filter(([id]) => only === undefined || only === id);
      for (const [, scope] of stopped) scope.stop(new Error(CANCELLED));
      return stopped.length;
    },
  };
};
