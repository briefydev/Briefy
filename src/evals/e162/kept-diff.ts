// The work a run left, kept beside its rows: a fixture is deleted when the run ends, and a "done" that failed its hidden
// test is the one diff a reviewer is best measured on (2026-11-24: none of 37 such rows could be rebuilt).
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { toError } from '../../core/result.js';

const DIFF_BYTES = 67_108_864;
const ROWS = '.live.jsonl';
export const diffPathOf = (live: string, id: string): string => join(`${live.endsWith(ROWS) ? live.slice(0, -ROWS.length) : live}.diffs`, `${id}.patch`);

/** What the branch holds past where the work began, written whole. '' where kept, else why not: the row stands either way. */
export const keepDiff = async (live: string, id: string, work: { readonly repo: string; readonly base: string | null; readonly branch: string | null }): Promise<string> => {
  if (work.base === null || work.branch === null) return 'no start commit or no branch to read';
  try {
    const path = diffPathOf(live, id);
    const diff = execFileSync('git', ['diff', '--binary', '--no-ext-diff', work.base, work.branch, '--'], { cwd: work.repo, maxBuffer: DIFF_BYTES, stdio: 'pipe' });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, diff);
    return '';
  } catch (cause: unknown) { return toError(cause).message; }
};
