// The browsers a backend picks among, for tests: each answers every call by its own name and keeps what it was asked.
import type { BrowserLink } from '../clients/browser.js';
import { ok, type Result } from '../core/result.js';
import type { OwnChrome } from './backend-chrome.js';
import type { Connection } from './older.js';
import type { Answer, Asked, BrowserState } from './protocol.js';

/** A browser's one connection in a test, by the calls the test keeps. */
const connections = new WeakMap<string[], Map<string, Connection>>();
const connected = (asked: string[], as: Connection): Connection => {
  const at = connections.get(asked) ?? new Map<string, Connection>(), kept = at.get(as.browser) ?? as;
  connections.set(asked, at.set(as.browser, kept));
  return kept;
};
/** A link that answers by name, in the state given; the browser last chosen, else its first, is the one driven. */
export const linkIn = (state: BrowserState['state'], asked: string[], browsers?: readonly string[], older: readonly string[] = []): BrowserLink => ({
  connection: () => {
    const browser = asked.findLast((a) => a.startsWith('drive:'))?.slice('drive:'.length) ?? browsers?.[0] ?? 'Brave';
    return connected(asked, { browser, started: undefined, woke: undefined, origin: 'chrome-extension://x', build: undefined, reload: () => undefined, panels: () => 0, acts: !older.includes(browser), downloads: !older.includes(browser), ours: [], open: [] });
  },
  status: () => ({ state, tabs: 0, port: 0, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 }),
  browsers: () => browsers ?? (state === 'connected' ? ['Brave'] : []),
  drive: (name) => { asked.push(`drive:${name}`); return (browsers ?? ['Brave']).includes(name); },
  key: () => Promise.resolve(ok({ port: 0, token: '' })),
  pair: () => Promise.reject(new Error('nobody asked to pair')),
  coming: () => false,
  ask: (c: Asked): Promise<Result<Answer, string>> => {
    asked.push(`extension:${c.type}`);
    return Promise.resolve(ok({ of: 'error', code: 'test', text: 'extension' }));
  },
  onFact: () => () => undefined,
  onRecorded: () => () => undefined,
  recording: () => undefined,
  refresh: () => undefined,
  stop: () => Promise.resolve(),
});

/** A Chrome over the wire that answers by name and remembers whether it was asked headless. */
export const chromeIn = (name: string, asked: string[]): OwnChrome => ({
  ask: (c, o) => {
    asked.push(`${name}:${c.type}${o?.headless === true ? ':headless' : ''}`);
    return Promise.resolve(ok({ of: 'error', code: 'test', text: name }));
  },
  onFact: () => () => undefined,
  up: () => Promise.resolve(ok(undefined)),
  tabs: () => 1,
  wire: () => null,
  browser: () => name,
  reportsFiles: () => true,
  stop: () => Promise.resolve(),
});
