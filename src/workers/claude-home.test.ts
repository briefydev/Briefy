// Row 79: how long a worker's CLI writes its cache for. On the owner's 89 real worker sessions (1,885 calls) every write
// was for an hour, 8 of 1,796 gaps passed five minutes and none an hour; priced at the API's weights, five minutes is
// 13.8% less, and Anthropic's own page says the hour "costs more on short bursts of work that never idle past five minutes".
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cacheLife, seededHome } from './claude-home.js';
import { rawSpawn, tempDir } from './fixture.js';

describe('the cache a CLI writes', () => {
  it('lasts five minutes for a worker and a side call alike', () => {
    expect(cacheLife()).toEqual({ FORCE_PROMPT_CACHING_5M: '1' });
  });
});

describe('the theme a Claude home opens on (row 90)', () => {
  const config = (home: string): unknown => JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'));

  it('follows its pane where the home has no theme, and keeps one it has', async () => {
    const [cwd, home] = [await tempDir(), await tempDir()];
    const options = { ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), vendorHome: home };
    seededHome(options);
    expect(config(home)).toMatchObject({ theme: 'auto', hasCompletedOnboarding: true });
    const seeded = config(home);
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ ...(typeof seeded === 'object' ? seeded : {}), theme: 'light-daltonized' }));
    seededHome(options);
    expect(config(home)).toMatchObject({ theme: 'light-daltonized' });
  });
});
