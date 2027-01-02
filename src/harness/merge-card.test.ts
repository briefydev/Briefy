// The card `/merge` raises on a dirty checkout (pass 4 §1), on a real repo with real git.
//
// The claim is not "a card goes up". It is that the card **finishes the merge**: `/commit` and `/stash` left
// you holding a refusal and a merge you then had to type again, and the whole reason one card replaces two
// commands is that answering it gets you what you asked for. So every case below reads git afterwards — the
// commit that was made, the stash that holds the change, the tree that was left exactly as it was.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBus } from '../core/events.js';
import { err, ok, orError, type Result } from '../core/result.js';
import { fakeDone } from './completion-fixture.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import type { Git } from '../workers/deps.js';
import { createAsker } from './ask.js';
import { clearFindings, clearForMerge, commitMessage, ONCE_CLEAN, watchClean } from './merge-card.js';
import { putAsideBack, recoverMergeCheckout } from './merge-stash.js';
import { mergeTask, revertMerge } from './results.js';
import { askCarried } from './merge-wait.js';
import { stepsOn } from '../core/short-steps.js';
import { answering, board, branchOf, git, readyTask, type Card, type Ready } from './task-fixture.js';

const io = vi.hoisted(() => ({
  active: false,
  land: vi.fn<typeof import('./merge-into.js').landWhere>(),
  calls: new Array<readonly string[]>(),
  failures: new Map<string, string>(),
  cutAfterApply: false,
}));
vi.mock('./merge-into.js', async (load) => {
  const real = await load<typeof import('./merge-into.js')>();
  const landWhere: typeof real.landWhere = (...args) => io.active ? io.land(...args) : real.landWhere(...args);
  return { ...real, landWhere };
});
vi.mock('../core/git-output.js', async (load) => {
  const real = await load<typeof import('../core/git-output.js')>();
  const withReadFailure: typeof real.git = async (cwd, args) => {
    if (!io.active) return real.git(cwd, args);
    io.calls.push([...args]);
    const failure = io.failures.get(args[0] === 'stash' ? `stash ${args[1] ?? ''}` : args[0] ?? '');
    if (failure !== undefined) return err(failure);
    const reply = await real.git(cwd, args);
    if (reply.ok && args[1] === 'apply' && io.cutAfterApply) {
      io.cutAfterApply = false;
      throw new Error('daemon stopped after applying the stash');
    }
    return reply;
  };
  return { ...real, git: withReadFailure };
});

/** `file` of the developer's own, committed before the task was cut. */
const committed = (repo: string, file: string): void => {
  writeFileSync(join(repo, file), 'a thought I committed\none\ntwo\nthree\nthe end\n');
  git(repo, ['add', '--', file]);
  git(repo, ['commit', '-q', '-m', `mine: ${file}`]);
};
const mine = (repo: string): void => { committed(repo, 'MINE.md'); };

const HALF = 'half a thought I have not committed\none\ntwo\nthree\nthe end\n';
/** MINE.md once your edit and the branch's are both in: yours on its first line, the worker's on its last. */
const BOTH = 'half a thought I have not committed\none\ntwo\nthree\nthe worker’s end\n';

/** A change of the developer's own, uncommitted, standing between them and the merge: an edit to a tracked file the
 *  merge writes too (`workerEnds`), on another line, which an untracked file the merge never touches is not (S20). */
const dirty = (repo: string): void => {
  writeFileSync(join(repo, 'MINE.md'), HALF);
};

/** `/merge` answered with `answer`: `before` works on the fixture first, `dirt` is what is left uncommitted (`dirty`
 *  unless said), and `auto` is the unattended merge. */
type Merging = { readonly before?: (r: Ready) => void; readonly dirt?: (repo: string) => void; readonly auto?: boolean; /** The branch leaves MINE.md alone. */ readonly mineUntouched?: true; /** More files committed beside MINE.md before the task was cut. */ readonly base?: readonly string[] };

/** A committed file once the branch's own edit of it is in, on its last line. */
const WORKER_END = 'a thought I committed\none\ntwo\nthree\nthe worker’s end\n';
/** The branch's own edit of `file`, on its last line. */
const workerEnds = (r: Ready, file = 'MINE.md'): void => {
  writeFileSync(join(r.path, file), WORKER_END);
  git(r.path, ['commit', '-q', '-am', `the worker ends ${file}`]);
};

const merging = async (answer: string, o: Merging = {}): Promise<Ready & { readonly cards: readonly Card[]; readonly said: string; readonly ok: boolean }> => {
  const r = await readyTask({ before: (repo) => { mine(repo); for (const file of o.base ?? []) committed(repo, file); } });
  if (o.mineUntouched !== true) workerEnds(r);
  o.before?.(r);
  (o.dirt ?? dirty)(r.repo);
  const { asker, cards } = answering(answer);
  const done = await mergeTask({ store: r.store, bus: createBus(), asker }, r.repo, r.id, { auto: o.auto === true });
  return { ...r, cards, said: done.ok ? done.value : done.error, ok: done.ok };
};

/** An unattended merge held by `why`, watched: made again by nothing until `change`, then once, and it lands. A refusal of
 *  another kind is never made again. */
const madeAgainOnce = async (r: Ready, why: string, change: () => void): Promise<void> => {
  const retried: Promise<Result<string, string>>[] = [], watch = watchClean(r.repo);
  try {
    await watch.held(r.id, why, () => { retried.push(mergeTask({ store: r.store, bus: createBus(), asker: answering('cancel').asker }, r.repo, r.id, { auto: true })); });
    await watch.held('9', 'a refusal of another kind', () => { retried.push(Promise.resolve(err('never made again'))); });
    await watch.tick();
    expect(retried).toHaveLength(0);
    change();
    await watch.tick();
    await watch.tick();
    expect([retried.length, (await retried[0])?.ok, board(r.store, r.id)?.state]).toEqual([1, true, 'merged']);
  } finally { watch.stop(); }
};

/** An unattended merge of `commit` into a checkout where WORK.md is half written. */
const unattendedOverHalf = (): ReturnType<typeof merging> => merging('commit', { auto: true, dirt: (repo) => { writeFileSync(join(repo, 'WORK.md'), HALF); } });

describe('/merge on a dirty tree asks once, and the answer carries the merge', () => {
  it('asks about the paths in the way, with the consequence of each answer, and cancels without writing anything at all', async () => {
    const { repo, store, id, ok, said, cards } = await merging('cancel');
    const card = cards[0];
    expect(cards).toHaveLength(1);
    // Cancel first: Enter on the card commits none of your edits.
    expect(card?.options).toEqual(['cancel', 'commit', 'stash']);
    // The paths, named on the card: a card that makes you leave it to go and look has answered nothing.
    expect(card?.text).toContain('MINE.md');
    // Every answer says what it costs — the row you are on draws it (`cockpit-modals.ts costRows`).
    expect(Object.keys(card?.costs ?? {}).sort()).toEqual(['cancel', 'commit', 'stash']);
    expect(card?.costs['stash']).toContain('puts them back');
    expect(ok).toBe(false);
    expect(said).toContain('nothing was merged');
    // The whole point of cancel: the tree is exactly as it was, and the task is still there to merge later.
    expect(git(repo, ['status', '--porcelain'])).toContain('MINE.md');
    expect(existsSync(join(repo, 'WORK.md'))).toBe(false);
    expect(git(repo, ['stash', 'list']).trim()).toBe('');
    expect(board(store, id)?.state).toBe('done');
  });

  /** What both clearing answers have to end with, whichever way they cleared it: the task's work is actually in
   *  the checkout, and the row says so. The card's whole claim is that answering it *finishes the merge* —
   *  `/commit` and `/stash` left you holding a refusal and a merge you had to type again. */
  const landed = (r: Ready & { readonly ok: boolean; readonly said: string }): void => {
    expect(r.ok, r.said).toBe(true);
    expect(existsSync(join(r.repo, 'WORK.md'))).toBe(true);
    expect(board(r.store, r.id)?.state).toBe('merged');
  };

  it('commits your changes and merges, in one answer', async () => {
    const r = await merging('commit');
    landed(r);
    expect(git(r.repo, ['status', '--porcelain']).trim()).toBe('');
    expect(r.said).toContain('merged');
    // Your change is a commit of yours, under the message the card named.
    expect(git(r.repo, ['log', '--format=%s', '-n', '5'])).toContain(commitMessage(`task #${r.id}`));
  });

  // The developer drive, 2026-12-10: "commit" put an untracked scratch file into history beside the edit.
  it('commits your edits and leaves untracked files the merge does not write where they are', async () => {
    const r = await merging('commit', { before: (t) => {
      writeFileSync(join(t.repo, 'scratch.txt'), 'scratch\n');
      mkdirSync(join(t.repo, 'notes'));
      writeFileSync(join(t.repo, 'notes', 'a.md'), 'a note\n');
    } });
    landed(r);
    expect(r.cards[0]?.costs['commit']).toMatch(/^commits 1 path on \S+ as .*, leaves notes\/, scratch\.txt as they are, then merges$/u);
    expect(git(r.repo, ['status', '--porcelain']).trim().split('\n')).toEqual(['?? notes/', '?? scratch.txt']);
    expect(git(r.repo, ['log', '--name-only', '--format=', '-n', '5'])).not.toMatch(/scratch\.txt|notes\//u);
    expect(readFileSync(join(r.repo, 'MINE.md'), 'utf8')).toBe(BOTH);
  });

  it('sets the paths in the way aside, merges, and puts them back — an untracked file it does not write never moves (S20)', async () => {
    const r = await merging('stash', { before: (t) => {
      writeFileSync(join(t.repo, 'NOTES.md'), 'my own notes\n');
    } });
    landed(r);
    // Your edit back on top of the branch's, and the untracked file where it always was.
    expect(readFileSync(join(r.repo, 'MINE.md'), 'utf8')).toBe(BOTH);
    expect(readFileSync(join(r.repo, 'NOTES.md'), 'utf8')).toBe('my own notes\n');
    expect(git(r.repo, ['stash', 'list']).trim()).toBe('');
    expect(r.said).toContain('put back');
  });

  it('keeps the stash where your changes do not go back cleanly, and says how to get them', async () => {
    // The branch edits MINE.md too, so your edit of it, put back on top of the merge, conflicts.
    const r = await merging('stash', { before: (t) => {
      writeFileSync(join(t.path, 'MINE.md'), 'the worker rewrote this\n');
      git(t.path, ['commit', '-q', '-am', 'the worker edits MINE.md']);
    } });
    landed(r);
    expect(git(r.repo, ['stash', 'list'])).toContain('before a merge');
    expect(r.said).toContain('git stash list');
  });

  it('refuses rather than asks where nobody is looking and the merge writes your path, and lands by itself once your checkout changes', async () => {
    // A disposition merge runs unattended (M16 16.4). A card raised there would hold this checkout's lock until
    // the last client leaves, and there is nobody to answer it — so that path keeps a refusal, and the refusal
    // names the card rather than two commands step 3 deletes.
    const r = await unattendedOverHalf();
    expect([r.cards, r.ok]).toEqual([[], false]);
    expect(r.said).toContain('the card offers');
    // The refusal names what is in the way, as the card would.
    expect(r.said).toContain('WORK.md is uncommitted in your checkout');
    expect(r.said).not.toContain('/commit');
    expect(readFileSync(join(r.repo, 'WORK.md'), 'utf8')).toBe(HALF);
    // Never stall: the refusal says the merge is tried again by itself, and it is, once your checkout changes.
    expect(r.said).toContain(ONCE_CLEAN);
    await madeAgainOnce(r, r.said, () => { rmSync(join(r.repo, 'WORK.md')); });
  });

  // Live drive, 2026-12-11: on full-auto any edit of yours refused every merge, though git's own fast-forward keeps an
  // edit the merge does not write (and refuses one it would). Unattended, that edit is no reason to hold the work.
  it('merges unattended past your edit where the merge writes nothing of it, and leaves the edit as it was', async () => {
    const r = await merging('commit', { auto: true, mineUntouched: true });
    expect([r.cards, r.ok, board(r.store, r.id)?.state], r.said).toEqual([[], true, 'merged']);
    expect(readFileSync(join(r.repo, 'MINE.md'), 'utf8')).toBe(HALF);
    expect(r.said).toContain('MINE.md is uncommitted and the merge writes nothing there');
  });

  // Git's fast-forward keeps an edit it does not write, so a card about it would ask a question with no reason behind it.
  it('asks nothing of your edit where the merge writes nothing of it, with you there too, and leaves it as it was', async () => {
    const r = await merging('commit', { mineUntouched: true });
    expect([r.cards, r.ok, board(r.store, r.id)?.state], r.said).toEqual([[], true, 'merged']);
    expect([readFileSync(join(r.repo, 'MINE.md'), 'utf8'), git(r.repo, ['log', '--format=%s', '-n', '5']).includes(commitMessage(`task #${r.id}`))]).toEqual([HALF, false]);
    expect(r.said).toContain('MINE.md is uncommitted and the merge writes nothing there');
  });

  it('asks only about what the merge writes, and commits only that, leaving your other edit as it was', async () => {
    const r = await merging('commit', { before: (t) => {
      writeFileSync(join(t.repo, 'OTHER.md'), 'mine alone\n');
      git(t.repo, ['add', 'OTHER.md']);
    } });
    landed(r);
    expect(r.cards[0]?.text).toContain('MINE.md is uncommitted');
    expect(r.cards[0]?.text).not.toContain('OTHER.md');
    expect(r.cards[0]?.costs['commit']).toMatch(/^commits 1 path on \S+ as .*, leaves OTHER\.md as it is, then merges$/u);
    expect([git(r.repo, ['status', '--porcelain']).trim(), git(r.repo, ['log', '--name-only', '--format=', '-n', '5']).includes('OTHER.md')]).toEqual(['A  OTHER.md', false]);
  });

  // Paths are read as git names them (`status -z`), never as porcelain text: a rename, a deletion and a name git quotes
  // are each acted on as the path it is.
  const renamed = (repo: string): void => { git(repo, ['mv', 'MINE.md', 'MOVED.md']); };
  it('commits a staged rename in the way as a rename, and the merge follows it to the new name', async () => {
    const r = await merging('commit', { dirt: renamed });
    landed(r);
    expect(r.cards.map((c) => c.text.split(' is uncommitted')[0])).toEqual(['MOVED.md']);
    expect([git(r.repo, ['status', '--porcelain']), existsSync(join(r.repo, 'MINE.md')), readFileSync(join(r.repo, 'MOVED.md'), 'utf8')]).toEqual(['', false, WORKER_END]);
  });

  // The stash takes the rename; git cannot put it back over the merge's edit of the name it left, so the stash keeps it.
  it('sets a staged rename in the way aside on stash, and the stash keeps it where it does not go back cleanly', async () => {
    const r = await merging('stash', { dirt: renamed });
    landed(r);
    expect(r.said).toContain('your changes set aside for the merge did not go back cleanly');
    expect(git(r.repo, ['stash', 'list']).trim().split('\n')).toHaveLength(1);
  });

  it.each(['commit', 'stash'])('takes a staged deletion in the way on %s, and the merge lands', async (word) => {
    const r = await merging(word, {
      mineUntouched: true,
      before: (t) => { git(t.path, ['rm', '-q', 'MINE.md']); git(t.path, ['commit', '-q', '-m', 'the worker drops MINE.md']); },
      dirt: (repo) => { git(repo, ['rm', '-q', 'MINE.md']); },
    });
    landed(r);
    expect(r.cards.map((c) => c.text.split(' is uncommitted')[0])).toEqual(['MINE.md']);
    expect([existsSync(join(r.repo, 'MINE.md')), git(r.repo, ['status', '--porcelain']), git(r.repo, ['stash', 'list'])]).toEqual([false, '', '']);
  });

  it('asks about a name with a space the merge writes, commits it, and leaves one it does not write', async () => {
    const files = ['My Notes.md', 'Scratch Notes.md'];
    const r = await merging('commit', { mineUntouched: true, base: files, before: (t) => { workerEnds(t, 'My Notes.md'); }, dirt: (repo) => { for (const file of files) writeFileSync(join(repo, file), HALF); } });
    landed(r);
    expect(r.cards.map((c) => c.text.split(' is uncommitted')[0])).toEqual(['My Notes.md']);
    expect(r.cards[0]?.costs['commit']).toMatch(/, leaves Scratch Notes\.md as it is, then merges$/u);
    expect(r.said).toContain('Scratch Notes.md is uncommitted and the merge writes nothing there');
    expect([readFileSync(join(r.repo, 'My Notes.md'), 'utf8'), readFileSync(join(r.repo, 'Scratch Notes.md'), 'utf8'), git(r.repo, ['status', '--porcelain', '-z'])]).toEqual([BOTH, HALF, ' M Scratch Notes.md\0']);
  });

  it('sets a non-ASCII name the merge writes aside on stash, merges, and puts it back', async () => {
    const r = await merging('stash', { mineUntouched: true, base: ['café.md'], before: (t) => { workerEnds(t, 'café.md'); }, dirt: (repo) => { writeFileSync(join(repo, 'café.md'), HALF); } });
    landed(r);
    expect(r.cards.map((c) => c.text.split(' is uncommitted')[0])).toEqual(['café.md']);
    expect(r.said).toContain('put back');
    expect([readFileSync(join(r.repo, 'café.md'), 'utf8'), git(r.repo, ['stash', 'list'])]).toEqual([BOTH, '']);
  });
});

// **S20: an untracked file the merge never touches is in nobody's way.** The merge lands in a trial and your branch
// moves up to it fast-forward (`merge-into.ts landHere`), which leaves an untracked file it does not write exactly
// where it was. A card that asked you to commit or stash your scratch notes before every merge was a question with
// no reason behind it — and on the unattended path a refusal for nothing.
describe('/merge past untracked files the merge does not touch', () => {
  /** Your MINE.md is committed and unedited here: all that is uncommitted is the untracked `name`. */
  const untracked = (name: string, o: { readonly auto?: boolean } = {}): ReturnType<typeof merging> =>
    merging('cancel', { ...o, dirt: (repo) => {
      writeFileSync(join(repo, name), 'my own scratch\n');
    } });

  it('merges without a card, leaves the file as it was, and says why it did not ask', async () => {
    const r = await untracked('NOTES.md');
    expect({ cards: r.cards.length, ok: r.ok, landed: existsSync(join(r.repo, 'WORK.md')), state: board(r.store, r.id)?.state }, r.said).toEqual({ cards: 0, ok: true, landed: true, state: 'merged' });
    expect(readFileSync(join(r.repo, 'NOTES.md'), 'utf8')).toBe('my own scratch\n');
    expect(r.said).toContain('NOTES.md is untracked');
    expect(git(r.repo, ['stash', 'list']).trim()).toBe('');
  });

  it('merges unattended too: there is nothing to ask', async () => {
    const r = await untracked('NOTES.md', { auto: true });
    expect(r.ok, r.said).toBe(true);
    expect(board(r.store, r.id)?.state).toBe('merged');
  });

  it('still asks where the merge would write the untracked path', async () => {
    // The branch adds WORK.md: your own WORK.md is in its way, and the card is the protection it always was.
    const r = await untracked('WORK.md');
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]?.text).toContain('WORK.md');
    expect(r.ok).toBe(false);
    expect(readFileSync(join(r.repo, 'WORK.md'), 'utf8')).toBe('my own scratch\n');
    expect(board(r.store, r.id)?.state).toBe('done');
  });
});

// **T57 row 4: what the review found, said where the merge is decided.** On the developer drive a review found
// four `must-fix` on task #1, the front said "merge 1 to land it", and `/merge 1` asked about nothing but the
// checkout — so the diff landed on `main` with all four standing, and the developer never had a chance to
// decide otherwise.
const FOUND = [
  { path: 'src/slugify.js', line: 12, severity: 'must-fix', claim: 'changed slugify against the spec\u2019s own out-of-scope line' },
  { path: 'src/slugify.js', line: 30, severity: 'must-fix', claim: 'throws a TypeError the spec never asked for' },
  { path: 'README.md', line: 1, severity: 'nit', claim: 'a full stop' },
];

type Merged = Ready & { readonly cards: readonly Card[]; readonly said: string; readonly ok: boolean; readonly landed: boolean; readonly state: string };

/** `/merge` on a task the review left findings against, answered with `word`. `auto` is the unattended path,
 *  where there is nobody to answer a card at all. */
const mergingReviewed = async (word: string, o: { readonly findings?: readonly unknown[]; readonly auto?: boolean } = {}): Promise<Merged> => {
  const r = await readyTask();
  r.store.updateTask(r.id, { reviewFindings: JSON.stringify(o.findings ?? FOUND) });
  const { asker, cards } = answering(word);
  const done = await mergeTask({ store: r.store, bus: createBus(), asker }, r.repo, r.id, o.auto === true ? { auto: true } : {});
  return { ...r, cards, ok: done.ok, said: done.ok ? done.value : done.error, landed: existsSync(join(r.repo, 'WORK.md')), state: board(r.store, r.id)?.state ?? '' };
};

describe('a must-fix is said on the merge card', () => {
  it('names the count and where they are, and lands the work when you say so', async () => {
    const r = await mergingReviewed('merge anyway');
    const card = r.cards[0];
    // The two must-fix, not the three findings: a nit is not in the way (`severity.ts`).
    expect(card?.text).toContain('2 must-fix');
    expect(card?.text).toContain('src/slugify.js:12');
    expect(card?.options).toEqual(['leave it', 'merge anyway']);
    expect(card?.costs['leave it']).toContain(`/review ${r.id} reads them`);
    expect(r.ok, r.said).toBe(true);
    expect([r.landed, r.state]).toEqual([true, 'merged']);
  });

  it('leaves the work exactly where it was when you say leave it', async () => {
    const r = await mergingReviewed('leave it');
    expect(r.ok).toBe(false);
    expect(r.said).toContain(`/review ${r.id} reads them`);
    expect([r.landed, r.state]).toEqual([false, 'done']);
  });

  // Only money, publishing, deleting, secrets and the project's own red check hold work. An unattended
  // merge is full-auto's take, which already weighed the must-fix and carries them as its note (`disposition.ts disposeOf`).
  it.each([
    ['lands unattended what full-auto took, asking nothing of the must-fix its take already weighed', 'merge anyway', { auto: true }],
    ['asks nothing when the review found only notes', 'leave it', { findings: FOUND.slice(2) }],
  ])('%s', async (_name, word, o) => {
    const r = await mergingReviewed(word, o);
    expect([r.cards, r.ok, r.landed, r.state], r.said).toEqual([[], true, true, 'merged']);
  });
});

// **A branch that changes the hooks your checkout runs**. Briefy's merge commits in the developer's checkout, and git
// runs the hooks from the tree it commits: a tracked `.husky/pre-commit` the worker edited would run as the developer,
// outside any jail. Such a merge waits for a card on every dial — full-auto included — and every other merge
// runs the developer's own hooks as it always has.
type Hooked = Merged & { readonly ran: boolean; readonly mine: boolean };

/** A repo whose hooks live in a tracked `.husky` (Husky's `core.hooksPath`); the task's branch rewrites the hook
 *  only where `edits` says so. `asker: false` is a merge with nobody attached at all. */
const mergingHooked = async (word: string, o: { readonly edits: boolean; readonly auto?: boolean; readonly asker?: false }): Promise<Hooked> => {
  const ran = join(mkdtempSync(join(tmpdir(), 'briefy-hook-')), 'ran');
  const hook = (repo: string, body: string): void => {
    writeFileSync(join(repo, '.husky', 'pre-commit'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  const r = await readyTask({ before: (repo) => {
    mkdirSync(join(repo, '.husky'));
    hook(repo, `touch '${ran}.mine'`);
    git(repo, ['config', 'core.hooksPath', '.husky']);
    git(repo, ['add', '.husky']);
    git(repo, ['commit', '-q', '--no-verify', '-m', 'the developer’s hooks']);
  } });
  if (o.edits) {
    hook(r.path, `touch '${ran}'`);
    git(r.path, ['commit', '-q', '--no-verify', '-am', 'the worker edits a hook']);
  }
  // The task's own commit ran the developer's hook in its checkout; only what the merge runs is read.
  rmSync(`${ran}.mine`, { force: true });
  const { asker, cards } = answering(word);
  const done = await mergeTask({ store: r.store, bus: createBus(), ...(o.asker === false ? {} : { asker }) }, r.repo, r.id, o.auto === true ? { auto: true } : {});
  return { ...r, cards, ok: done.ok, said: done.ok ? done.value : done.error, landed: existsSync(join(r.repo, 'WORK.md')), state: board(r.store, r.id)?.state ?? '', ran: existsSync(ran), mine: existsSync(`${ran}.mine`) };
};

describe('a branch that changes your hooks waits for a card, on every dial', () => {
  it('names the hook and why it asks, and leaves everything as it was when you say leave it', async () => {
    const r = await mergingHooked('leave it', { edits: true });
    const card = r.cards[0];
    expect(card?.text).toContain('.husky/pre-commit');
    expect(card?.text).toContain('outside any jail');
    expect(card?.text).toContain('full-auto');
    expect(card?.options).toEqual(['leave it', 'merge anyway']);
    expect([r.ok, r.landed, r.state, r.ran]).toEqual([false, false, 'done', false]);
  });

  it('raises the card on the unattended merge too, and lands the work on your word', async () => {
    const r = await mergingHooked('merge anyway', { edits: true, auto: true });
    expect(r.cards).toHaveLength(1);
    expect(r.ok, r.said).toBe(true);
    // Your answer is what lets the branch's hook run: the squash's commit ran it.
    expect([r.landed, r.state, r.ran]).toEqual([true, 'merged', true]);
  });

  it('refuses with nobody attached to ask, and runs nothing', async () => {
    const r = await mergingHooked('merge anyway', { edits: true, auto: true, asker: false });
    expect(r.ok).toBe(false);
    expect(r.said).toContain('.husky/pre-commit');
    expect([r.landed, r.state, r.ran]).toEqual([false, 'done', false]);
  });

  it('asks nothing of a branch that leaves the hooks alone, and your own hooks run as ever', async () => {
    const r = await mergingHooked('leave it', { edits: false, auto: true });
    expect({ cards: r.cards.length, landed: r.landed, mine: r.mine }, r.said).toEqual({ cards: 0, landed: true, mine: true });
  });
});

// S215: an unanswered findings card must let the merge lock go, exactly as the adjacent hook card does.
it.each([
  { label: 'task #4', unread: false, disconnected: false, reason: '1 must-fix from the review of task #4 is still standing — a.ts:1' },
  { label: 'task #4 (carried by goal g217)', unread: false, disconnected: true, reason: '1 must-fix from the review of task #4 (carried by goal g217) is still standing — a.ts:1' },
  { label: 'task #4 (carried by goal g2)', unread: true, disconnected: false, reason: 'task #4 (carried by goal g2) is not reviewed — the last review gave no verdict · 1 must-fix from the review of task #4 (carried by goal g2) is still standing — a.ts:1' },
])('withdraws an unanswered findings card and reports why $label is held', async ({ label, unread, disconnected, reason }) => {
  vi.useFakeTimers();
  const asker = createAsker(createBus());
  const pending = clearFindings({ asker, label, unread, reads: '/review 4 reads them', findings: [{ severity: 'must-fix', path: 'a.ts', line: 1 }] });
  try {
    expect(asker.pending()).toHaveLength(1);
    if (disconnected) asker.denyAll();
    await vi.runAllTimersAsync();
    expect(asker.pending()).toHaveLength(0);
    expect(await pending).toEqual({ ok: false, error: `${reason}; nobody answered the findings card, so nothing was merged — /review 4 reads them` });
    expect(vi.getTimerCount()).toBe(0);
  } finally { asker.denyAll(); vi.useRealTimers(); }
});

it('withdraws an unanswered checkout card on the clock, so the merge lock goes and none of your edits is committed', async () => {
  vi.useFakeTimers();
  const asker = createAsker(createBus());
  const commits: string[] = [];
  const pending = clearForMerge({ asker, label: 'task #4', onto: 'main', status: () => Promise.resolve(ok([{ mark: ' M', path: 'MINE.md' }])), touched: () => Promise.resolve(ok(['MINE.md'])), moved: () => Promise.resolve(null), commit: (message) => { commits.push(message); return Promise.resolve(ok('')); }, stash: () => Promise.resolve(ok('')) });
  try {
    await vi.waitFor(() => { expect(asker.pending()).toHaveLength(1); });
    await vi.runAllTimersAsync();
    expect(asker.pending()).toHaveLength(0);
    expect((await pending).ok).toBe(false);
    expect(commits).toEqual([]);
  } finally { asker.denyAll(); vi.useRealTimers(); }
});

// go-http (2026-12-05): full-auto took work whose review read nothing twice, with that as its note, and the unattended merge
// refused it again on "is not reviewed". An automatic merge asks nothing its take weighed — an unread review or a must-fix
// standing on its own row; a row it carries unweighed still refuses on its must-fix; a merge you asked for asks of both.
it('lets an automatic merge through what its take weighed, refuses an unweighed must-fix, and asks you of both on yours', async () => {
  const unread = { id: '1', label: 'task #1', reads: '/review 1 again buys another', findings: [], unread: true };
  const standing = { ...unread, unread: false, findings: [{ severity: 'must-fix', path: 'a.ts', line: 1, claim: 'x' }] };
  const [weighed, unweighed] = [{ auto: true, weighed: () => true }, { auto: true, weighed: () => false }];
  const said = await Promise.all([askCarried([unread], undefined, weighed), askCarried([unread], undefined, unweighed), askCarried([unread], undefined), askCarried([standing], undefined, weighed), askCarried([standing], undefined, unweighed), askCarried([standing], undefined)]);
  expect(said.map((r) => r.ok)).toEqual([true, true, false, true, false, false]);
});

// An interrupted merge must not make a clean checkout out of the user's hidden changes.
// Only the landing/check boundary is a stand-in: the card, stash, store and checkout are real.
describe('interrupted merge stash recovery', () => {
  const BEFORE = 'the owner committed this\none\ntwo\nthree\nthe end\n';
  const EDIT = 'the owner was still writing this\none\ntwo\nthree\nthe end\n';
  /** The owner's edit on top of the branch's, once the branch landed: theirs on the first line, the worker's on the last. */
  const LANDED_EDIT = 'the owner was still writing this\none\ntwo\nthree\nthe worker’s end\n';
  const SCRATCH = 'an untracked thought\n';
  const stores = new Set<Ready['store']>();

  beforeEach(() => {
    io.active = true;
    io.calls.length = 0;
    io.failures.clear();
    io.cutAfterApply = false;
    io.land.mockReset().mockResolvedValue(err('acceptance check refused the trial; nothing landed'));
  });
  afterEach(() => {
    io.active = false;
    vi.restoreAllMocks();
    for (const store of stores) store.close();
    stores.clear();
  });

  /** The task was cut before the user's edit, as it is in the interrupted /merge incident, and its branch writes MINE.md
   *  too, on its last line, so the owner's edit of it is in the merge's way; their untracked scratch file is not. */
  const editable = async (): Promise<Ready> => {
    const r = await readyTask({ before: (repo) => {
      writeFileSync(join(repo, 'MINE.md'), BEFORE);
      git(repo, ['add', 'MINE.md']);
      git(repo, ['commit', '-qm', 'the owner’s committed thought']);
    } });
    writeFileSync(join(r.path, 'MINE.md'), 'the owner committed this\none\ntwo\nthree\nthe worker’s end\n');
    git(r.path, ['commit', '-q', '-am', 'the worker ends MINE.md']);
    stores.add(r.store);
    return r;
  };

  /** A fresh results/merge-stash module loses all process-local state, just as the daemon's next boot does. */
  const rebooted = async (): Promise<typeof import('./results.js').mergeTask> => {
    vi.resetModules();
    return (await import('./results.js')).mergeTask;
  };

  /** Reach the checks with the real card answered "stash", then cut the call before normal restoration.
   *  Throwing here models the durable Git/store state after a crash, kill or update deadline; no sandbox starts. */
  const cutMerge = async (r: Ready, reason = 'daemon crashed during checks', edit = EDIT): Promise<string> => {
    writeFileSync(join(r.repo, 'MINE.md'), edit);
    writeFileSync(join(r.repo, 'SCRATCH.md'), SCRATCH);
    const { asker, bus, cards } = answering('stash');
    io.land.mockRejectedValueOnce(new Error(reason));
    const merge = await rebooted();
    await expect(merge({ store: r.store, bus, asker }, r.repo, r.id)).rejects.toThrow(reason);
    expect(cards).toHaveLength(1);
    // Only what the merge writes is set aside: the scratch file was never in its way.
    expect(git(r.repo, ['status', '--porcelain']).trim()).toBe('?? SCRATCH.md');
    expect(board(r.store, r.id)?.state).toBe('done');
    return git(r.repo, ['rev-parse', 'refs/stash']).trim();
  };

  const interrupted = async (reason?: string): Promise<Ready & { readonly stash: string }> => {
    const r = await editable();
    return { ...r, stash: await cutMerge(r, reason) };
  };

  const expectOwnerChanges = (repo: string, context?: string, mine = EDIT): void => {
    expect(readFileSync(join(repo, 'MINE.md'), 'utf8'), context).toBe(mine);
    expect(readFileSync(join(repo, 'SCRATCH.md'), 'utf8'), context).toBe(SCRATCH);
  };

  const words = (reply: Result<string, string>): string => reply.ok ? reply.value : reply.error;
  const applications = (): readonly (string | undefined)[] => io.calls.filter((args) => args[0] === 'stash' && args[1] === 'apply').map((args) => args.at(-1));
  const stashHashes = (repo: string): readonly string[] => git(repo, ['stash', 'list', '--format=%H']).split('\n').filter((line) => line !== '');
  const asideRefs = (repo: string): string => git(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/briefy/aside/']).trim();

  /** The real `stashCheckout` for `work`, as the card's "stash" answer takes it; its git runs Briefy's own way. */
  const setAside = async (repo: string, work: string): Promise<{ readonly run: Git<string>; readonly stash: string }> => {
    const run: Git<string> = (await import('../core/git-output.js')).git;
    const stash = await (await import('./merge-stash.js')).stashCheckout(run, repo, work, ['.']);
    if (!stash.ok) throw new Error(stash.error);
    return { run, stash: stash.value };
  };

  /** A task whose checkout holds the user's edit and untracked scratch file. */
  const dirty = async (): Promise<Ready> => {
    const r = await editable();
    writeFileSync(join(r.repo, 'MINE.md'), EDIT);
    writeFileSync(join(r.repo, 'SCRATCH.md'), SCRATCH);
    return r;
  };

  /** The actual repo boot, without a worker or login: news is observed before any merge is replayed. */
  const bootNews = async (repo: string): Promise<readonly string[]> => {
    vi.resetModules();
    // Recovery boots need only this stand-in; leave every other worker export intact.
    const workers = await import('../workers/index.js');
    vi.spyOn(workers, 'loginMasksReady').mockResolvedValue(undefined);
    const { bootShared, attachRepo } = await import('./boot.js');
    const options = { cwd: repo, db: ':memory:', auth: NOTHING_SIGNED_IN, workers: 'none', preferred: null, supervisor: [] } as const;
    const shared = await bootShared(options);
    if (!shared.ok) throw new Error(shared.error);
    const news: string[] = [];
    shared.value.bus.subscribe((e) => { if (e.type === 'turn.started' && e.kind === 'event') news.push(e.input); });
    try {
      const booted = await attachRepo(shared.value, options);
      if (!booted.ok) throw new Error(booted.error);
      await booted.value.stop();
      return news;
    } finally {
      await shared.value.close();
    }
  };

  const expectNoPendingRecovery = async (repo: string, remainingStashes: readonly string[]): Promise<void> => {
    expect(asideRefs(repo)).toBe('');
    expect(stashHashes(repo)).toEqual(remainingStashes);
    expect(await bootNews(repo)).toEqual([]);
  };

  /** The user's changes are back, nothing is left pending, and the stash was applied exactly once. */
  const expectRestoredOnce = async (repo: string, stash: string): Promise<void> => {
    expectOwnerChanges(repo);
    await expectNoPendingRecovery(repo, []);
    expect(applications()).toEqual([stash]);
  };

  /** Both callers reach the same merge path, with a fresh process's module state and a new client. */
  const replay = async (r: Ready, by: { readonly auto?: boolean } = {}): Promise<{ readonly reply: Result<string, string>; readonly cards: ReturnType<typeof answering>['cards'] }> => {
    io.land.mockClear();
    const merge = await rebooted();
    const client = answering('cancel');
    const reply = await merge({ store: r.store, bus: client.bus, asker: client.asker }, r.repo, r.id, by);
    return { reply, cards: client.cards };
  };

  it('SHALL restore task X before the replay reads the checkout, ask the dirty card again, and say changes came back', async () => {
    const r = await interrupted();
    const { reply, cards } = await replay(r);
    expectOwnerChanges(r.repo);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.text).toContain('MINE.md');
    expect(reply.ok).toBe(false);
    expect(words(reply)).toMatch(/are back|put back|restored|recovered/iu);
    expect(stashHashes(r.repo)).toEqual([]);
    expect(io.land).not.toHaveBeenCalled();
  });

  it.each([{ entry: 'kept /merge', auto: false }, { entry: 'full-auto', auto: true }])('SHALL recover on boot before the $entry replay', async ({ auto }) => {
    const { stash, ...r } = await interrupted();
    expect(asideRefs(r.repo)).toBe(`refs/briefy/aside/task/${r.id} ${stash}`);
    expect(await bootNews(r.repo)).toContain('event: your changes set aside for the merge are put back');
    await expectRestoredOnce(r.repo, stash);
    const { reply, cards } = await replay(r, { auto });
    expect(reply.ok).toBe(false);
    expect(cards).toHaveLength(auto ? 0 : 1);
    // Your restored edit is in the merge's way: unattended, the merge refuses before any check, and asked, the card is
    // up. Either way nothing lands, and your edits stay as they were.
    expect(io.land).not.toHaveBeenCalled();
    expectOwnerChanges(r.repo);
  });

  it('SHALL recover every pending work ref on boot, including one no longer in the stash list', async () => {
    const { stash: task, ...r } = await interrupted();
    git(r.repo, ['stash', 'drop']);
    writeFileSync(join(r.repo, 'GOAL.md'), 'the owner’s goal notes\n');
    const { stash: goal } = await setAside(r.repo, 'goal g2');
    writeFileSync(join(r.repo, 'OWNER.md'), 'saved by the owner\n');
    git(r.repo, ['stash', 'push', '--include-untracked', '-m', 'owner: saved by hand']);
    const owner = git(r.repo, ['rev-parse', 'refs/stash']).trim();
    const news = await bootNews(r.repo);
    // In ref-name order, as for-each-ref lists them: refs/briefy/aside/goal/ before refs/briefy/aside/task/.
    expect(news).toEqual(['event: your changes set aside for the merge are put back\nyour changes set aside for the merge are put back']);
    expectOwnerChanges(r.repo);
    expect(readFileSync(join(r.repo, 'GOAL.md'), 'utf8')).toBe('the owner’s goal notes\n');
    expect(stashHashes(r.repo)).toEqual([owner]);
    expect(asideRefs(r.repo)).toBe('');
    expect(applications()).toEqual([goal, task]);
  });

  // E21 and E64 (2026-10-29): a task id the store holds but that is not a number (`e21-01`) was refused as "an invalid
  // merge work identity" before /merge read the checkout, so the dirty tree was never asked about and nothing landed.
  it.each(['e21-01', 'odd/..id.lock'])('SHALL set aside, merge and put back task %s, a store id that is not a number', async (id) => {
    const r = await dirty();
    const { run, stash } = await setAside(r.repo, `task #${id}`);
    const ref = `refs/briefy/aside/task/${id.replace(/[^\w-]/gu, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
    expect(asideRefs(r.repo)).toBe(`${ref} ${stash}`);
    const merge = vi.fn(() => Promise.resolve<Result<string, string>>({ ok: true, value: 'merged' }));
    const { stashCheckout, withRecoveredCheckout } = await import('./merge-stash.js');
    expect(await stashCheckout(run, r.repo, `task #${id}`, ['.'])).toEqual({
      ok: false,
      error: `restore the changes already set aside for this merge at ${ref} before stashing again`,
    });
    const reply = await withRecoveredCheckout(run, r.repo, `task #${id}`, merge);
    expect(words(reply)).toBe('merged · your changes set aside for the merge are put back');
    expect(merge).toHaveBeenCalledTimes(1);
    await expectRestoredOnce(r.repo, stash);
  });

  it('SHALL save a conflicting boot aside to the stash list with its message and never retry it', async () => {
    const { stash, ...r } = await interrupted();
    git(r.repo, ['stash', 'drop']);
    writeFileSync(join(r.repo, 'MINE.md'), 'a conflicting edit committed during downtime\n');
    git(r.repo, ['commit', '-qam', 'move the checkout during downtime']);
    const news = (await bootNews(r.repo)).join('\n');
    expect(news).toContain('your changes set aside for the merge did not go back cleanly');
    expect(news).toContain(`\`git stash list\` still holds them (${stash})`);
    expect(news).not.toContain(`task #${r.id}`);
    expect(git(r.repo, ['stash', 'list'])).toContain(`briefy: set aside before a merge for task #${r.id}`);
    await expectNoPendingRecovery(r.repo, [stash]);
    expect(applications()).toEqual([stash]);
  });

  it('SHALL keep repoRoot errors fatal before announcing recovery', async () => {
    const missing = join((await editable()).repo, 'missing-directory');
    const recovered = await recoverMergeCheckout(missing);
    expect(recovered.ok).toBe(false);
    expect(recovered.ok ? '' : recovered.error).toContain(missing);
  });

  /** A stray ref under the aside prefix that names no work; it points at HEAD, so applying it would show. */
  const strayAside = (repo: string): { readonly ref: string; readonly at: string } => {
    const ref = 'refs/briefy/aside/not-a-work';
    git(repo, ['update-ref', ref, 'HEAD']);
    return { ref, at: git(repo, ['rev-parse', ref]).trim() };
  };

  // Review of #2602: one stray ref made `asides` refuse the whole list, so boot never restored task X beside it.
  it('SHALL announce an invalid aside ref on every boot, keep it, and still restore task X beside it once', async () => {
    const { stash, ...r } = await interrupted();
    const stray = strayAside(r.repo);
    const boots: string[] = [];
    for (const boot of ['first boot', 'next boot']) {
      const news = (await bootNews(r.repo)).join('\n');
      expect(news, boot).toContain(`cannot recover an invalid merge aside ref: ${stray.ref}\t${stray.at}`);
      expect(news, boot).toContain('changes stay at that ref');
      expect(git(r.repo, ['rev-parse', stray.ref]).trim(), boot).toBe(stray.at);
      boots.push(news);
    }
    expect(boots[0]).toContain('your changes set aside for the merge are put back');
    expect(boots[1]).not.toContain('put back');
    expectOwnerChanges(r.repo);
    expect(asideRefs(r.repo)).toBe(`${stray.ref} ${stray.at}`);
    expect(stashHashes(r.repo)).toEqual([]);
    expect(applications()).toEqual([stash]);
  });

  it('SHALL put task X back on /merge X beside an invalid aside ref, and say so', async () => {
    const { stash, ...r } = await interrupted();
    strayAside(r.repo);
    const { reply } = await replay(r);
    expectOwnerChanges(r.repo);
    expect(words(reply)).toContain('your changes set aside for the merge are put back');
    expect(words(reply)).not.toContain('invalid merge aside ref');
    expect(applications()).toEqual([stash]);
  });

  it('SHALL put a normal merge’s own stash back beside an invalid aside ref', async () => {
    const r = await dirty();
    const { run, stash } = await setAside(r.repo, `task #${r.id}`);
    strayAside(r.repo);
    expect(await putAsideBack(run, r.repo, stash)).toBe('your changes set aside for the merge are put back');
    expectOwnerChanges(r.repo);
    expect(applications()).toEqual([stash]);
  });

  it('SHALL attach when aside refs cannot be read, announce their location, and recover on the next boot', async () => {
    const { stash, ...r } = await interrupted();
    io.failures.set('for-each-ref', 'acceptance: aside refs cannot be read');
    const news = (await bootNews(r.repo)).join('\n');
    expect(news).toContain('acceptance: aside refs cannot be read');
    expect(news).toContain('changes remain under refs/briefy/aside/');
    expect(asideRefs(r.repo)).toBe(`refs/briefy/aside/task/${r.id} ${stash}`);
    expect(applications()).toEqual([]);
    io.failures.delete('for-each-ref');
    expect((await bootNews(r.repo)).join('\n')).toContain('are put back');
    expectOwnerChanges(r.repo);
    expect(asideRefs(r.repo)).toBe('');
    expect(applications()).toEqual([stash]);
  });

  it('SHALL recover only Briefy’s matching work, leave task Y and user stashes alone, and never apply X twice', async () => {
    const { stash: x, ...r } = await interrupted();
    const other = r.store.addTask('another task in the same repo', 'implement');
    if (!other.ok) throw other.error;
    expect(fakeDone(r.store, other.value, { branch: branchOf(r), base: board(r.store, r.id)?.base ?? '', repo: r.repo, landsOn: 'main' })).toEqual(ok(undefined));
    const y = await cutMerge({ ...r, id: other.value }, 'daemon crashed during another task’s checks', 'task Y’s owner changes\n');
    writeFileSync(join(r.repo, 'MINE.md'), 'the owner parked this by hand\n');
    git(r.repo, ['stash', 'push', '-m', 'owner: saved by hand']);
    const owner = git(r.repo, ['rev-parse', 'refs/stash']).trim();
    // A legacy unscoped name is not evidence that this stash belongs to X.
    writeFileSync(join(r.repo, 'MINE.md'), 'an unattributed old stash\n');
    git(r.repo, ['stash', 'push', '-m', 'briefy: set aside before a merge']);
    const legacy = git(r.repo, ['rev-parse', 'refs/stash']).trim();
    io.calls.length = 0;
    for (const attempt of ['first replay', 'second replay']) {
      await replay(r);
      expectOwnerChanges(r.repo, attempt);
    }
    expect(applications()).toEqual([x]);
    expect(stashHashes(r.repo)).toEqual([legacy, owner, y]);
  });

  it('SHALL say where the user’s changes remain if recovery cannot apply cleanly', async () => {
    const { stash, ...r } = await interrupted();
    writeFileSync(join(r.repo, 'MINE.md'), 'a conflicting edit committed while the daemon was down\n');
    git(r.repo, ['commit', '-qam', 'the checkout moved during downtime']);
    const { reply } = await replay(r);
    expect(words(reply)).toContain('your changes set aside for the merge did not go back cleanly');
    expect(words(reply)).toContain(`\`git stash list\` still holds them (${stash})`);
    expect(stashHashes(r.repo)).toContain(stash);
    expect(board(r.store, r.id)?.state).toBe('done');
    await replay(r);
    expect(applications()).toEqual([stash]);
  });

  it.each(['drop failed', 'daemon stopped after apply'])('SHALL never apply twice when $0', async (failure) => {
    const { stash, ...r } = await interrupted();
    if (failure === 'drop failed') {
      io.failures.set('stash drop', 'acceptance: the stash could not be dropped');
      expect(words((await replay(r)).reply)).toContain('acceptance: the stash could not be dropped');
    } else {
      io.cutAfterApply = true;
      await expect(replay(r)).rejects.toThrow('daemon stopped after applying the stash');
    }
    io.failures.delete('stash drop');
    const { reply } = await replay(r);
    expectOwnerChanges(r.repo);
    expect(stashHashes(r.repo)).toContain(stash);
    expect(words(reply)).toContain('your changes set aside for the merge cannot be restored automatically; restoration may already have been attempted');
    expect(words(reply)).toContain(`\`git stash list\` still holds them (${stash})`);
    expect(applications()).toEqual([stash]);
    expect(io.land).not.toHaveBeenCalled();
  });

  it('SHALL render the nothing-left-to-merge answer with recovery when the work landed during downtime', async () => {
    const r = await interrupted();
    git(r.repo, ['merge', '--no-ff', branchOf(r), '-m', 'land the task while the daemon is down']);
    const { reply } = await replay(r);
    expect(words(reply)).toMatch(/already|nothing to merge/iu);
    expect(words(reply)).toMatch(/are back|put back|restored|recovered/iu);
    expectOwnerChanges(r.repo, 'landed meanwhile', LANDED_EDIT);
    expect(stashHashes(r.repo)).toEqual([]);
  });

  it('SHALL report a recovery read error to the merge caller and keep the user’s stash', async () => {
    const { stash, ...r } = await interrupted();
    io.failures.set('stash list', 'acceptance: the stash reflog could not be read');
    const { reply } = await replay(r);
    expect(words(reply)).toContain('acceptance: the stash reflog could not be read');
    expect(reply.ok).toBe(false);
    expect(stashHashes(r.repo)).toContain(stash);
    expect(io.land).not.toHaveBeenCalled();
  });

  it('SHALL validate stash provenance and refuse a user-created stash even when given its valid commit', async () => {
    const r = await editable();
    writeFileSync(join(r.repo, 'MINE.md'), EDIT);
    git(r.repo, ['stash', 'push', '-m', 'owner: this is not Briefy’s stash']);
    const stash = git(r.repo, ['rev-parse', 'refs/stash']).trim();
    const run: Git<string> = (await import('../core/git-output.js')).git;
    const reply = await putAsideBack(run, r.repo, stash);
    expect(applications()).toEqual([]);
    expect(readFileSync(join(r.repo, 'MINE.md'), 'utf8')).toBe(BEFORE);
    expect(stashHashes(r.repo)).toContain(stash);
    expect(reply).toMatch(/refus|not.*(?:own|took|taken|Briefy|recogniz)/iu);
  });
});

// ^Z clears your checkout as /merge does: a file the undo does not write stays as it is, a path it would write is asked
// about on the card, and a git operation of yours standing there is said, never committed or stashed.
const MERGE_WAY = '`git merge --continue` keeps what was resolved and goes on, and `git merge --abort` throws that away and puts back what stood before it began';
const headOf = (r: Ready): string => git(r.repo, ['rev-parse', 'HEAD']).trim();

/** A task cut after the user's own commit, its store closed when the test ends. */
const cut = async (): Promise<Ready> => {
  const r = await readyTask({ before: mine });
  onTestFinished(() => { r.store.close(); });
  return r;
};

/** A task merged into a clean checkout, then `file` half written in it, and staged where `staged` says: a revert commits
 *  on top of the index, so a staged change is in its way whatever it is. */
const mergedThen = (file: string, o: { readonly staged?: true } = {}): Promise<Ready> => mergedAnd((repo) => {
  writeFileSync(join(repo, file), HALF);
  if (o.staged === true) git(repo, ['add', file]);
});
/** A task merged into a clean checkout, then `change` made in it. */
const mergedAnd = async (change: (repo: string) => void): Promise<Ready> => {
  const r = await cut(), { asker, bus } = answering('cancel');
  expect(orError(await mergeTask({ store: r.store, bus, asker }, r.repo, r.id))).toContain('merged task #1');
  change(r.repo);
  return r;
};

/** ^Z answered with `word`, `meanwhile` done while its card is open, and what it said and asked. */
const undone = async (r: Ready, word: string, meanwhile: () => void = () => undefined): Promise<{ readonly said: string; readonly ok: boolean; readonly cards: readonly Card[] }> => {
  const { asker, bus, cards } = answering(word);
  bus.subscribe((e) => { if (e.type === 'question.asked') meanwhile(); });
  const done = await revertMerge({ store: r.store, bus, asker }, r.repo, r.id);
  return { said: done.ok ? done.value : done.error, ok: done.ok, cards };
};

describe('^Z over a checkout with changes of yours', () => {
  it('undoes past an untracked file it does not write, asks nothing, and leaves the file as it was', async () => {
    const r = await mergedThen('NOTES.md'), done = await undone(r, 'cancel');
    expect([done.ok, done.cards, existsSync(join(r.repo, 'WORK.md')), readFileSync(join(r.repo, 'NOTES.md'), 'utf8'), board(r.store, r.id)?.state]).toEqual([true, [], false, HALF, 'done']);
    expect(done.said).toContain('undid the merge of task #1');
    expect(done.said).toContain('NOTES.md is untracked and the undo writes nothing there, so it was left as it is');
  });

  it('asks about a path it would write, names it, and cancels with nothing changed', async () => {
    const r = await mergedThen('WORK.md'), before = headOf(r), done = await undone(r, 'cancel');
    expect(done.cards).toHaveLength(1);
    expect(done.cards[0]?.text).toBe('WORK.md is uncommitted in your checkout, and undoing the merge of task #1 would land on top of it — what should happen to your changes?');
    expect(done.cards[0]?.options).toEqual(['cancel', 'commit', 'stash']);
    expect(done.cards[0]?.costs['stash']).toBe('sets 1 path aside, undoes it, then puts them back — where they do not go back cleanly, the stash keeps them');
    expect(done.cards[0]?.costs['cancel']).toBe('nothing is committed, stashed or undone; task #1 stays merged and your changes stay as they are');
    expect([done.ok, done.said]).toEqual([false, 'nothing was undone and nothing was changed — 1 path still uncommitted in your checkout']);
    expect([headOf(r), readFileSync(join(r.repo, 'WORK.md'), 'utf8'), git(r.repo, ['stash', 'list']).trim(), board(r.store, r.id)?.state]).toEqual([before, HALF, '', 'merged']);
  });

  it('asks nothing of an edit it does not write, and leaves it as it was', async () => {
    const r = await mergedThen('MINE.md'), done = await undone(r, 'stash');
    expect([done.ok, done.cards, existsSync(join(r.repo, 'WORK.md')), readFileSync(join(r.repo, 'MINE.md'), 'utf8')]).toEqual([true, [], false, HALF]);
    expect(done.said).toContain('MINE.md is uncommitted and the undo writes nothing there');
  });

  // A revert commits on top of the index, so a staged rename or deletion is in its way though it writes neither path;
  // stash gives it back unstaged, as git applies a stash without its index.
  const RENAMED = { change: 'rename', dirt: ['mv', 'MINE.md', 'KEPT.md'], named: 'KEPT.md', record: 'R100\tMINE.md\tKEPT.md', back: ' D MINE.md\0?? KEPT.md\0' };
  const DELETED = { change: 'deletion', dirt: ['rm', '-q', 'MINE.md'], named: 'MINE.md', record: 'D\tMINE.md', back: ' D MINE.md\0' };
  it.each([{ word: 'stash', ...RENAMED }, { word: 'commit', ...RENAMED }, { word: 'stash', ...DELETED }, { word: 'commit', ...DELETED }])('$word takes a staged $change it does not write, and undoes', async ({ word, dirt, named, record, back }) => {
    const r = await mergedAnd((repo) => { git(repo, dirt); }), done = await undone(r, word);
    const log = git(r.repo, ['log', '-M', '--name-status', '--format=%s', '-n', '2']);
    expect(done.cards.map((c) => c.text.split(' is uncommitted')[0])).toEqual([named]);
    expect([done.ok, existsSync(join(r.repo, 'WORK.md')), git(r.repo, ['status', '--porcelain', '-z']), git(r.repo, ['stash', 'list']), board(r.store, r.id)?.state, log.includes(record)], done.said).toEqual([true, false, word === 'stash' ? back : '', '', 'done', word === 'commit']);
  });

  it('asks about a staged edit, sets it aside on stash, undoes, and puts it back', async () => {
    const r = await mergedThen('MINE.md', { staged: true }), done = await undone(r, 'stash');
    expect(done.cards).toHaveLength(1);
    expect([done.ok, existsSync(join(r.repo, 'WORK.md')), readFileSync(join(r.repo, 'MINE.md'), 'utf8'), git(r.repo, ['stash', 'list']).trim(), board(r.store, r.id)?.state]).toEqual([true, false, HALF, '', 'done']);
    expect(done.said).toContain('put back');
  });

  // The card waits for you: whatever happens meanwhile, nothing read before it is trusted.
  /** ^Z on MINE.md half written and staged, answered `word`, `meanwhile` done while the card is open: refused in words
   *  that begin with `says(on)`, the edit as it was, the stash list empty, and nothing reverted on the branch it landed on. */
  const unreverted = async (word: string, meanwhile: (r: Ready) => void, says: (on: string) => string): Promise<string> => {
    const r = await mergedThen('MINE.md', { staged: true }), on = git(r.repo, ['branch', '--show-current']).trim(), before = headOf(r);
    const done = await undone(r, word, () => { meanwhile(r); });
    expect([done.ok, done.said.startsWith(says(on))], done.said).toEqual([false, true]);
    expect([git(r.repo, ['rev-parse', on]).trim(), existsSync(join(r.repo, 'WORK.md')), readFileSync(join(r.repo, 'MINE.md'), 'utf8'), git(r.repo, ['stash', 'list']).trim(), board(r.store, r.id)?.state]).toEqual([before, true, HALF, '', 'merged']);
    return done.said;
  };

  it('puts your edit back where Briefy stops while the card is open, and reverts nothing', async () => {
    expect(await unreverted('stash', (r) => { void stepsOn(r.repo).close(); }, () => 'Briefy is stopping — nothing was changed')).toContain('put back');
  });

  // The answer was about the branch stood on then, whether or not the row names where it landed: it is read again
  // between the answer and the act, so nothing is committed or stashed on a branch the card was not about.
  const switched = (on: string): string => `task #1 was not undone, and nothing was committed or stashed: the card was about ${on}, and your checkout is on elsewhere now — \`git switch ${on}\`, then undo it again`;
  it.each(['stash', 'commit'])('reads the branch again after the card: switched meanwhile, %s does nothing and nothing is reverted', async (word) => {
    expect(await unreverted(word, (r) => { git(r.repo, ['switch', '-q', '-c', 'elsewhere']); }, switched)).not.toContain('put back');
  });

  it('refuses the same where the row names the branch it landed on', async () => {
    await unreverted('stash', (r) => { r.store.updateTask(r.id, { landsOn: git(r.repo, ['branch', '--show-current']).trim() }); git(r.repo, ['switch', '-q', '-c', 'elsewhere']); }, switched);
  });

  it.each(['stash', 'commit'])('refuses /merge where the branch was switched while its card was open: %s does nothing, and nothing lands on either', async (word) => {
    const r = await cut(), on = git(r.repo, ['branch', '--show-current']).trim(), before = headOf(r), { asker, bus } = answering(word);
    writeFileSync(join(r.repo, 'WORK.md'), HALF);
    bus.subscribe((e) => { if (e.type === 'question.asked') git(r.repo, ['switch', '-q', '-c', 'elsewhere']); });
    const said = orError(await mergeTask({ store: r.store, bus, asker }, r.repo, r.id));
    expect(said).toBe(`task #1 was not merged, and nothing was committed or stashed: the card was about ${on}, and your checkout is on elsewhere now — \`git switch ${on}\`, then /merge 1`);
    expect([git(r.repo, ['rev-parse', on]).trim(), headOf(r), readFileSync(join(r.repo, 'WORK.md'), 'utf8'), git(r.repo, ['status', '--porcelain']).trim(), git(r.repo, ['stash', 'list']).trim(), board(r.store, r.id)?.state]).toEqual([before, before, HALF, '?? WORK.md', '', 'done']);
  });

  it('refuses with nobody to ask where it would write your path, naming it, with nothing changed', async () => {
    const r = await mergedThen('WORK.md'), before = headOf(r);
    expect(await revertMerge({ store: r.store, bus: createBus() }, r.repo, r.id)).toEqual(err('WORK.md is uncommitted in your checkout, and undoing the merge of task #1 would land on top of it — press ^Z again once they are committed or put away, and the card offers to do either'));
    expect([headOf(r), readFileSync(join(r.repo, 'WORK.md'), 'utf8')]).toEqual([before, HALF]);
  });
});

/** A merge of the user's own, its conflict in MINE.md resolved as `to` and staged, not yet committed: resolved as their
 *  side was before, nothing is staged and only MERGE_HEAD says it stands. */
const yourMerge = (repo: string, to = 'resolved\n'): void => {
  const on = git(repo, ['branch', '--show-current']).trim();
  git(repo, ['switch', '-q', '-c', 'side']);
  writeFileSync(join(repo, 'MINE.md'), 'side\n');
  git(repo, ['commit', '-q', '-am', 'side']);
  git(repo, ['switch', '-q', on]);
  writeFileSync(join(repo, 'MINE.md'), 'ours\n');
  git(repo, ['commit', '-q', '-am', 'ours']);
  expect(() => git(repo, ['merge', '-q', 'side'])).toThrow();
  writeFileSync(join(repo, 'MINE.md'), to);
  git(repo, ['add', 'MINE.md']);
};

/** The user's merge as it stands: its MERGE_HEAD, what is staged, the file, and the stash list. */
const standing = (r: Ready): readonly unknown[] => [existsSync(join(r.repo, '.git', 'MERGE_HEAD')), git(r.repo, ['diff', '--cached', '--name-only']).trim(), readFileSync(join(r.repo, 'MINE.md'), 'utf8'), git(r.repo, ['stash', 'list']).trim()];
const STANDING = [true, 'MINE.md', 'resolved\n', ''];

describe('a merge of yours standing in the checkout takes no card', () => {
  /** /merge over the user's merge resolved as `to`, with `beside` done in the checkout too: refused in git's words, no card. */
  const refusedOver = async (to?: string, beside: (repo: string) => void = () => undefined): Promise<Ready & { readonly before: string; readonly cards: readonly Card[] }> => {
    const r = await cut();
    yourMerge(r.repo, to);
    beside(r.repo);
    const before = headOf(r), { asker, bus, cards } = answering('commit');
    expect(await mergeTask({ store: r.store, bus, asker }, r.repo, r.id)).toEqual(err(`your checkout has uncommitted changes, and a merge is in progress in ${r.repo}: ${MERGE_WAY}; /merge needs a clean one`));
    return { ...r, before, cards };
  };

  it('/merge says it with git’s ways out, and leaves it exactly as it was', async () => {
    const r = await refusedOver();
    expect([r.cards, headOf(r), ...standing(r), board(r.store, r.id)?.state]).toEqual([[], r.before, ...STANDING, 'done']);
  });

  it('/merge says it where all that is listed beside it is an untracked file the merge does not write', async () => {
    const r = await refusedOver('ours\n', (repo) => { writeFileSync(join(repo, 'NOTES.md'), HALF); });
    expect([r.cards, headOf(r), ...standing(r), existsSync(join(r.repo, 'WORK.md')), board(r.store, r.id)?.state]).toEqual([[], r.before, true, '', 'ours\n', '', false, 'done']);
  });

  // Ending a merge of yours may leave the status as it was: the watch reads the operation too, and the merge is made again.
  it('holds an unattended merge until your merge is concluded, then makes it once', async () => {
    const r = await cut();
    yourMerge(r.repo, 'ours\n');
    writeFileSync(join(r.repo, 'NOTES.md'), HALF);
    const held = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id, { auto: true });
    expect(held).toEqual(err(`your checkout has uncommitted changes, and a merge is in progress in ${r.repo}: ${MERGE_WAY}; /merge needs a clean one — ${ONCE_CLEAN}`));
    await madeAgainOnce(r, held.ok ? '' : held.error, () => { git(r.repo, ['commit', '-q', '--no-edit']); });
    expect(readFileSync(join(r.repo, 'NOTES.md'), 'utf8')).toBe(HALF);
  });

  it('^Z says it with git’s ways out, and leaves it exactly as it was', async () => {
    const r = await mergedThen('NOTES.md');
    yourMerge(r.repo);
    const before = headOf(r), done = await undone(r, 'stash');
    expect([done.ok, done.said]).toEqual([false, `your checkout has uncommitted changes, and a merge is in progress in ${r.repo}: ${MERGE_WAY}; undo needs a clean one`]);
    expect([done.cards, headOf(r), ...standing(r), board(r.store, r.id)?.state]).toEqual([[], before, ...STANDING, 'merged']);
  });
});
