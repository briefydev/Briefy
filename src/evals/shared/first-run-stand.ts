// What E163's first-run journey types and reads on the real client.
import type { Client as App } from '../../engine/loop.js';
import type { FakeTerm } from '../../engine/fake.js';
import { sleep } from '../../core/time.js';

type Stand = { readonly app: App; readonly term: FakeTerm };

const POLL_MS = 20;
/** Long enough for git to make a repo, a worker to run and the verifier to grade it; a wait that runs out is a
 *  red check, never a hang. */
const WAIT_MS = 20_000;

/** Wait for what the wire or the screen has to deliver, or give up — never a fixed sleep. Every poll applies
 *  what arrived and paints, so `frame()` reads what a terminal would be showing. */
export const until = async (st: Pick<Stand, 'app'>, cond: () => boolean, ms = WAIT_MS): Promise<boolean> => {
  const start = Date.now();
  for (;;) {
    st.app.flush();
    if (cond()) return true;
    if (Date.now() - start > ms) return false;
    await sleep(POLL_MS);
  }
};

/** The frame as one string, painted now. */
export const screen = (st: Pick<Stand, 'app'>): string => {
  st.app.flush();
  return st.app.frame().join('\n');
};

/** The keys, as a terminal sends them. A lone Esc is only Esc once the decoder has waited out a sequence
 *  (`loop.ts ESCAPE_MS`), so the caller waits after it. */
export const KEY = { enter: '\r', esc: '\u001b' } as const;
const ESCAPE_SETTLE_MS = 80;

/** Type these bytes and let the decoder settle. */
export const type = async (st: Pick<Stand, 'app' | 'term'>, bytes: string): Promise<void> => {
  st.term.feed(bytes);
  await sleep(ESCAPE_SETTLE_MS);
  st.app.flush();
};
