// A browser whose extension is older than the way a goal is driven now: it lists controls alone and cannot say what an act
// changed, so its goals are planned the earlier way. Each connection says for itself what its extension can do.
import type { Outcome } from '../drive/drive.js';

/** What an extension answers beyond the calls every one of them does: `acts`, a page read whole that names its document
 *  and what moved. An extension from before this list says none. */
export const ACTS = 'acts';
/** The browser reports each file a page saves. Safari has no such report. */
export const DOWNLOADS = 'downloads';

/** One connection of a browser, as its hello described it. */
export type Connection = { readonly browser: string; readonly started: number | undefined; /** What started its worker, where it said. */ readonly woke: string | undefined; readonly acts: boolean; readonly downloads: boolean; readonly origin: string; /** The build it was loaded from; none from one that cannot be told to load again. */ readonly build: string | undefined; readonly reload: () => void; /** How many side panels of this extension are open. */ readonly panels: () => number; /** The tabs it knew as Briefy's as it connected. */ readonly ours: readonly number[]; /** Every tab open then. */ readonly open: readonly number[] };

export const UNSENT = 'the extension in this browser is older and cannot say what an act changed, so nothing was sent';
const OLDER = 'Your browser has an older Briefy extension, so this ran the earlier way. The store updates it by itself; if you loaded it by hand, press Reload.';

const told = new WeakSet<Connection>();
/** The goal's answer, with the reason it was planned the earlier way the first time on this connection. */
export const olderSaid = (from: Connection, o: Outcome): Outcome => {
  if (told.has(from)) return o;
  told.add(from);
  return { ...o, line: `${o.line} · ${OLDER}` };
};
