import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sayDiffering } from './checkout-differs.js';
import * as daemonGit from './daemon-git.js';
import { fixtureRepo, tempDir } from './fixture.js';

/** A bound no stalled runner reaches: a right count is never cut to nothing. Only the bound's own case uses the module's. */
const WIDE_MS = 30_000;

/** `MODULE`: the read keeps the module's own bound. */
const MODULE = 'module';
const told = async (cwd: string | undefined, ms: number | typeof MODULE = WIDE_MS): Promise<readonly string[]> => {
  const said: string[] = [];
  await sayDiffering(cwd, (text) => said.push(text), ms === MODULE ? undefined : ms);
  return said;
};

describe('the files a checkout holds apart from its last commit', () => {
  it('are counted by git, changed, removed and new alike', async () => {
    const repo = await fixtureRepo({ 'a.txt': 'one\n', 'b.txt': 'two\n' }, 'the start');
    expect(await told(repo)).toEqual([]);
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    expect(await told(repo)).toEqual(['1 file in your checkout differs from its last commit']);
    rmSync(join(repo, 'b.txt'));
    writeFileSync(join(repo, 'c.txt'), 'new\n');
    expect(await told(repo)).toEqual(['3 files in your checkout differ from its last commit']);
  });

  afterEach(() => { vi.restoreAllMocks(); });

  // An index git cannot read fails `status` at once, exit 128, and git leaves the file as it is: no clock decides it.
  it('say nothing with no repository, no folder, or a read git refuses', async () => {
    const repo = await fixtureRepo({ 'a.txt': 'one\n' }, 'the start'), broken = await fixtureRepo({ 'a.txt': 'one\n' }, 'the start');
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    writeFileSync(join(broken, 'a.txt'), 'changed\n');
    writeFileSync(join(broken, '.git', 'index'), 'not an index');
    expect([await told(await tempDir()), await told(undefined), await told(broken)]).toEqual([[], [], []]);
    expect(await told(repo)).toEqual(['1 file in your checkout differs from its last commit']);
  });

  // What the bound does once handed on is the child process's own (`execFile`'s `timeout`).
  it('hand git its bound: the one given, or the module’s 2 s', async () => {
    const repo = await fixtureRepo({ 'a.txt': 'one\n' }, 'the start'), asked = vi.spyOn(daemonGit, 'daemonGit');
    await told(repo, 1234);
    await told(repo, MODULE);
    expect(asked.mock.calls.map(([, , io]) => io?.timeout)).toEqual([1234, 2000]);
  });
});
