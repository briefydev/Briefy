// What a merge would meet, read for a card: merge-tree runs once per pair of tips, one at a time per repository, asks for
// the same tips share a run, and only an answer git gave is kept. Counted in git runs, never timed.
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { commitFiles, fixtureRepo, gitSync } from './fixture.js';
import { conflictsIn, mergePreview, type PreviewGit } from './merge-preview.js';

/** A git that answers `merge-tree` with `tree`, the two tips from `tips`, and counts what it ran and how many merge-trees
 *  ran at once. */
const fakeGit = (tree: () => Result<string, Error>) => {
  const tips: Record<string, string> = { main: 'a1', 'briefy/task-1': 'b1', 'briefy/task-2': 'c1', 'briefy/task-3': 'd1' };
  const ran: string[] = [], limits: (number | undefined)[] = [];
  let live = 0, most = 0;
  const git: PreviewGit = async (_repo, args, io) => {
    ran.push(args[0] ?? '');
    if (args[0] === 'rev-parse') {
      const tip = tips[(args[3] ?? '').replace(/^refs\/heads\//u, '').replace(/\^\{commit\}$/u, '')];
      return tip === undefined ? err(new Error('unknown ref')) : ok(`${tip}\n`);
    }
    limits.push(io.timeout);
    live += 1;
    most = Math.max(most, live);
    await new Promise((r) => setTimeout(r, 0));
    live -= 1;
    return tree();
  };
  return { git, tips, limits, merges: () => ran.filter((a) => a === 'merge-tree').length, most: () => most };
};
const exit = (code: number | null, stdout = ''): Result<string, Error> => err(Object.assign(new Error('git failed'), { code, stdout }));

describe('what a merge would meet, read for a card', () => {
  it('runs merge-tree once for two tips, and again only when either moves', async () => {
    const g = fakeGit(() => exit(1, 'tree\0a.txt\0WORK.md\0\0'));
    const preview = mergePreview(g.git);
    expect(await preview('/r', 'main', 'briefy/task-1')).toEqual({ kind: 'conflicts', files: ['a.txt', 'WORK.md'], onto: 'a1' });
    await preview('/r', 'main', 'briefy/task-1');
    expect(g.merges()).toBe(1);
    g.tips['main'] = 'a2';
    await preview('/r', 'main', 'briefy/task-1');
    g.tips['briefy/task-1'] = 'b2';
    await preview('/r', 'main', 'briefy/task-1');
    expect(g.merges()).toBe(3);
  });

  it('keeps a clean merge, and asks again where git gave no answer: an older git, a time limit, a missing branch', async () => {
    const clean = fakeGit(() => ok('tree\n'));
    const kept = mergePreview(clean.git);
    expect([await kept('/r', 'main', 'briefy/task-1'), await kept('/r', 'main', 'briefy/task-1'), clean.merges()]).toEqual([{ kind: 'clean' }, { kind: 'clean' }, 1]);
    for (const answer of [exit(129), exit(null), exit(1, 'tree\0')]) {
      const g = fakeGit(() => answer);
      const preview = mergePreview(g.git);
      expect([await preview('/r', 'main', 'briefy/task-1'), await preview('/r', 'main', 'briefy/task-1'), g.merges()]).toEqual([{ kind: 'unknown' }, { kind: 'unknown' }, 2]);
    }
    const g = fakeGit(() => ok('tree\n'));
    expect([await mergePreview(g.git)('/r', 'main', 'briefy/gone'), g.merges()]).toEqual([{ kind: 'unknown' }, 0]);
  });

  it('runs one merge-tree at a time per repository, and two asks for the same tips share one', async () => {
    const g = fakeGit(() => ok('tree\n'));
    const preview = mergePreview(g.git);
    await Promise.all([preview('/r', 'main', 'briefy/task-1'), preview('/r', 'main', 'briefy/task-1'), preview('/r', 'main', 'briefy/task-2'), preview('/r', 'main', 'briefy/task-3')]);
    expect([g.merges(), g.most()]).toEqual([3, 1]);
  });

  // A refusal's read decides whether a fix is filed: it waits for git's answer however large the repo. The card gives up.
  it('gives up at a time limit for the card, and never for the read after a refused merge', async () => {
    const g = fakeGit(() => exit(1, 'tree\0a.txt\0\0'));
    expect(await conflictsIn('/r', 'main', 'briefy/task-1', g.git)).toEqual(['a.txt']);
    await mergePreview(g.git)('/r', 'main', 'briefy/task-1');
    expect(g.limits).toEqual([undefined, 10_000]);
  });

  it('writes a name as it is, every character seen, and a line’s end in it written out', async () => {
    const g = fakeGit(() => exit(1, 'tree\0a b"é.txt\0two\nlines.txt\0bell\u0007.txt\0\0'));
    const seen = await mergePreview(g.git)('/r', 'main', 'briefy/task-1');
    expect(seen.kind === 'conflicts' ? seen.files : seen).toEqual(['a b"é.txt', 'two\\u{a}lines.txt', 'bell\\u{7}.txt']);
  });

  it('reads a name with a space, a quote and a letter past ASCII whole from git itself', async () => {
    const name = 'a b"é.txt', repo = await fixtureRepo({ [name]: 'base\n' }, 'base'), main = gitSync(repo, ['branch', '--show-current']).trim();
    gitSync(repo, ['switch', '-qc', 'work']);
    await commitFiles(repo, { [name]: 'the work\n' }, 'work');
    gitSync(repo, ['switch', '-q', main]);
    await commitFiles(repo, { [name]: 'yours\n' }, 'yours');
    expect(await conflictsIn(repo, main, 'work')).toEqual([name]);
  });
});
