// The paired Chrome's row in the sidebar's repos half (T3), split out of `cockpit-sidebar.ts` at the 300-line cap (R6):
// what the daemon says of the browser, as the two rows a repo entry has.
import type { BrowserState } from '../../browser/protocol.js';
import type { Repo, State } from './cockpit-sidebar.js';
import { forWord } from '../../core/schema.js';

/** The paired Chrome as the last entry of the repos half (T3): a place you can go, drawn like one — its name on
 *  the first row with the mark, the daemon's word on the second where a repo's branch goes: `connected · 12 tabs`,
 *  `not paired · /browser`, `disconnected`. The mark is the state's hue: idle green for a Chrome on its socket
 *  with nothing running, red for a paired one that is off it, the quiet dot where nothing is paired yet. No
 *  path, so a click does nothing — the row informs, and `/browser` is where it is acted on. The words are short
 *  on purpose: the default sidebar shows twenty-two cells after the indent, and a cut instruction is no
 *  instruction. */
const BROWSER_ROW = 'browser';
const BROWSER_WORD: Readonly<Record<BrowserState['state'], State>> = { connected: 'idle', disconnected: 'blocked', 'not paired': 'unknown' };
const tabsWord = (n: number): string => `${String(n)} tab${n === 1 ? '' : 's'}`;
/** The row's words when no extension is on the socket: the person's browser through its debug door while the
 *  connection stands (T44, `your Chrome (door) · 2 tabs`), the daemon's own Chrome while it is up (T11), else
 *  how to get one. */
const waitingWord = (b: BrowserState): string => (b.waiting > 0 ? ` · ${String(b.waiting)} waiting` : '');
const withoutExtension = (b: BrowserState): string => (b.door !== '' ? `your ${b.door} (door) · ${tabsWord(b.doorTabs)}${waitingWord(b)}` : b.own > 0 ? `own Chrome · ${tabsWord(b.own)}${waitingWord(b)}` : b.state === 'not paired' ? 'not paired · /browser' : 'disconnected');
export const browserEntry = (b: BrowserState): Repo => ({
  name: BROWSER_ROW,
  // While the user's app is recorded (T7) the row says so, with what the recordings weigh, instead of the tabs.
  // While callers wait for a tab (T42) the row says how many tabs are Briefy's and how many wait.
  branch: b.state !== 'connected' ? withoutExtension(b) : b.recording !== '' ? b.recording : b.waiting > 0 ? `connected · ${String(b.ours)} of Briefy's · ${String(b.waiting)} waiting` : `connected · ${tabsWord(b.tabs)}`,
  state: b.state !== 'connected' && (b.own > 0 || b.door !== '') ? 'idle' : forWord(BROWSER_WORD, b.state, 'unknown'),
});
