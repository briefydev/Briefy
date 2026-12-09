// Walk 7: the reviewer's own check expected `tags` in count order, the shipped `test/tags.test.js` asserts alphabetical
// order; the failed check was a must-fix, the worker reported the contradiction, and goal g1's update failed on it.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { bootHarness, filedTask } from './fixture.js';
import { findingsOf } from './findings.js';
import { proofContradicted } from './proof-conflict.js';
import { blockingIn, OWN_CHECK } from './severity.js';

const PROOF = 'src/__proof__/merge-store.test.js';
const CONFLICT = `The review check ${PROOF} expects \`tags\` to print \`to-read 2\` before \`docs 1\`, but the existing test \`countTags sorts by tag\` (test/tags.test.js:21) requires alphabetical order.`;

const reviewed = () => {
  const h = bootHarness();
  const cwd = mkdtempSync(join(tmpdir(), 'proof-conflict-'));
  onTestFinished(() => { rmSync(cwd, { recursive: true, force: true }); h.store.close(); });
  mkdirSync(join(cwd, 'test'));
  writeFileSync(join(cwd, 'test/tags.test.js'), "test('countTags sorts by tag', () => {});\n");
  const run = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
  run('init', '-q');
  run('add', '.');
  run('commit', '-qm', 'base');
  const at = { cwd, base: run('rev-parse', 'HEAD') };
  const findings = [{ path: 'src/cli.js', line: 1, severity: 'must-fix', claim: `${OWN_CHECK}${PROOF}, run as \`node --test ${PROOF}\`\nIt failed with:\nexpected to-read 2` }];
  const id = filedTask(h, 'bring main into goal g1', { reviewFindings: JSON.stringify(findings) });
  return { h, at, id };
};

/** Each of `conflicts` reported on `r`'s task left the worker's own: nothing said, and its one must-fix standing. */
const stillTheWorkers = async (r: ReturnType<typeof reviewed>, conflicts: readonly string[]): Promise<void> => {
  for (const conflict of conflicts) expect(await proofContradicted(r.h.store, r.id, conflict, r.at)).toBeNull();
  expect(blockingIn(findingsOf(r.h.store, r.id)).length).toBe(1);
};

describe('a reviewer’s own check that contradicts the repo’s own test', () => {
  it('is set down to a note, and the worker is told to report its work as it stands', async () => {
    const { h, at, id } = reviewed();
    const told = await proofContradicted(h.store, id, CONFLICT, at);
    expect(told).toContain(`the review's own check ${PROOF} contradicts the repo's own test test/tags.test.js`);
    const now = findingsOf(h.store, id);
    expect([blockingIn(now).length, now[0]?.severity, now[0]?.claim.startsWith('not a blocker, as the worker showed it contradicts')]).toEqual([0, 'nit', true]);
  });

  it('stays the worker’s conflict when the test it names is not in the checkout, or the review’s check is not named', async () => {
    await stillTheWorkers(reviewed(), [CONFLICT.replace('test/tags.test.js', 'test/gone.test.js'), 'the spec says X; test/tags.test.js says Y']);
  });

  it('stays the worker’s conflict when the test it names was written or changed by the task itself', async () => {
    const r = reviewed();
    writeFileSync(join(r.at.cwd, 'test/made.test.js'), "test('made by the worker', () => {});\n");
    appendFileSync(join(r.at.cwd, 'test/tags.test.js'), "test('edited by the worker', () => {});\n");
    await stillTheWorkers(r, [CONFLICT.replace('test/tags.test.js', 'test/made.test.js'), CONFLICT]);
  });

  // The fifth 17-job matrix, 2026-12-01 (devjson): the review's own check expected lines === 2 where stats() says 3, and
  // the worker stopped on the request's own "Output without --json is unchanged".
  it('is set down when the worker quotes the request it contradicts, and stays when the quote is not the request’s', async () => {
    const h = bootHarness();
    onTestFinished(() => { h.store.close(); });
    const proof = 'test/__proof__/json-flag.test.js';
    const findings = [{ path: 'src/cli.js', line: 1, severity: 'must-fix', claim: `${OWN_CHECK}${proof}, run as \`node --test ${proof}\`\nIt failed with:\n3 !== 2` }];
    const id = filedTask(h, 'Add a --json flag to the wordstat CLI, then open a PR.\nDone when: Output without --json is unchanged\nSpec:\nAccept: the made-up spec line', { reviewFindings: JSON.stringify(findings) });
    const at = { cwd: tmpdir(), base: 'HEAD' };
    const said = (quote: string): string => `The proof test expects lines === 2, but stats() returns 3, and '${quote}' forbids changing that number.\nProof test ${proof}:40 asserts parsed.lines === 2`;
    expect(await proofContradicted(h.store, id, said('the made-up spec line'), at)).toBeNull();
    expect(await proofContradicted(h.store, id, said('change only what these findings require'), at)).toBeNull();
    expect(blockingIn(findingsOf(h.store, id)).length).toBe(1);
    const told = await proofContradicted(h.store, id, said('Output without --json is unchanged'), at);
    expect(told).toContain(`the review's own check ${proof} contradicts the request's own words "Output without --json is unchanged"`);
    expect([blockingIn(findingsOf(h.store, id)).length, findingsOf(h.store, id)[0]?.severity]).toEqual([0, 'nit']);
  });
});
