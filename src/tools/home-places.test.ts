// A place named from the home is read where the shell will reach it (`hard-limit.ts placeOf`): `~/proj/.env` is the
// file in the home, never a folder named `~` in the project. A home of the test's own stands in for the person's.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fixtureRepo } from '../workers/fixture.js';
import { toolCtx } from './fixture.js';
import { hardLimit } from './hard-limit.js';

const home = vi.hoisted(() => ({ at: '' }));
vi.mock('node:os', async (real) => { const os = await real<typeof import('node:os')>(); return { ...os, homedir: () => (home.at === '' ? os.homedir() : home.at) }; });

describe('a secret named from the home', () => {
  // The owner's read, 2026-12-16: `cat ~/proj/.env` ran with no card, since `~` was looked for in the project.
  it('is read as the file in the home: opened it asks, named or absent it does not', async () => {
    home.at = realpathSync(mkdtempSync(join(process.env['TMPDIR'] ?? '/tmp', 'home-places-')));
    for (const dir of ['proj', '.ssh']) mkdirSync(join(home.at, dir));
    for (const file of ['proj/.env', '.ssh/id_ed25519']) writeFileSync(join(home.at, file), 'x\n');
    const ctx = toolCtx(await fixtureRepo({ 'a.md': 'x\n' }, 'base'));
    const said = (line: string): Promise<string | null> => hardLimit(line, ctx, null);
    expect(await Promise.all(['cat ~/proj/.env', 'cat ~/.ssh/id_ed25519', 'ls -la ~/proj/.env', 'ls ~/.ssh', 'cat ~/proj/other/.env'].map(said))).toEqual(['it reads a secret', 'it reads a secret', null, null, null]);
  });
});
