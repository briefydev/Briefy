// A test run's own root (`test-home.ts`) and the config that names it (S192): loading `vitest.config.ts` made the walled
// CLI homes, so knip or an editor reading it left a `.briefy-test.<pid>` behind that no teardown ever took away.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { paths } from './core/paths.js';
import { walledHomes } from './providers/login-homes.js';
import testHome from './test-home.js';
import { tempDir } from './workers/fixture.js';
import { JAILED } from './workers/jail-backend.js';

describe('a test run’s own root', () => {
  it('is not made by loading the config — only a run makes it', async () => {
    const home = await tempDir();
    const config = fileURLToPath(new URL('../vitest.config.ts', import.meta.url));
    execFileSync(process.execPath, ['-e', `import(${JSON.stringify(config)}).then(() => {})`], { env: { ...process.env, HOME: home, [JAILED]: '' }, stdio: 'pipe' });
    expect(readdirSync(home).filter((name) => name.startsWith('.briefy-test.'))).toEqual([]);
  });

  it('is made with its walled CLI homes empty, and goes with everything in it', async () => {
    const root = join(await tempDir(), '.briefy-test.1');
    const env: Readonly<Record<string, string>> = { BRIEFY_HOME: join(root, 'home'), TMPDIR: join(root, 'tmp'), ...walledHomes(join(root, 'no-login')) };
    const teardown = await testHome({ config: { env } });
    // Every folder the config names — the home, the temp dir and each CLI's — made, and empty; the keys stay empty.
    const dirs = Object.values(env).filter((value) => value !== '');
    expect(dirs.map((dir) => readdirSync(dir).length === 0)).toEqual([true, true, true, true, true]);
    await teardown();
    expect(existsSync(root)).toBe(false);
  });

  it('gives each test file a home of its own in it, its name no longer than the run’s', () => {
    const { home } = paths, beside = readdirSync(dirname(home));
    expect([home === process.env['BRIEFY_HOME'], beside.includes(basename(home)), beside.includes('home'), basename(home)]).toEqual([true, true, true, expect.stringMatching(/^h[0-9a-z]{3}$/u)]);
    expect(basename(home)).not.toBe('home');
  });

  it('holds this run’s walled CLI homes while its tests run', () => {
    const walls = Object.entries(walledHomes(join(dirname(process.env['BRIEFY_HOME'] ?? ''), 'no-login'))).filter(([, dir]) => dir !== '');
    expect(walls.map(([name, dir]) => process.env[name] === dir && existsSync(dir))).toEqual([true, true, true]);
  });
});
