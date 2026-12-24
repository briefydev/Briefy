// Whether an attached repo has an origin, as `repos.list` answers it, and how often git is asked.
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { withOrigin } from './repo-origin.js';

vi.mock('./daemon-git.js', { spy: true });

const git = (repo: string, ...args: string[]): void => { execFileSync('git', ['-C', repo, ...args]); };
const made = (): string => {
  const at = mkdtempSync(join(tmpdir(), 'briefy-origin-'));
  git(at, 'init', '-q');
  return at;
};
const originsOf = async (...rows: { readonly repo: string; readonly attached: boolean }[]): Promise<readonly (boolean | undefined)[]> => {
  const read = await withOrigin(ok(rows));
  if (!read.ok) throw new Error(read.error);
  return read.value.map((r) => r.origin);
};

describe('withOrigin', () => {
  it('says whether an attached repo has an origin, and leaves the others unread', async () => {
    const local = made(), published = made(), other = made();
    for (const at of [published, other]) git(at, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
    expect(await originsOf({ repo: local, attached: true }, { repo: published, attached: true }, { repo: other, attached: false })).toEqual([false, true, undefined]);
  });

  it('asks git once, and again only when the repo’s config has changed', async () => {
    const repo = made(), row = { repo, attached: true };
    const asked = (): number => vi.mocked(daemonGit).mock.calls.filter(([at, args]) => at === repo && args.join(' ') === 'remote').length;
    expect([...(await originsOf(row)), ...(await originsOf(row)), ...(await originsOf(row)), asked()]).toEqual([false, false, false, 1]);
    git(repo, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
    expect([...(await originsOf(row)), ...(await originsOf(row)), asked()]).toEqual([true, true, 2]);
    // A read git refused is no answer: the row says nothing, and the next one asks again.
    git(repo, 'remote', 'remove', 'origin');
    vi.mocked(daemonGit).mockResolvedValueOnce(err(new Error('git was not there')));
    expect([...(await originsOf(row)), ...(await originsOf(row)), asked()]).toEqual([undefined, false, 4]);
  });
});
