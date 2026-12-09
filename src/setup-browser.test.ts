// `briefy setup browser` from an installed binary (2026-11-16): it said "run `briefy setup browser` from a checkout",
// and an install has none. Playwright's installer is a script on disk beside its package, so the binary cannot run
// it; what it says instead is the one line that installs the same headless shell: the installer of the Playwright
// version it carries.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { err } from './core/result.js';
import { setupBrowser } from './setup-browser.js';
import * as browser from './workers/browser.js';

const carried = z.object({ version: z.string() }).parse(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'node_modules', 'playwright-core', 'package.json'), 'utf8'))).version;
const argv = process.argv;

afterEach(() => {
  vi.restoreAllMocks();
  process.argv = argv;
  process.exitCode = 0;
});

describe('briefy setup browser', () => {
  it('tells a copy with no installer beside it the npx line of the Playwright it carries, and sends it to no checkout', async () => {
    vi.spyOn(browser, 'browserInstalled').mockResolvedValue(err('no headless Chromium here'));
    // As in a compiled binary: no `playwright-core` on any disk beside the copy.
    vi.spyOn(browser, 'installerOf').mockImplementation(() => {
      throw new Error("Cannot find module 'playwright-core/package.json'");
    });
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    process.argv = ['bun', 'cli.ts', 'setup', 'browser'];
    await setupBrowser();
    const said = out.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(said).toContain(`npx playwright-core@${carried} install chromium --only-shell`);
    expect(said).not.toContain('checkout');
    expect(process.exitCode).toBe(1);
  });
});
