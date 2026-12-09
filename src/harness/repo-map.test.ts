import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootScripted, oneActAdapter, reportWith, runOne } from '../evals/kit.js';
import { commitFiles, fixtureRepo, gitIn, headSha } from '../workers/fixture.js';
import { repoMap } from './repo-map.js';

const FILES = {
  'src/core/result.ts': 'export type Result<T> = { ok: boolean; value: T };\nexport const ok = <T>(value: T): Result<T> => ({ ok: true, value });\nexport const err = (e: string) => ({ ok: false, e });\n',
  'src/core/words.ts': 'export const plural = (n: number, w: string): string => `${String(n)} ${w}s`;\n',
  'src/a.ts': "import { ok, err, type Result } from './core/result.js';\nexport const a = (x: number): Result<number> => (x > 0 ? ok(x) : ok(0));\nexport const b = () => err('no');\n",
  'src/b.ts': "import { ok } from './core/result.js';\nimport { plural } from './core/words.js';\nexport const said = () => ok(plural(2, 'task'));\n",
  'src/billing/invoice.ts': "import { ok } from '../core/result.js';\nexport const totalOf = (lines: number[]) => ok(lines.reduce((s, l) => s + l, 0));\n",
  'src/billing/invoice.test.ts': "import { totalOf } from './invoice.js';\ntotalOf([1, 2]);\n",
  'tools/build.py': 'import os\n',
  'README.md': '# fixture\n',
};
/** A line that names none of the fixture's files. */
const UNRELATED = 'rename the release notes';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** On the bench arm: a fresh fixture, its base, and its map for a line that favours no file. */
const onArm = async (): Promise<{ readonly repo: string; readonly base: string; readonly plain: readonly string[] }> => {
  vi.stubEnv('BRIEFY_REPO_MAP', '1');
  const repo = await fixtureRepo(FILES, 'base');
  const base = headSha(repo);
  return { repo, base, plain: await repoMap({ repo, base, line: UNRELATED }) };
};

/** Where a file's line stands in the map's ranking — counted from the ranking's own preface, past the tests named above
 *  it — -1 where it has none. */
const placeOf = (lines: readonly string[], path: string): number => {
  const ranked = lines.slice(lines.findIndex((l) => l.startsWith('Files ranked')));
  return ranked.findIndex((l) => l === path || l.startsWith(`${path}: `));
};

describe('repoMap', () => {
  it('reads nothing off its bench arm', async () => {
    const repo = await fixtureRepo(FILES, 'base');
    expect(await repoMap({ repo, base: headSha(repo), line: 'fix the invoice total' })).toEqual([]);
  });

  it('ranks the files the rest of the repo uses first, each with the names taken from it, and leaves other languages out', async () => {
    const { plain } = await onArm();
    expect(plain[1]).toBe('src/core/result.ts: ok, Result, err');
    expect(plain.slice(1).map((l) => l.split(':')[0]).sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/billing/invoice.test.ts', 'src/billing/invoice.ts', 'src/core/result.ts', 'src/core/words.ts']);
  });

  it('weights the walk to the files the task names, by path and by what they export', async () => {
    const { repo, base, plain } = await onArm();
    const asked = await repoMap({ repo, base, line: 'the invoice total is off by one' });
    expect(placeOf(asked, 'src/billing/invoice.ts')).toBeLessThan(placeOf(plain, 'src/billing/invoice.ts'));
    expect(placeOf(asked, 'src/billing/invoice.ts')).toBeLessThan(placeOf(asked, 'src/core/words.ts'));
    expect(asked).toContain('src/billing/invoice.ts: totalOf');
  });

  // #184 (2026-10-13): a worker ran all 6,111 tests to check one change. The map says which tests answer for the
  // files the task is about, and the repo's own command for only them.
  it('names first the tests that import the files the task is about, and the command that runs only them', async () => {
    vi.stubEnv('BRIEFY_REPO_MAP', '1');
    const repo = await fixtureRepo({ ...FILES, '.briefy.json': '{"checks":[{"name":"test","run":"node --test"}]}\n' }, 'base');
    const lines = await repoMap({ repo, base: headSha(repo), line: 'the invoice total is off by one' });
    expect(lines[0]).toBe('Tests that import the files this task is about: src/billing/invoice.test.ts');
    expect(lines[1]).toBe("Run only them, never the whole suite: node --test 'src/billing/invoice.test.ts'");
  });

  it('reads a tree once — the next brief on it is served what was read — and a new tree afresh', async () => {
    const { repo, base, plain } = await onArm();
    // Every script's blob set aside: a second read would find no names at all. Put back before the next commit: git
    // writes a blob again only for a file it cannot trust its stat for, so a commit on a store without them failed
    // once the files were a second old, as under load (task row 128).
    const blobs = gitIn(repo, ['ls-tree', '-r', '--object-only', base, '--', 'src']).split('\n').map((id) => join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2)));
    for (const blob of blobs) renameSync(blob, `${blob}.aside`);
    expect(await repoMap({ repo, base, line: UNRELATED })).toEqual(plain);
    for (const blob of blobs) renameSync(`${blob}.aside`, blob);
    await commitFiles(repo, { 'src/c.ts': "import { plural } from './core/words.js';\nexport const c = plural(1, 'c');\n" }, 'more');
    expect(await repoMap({ repo, base: headSha(repo), line: UNRELATED })).not.toEqual(plain);
  });

  it('reaches the builder in its brief on the arm, after the task, and not a byte of it off', async () => {
    const briefOf = async (): Promise<string> => {
      let brief = '';
      const reader = oneActAdapter((_o, input) => {
        if (brief === '') brief = input;
        return reportWith('read the brief', []);
      });
      const b = await bootScripted(reader, await fixtureRepo(FILES, 'base'));
      await runOne(b, 'map-1', 'fix the invoice total');
      await b.stop();
      return brief;
    };
    const off = await briefOf();
    vi.stubEnv('BRIEFY_REPO_MAP', '1');
    const on = await briefOf();
    expect(off).not.toContain('## repo map');
    expect(on.indexOf('## repo map\n')).toBeGreaterThan(on.indexOf('## Task'));
    expect(on).toContain('src/billing/invoice.ts: totalOf');
  });
});
