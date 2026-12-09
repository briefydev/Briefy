// Which holder bundles stay (scale step 3, the owner 2026-10-22: "Bundle, keep 3"): the newest three, every one a holder
// still runs from, and a build still under way; the rest go.
import { describe, expect, it } from 'vitest';
import { pruneBundles } from './keeper-snapshot.js';
import { tempDir } from './fixture.js';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SECOND = 1000;

describe('holder bundles', () => {
  it('preserves a native profile behind a linked bundle cleanup root', async () => {
    const home = await tempDir(), outside = await tempDir();
    const profiles = join(outside, 'codex');
    const now = Date.now() / SECOND;
    for (const [index, name] of ['briefy', 'new1', 'new2', 'new3'].entries()) {
      const folder = join(profiles, name);
      mkdirSync(folder, { recursive: true });
      utimesSync(folder, now - (4 - index) * 60, now - (4 - index) * 60);
    }
    const login = join(profiles, 'briefy', 'auth.json');
    writeFileSync(login, 'synthetic sign-in');
    // Writing the fixture login changes its parent's mtime; keep this profile the oldest.
    utimesSync(join(profiles, 'briefy'), now - 240, now - 240);
    const linked = join(home, 'holders');
    symlinkSync(profiles, linked);
    await pruneBundles([], linked);
    expect(readFileSync(login, 'utf8')).toBe('synthetic sign-in');
  });

  it('keeps the newest three and any a holder runs from; a build a crash left long ago goes', async () => {
    const at = await tempDir();
    const now = Date.now() / SECOND;
    const names = ['a1', 'b2', 'c3', 'd4', 'e5', '.building-1-1', '.building-2-2'];
    names.forEach((name, i) => {
      mkdirSync(join(at, name));
      // a1 is the newest, e5 the oldest; the first build is a minute old, the second a moment.
      const age = name === '.building-2-2' ? 0 : (i + 1) * 60;
      utimesSync(join(at, name), now - age, now - age);
    });
    expect(await pruneBundles([join(at, 'e5')], at)).toBe(2);
    expect(readdirSync(at).sort()).toEqual(['.building-2-2', 'a1', 'b2', 'c3', 'e5']);
  });
});
