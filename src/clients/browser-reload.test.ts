import { describe, expect, it } from 'vitest';
import type { Connection } from '../browser/older.js';
import { EXTENSION_DIR, STORE_ID } from './browser-host.js';
import { reloadSaid, type ReloadOn } from './browser-reload.js';

const FOLDER = '0.1.0 · new';
const BACK_MS = 1000;
/** A link with one browser on it, and what is there once its extension was told to load again. */
const linked = (over: Partial<Connection> = {}, after: { readonly build?: string; readonly behind?: string; readonly gone?: true; readonly panels?: number } = {}): { readonly link: ReloadOn['link']; readonly told: () => number } => {
  let told = 0, looks = 0, now: Connection | null = null;
  const at = (build: string | undefined, browser = 'Brave'): Connection => ({ browser, started: 0, woke: undefined, acts: true, downloads: true, origin: 'chrome-extension://folder', build, reload: () => { told += 1; now = null; }, panels: () => (told === 0 ? after.panels ?? 0 : 0), ours: [], open: [] });
  now = { ...at('0.1.0 · old'), ...over };
  const back = (): void => {
    looks += told;
    if (told > 0 && looks > 2 && now === null && after.gone !== true) now = at(after.build ?? FOLDER, after.behind);
  };
  return {
    told: () => told,
    link: {
      connection: () => { back(); return now; },
      browsers: () => (now === null ? [] : [now.browser, ...(after.behind === undefined ? [] : ['Brave'])]),
      status: () => ({ state: 'connected', tabs: 1, port: 1, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 }),
    },
  };
};
const asked = (link: ReloadOn['link'], o: Partial<ReloadOn> = {}): Promise<string> => reloadSaid({ link, typed: true, idle: () => true, build: () => Promise.resolve(FOLDER), backMs: BACK_MS, ...o });

describe('/browser reload', () => {
  it('has the extension load again once, and says what runs when it is back', async () => {
    const b = linked();
    expect([await asked(b.link), b.told()]).toEqual(['browser: Brave runs the newest extension now', 1]);
  });

  it('says that the open side panel closed with it, and how to open it again', async () => {
    expect(await asked(linked({}, { panels: 1 }).link)).toBe('browser: Brave runs the newest extension now · the side panel closed with it: press Briefy’s icon to open it again');
  });

  it.each([
    ['another folder than Briefy\'s', { build: '0.1.0 · other' }, EXTENSION_DIR],
    ['behind another browser', { behind: 'Chrome' }, 'once you bring it to the front'],
    ['never', { gone: true as const }, 'did not come back within 1 s'],
  ])('says so where it comes back from: %s', async (_from, after, said) => {
    const b = linked({}, after);
    expect(await asked(b.link)).toContain(said);
    expect(b.told()).toBe(1);
  });

  it.each([
    ['a line that is not the user\'s own', {}, { typed: false }, 'yours to type'],
    ['the newest build', { build: FOLDER }, {}, 'already runs the newest'],
    ['work in the browser', {}, { idle: () => false }, 'would cut it off'],
    ['the store\'s copy', { origin: `chrome-extension://${STORE_ID}`, build: undefined }, {}, 'updates it by itself'],
    ['a browser of another family', { origin: 'moz-extension://x', build: undefined }, {}, 'its own extensions page only'],
    ['an extension from before the command', { build: undefined }, {}, 'press ↻ on the Briefy card'],
  ])('sends nothing for %s, and says why', async (_what, over, o, said) => {
    const b = linked(over);
    expect(await asked(b.link, o)).toContain(said);
    expect(b.told()).toBe(0);
  });

  it('sends nothing while the user\'s visits are recorded', async () => {
    const b = linked(), status = (): ReturnType<ReloadOn['link']['status']> => ({ ...b.link.status(), recording: 'recording · 1' });
    expect(await asked({ ...b.link, status })).toContain('would cut it off');
    expect(b.told()).toBe(0);
  });
});
