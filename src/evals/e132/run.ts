// User flow: walk-away mode — the dial set to full-auto, then every permission and every merge taken without the owner.
// E132 — **the walk-away mode, end to end** (T69, T71, T72, T73). The owner, 2026-09-22: *"i wanted a mode which
// can take care of every permission, even the merging part … once i switch i can leave the entire task and entire
// responsibility on it."*
//
// The mode was built (M16 16.4) and then could not be reached. `full-auto` on the dial entered **shadow**, and
// shadow only ended when twenty of the owner's own answers could be set beside the supervisor's — but shadow
// stopped raising cards on 2026-09-14, so nothing has written a `shadow.compared` row since and no repo can ever
// earn its twenty. The owner moved the dial, read `full-auto` on the screen, and every finished task went on
// waiting for a `/merge`, because `inForce` was still `auto-edits` underneath. Nothing was wrong with the
// disposition; the door to it was locked from the inside.
//
// So this drives the whole of what "leave it to it" now means, on real boots and real git:
//   1. the switch is **one act**, the owner's own where they moved the dial — ↵ on full-auto, and no card for it
//      (the owner, 2026-11-30); left untaken, the repo stays in shadow
//   2. a merge that breaks the developer's tree **never lands**: checked on a trial first, with the check that broke named
//   3. the undo reverts the merge's **own commit**, not the newest thing that looks like it
//   4. the work leaves the machine only where a **standing rule** says so
//   5. a **goal** merges itself, on its own gate and every one of its tasks'
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createBus } from '../../core/events.js';
import { openStore, type Store } from '../../memory/store.js';
import { goalDisposition } from '../../harness/dispose-goal.js';
import { askGoalParts, RECORD } from '../../harness/goal-part-recovery.js';
import { mergeTask, revertMerge } from '../../harness/results.js';
import { fakeDone, fakeGoalDone } from '../../harness/completion-fixture.js';
import { commitAll, fixtureRepo, gitIn, tempDir } from '../../workers/fixture.js';
import { caseGroup, held, mustBoot, NO_AUTH, OK_COLUMN, runEval, write, type Checks } from '../kit.js';

/** A repo whose declared check passes now and fails the moment both files exist — a semantic conflict, which is
 *  the thing a merge makes and neither branch could have caught on its own. */
const GUARD = "node -e \"const f=require('fs');process.exit(f.existsSync('a.txt')&&f.existsSync('b.txt')?1:0)\"";
const REPO = { '.briefy.json': JSON.stringify({ checks: [{ name: 'guard', run: GUARD }] }), 'README.md': 'e132\n' };

/** Long enough for a card raised off the dial move to have gone up, were there one — no model, no git. */
const SETTLE_MS = 50;

const store = (): Store => {
  const opened = openStore(':memory:');
  if (!opened.ok) throw new Error(opened.error.message);
  return opened.value;
};

/** A repo with one finished branch off its `main`, carrying one file — the shape every stand here starts from,
 *  and the shape a finished task's branch actually has. */
const repoWith = async (branch: string, file: string): Promise<string> => {
  const repo = await fixtureRepo(REPO, 'init');
  gitIn(repo, ['checkout', '-q', '-b', branch]);
  await writeFile(join(repo, file), `${file}\n`);
  commitAll(repo, `add ${file}`);
  gitIn(repo, ['checkout', '-q', 'main']);
  return repo;
};

/** One finished task on the board, its branch already cut: what the results loop is handed at `/merge`. */
const doneTask = (s: Store, repo: string, id: string, branch: string): void => {
  const filed = s.ensureTask(id, 'a line the owner typed', 'implement');
  if (!filed.ok) throw filed.error;
  const saved = fakeDone(s, id, { branch, summary: `added ${branch}`, repo });
  if (!saved.ok) throw saved.error;
};

const deps = (s: Store) => ({ store: s, bus: createBus() });

// ── 1. the switch ───────────────────────────────────────────────────────────────────────────────────────────

/** The dial moved to full-auto on a real boot, by an owner who had it on a position that asks. `owner` is whether they
 *  then take the switch — ↵ on full-auto in the dial, the one call it makes (`profile.confirm`) — or leave it, which is
 *  the developer who dialled and then went to lunch. The boot starts on `auto-edits`: a folder nobody dialled is on
 *  full-auto and switched on already (`shadow.ts DEFAULT_PROFILE`, the owner 2026-12-04), with no switch left to take. */
const dialled = async (owner: 'takes it' | 'leaves it'): Promise<{ readonly state: string; readonly cards: readonly string[]; readonly said: string }> => {
  const b = await mustBoot({ cwd: await fixtureRepo(REPO, 'init'), db: ':memory:', auth: NO_AUTH, workers: 'none', preferred: null, dial: 'auto-edits' });
  const cards: string[] = [];
  b.bus.subscribe((e) => {
    if (e.type === 'question.asked') cards.push(e.text);
  });
  b.tasks.setProfile('full-auto');
  const took = owner === 'takes it' ? await b.tasks.confirmFullAuto() : null;
  // A card would be raised off the dial move, so a turn of the loop is enough for one to have gone up; nothing here
  // waits on a model or on git.
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  const { state } = b.tasks.shadow();
  await b.stop();
  return { state, cards, said: took === null ? '' : took.ok ? took.value : took.error };
};

const theSwitch = async (): Promise<Checks & { readonly ok: boolean }> => {
  const [taken, left] = [await dialled('takes it'), await dialled('leaves it')];
  write(`  taken: ${taken.said}`);
  return held([
    ['moving the dial to full-auto and taking the switch raises no card: it is one act of the owner’s own', taken.cards.length === 0],
    ['…which says what it will do without asking again: merge finished work', taken.said.includes('merges itself')],
    ['taken, full-auto is in force — not shadow, not a countdown', taken.state === 'live'],
    ['left untaken it stays in shadow, and nothing merges on its own', left.state === 'shadow' && left.cards.length === 0],
  ]);
};

// ── 2. the re-gate ──────────────────────────────────────────────────────────────────────────────────────────

const redMerge = async (): Promise<Checks & { readonly ok: boolean }> => {
  // `a.txt` on the developer's branch, `b.txt` on the task's: each side green, the merged tree red.
  const repo = await repoWith('task/b', 'b.txt');
  await writeFile(join(repo, 'a.txt'), 'a\n');
  commitAll(repo, 'add a.txt');
  const before = gitIn(repo, ['rev-parse', 'HEAD']);
  const s = store();
  doneTask(s, repo, '1', 'task/b');
  const out = await mergeTask(deps(s), repo, '1');
  const row = s.tasks();
  const after = row.ok ? row.value.find((r) => r.id === '1') : undefined;
  write(`  answer: ${out.ok ? out.value : out.error}`);
  return held([
    ['a merge whose result fails the repo’s own checks is refused', !out.ok],
    ['…and says which check broke, in the repo’s own name for it', (out.ok ? '' : out.error).includes('guard ✗')],
    // S121: checked on a trial before the branch moves, so there is nothing to take back out — no merge, no revert.
    ['the branch never moves: no merge commit and no revert in its history', gitIn(repo, ['rev-parse', 'HEAD']) === before && !gitIn(repo, ['log', '--format=%s']).includes('Revert')],
    ['the file it would have landed is gone from the checkout', !existsSync(join(repo, 'b.txt'))],
    ['and the row is left exactly as it was, ready to merge again', after?.state === 'done'],
  ]);
};

// ── 3. the undo ─────────────────────────────────────────────────────────────────────────────────────────────

const theUndo = async (): Promise<Checks & { readonly ok: boolean }> => {
  const repo = await repoWith('task/one', 'one.txt');
  const s = store();
  doneTask(s, repo, '1', 'task/one');
  const merged = await mergeTask(deps(s), repo, '1');
  const row = s.tasks();
  const landed = row.ok ? (row.value.find((r) => r.id === '1')?.landed ?? '') : '';
  // The trap the row-less search fell into: a later commit whose message also says `Merge task #1`. Before T72
  // `^Z` reverted *this* one, because it is the newest thing that matches.
  await writeFile(join(repo, 'later.txt'), 'later\n');
  commitAll(repo, 'Merge task #1: a message that only looks like the merge');
  const decoy = gitIn(repo, ['rev-parse', 'HEAD']);
  const undone = await revertMerge(deps(s), repo, '1');
  return held([
    ['the merge writes down the commit it made', landed !== '' && landed === gitIn(repo, ['rev-parse', `${decoy}~1`])],
    ['the merge itself passed the repo’s checks and says so', merged.ok && merged.value.includes('guard ✓')],
    ['the undo runs', undone.ok],
    ['…and reverts the merge’s own commit, not the newest one that looks like it', !existsSync(join(repo, 'one.txt')) && existsSync(join(repo, 'later.txt'))],
  ]);
};

// ── 4. the push ─────────────────────────────────────────────────────────────────────────────────────────────

const onARemote = async (rules: readonly string[]): Promise<{ readonly remote: string; readonly said: string }> => {
  const repo = await repoWith('task/push', 'push.txt');
  const remote = join(await tempDir(), 'origin.git');
  await mkdir(remote, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  gitIn(repo, ['remote', 'add', 'origin', remote]);
  const s = store();
  for (const text of rules) s.insertMemory({ kind: 'rule', text, source: 'the owner', repo: '' });
  doneTask(s, repo, '1', 'task/push');
  const out = await mergeTask(deps(s), repo, '1');
  return { remote, said: out.ok ? out.value : out.error };
};

const hasMain = (remote: string): boolean => gitIn(remote, ['branch', '--list', 'main']) !== '';

const thePush = async (): Promise<Checks & { readonly ok: boolean }> => {
  const [quiet, told] = [await onARemote([]), await onARemote(['push task branches to origin'])];
  write(`  with the rule: ${told.said}`);
  return held([
    ['with no rule the work stays on the machine, and nothing is said about it', !hasMain(quiet.remote) && !quiet.said.includes('origin')],
    ['with the owner’s rule the merged branch reaches origin', hasMain(told.remote)],
    ['…and the line says so, naming the rule that allowed it', told.said.includes('pushed main to origin') && told.said.includes('push task branches to origin')],
  ]);
};

// ── 5. the goal ─────────────────────────────────────────────────────────────────────────────────────────────

/** A goal is done only over the parts its owner accepted (`memory/goal-parts.ts`). This goal's task was filed by
 *  hand, so its owner accepts it as the goal's part on the real recovery card, as `accepted-goal-fixture.ts
 *  recordExistingGoalParts` does for a test, and the part is finished with evidence after that. */
const partAccepted = async (d: ReturnType<typeof deps>, goalId: string, taskId: string): Promise<void> => {
  const approved = d.store.writeRowEvent({ kind: 'goal', id: goalId, patch: {} }, { type: 'goal.approved', goalId, taskIds: [taskId], repo: '', at: Date.now() }, d.bus.inject);
  if (!approved.ok) throw approved.error;
  askGoalParts({ store: d.store, bus: d.bus, asker: { ask: () => Promise.resolve(RECORD), pending: () => [] } }, goalId, () => undefined);
  await Promise.resolve();
  const part = fakeDone(d.store, taskId);
  if (!part.ok) throw part.error;
};

const theGoal = async (): Promise<Checks & { readonly ok: boolean }> => {
  const repo = await repoWith('goal/ship', 'ship.txt');
  const s = store();
  const id = s.addGoal('ship the thing');
  if (!id.ok) throw id.error;
  const goalId = id.value;
  const started = s.updateGoal(goalId, { state: 'running', fromStates: ['planning'], branch: 'goal/ship', repo: '' });
  if (!started.ok) throw started.error;
  const filed = s.ensureTask('1', 'a task of the goal', 'implement');
  if (!filed.ok) throw filed.error;
  const child = fakeDone(s, '1', { goalId, branch: 'goal/ship', repo: '' });
  if (!child.ok) throw child.error;
  const d = deps(s);
  await partAccepted(d, goalId, '1');
  const finished = fakeGoalDone(s, goalId, 'every task done');
  if (!finished.ok) throw finished.error;
  const taken = { take: true, why: 'verified · independently reviewed · no blockers · checks declared' };
  const disposed = goalDisposition({ ...d, cwd: repo, profile: () => 'full-auto', merge: (g) => mergeTask(d, repo, g, { auto: true }), taskVerdict: () => taken });
  const merged = new Promise<boolean>((resolve) => {
    const off = d.bus.subscribe((e) => {
      if (e.type !== 'goal.merged') return;
      off();
      resolve(true);
    });
    setTimeout(() => {
      resolve(false);
    }, WAIT_MS);
  });
  d.bus.emit({ type: 'goal.done', goalId, summary: 'every task done', done: 1, failed: 0, notes: 0 });
  const landed = await merged;
  const rows = s.goals();
  const row = rows.ok ? rows.value.find((g) => g.id === goalId) : undefined;
  disposed.stop();
  return held([
    ['a finished goal merges itself, with no key pressed', landed],
    ['its work is in the developer’s checkout', existsSync(join(repo, 'ship.txt'))],
    ['the board says merged, and carries the commit that landed it', row?.state === 'merged' && (row.landed ?? '') !== ''],
  ]);
};

/** Long enough for a real merge — git, a trial of it, and the repo's own check on that — and short enough that
 *  a step that never happens reads as a red line rather than a hung eval. */
const WAIT_MS = 20_000;

await runEval<Checks>({
  id: 'e132',
  casesPath: 'src/evals/sets/e132.jsonl',
  defaultLimit: 5,
  columns: [OK_COLUMN, { key: 'passed', label: 'accept lines held', align: 'right' }],
  footer: 'gate: the dial reaches full-auto in one act of the owner’s, with no card · a merge that breaks the tree never lands and names the check · the undo reverts the merge’s own commit · nothing is pushed without the owner’s rule · a finished goal merges itself',
  run: async () => [
    await caseGroup('e132', 'walk-away', [
      ['e132-01 the switch is one act', theSwitch],
      ['e132-02 a red merge never lands', redMerge],
      ['e132-03 the undo reverts the merge’s own commit', theUndo],
      ['e132-04 the work leaves the machine only under a rule', thePush],
      ['e132-05 a goal merges itself', theGoal],
    ]),
  ],
});
