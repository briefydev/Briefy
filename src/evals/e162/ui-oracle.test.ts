import { describe, expect, it } from 'vitest';
import { fixtureRepo } from '../../workers/fixture.js';
import { servedStatic } from './ui-oracle.js';

describe('the page oracle', () => {
  it('serves the work read-only on loopback, and nothing outside it', async () => {
    const cwd = await fixtureRepo({ 'index.html': '<!doctype html><title>Tip</title>\n', 'secret.txt': 'kept\n' }, 'base');
    const page = await servedStatic(cwd);
    try {
      const home = await fetch(page.url);
      expect(home.status).toBe(200);
      expect(await home.text()).toContain('<title>Tip</title>');
      expect((await fetch(new URL('/../../etc/hosts', page.url))).status).toBe(404);
      expect((await fetch(new URL('/missing.js', page.url))).status).toBe(404);
    } finally {
      page.stop();
    }
  });
});
