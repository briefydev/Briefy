import { fakeDone } from './completion-fixture.js';
// S117, the owner, 2026-10-15: `/merge 271` landed at 14:50 though its re-check had filed must-fix #272 at 14:46:38.
// A re-check's verdict and the next round's fix go on the task the fix answers to (`review.ts verdict`), never on the
// fix, and the merge read only the row it was asked for. Now it reads every task the branch carries, names the fix
// that holds it back, and reads the board again once the gate is green, before the branch moves.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAsker } from './ask.js';
import { createBus } from '../core/events.js';
import { fixLineOf } from './fix-line.js';
import { keepRule } from './fixture.js';
import { dialStill, hostReview, stillClear, type MergeBy } from './merge-wait.js';
import { shortHash } from './identity.js';
import type { Profile } from './modes.js';
import type { Result } from '../core/result.js';
import { clearCarried, mergeTask } from './results.js';
import { board, readyTask, branchOf, commitMore, git, landsByRebase, type Ready } from './task-fixture.js';

const MUST_FIX = [{ path: 'src/a.ts', line: 3, severity: 'must-fix', claim: 'the empty state is missing' }];

/** A fix the review filed against `of`: the first round, or — `after` — the still-stands round an earlier version cut
 *  from that fix. */
const fixOf = (r: Ready, of: string, o: { readonly state: string; readonly after?: string }): string => {
  const filed = r.store.addTask(o.after === undefined ? fixLineOf({ id: of, brief: 'add a file' }, []) : `Fix what still stands after fix #${o.after} of task #${of}: its re-check proved these on the fix's own commit.`, 'implement');
  if (!filed.ok) throw filed.error;
  const saved = o.state === 'done'
    ? fakeDone(r.store, filed.value, { reviewOf: of, branch: branchOf(r), base: board(r.store, r.id)?.base ?? null })
    : r.store.updateTask(filed.value, { reviewOf: of, state: o.state });
  expect(saved.ok).toBe(true);
  return filed.value;
};

/** A finished task with `MUST_FIX` standing on it, as its review left it. */
const standing = async (): Promise<Ready> => {
  const r = await readyTask();
  r.store.updateTask(r.id, { reviewFindings: JSON.stringify(MUST_FIX) });
  return r;
};

/** A finished task and its first fix, done: the fix's branch carries the task — `found`, with `MUST_FIX` still on it. */
const fixedOnce = async (found?: 'found'): Promise<{ readonly r: Ready; readonly first: string }> => {
  const r = found === undefined ? await readyTask() : await standing();
  return { r, first: fixOf(r, r.id, { state: 'done' }) };
};

/** `/merge <id>` with nobody attached to ask: what it said, and whether the work reached the checkout. */
const merging = async (r: Ready, id: string): Promise<{ readonly said: string; readonly landed: boolean }> => {
  const done = await mergeTask({ store: r.store, bus: createBus() }, r.repo, id);
  return { said: done.ok ? done.value : done.error, landed: existsSync(join(r.repo, 'WORK.md')) };
};

describe('/merge holds back over a must-fix fix still out (S117)', () => {
  it.each([true, false])('a clear newest fix settles a stopped root review only at its current tip, current: %s', async (current) => {
    const r = await standing();
    r.store.updateTask(r.id, { review: { state: 'failed', blocking: 1, other: 0, confidence: null, upTo: '' } });
    const first = fixOf(r, r.id, { state: 'done' });
    r.store.updateTask(first, { review: { state: 'failed', blocking: 1, other: 0, confidence: null, upTo: '' }, reviewFindings: JSON.stringify(MUST_FIX) });
    const newest = fixOf(r, first, { state: 'done', after: first });
    const head = git(r.repo, ['rev-parse', branchOf(r)]).trim();
    r.store.updateTask(newest, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: current ? head : git(r.repo, ['rev-parse', `${head}~1`]).trim() } });
    const host = await hostReview(r.store, { id: newest, label: `task #${newest}` }, { still: () => Promise.resolve(null), reviews: () => clearCarried({ store: r.store }, r.repo, { id: newest, kind: 'task', branch: branchOf(r) }) });
    expect(host).toBe(current ? null : `task #${newest} needs a clear review before its host tests run — /review ${r.id}`);
    const done = await merging(r, newest);
    expect(done.landed).toBe(current);
    expect(board(r.store, newest)?.state).toBe(current ? 'merged' : 'done');
    if (!current) expect(done.said).toContain('not reviewed');
    expect(board(r.store, r.id)?.review?.state).toBe('failed');
  });

  it.each([false, true])('says a review read nothing before merging, carried: %s', async (carried) => {
    const r = await readyTask();
    r.store.updateTask(r.id, { reviewFindings: '[]', review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' } });
    const id = carried ? fixOf(r, r.id, { state: 'done' }) : r.id;
    const asked: string[] = [];
    let answer = 'leave it';
    const bus = createBus();
    const asker = createAsker(bus);
    bus.subscribe((e) => {
      if (e.type !== 'question.asked') return;
      asked.push(e.text);
      expect(existsSync(join(r.repo, 'WORK.md'))).toBe(false);
      asker.answer(e.questionId, answer);
    });
    const result = await mergeTask({ store: r.store, bus, asker }, r.repo, id);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('not reviewed');
    expect(asked[0]).toContain(`task #${r.id}`);
    expect(result.ok).toBe(false);
    expect(existsSync(join(r.repo, 'WORK.md'))).toBe(false);
    expect((await merging(r, id)).said).toContain('not reviewed');
    answer = 'merge anyway';
    const accepted = await mergeTask({ store: r.store, bus, asker }, r.repo, id);
    expect(accepted.ok).toBe(true);
    expect(existsSync(join(r.repo, 'WORK.md'))).toBe(true);
  });

  it('refuses a task whose own must-fix fix is still running, and names the fix, the must-fix and where it is', async () => {
    const r = await standing();
    const fix = fixOf(r, r.id, { state: 'running' });
    expect(await merging(r, r.id)).toEqual({ said: `task #${r.id} has must-fix fix #${fix} still running against its 1 must-fix at src/a.ts:3 — /merge ${fix} once it is done (it carries task #${r.id} too)`, landed: false });
  });

  // The #271 shape: the fix is done, its re-check filed the still-stands round against the task, and `/merge` names the
  // fix. Before S117 it read only the fix's own row, found nothing, and landed.
  it('refuses a fix whose carried task has a still-stands fix running, naming the carried task, the fix and its must-fix', async () => {
    const { r, first } = await fixedOnce('found');
    const again = fixOf(r, r.id, { state: 'running', after: first });
    expect(await merging(r, first)).toEqual({ said: `task #${first} carries task #${r.id}, and must-fix fix #${again} against its 1 must-fix at src/a.ts:3 is still running — /merge ${again} once it is done (it carries both)`, landed: false });
    expect(board(r.store, first)?.state).toBe('done');
  });

  // A row that keeps no findings (one filed before verdicts were kept) still names the fix, as `it`.
  it('sends a fix whose still-stands round is done to that round, which carries both', async () => {
    const { r, first } = await fixedOnce();
    const again = fixOf(r, r.id, { state: 'done', after: first });
    expect((await merging(r, first)).said).toBe(`task #${first} carries task #${r.id}, and must-fix fix #${again} against it is done and not in this branch — /merge ${again} instead (it carries both)`);
  });

  it('says a must-fix standing on the carried task, as the task it is', async () => {
    const { r, first } = await fixedOnce('found');
    expect((await merging(r, first)).said).toMatch(new RegExp(`^1 must-fix from the review of task #${r.id} \\(carried by task #${first}\\) is still standing`, 'u'));
  });
});

// S215, g69 and g71: `/merge` asked about #917's must-fix though fix #923 had landed on the goal branch — the re-check
// that clears the row could not move it — and the card, with no clock, waited for ever. The verdict tags each must-fix
// with the fix it filed (`review.ts verdict`); once that fix is in the branch being merged, it is settled.
describe('/merge never asks about a must-fix its own fix has landed (S215)', () => {
  /** A branch one commit past the task's: a fix done, and not in the task's branch. */
  const aheadOf = (r: Ready): string => {
    const ahead = git(r.repo, ['commit-tree', `${branchOf(r)}^{tree}`, '-p', branchOf(r), '-m', 'the fix']).trim();
    git(r.repo, ['branch', 'fix/elsewhere', ahead]);
    return 'fix/elsewhere';
  };

  /** `MUST_FIX` on the task, tagged with a fix of `state` whose branch is `branch` — and, `also`, one no fix took. */
  const taggedFix = async (o: { readonly state: string; readonly branch?: (r: Ready) => string; readonly also?: boolean }): Promise<{ readonly r: Ready; readonly fix: string }> => {
    const r = await readyTask();
    const fix = fixOf(r, r.id, { state: o.state });
    if (o.branch !== undefined) r.store.updateTask(fix, { branch: o.branch(r) });
    const untaken = { path: 'src/b.ts', line: 9, severity: 'must-fix', claim: 'no fix took this one' };
    r.store.updateTask(r.id, { reviewFindings: JSON.stringify([{ ...MUST_FIX[0], fix }, ...(o.also === true ? [untaken] : [])]) });
    return { r, fix };
  };

  it('raises no card for a must-fix whose fix is in the branch being merged, and lands it', async () => {
    const { r, fix } = await taggedFix({ state: 'done' });
    const done = await merging(r, fix);
    expect([done.said.includes('must-fix'), done.landed, board(r.store, fix)?.state]).toEqual([false, true, 'merged']);
  });

  it('still asks where the fix failed, or is done on a branch this merge does not hold', async () => {
    const failed = await taggedFix({ state: 'failed' });
    expect((await merging(failed.r, failed.r.id)).said).toMatch(new RegExp(`^1 must-fix from the review of task #${failed.r.id} is still standing — src/a\\.ts:3;`, 'u'));
    const elsewhere = await taggedFix({ state: 'done', branch: aheadOf });
    const merged = await merging(elsewhere.r, elsewhere.r.id);
    expect(merged.said).toMatch(new RegExp(`^1 must-fix from the review of task #${elsewhere.r.id} is still standing — src/a\\.ts:3;`, 'u'));
    expect(merged.landed).toBe(false);
  });

  it('counts only the must-fix still standing, never one its landed fix settled', async () => {
    const { r, fix } = await taggedFix({ state: 'done', also: true });
    expect((await merging(r, fix)).said).toMatch(new RegExp(`^1 must-fix from the review of task #${r.id} \\(carried by task #${fix}\\) is still standing — src/b\\.ts:9;`, 'u'));
  });
});

describe('the decision is read again before the branch moves (S117)', () => {
  it.each([
    { pending: 'none', unread: false, questions: [], answer: 'allow', refusal: 'not reviewed' },
    { pending: 'permission', unread: false, questions: ['briefy is about to merge'], answer: 'allow', refusal: 'not reviewed' },
    { pending: 'unread review', unread: true, questions: ['is not reviewed'], answer: 'merge anyway', refusal: 'found a must-fix while it was checked' },
  ])('refuses a clear chain whose newest fix advances, pending: $pending', async (o) => {
    const { r, first } = await fixedOnce('found');
    const head = git(r.repo, ['rev-parse', branchOf(r)]).trim();
    r.store.updateTask(r.id, { reviewFindings: JSON.stringify([{ ...MUST_FIX[0], fix: first }]), review: { state: o.unread ? 'failed' : 'reviewed', blocking: 1, other: 0, confidence: 1, upTo: head } });
    const clearFix = (): void => { r.store.updateTask(first, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: head } }); };
    if (!o.unread) clearFix();
    if (o.pending === 'none') commitMore(r.path);
    if (o.pending === 'permission') keepRule({ store: r.store }, 'ask me before merge to main', r.repo);
    const bus = createBus();
    const asker = createAsker(bus);
    const asked: string[] = [];
    bus.subscribe((e) => {
      if (e.type !== 'question.asked') return;
      asked.push(e.text);
      clearFix();
      commitMore(r.path);
      asker.answer(e.questionId, o.answer);
    });
    const before = git(r.repo, ['rev-parse', 'HEAD']).trim();
    const done = await mergeTask({ store: r.store, bus, ...(o.pending === 'none' ? {} : { asker }) }, r.repo, first);
    expect(asked).toHaveLength(o.questions.length);
    o.questions.forEach((text, index) => { expect(asked[index]).toContain(text); });
    const holds = await clearCarried({ store: r.store }, r.repo, { id: first, kind: 'task', branch: branchOf(r) });
    expect(holds.find((row) => row.id === r.id)?.findings).toEqual([{ ...MUST_FIX[0], fix: first }]);
    expect(done.ok ? done.value : done.error).toContain(`task #${r.id}`);
    expect(done.ok ? done.value : done.error).toContain(o.refusal);
    expect(git(r.repo, ['rev-parse', 'HEAD']).trim()).toBe(before);
    expect(existsSync(join(r.repo, 'WORK.md'))).toBe(false);
    expect(board(r.store, first)?.state).toBe('done');
  });

  it('asks again for new findings or an unread carried review, and ignores findings that already stood', async () => {
    const { r, first } = await fixedOnce();
    const stood = [{ ...MUST_FIX[0], claim: 'stood before the merge was asked' }];
    r.store.updateTask(r.id, { reviewFindings: JSON.stringify(stood) });
    const now = () => clearCarried({ store: r.store }, r.repo, { id: first, kind: 'task', branch: branchOf(r) });
    const still = stillClear(r.store, { id: first, label: `task #${first}` }, { before: await now(), now });
    expect(await still()).toBeNull();
    r.store.updateTask(r.id, { reviewFindings: JSON.stringify([...stood, ...MUST_FIX]) });
    expect(await still()).toBe(`a review of task #${r.id}, which it carries, found a must-fix while it was checked — /review ${r.id} reads it, and /merge ${first} asks again`);
    r.store.updateTask(r.id, { reviewFindings: JSON.stringify(stood), review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' } });
    expect(await still()).toContain(`task #${r.id} is not reviewed`);
    expect(await still()).toContain(`/merge ${first} asks again`);
    const head = git(r.repo, ['rev-parse', branchOf(r)]).trim();
    r.store.updateTask(first, { review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: head } });
    r.store.updateTask(r.id, { reviewFindings: JSON.stringify(MUST_FIX) });
    expect(await still()).toBeNull();
    r.store.updateTask(r.id, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: head } });
    r.store.updateTask(first, { review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' } });
    expect(await still()).toContain(`task #${first} is not reviewed`);
  });

  it('refuses to land work resumed or stopped while its merge was checked (D30)', async () => {
    const { r, first } = await fixedOnce();
    const now = () => clearCarried({ store: r.store }, r.repo, { id: first, kind: 'task', branch: branchOf(r) });
    const still = stillClear(r.store, { id: first, label: `task #${first}` }, { before: await now(), now });
    r.store.updateTask(first, { state: 'running' });
    expect(await still()).toBe(`task #${first} is running now, not the done work this merge checked — /merge ${first} once it is done again`);
    expect(fakeDone(r.store, first).ok).toBe(true);
    expect(await still()).toBeNull();
  });

  /** A merge whose rule card stands while `meanwhile` happens, answered allow — what it said, what reached the checkout,
   *  and `again`: the owner's own `/merge` of it after. */
  const askedWhile = async (meanwhile: (r: Ready) => void, by: (r: Ready) => MergeBy = () => ({}), before?: (repo: string) => void): Promise<{ readonly r: Ready; readonly said: Result<string, string>; readonly landed: readonly boolean[]; readonly again: () => Promise<Result<string, string>> }> => {
    const bus = createBus();
    const asker = createAsker(bus);
    const r = await readyTask(before === undefined ? {} : { before });
    keepRule({ store: r.store }, 'ask me before merge to main', r.repo);
    bus.subscribe((e) => { if (e.type === 'question.asked') { meanwhile(r); asker.answer(e.questionId, 'allow'); } });
    const merge = (o: MergeBy): Promise<Result<string, string>> => mergeTask({ store: r.store, bus, asker }, r.repo, r.id, o);
    const said = await merge(by(r));
    return { r, said, landed: [existsSync(join(r.repo, 'WORK.md')), existsSync(join(r.repo, 'MORE.md'))], again: () => merge({}) };
  };

  // Front-door E4: resumed and done again while the merge waited, the row read `done` as before and the merge landed the
  // new commits no review, host test or card had seen. The branch's tip says it moved on.
  // …and on a repo that lands by rebase: the replay rewrote the branch to the merge's own commit, so the tip check took
  // the new commits replayed into it as the work it checked. The tip is asked again before anything is replayed.
  it.each(['squash', 'rebase'] as const)('refuses work resumed and done again while its merge was asked about, and lands nothing (D30, %s)', async (way) => {
    const tips: string[] = [];
    const { r, said, landed } = await askedWhile((ready) => {
      tips.push(git(ready.repo, ['rev-parse', branchOf(ready)]).trim());
      ready.store.updateTask(ready.id, { state: 'running' });
      commitMore(ready.path);
      expect(fakeDone(ready.store, ready.id).ok).toBe(true);
      tips.push(git(ready.repo, ['rev-parse', branchOf(ready)]).trim());
    }, undefined, way === 'rebase' ? landsByRebase() : undefined);
    const [began, now] = tips.map(shortHash);
    expect(said).toEqual({ ok: false, error: `task #${r.id} did not merge: task #${r.id}'s branch is at ${now ?? ''} now, not the ${began ?? ''} this merge checked — /merge ${r.id} checks the work there now; nothing landed` });
    expect([...landed, board(r.store, r.id)?.state]).toEqual([false, false, 'done']);
  });

  // Front-door E4: an automatic merge read the dial once, before minutes of checks; turned off meanwhile, it still landed.
  it('lands no automatic merge whose dial was turned off while it was asked about, and leaves /merge to the owner', async () => {
    let dial: Profile = 'full-auto';
    const { r, said, landed, again } = await askedWhile(() => { dial = 'auto-edits'; }, (ready) => ({ auto: true, dial: dialStill(() => dial, ready.id) }));
    expect(said).toEqual({ ok: false, error: `task #${r.id} did not merge: the dial is auto-edits now, not the full-auto this merge was taken on — /merge ${r.id} lands it; nothing landed` });
    expect([...landed, board(r.store, r.id)?.state]).toEqual([false, false, 'done']);
    const owners = await again();
    expect([owners.ok, existsSync(join(r.repo, 'WORK.md')), board(r.store, r.id)?.state]).toEqual([true, true, 'merged']);
  });

  it('holds back a merge whose fix was filed while its card was up, and lands nothing', async () => {
    const r = await standing();
    const bus = createBus();
    const asker = createAsker(bus);
    let fix = '';
    // The card stands for minutes; the re-check files its fix meanwhile, and only then is the card answered.
    bus.subscribe((e) => {
      if (e.type !== 'question.asked') return;
      fix = fixOf(r, r.id, { state: 'running' });
      asker.answer(e.questionId, 'merge anyway');
    });
    const done = await mergeTask({ store: r.store, bus, asker }, r.repo, r.id);
    expect(done.ok ? done.value : done.error).toBe(`task #${r.id} did not merge: task #${r.id} has must-fix fix #${fix} still running against its 1 must-fix at src/a.ts:3 — /merge ${fix} once it is done (it carries task #${r.id} too); nothing landed`);
    expect([existsSync(join(r.repo, 'WORK.md')), board(r.store, r.id)?.state]).toEqual([false, 'done']);
  });
});
