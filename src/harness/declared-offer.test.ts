// The card's answer, as git answers it: a no that cannot be kept is said, and nothing is claimed.
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { KEPT_NO, OFFERS } from '../core/declared-keep.js';
import { answering } from './task-fixture.js';
import { offerDeclared } from './declared-offer.js';

/** A repo with no declaration on its branch, and a worker's version that brings the first check; `update-ref` of the
 *  no fails as a locked ref does. */
const repoGit = (args: readonly string[]) => {
  if (args[0] === 'show') return Promise.resolve(String(args[1]).startsWith('HEAD:') ? err('no such path') : ok('{"checks":[{"name":"unit","run":"true"}]}\n'));
  if (args[0] === 'update-ref' && args[1] === KEPT_NO) return Promise.resolve(err('cannot lock ref'));
  if (args[0] === 'rev-parse') return Promise.resolve(ok('abc123\n'));
  return Promise.resolve(ok(''));
};

describe('the take/leave card on first checks', () => {
  it('says so where the no cannot be kept, and keeps the question in git to be asked again', async () => {
    const { asker, bus } = answering('leave it'), said: string[] = [], ran: string[][] = [];
    bus.subscribe((e) => { if (e.type === 'task.alert' && e.kind === 'declared') said.push(e.detail); });
    const git = (_cwd: string, args: readonly string[]) => { ran.push([...args]); return repoGit(args); };
    await offerDeclared({ git, repo: '/repo', asker, bus }, '4', 'abc123');
    await expect.poll(() => said.length).toBe(1);
    expect(said[0]).toContain("this project's no could not be kept, so a first check file is asked about again: cannot lock ref");
    expect(ran).not.toContainEqual(['update-ref', '-d', `${OFFERS}4`]);
  });
});
