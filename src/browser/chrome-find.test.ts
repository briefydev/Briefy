// Every browser on this machine, looked for by Briefy outside any jail (the 17-job matrix, 2026-11-30: a review said
// "this machine has no browser at all — no /Applications and no ~/Library" with Brave in /Applications).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { browsersHere, browserTruth } from './chrome-find.js';
import { tempDir } from '../workers/fixture.js';

describe('the browsers on this machine', () => {
  it('finds each app by its name in ~/Applications as in /Applications — Chrome’s family, Arc, Firefox — and the headless Chromium last', async () => {
    const home = await tempDir();
    for (const app of ['Brave Browser', 'Arc', 'Firefox']) mkdirSync(join(home, 'Applications', `${app}.app`), { recursive: true });
    const found = await browsersHere({ dirs: ['/nowhere', join(home, 'Applications')], mac: true, builds: () => Promise.resolve(['/pw/chromium_headless_shell-1200']) });
    expect(found.slice(0, -1).map((b) => b.name)).toEqual(['Firefox', 'Brave Browser', 'Arc']);
    expect(found[1]?.path).toBe(join(home, 'Applications', 'Brave Browser.app'));
    expect(found.at(-1)).toEqual({ name: 'the headless Chromium `briefy setup browser` installs', path: '/pw/chromium_headless_shell-1200' });
    expect(found.filter((b) => b.name.startsWith('the headless'))).toHaveLength(1);
  });

  it('puts a reason that speaks of a browser beside what is installed, or what installs one; any other reason stands', async () => {
    const reason = 'This machine has no browser at all — no /Applications and no ~/Library';
    const brave = await browserTruth(reason, () => Promise.resolve([{ name: 'Brave Browser', path: '/Applications/Brave Browser.app' }]));
    expect(brave).toBe(`${reason}\nBriefy looked outside the jail: this machine has Brave Browser (/Applications/Brave Browser.app) — a worker's jail keeps /Applications and ~/Library from it, so a look from inside finds none.`);
    const none = await browserTruth(reason, () => Promise.resolve([]));
    expect(none.split('\n')).toHaveLength(2);
    expect(none).toMatch(/no browser is installed on this machine — `briefy setup browser` installs the headless Chromium/u);
    let looked = 0;
    expect(await browserTruth('the repo has no test runner', () => { looked += 1; return Promise.resolve([]); })).toBe('the repo has no test runner');
    expect(looked).toBe(0);
  });
});
