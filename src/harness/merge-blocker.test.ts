import { fakeDone } from './completion-fixture.js';
// A merge must not land when a re-check has filed a must-fix. A re-check's verdict and the next round's fix go on the
// task the fix answers to (`review.ts verdict`), never on the fix, so the row the merge is asked for does not show it.
// The merge reads every task the branch carries, names the fix that holds it back, and reads the board again once the
// gate is green, before the branch moves.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAsker } from './ask.js';
import { createBus } from '../core/events.js';
import { fixLineOf } from './fix-line.js';
import { dialStill, stillClear, type MergeBy } from './merge-wait.js';
import { keptLine, markCutOff, markRemoved } from './fixture.js';
import { shortHash } from './identity.js';
import type { Result } from '../core/result.js';
import { clearCarried, mergeTask, revertMerge } from './results.js';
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

  it('lands on the user’s word while a fix of it is still on its way, and says so; an automatic merge waits for it', async () => {
    const r = await readyTask();
    const fix = fixOf(r, r.id, { state: 'running' });
    const open = `task #${r.id} has must-fix fix #${fix} still running against it — /merge ${fix} once it is done (it carries task #${r.id} too)`;
    const auto = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id, { auto: true });
    expect(auto.ok ? '' : auto.error).toBe(open);
    const own = await merging(r, r.id);
    expect([own.landed, own.said.includes(`taken on your word: ${open.replaceAll('task ', '')}`)]).toEqual([true, true]);
  });

  it('leaves to you a finished fix whose branch carries work you undid', async () => {
    const r = await readyTask();
    expect((await merging(r, r.id)).landed).toBe(true);
    expect((await revertMerge({ store: r.store, bus: createBus() }, r.repo, r.id)).ok).toBe(true);
    const fix = fixOf(r, r.id, { state: 'done' });
    const auto = await mergeTask({ store: r.store, bus: createBus() }, r.repo, fix, { auto: true });
    expect(auto.ok ? '' : auto.error).toBe(`task #${fix} did not merge: it carries task #${r.id}, whose merge was undone — /merge ${fix} lands it again`);
    expect(existsSync(join(r.repo, 'WORK.md'))).toBe(false);
    expect((await merging(r, fix)).landed).toBe(true);
  });

  // The #271 shape: the fix is done, and its re-check filed the still-stands round against the task it carries.
  it.each(['running', 'done'])('names to an automatic merge the still-stands round of the task it carries: %s', async (state) => {
    const { r, first } = await fixedOnce();
    const again = fixOf(r, r.id, { state, after: first });
    const auto = await mergeTask({ store: r.store, bus: createBus() }, r.repo, first, { auto: true });
    expect(auto.ok ? '' : auto.error).toContain(`task #${first} carries task #${r.id}, and must-fix fix #${again} against it is ${state === 'done' ? 'done and not in this branch' : 'still running'} — /merge ${again}`);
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
    { pending: 'unread review', unread: true, questions: ['is not reviewed: the reviewer could not read book.xlsx'], answer: 'merge anyway', refusal: 'found a must-fix while it was checked' },
  ])('refuses a clear chain whose newest fix advances, pending: $pending', async (o) => {
    const { r, first } = await fixedOnce('found');
    const head = git(r.repo, ['rev-parse', branchOf(r)]).trim();
    r.store.updateTask(r.id, { reviewFindings: JSON.stringify([{ ...MUST_FIX[0], fix: first }]), review: { state: o.unread ? 'failed' : 'reviewed', blocking: 1, other: 0, confidence: 1, upTo: head } });
    const clearFix = (): void => { r.store.updateTask(first, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: head } }); };
    if (!o.unread) clearFix();
    else r.store.nextSeq({ type: 'task.reviewed', taskId: r.id, reviewTaskId: '', adapter: 'raw-openai', blockers: 1, blocking: 1, fixTaskId: '', findings: [], unread: 'book.xlsx', at: 1 });
    if (o.pending === 'none') commitMore(r.path);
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

  /** A merge whose must-fix card stands while `meanwhile` happens, answered merge anyway: what it said, and what reached
   *  the checkout. */
  const askedWhile = async (meanwhile: (r: Ready) => void, before?: (repo: string) => void): Promise<{ readonly r: Ready; readonly said: Result<string, string>; readonly landed: readonly boolean[] }> => {
    const bus = createBus();
    const asker = createAsker(bus);
    const r = await readyTask(before === undefined ? {} : { before });
    r.store.updateTask(r.id, { reviewFindings: JSON.stringify(MUST_FIX) });
    bus.subscribe((e) => { if (e.type === 'question.asked') { meanwhile(r); asker.answer(e.questionId, 'merge anyway'); } });
    const said = await mergeTask({ store: r.store, bus, asker }, r.repo, r.id);
    return { r, said, landed: [existsSync(join(r.repo, 'WORK.md')), existsSync(join(r.repo, 'MORE.md'))] };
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
    }, way === 'rebase' ? landsByRebase() : undefined);
    const [began, now] = tips.map(shortHash);
    expect(said).toEqual({ ok: false, error: `task #${r.id} did not merge: task #${r.id}'s branch is at ${now ?? ''} now, not the ${began ?? ''} this merge checked — /merge ${r.id} checks the work there now; nothing landed` });
    expect([...landed, board(r.store, r.id)?.state]).toEqual([false, false, 'done']);
  });

  // Front-door E4: an automatic merge read the dial once, before minutes of checks; turned off meanwhile, it still landed.
  it('lands no automatic merge whose dial was turned off before the branch moved, and leaves /merge to the user', async () => {
    const r = await readyTask();
    const merge = (by: MergeBy): Promise<Result<string, string>> => mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id, by);
    const said = await merge({ auto: true, dial: dialStill(() => 'auto-edits', r.id) });
    expect(said).toEqual({ ok: false, error: `task #${r.id} did not merge: the dial is auto-edits now, not the full-auto this merge was taken on — /merge ${r.id} lands it; nothing landed` });
    expect([existsSync(join(r.repo, 'WORK.md')), board(r.store, r.id)?.state]).toEqual([false, 'done']);
    const owners = await merge({});
    expect([owners.ok, existsSync(join(r.repo, 'WORK.md')), board(r.store, r.id)?.state]).toEqual([true, true, 'merged']);
  });

  it('lands a merge the user said yes to, whatever fix was filed while its card was up', async () => {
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
    expect(done.ok ? done.value : done.error).toContain(`fix #${fix} still running`);
    expect([existsSync(join(r.repo, 'WORK.md')), board(r.store, r.id)?.state]).toEqual([true, 'merged']);
  });
});

/** What an automatic merge of `id` answers. */
const unasked = async (r: Ready, id: string): Promise<string> => {
  const said = await mergeTask({ store: r.store, bus: createBus() }, r.repo, id, { auto: true });
  return said.ok ? 'landed' : said.error;
};

describe('work the user took off the board', () => {
  it('is not landed unasked, and lands on /merge', async () => {
    const r = await readyTask();
    markRemoved(r.store, r.id);
    const held = await unasked(r, r.id), landedUnasked = existsSync(join(r.repo, 'WORK.md'));
    expect([held, landedUnasked, (await merging(r, r.id)).landed]).toEqual([`task #${r.id} did not merge: you removed it from the board — /merge ${r.id} lands it`, false, true]);
  });

  it('is landed unasked again once it is back on the board, and never for a sweep of Briefy’s', async () => {
    const back = await readyTask(), swept = await readyTask();
    markRemoved(back.store, back.id);
    back.store.updateTask(back.id, { dismissedAt: 0 });
    markRemoved(swept.store, swept.id, 'sweep');
    expect([await unasked(back, back.id), await unasked(swept, swept.id)]).toEqual(['landed', 'landed']);
  });

  // A removal holds the row alone: a fix tidied off the board never holds the task it answers.
  it('does not hold what carries it', async () => {
    const plain = await fixedOnce(), tidied = await fixedOnce();
    markRemoved(tidied.r.store, tidied.first);
    expect(await unasked(tidied.r, tidied.r.id)).toBe(await unasked(plain.r, plain.r.id));
  });
});

describe('work of a phone that was cut off', () => {
  const words = (id: string): string => `a phone that was cut off started it: /merge ${id} lands it, /pr ${id} opens a pull request`;

  it('is not landed unasked, though it finishes after the cut, and lands on /merge', async () => {
    const r = await readyTask();
    markCutOff(r.store, r.id);
    expect(fakeDone(r.store, r.id).ok).toBe(true);
    expect(await unasked(r, r.id)).toBe(`task #${r.id} did not merge: ${words(r.id)}`);
    expect(existsSync(join(r.repo, 'WORK.md'))).toBe(false);
    expect((await merging(r, r.id)).landed).toBe(true);
  });

  it('holds what carries it', async () => {
    const { r, first } = await fixedOnce();
    markCutOff(r.store, r.id);
    expect(await unasked(r, first)).toBe(`task #${first} did not merge: ${words(first)}`);
    expect((await merging(r, first)).landed).toBe(true);
  });

  it.each(['/resume', '/tell'])('is the user’s once they name it in a typed %s, and not by a phone’s line or one about other work', async (verb) => {
    const r = await readyTask();
    markCutOff(r.store, r.id);
    keptLine(r.store, `${verb} ${r.id} go on`, 'phone');
    keptLine(r.store, `${verb} ${r.id}1 go on`, 'typed');
    expect(await unasked(r, r.id)).toContain(words(r.id));
    keptLine(r.store, `${verb} #${r.id} go on`, 'typed');
    expect(await unasked(r, r.id)).toBe('landed');
  });

  it('is marked again by a later cut', async () => {
    const r = await readyTask();
    markCutOff(r.store, r.id);
    keptLine(r.store, `/resume ${r.id}`, 'typed');
    markCutOff(r.store, r.id);
    expect(await unasked(r, r.id)).toContain(words(r.id));
  });

  it('stops an automatic merge that was under way at the cut before the branch moves, and not the user’s', async () => {
    const r = await readyTask(), row = { id: r.id, label: `task #${r.id}` }, now = () => clearCarried({ store: r.store }, r.repo, { id: r.id, kind: 'task', branch: branchOf(r) });
    const before = await now(), late = (): Promise<typeof before> => { markCutOff(r.store, r.id); return now(); };
    const [auto, own] = [stillClear(r.store, row, { auto: true, before, now: late }), stillClear(r.store, row, { before, now })];
    expect([await auto(), await own()]).toEqual([words(r.id), null]);
  });
});
