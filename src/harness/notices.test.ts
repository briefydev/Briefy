// `scripts/notices.mts`, which writes a release's THIRD-PARTY-NOTICES.txt: which packages it lists and what it says
// of each, read off a small `node_modules` of this test's own — this checkout's changes with every dependency bump.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { carried, carriedFiles, externalsOf, noticesText } from '../../scripts/notices.mjs';
import { tempDir } from '../workers/fixture.js';

const RULE = '='.repeat(80);

/** What is installed, by path under `node_modules`. `alpha` is the one the program depends on; it brings its own
 *  `beta` and a scoped package that depends back on it and on the other `beta`. */
const INSTALLED: Readonly<Record<string, string>> = {
  'alpha/package.json': JSON.stringify({
    name: 'alpha', version: '1.0.0', license: 'MIT',
    dependencies: { beta: '2', '@scope/gamma': '1', outside: '1' }, optionalDependencies: { native: '1' }, peerDependencies: { peer: '1' },
  }),
  'alpha/LICENSE': '﻿alpha terms\r\nsecond line\r\n\r\n',
  'alpha/lib/bundle.js.LICENSE': 'what alpha inlines',
  'alpha/lib/license.js': 'a module, not a licence',
  'alpha/node_modules/beta/package.json': JSON.stringify({ name: 'beta', version: '2.0.0', license: { type: 'ISC' } }),
  'alpha/node_modules/beta/COPYING.txt': 'beta 2 terms',
  'beta/package.json': JSON.stringify({ name: 'beta', version: '1.0.0', licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] }),
  '@scope/gamma/package.json': JSON.stringify({ name: '@scope/gamma', version: '3.0.0', license: 'SEE LICENSE IN README.md', dependencies: { alpha: '1', beta: '1' } }),
  '@scope/gamma/README.md': 'the terms are somewhere else',
  'outside/package.json': JSON.stringify({ name: 'outside', version: '1.0.0', license: 'MIT' }),
  'native/package.json': JSON.stringify({ name: 'native', version: '1.0.0' }),
  'peer/package.json': JSON.stringify({ name: 'peer', version: '1.0.0' }),
  'unused/package.json': JSON.stringify({ name: 'unused', version: '1.0.0', license: 'MIT' }),
};

/** A checkout with those packages installed. */
const checkout = async (): Promise<string> => {
  const root = await tempDir();
  for (const [path, text] of Object.entries(INSTALLED)) {
    const file = join(root, 'node_modules', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
};

const LISTED = [
  { name: '@scope/gamma', version: '3.0.0', licence: 'SEE LICENSE IN README.md', texts: [] },
  { name: 'alpha', version: '1.0.0', licence: 'MIT', texts: [{ file: 'LICENSE', text: 'alpha terms\nsecond line' }, { file: 'lib/bundle.js.LICENSE', text: 'what alpha inlines' }] },
  { name: 'beta', version: '1.0.0', licence: 'MIT, Apache-2.0', texts: [] },
  { name: 'beta', version: '2.0.0', licence: 'ISC', texts: [{ file: 'COPYING.txt', text: 'beta 2 terms' }] },
];

describe('the third-party notices of a release (scripts/notices.mts)', () => {
  it('lists what the program depends on and all that brings, once each by name, and nothing left outside the binary', async () => {
    const root = await checkout();
    // `outside` is installed and depended on, but the compile leaves it out; optional, peer and unreached packages are not walked.
    expect(carried(root, { roots: ['alpha'], external: ['outside'] })).toEqual(LISTED);
    // Reached a second time as a dependency of its own, a package is still one line.
    expect(carried(root, { roots: ['@scope/gamma', 'alpha', 'beta'], external: ['outside'] })).toEqual(LISTED);
    expect(carried(root, { roots: ['native'], external: [] })).toEqual([{ name: 'native', version: '1.0.0', licence: 'none named', texts: [] }]);
  });

  it('stops on a dependency that is not installed rather than writing a short file', async () => {
    const root = await checkout();
    expect(() => carried(root, { roots: ['alpha', 'absent'], external: ['outside'] })).toThrow(/^absent, which the manifest depends on, is not installed/u);
    // Nor does it look above the checkout it was given, where a worktree's parent may have packages of its own.
    expect(() => carried(join(root, 'node_modules', 'alpha'), { roots: ['outside'], external: [] })).toThrow(/^outside, /u);
  });

  it('says what the file is, the runtime and the vendors line, then each package with its licence and text', () => {
    const said = noticesText(LISTED, '1.4.2');
    const [title, , what, , runtime, vendors, blank, rule] = said.split('\n');
    expect(title).toBe('THIRD-PARTY NOTICES');
    expect(what).toContain('the 4 npm packages listed below');
    expect(runtime).toMatch(/^Runtime: Bun 1\.4\.2 \(https:\/\/bun\.sh\)\. Its licence, .+ at its project, https:\/\/github\.com\/oven-sh\/bun/u);
    expect(vendors).toBe('Briefy is not affiliated with the vendors whose tools it runs, and their names and marks belong to their owners.');
    expect([blank, rule]).toEqual(['', RULE]);
    expect([...said.matchAll(/^(\S+) (\d\S*)\nLicence: (.+)$/gmu)].map((m) => m.slice(1))).toEqual(LISTED.map((p) => [p.name, p.version, p.licence]));
    expect(said).toContain(`alpha 1.0.0\nLicence: MIT\n${RULE}\n\n[LICENSE]\n\nalpha terms\nsecond line\n\n[lib/bundle.js.LICENSE]\n\nwhat alpha inlines\n`);
    expect(said.match(/^No licence text was found in this package\.$/gmu)).toHaveLength(2);
    expect(said.endsWith('beta 2 terms\n')).toBe(true);
    // Written by another runtime, it names no version it does not know.
    expect(noticesText([], null)).toContain('Runtime: Bun (https://bun.sh).');
    // What the source itself carries of other projects — the brand icon images — follows the packages, with its text.
    const files = carriedFiles(process.cwd());
    expect(files.map((f) => [f.name, f.licence, f.texts.map((t) => t.file)])).toEqual([['Brand icon images (src/providers/logos)', 'MIT', ['src/providers/logos/LICENSE']]]);
    const withFiles = noticesText(LISTED, null, files);
    expect(withFiles).toContain('After them: files of other projects that Briefy carries in its own source.');
    expect(withFiles.indexOf('Brand icon images (src/providers/logos)')).toBeGreaterThan(withFiles.lastIndexOf(LISTED.at(-1)?.name ?? ''));
    expect(noticesText(LISTED, null)).not.toContain('After them');
  });

  it('reads the modules the compile leaves outside from the compile script itself', () => {
    const compile = readFileSync(join(import.meta.dirname, '..', '..', 'scripts', 'binary.mjs'), 'utf8');
    expect(externalsOf(compile)).toEqual(['chromium-bidi', 'electron']);
    expect(externalsOf('build({ external: [], compile: {} })')).toEqual([]);
    expect(() => externalsOf('build({ compile: {} })')).toThrow(/no `external: \[\.\.\.\]` list/u);
  });
});
