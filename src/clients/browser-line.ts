// The paired browser in one line (T11, T44): whether it is on and how many tabs, what stands beside it — the
// person's browser through its debug door, Briefy's own Chrome — and the door kept. What `/browser` says, and what
// `/browser pair` says once the extension is on.
import type { Door } from '../browser/backend.js';
import type { BrowserState } from '../browser/protocol.js';

const tabsWord = (n: number): string => `${String(n)} tab${n === 1 ? '' : 's'}`;
const DOOR_WORDS: Readonly<Record<Door, string>> = { extension: 'the extension', door: 'the debug door', own: "Briefy's own" };
/** What stands beside the extension's state (T11, T44): the person's browser through its door while the
 *  connection stands, the own Chrome while it is up, and the door kept. */
const besides = (s: BrowserState, kept: Door | ''): string => {
  const door = s.door === '' ? '' : ` · your ${s.door} through its debug door · ${tabsWord(s.doorTabs)}`;
  const own = s.own > 0 ? ` · own Chrome · ${tabsWord(s.own)}` : '';
  const always = kept === '' ? '' : ` · always ${DOOR_WORDS[kept]} (/browser always off asks again)`;
  return `${door}${own}${always}`;
};
/** `/browser`: the daemon's word on the paired Chrome, in a sentence — and which door a goal runs through now,
 *  and why (T44): the extension on its socket, the person's browser through its debug door, Briefy's own Chrome. */
export const browserLine = (s: BrowserState, kept: Door | ''): string => {
  const rest = besides(s, kept);
  if (s.state === 'not paired') return `browser: not paired — /browser pair says the one load step${rest === '' ? '; /browser open opens a browser of Briefy\'s own' : rest}`;
  const queue = s.waiting > 0 ? ` · ${String(s.ours)} of Briefy's · ${String(s.waiting)} waiting` : '';
  if (s.state === 'connected') return `browser: connected · ${tabsWord(s.tabs)} · port ${String(s.port)}${queue}${s.recording === '' ? '' : ` · ${s.recording}`}${rest}`;
  return `browser: disconnected · port ${String(s.port)} — the extension reconnects on its own once its browser is up${rest}`;
};
