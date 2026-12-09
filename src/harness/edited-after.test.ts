// The owner's plan, 2026-10-14, step 5 S5: what the owner changed after a task landed is said once a commit, and only
// theirs — never another file (`edited-after.ts`), and never Briefy's own commits (S204): one with its `Briefy-Task:`
// trailer or its co-author line, one it landed (`Land task #… on goal/…`, `Merge task #…`, `Merge goal …`, `Keep task
// #…'s work`), nor one its workers wrote on a task or goal branch it merged. A proposal made from such a commit before
// this rule is withdrawn — unless the owner already answered it. Its git is read on the jobs thread (scale step 1).
import { describe, expect, it, vi } from 'vitest';

/** The git logs the daemon's own loop ran: the jobs thread loads its own copy of git's runner, which this never counts. */
const onLoop = vi.hoisted(() => ({ logs: 0 }));
vi.mock('../core/git-output.js', async (load) => (await import('../core/git-fixture.js')).gitCounted(load<typeof import('../core/git-output.js')>, (args) => { if (args[0] === 'log') onLoop.logs += 1; }));
import type { Stamped } from '../core/events.js';
import { err } from '../core/result.js';
import { BRIEFY_COAUTHOR, BRIEFY_LEGACY_COAUTHOR } from '../workers/coauthor.js';
import { commitFiles, fixtureRepo, gitSync, headSha } from '../workers/fixture.js';
import { NO_CLIENT } from './ask.js';
import { digestText } from './digest.js';
import { watchEdits } from './edited-after.js';
import { bootHarness, recordedHarness, type TestHarness } from './fixture.js';
import { git } from './results.js';

/** A repo where task 1 landed `src/a.ts` on main, and three commits after it: Briefy's, the owner's to another file, and
 *  the owner's to `src/a.ts`. */
const landedThenEdited = async (): Promise<{ readonly repo: string; readonly landed: string; readonly owners: string }> => {
  const repo = await fixtureRepo({ 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 1;\n' }, 'task 1 landed');
  const landed = headSha(repo);
  await commitFiles(repo, { 'src/a.ts': 'export const a = 2;\n' }, 'Briefy fixes its own line\n\nBriefy-Task: 2');
  await commitFiles(repo, { 'src/b.ts': 'export const b = 2;\n' }, 'the owner changes another file');
  await commitFiles(repo, { 'src/a.ts': 'export const a = 3;\n' }, 'name the count a, not x');
  return { repo, landed, owners: headSha(repo) };
};

/** The commits after task 1 landed `src/a.ts` on main, by subject: every one Briefy can make, then two of the owner's. */
type Shas = Partial<Record<'tidy' | 'raise' | 'land' | 'docs' | 'owner' | 'branch', string>>;

const count = (n: number): Readonly<Record<string, string>> => ({ 'src/a.ts': `export const a = ${String(n)};\n` });

/** Goal g1 off main: a worker's unmarked commit, task #2 landed on it, and a goal worker's docs commit with Briefy's line. */
const goalWork = async (repo: string, shas: Shas): Promise<void> => {
  gitSync(repo, ['checkout', '-q', '-b', 'goal/g1']);
  await commitFiles(repo, count(2), 'tidy the count');
  shas.tidy = headSha(repo);
  gitSync(repo, ['checkout', '-q', '-b', 'task-2']);
  await commitFiles(repo, count(3), 'raise the count');
  shas.raise = headSha(repo);
  gitSync(repo, ['checkout', '-q', 'goal/g1']);
  gitSync(repo, ['merge', '-q', '--no-ff', '-m', 'Land task #2 on goal/g1: raise the count', 'task-2']);
  shas.land = headSha(repo);
  await commitFiles(repo, count(4), `docs: progress check reds alone\n\n${BRIEFY_COAUTHOR}`);
  shas.docs = headSha(repo);
  gitSync(repo, ['checkout', '-q', 'main']);
  gitSync(repo, ['merge', '-q', '--no-ff', '-m', 'Merge goal g1: raise the count', 'goal/g1']);
};

/** Back on main: a squashed task, a capped task's kept work, the owner's own commit, and the owner's branch they merged. */
const mainWork = async (repo: string, shas: Shas): Promise<void> => {
  await commitFiles(repo, count(5), 'Merge task #3: lower the count');
  await commitFiles(repo, count(6), "Keep task #4's work, stopped by a cap");
  await commitFiles(repo, count(7), 'name the count a, not x');
  shas.owner = headSha(repo);
  gitSync(repo, ['checkout', '-q', '-b', 'fix']);
  await commitFiles(repo, count(8), 'keep the count positive');
  shas.branch = headSha(repo);
  gitSync(repo, ['checkout', '-q', 'main']);
  gitSync(repo, ['merge', '-q', '--no-ff', '-m', "Merge branch 'fix'", 'fix']);
};

const briefysThenOwners = async (): Promise<{ readonly repo: string; readonly landed: string; readonly shas: Shas }> => {
  const repo = await fixtureRepo(count(1), 'task 1 landed');
  const landed = headSha(repo);
  const shas: Shas = {};
  await goalWork(repo, shas);
  await mainWork(repo, shas);
  return { repo, landed, shas };
};

/** A task merged as `landed` on main at `at`: task 1, its branch and its one file, unless `t` names another. */
type Merge = { readonly taskId: string; readonly branch: string; readonly files: readonly string[] };
const merged = (h: TestHarness, landed: string, at: number, t: Merge = { taskId: '1', branch: 'feat/a', files: ['src/a.ts'] }): void => {
  h.store.appendEvent({ type: 'task.merged', taskId: t.taskId, branch: t.branch, files: [...t.files], auto: true, sha: landed, into: 'main', seq: Number(t.taskId), at, repo: h.repo });
};

const ticked = async (h: TestHarness, repo: string): Promise<void> => {
  const look = watchEdits({ cwd: repo, store: h.store, bus: h.bus, repo: h.repo, everyMs: 3_600_000 });
  await look.tick();
  await look.tick();
  look.stop();
};

/** The edits one look says of task 1, landed at `landed` on main this hour. */
const editsOf = async (repo: string, landed: string): Promise<readonly Extract<Stamped, { type: 'task.edited' }>[]> => {
  const h = bootHarness();
  merged(h, landed, Date.now());
  await ticked(h, repo);
  return h.seen.flatMap((e) => (e.type === 'task.edited' ? [e] : []));
};

type Call = { readonly args: readonly string[]; readonly commits: number };
type Counted = { readonly run: typeof git; readonly calls: Call[]; down: boolean };

/** A git that keeps each call's arguments and how many commits a log answered, and fails every log while `down`. */
const countedGit = (): Counted => {
  const calls: Call[] = [];
  const c: Counted = {
    calls,
    down: false,
    run: async (cwd, args) => {
      if (c.down && args[0] === 'log') return err('git is down');
      const r = await git(cwd, args);
      calls.push({ args, commits: r.ok && args[0] === 'log' ? r.value.split('\u001e').filter((e) => e.trim() !== '').length : 0 });
      return r;
    },
  };
  return c;
};

/** Task 1 landed, then `n` of the owner's commits to its file: the history a look has already read. */
const history = async (n: number): Promise<{ readonly repo: string; readonly landed: string }> => {
  const repo = await fixtureRepo(count(0), 'task 1 landed');
  const landed = headSha(repo);
  for (let i = 1; i <= n; i += 1) await commitFiles(repo, count(i), `the owner's edit ${String(i)}`);
  return { repo, landed };
};

type Watched = { readonly look: () => Promise<readonly string[]>; readonly g: Counted; readonly stop: () => void };

/** One watch kept across looks over what `h` holds, its git counted, and what it said. */
const watchedIn = (h: TestHarness, repo: string): Watched => {
  const g = countedGit();
  const w = watchEdits({ cwd: repo, store: h.store, bus: h.bus, repo: h.repo, everyMs: 3_600_000, git: g.run });
  const look = async (): Promise<readonly string[]> => {
    g.calls.length = 0;
    await w.tick();
    return h.seen.flatMap((e) => (e.type === 'task.edited' ? [e.sha] : []));
  };
  return { look, g, stop: w.stop };
};

/** The watch over task 1 landed as `landed`. */
const watched = (repo: string, landed: string): Watched => {
  const h = bootHarness();
  merged(h, landed, Date.now());
  return watchedIn(h, repo);
};

const logs = (g: Counted): readonly Call[] => g.calls.filter((c) => c.args[0] === 'log');

const shallOf =(subject: string): string => `do it the way you corrected #1 after it landed: ${subject}`;

/** An edit said before this rule, with the proposal made from it. */
const saidBefore = (h: TestHarness, d: { readonly sha: string; readonly subject: string; readonly seq: number }): void => {
  const at = Date.now();
  h.store.appendEvent({ type: 'task.edited', taskId: '1', sha: d.sha, files: ['src/a.ts'], subject: d.subject, seq: d.seq, at, repo: h.repo });
  h.store.appendEvent({ type: 'feedback.proposed', taskId: '1', shall: shallOf(d.subject), source: 'edited', mode: 'implement', paths: ['src/a.ts'], seq: d.seq, at, repo: h.repo });
};

/** The card the loop put up for an edit's proposal, answered `answer`. */
const cardAnswered = async (h: TestHarness, subject: string, answer: string): Promise<void> => {
  const text = `#1: you changed its work after it landed. Keep it as a standing line for every implement task touching src/a.ts?\n  ${shallOf(subject)}`;
  const asking = h.asker.ask(text, ['y', 'n'], { taskId: '1', kind: 'question' });
  const card = h.seen.findLast((e) => e.type === 'question.asked');
  if (card?.type === 'question.asked') h.asker.answer(card.questionId, answer);
  await asking;
};

describe('what the owner changed after a task landed', () => {
  it('is said once for each of their commits to its files — never Briefy’s, never another file — read off the loop', async () => {
    const { repo, landed, owners } = await landedThenEdited();
    const before = onLoop.logs;
    expect(await editsOf(repo, landed)).toEqual([expect.objectContaining({ type: 'task.edited', taskId: '1', sha: owners, files: ['src/a.ts'], subject: 'name the count a, not x' })]);
    expect(onLoop.logs - before).toBe(0);
  });

  // The App's address replaced Briefy's old one (2026-11-03); a commit marked only by the old line is still Briefy's.
  it('never counts a commit marked only by Briefy’s old co-author line as the owner’s (S204)', async () => {
    const repo = await fixtureRepo(count(1), 'task 1 landed');
    const landed = headSha(repo);
    await commitFiles(repo, count(2), `docs: progress check reds alone\n\n${BRIEFY_LEGACY_COAUTHOR}`);
    await commitFiles(repo, count(3), 'name the count a, not x');
    expect((await editsOf(repo, landed)).map((e) => e.sha)).toEqual([headSha(repo)]);
  });

  it('counts the owner’s commits, their merged branch’s too, and none Briefy landed, merged or its workers wrote (S204)', async () => {
    const { repo, landed, shas } = await briefysThenOwners();
    const edits = (await editsOf(repo, landed)).map((e) => e.sha);
    expect(edits.toSorted()).toEqual([shas.owner, shas.branch].toSorted());
  });

  it('withdraws the proposals made from Briefy’s commits that nobody answered, and keeps every other (S204)', async () => {
    const { repo, landed, shas } = await briefysThenOwners();
    const h = recordedHarness();
    h.store.ensureTask('1', 'count things', 'implement');
    // Merged a fortnight ago: older than the week a new edit is read in, as #222 was when its proposal was made.
    merged(h, landed, Date.now() - 1_209_600_000);
    saidBefore(h, { sha: shas.docs ?? '', subject: 'docs: progress check reds alone', seq: 2 });
    saidBefore(h, { sha: shas.land ?? '', subject: 'Land task #2 on goal/g1: raise the count', seq: 3 });
    saidBefore(h, { sha: shas.tidy ?? '', subject: 'tidy the count', seq: 4 });
    saidBefore(h, { sha: shas.owner ?? '', subject: 'name the count a, not x', seq: 5 });
    h.store.appendEvent({ type: 'feedback.proposed', taskId: '1', shall: 'keep the composer small', source: 'tell', mode: 'implement', paths: [], seq: 6, at: Date.now(), repo: h.repo });
    // Kept on a `y`, refused on an `n`: both answered. A card nobody was there for is no answer.
    h.curator.propose({ text: shallOf('Land task #2 on goal/g1: raise the count'), kind: 'feedback', tags: ['mode:implement'], source: 'test' });
    await cardAnswered(h, 'tidy the count', 'n');
    await cardAnswered(h, 'docs: progress check reds alone', NO_CLIENT);
    await ticked(h, repo);
    const withdrawn = h.seen.filter((e) => e.type === 'feedback.withdrawn');
    expect(withdrawn).toEqual([expect.objectContaining({ type: 'feedback.withdrawn', taskId: '1', shall: shallOf('docs: progress check reds alone'), why: `${(shas.docs ?? '').slice(0, 8)} is Briefy’s own commit, not your correction` })]);
    const digest = digestText(h.store, h.repo, Date.now());
    expect(digest).not.toContain('docs: progress check reds alone');
    expect(digest).toContain(shallOf('name the count a, not x'));
    expect(digest).toContain(shallOf('tidy the count'));
    expect(digest).toContain('keep the composer small');
  });
});

describe('a look goes on from its last mark (step 5: work costs what changed)', () => {
  /** What the second and third looks read with `n` edits already read: one new edit of the owner's between them. */
  const resumed = async (n: number): Promise<{ readonly idle: number; readonly read: readonly number[]; readonly said: readonly string[]; readonly whole: readonly string[] }> => {
    const { repo, landed } = await history(n);
    const w = watched(repo, landed);
    await w.look();
    expect(logs(w.g).map((c) => c.commits)).toEqual([n, n]);
    await w.look();
    const idle = logs(w.g).length;
    const mark = headSha(repo);
    await commitFiles(repo, count(n + 1), 'the owner’s edit after the look');
    const said = await w.look();
    expect(logs(w.g).every((c) => c.args.includes(`^${mark}`))).toBe(true);
    const read = logs(w.g).map((c) => c.commits);
    w.stop();
    return { idle, read, said, whole: (await editsOf(repo, landed)).map((e) => e.sha) };
  };

  it('reads no log on an unmoved branch, and only the new commit on a moved one, whether 5 or 50 came before', async () => {
    const small = await resumed(5);
    const large = await resumed(50);
    expect([small.idle, large.idle]).toEqual([0, 0]);
    expect(small.read).toEqual([1, 1]);
    expect(large.read).toEqual([1, 1]);
    // What the looks said between them is what one look over the whole history says.
    expect(small.said.toSorted()).toEqual(small.whole.toSorted());
    expect(large.said.toSorted()).toEqual(large.whole.toSorted());
    expect(large.said).toHaveLength(51);
  });

  it('keeps its mark through a look git failed, so the next one reads the commits it missed', async () => {
    const { repo, landed } = await history(2);
    const w = watched(repo, landed);
    await w.look();
    const mark = headSha(repo);
    await commitFiles(repo, count(3), 'missed by the failed look');
    const missed = headSha(repo);
    w.g.down = true;
    expect(await w.look()).toHaveLength(2);
    w.g.down = false;
    await commitFiles(repo, count(4), 'after the failed look');
    const said = await w.look();
    expect(said.slice(2)).toEqual([headSha(repo), missed]);
    expect(logs(w.g).every((c) => c.args.includes(`^${mark}`))).toBe(true);
    w.stop();
  });

  it('reads a branch rewound past its mark again from the landing, and says it could not go on', async () => {
    const { repo, landed } = await history(3);
    const w = watched(repo, landed);
    await w.look();
    gitSync(repo, ['reset', '-q', '--hard', 'HEAD~2']);
    await commitFiles(repo, count(9), 'the owner redoes it');
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const said = await w.look();
    const lines = stderr.mock.calls.map(([line]) => String(line));
    stderr.mockRestore();
    expect(lines.some((line) => line.includes('no longer goes on from'))).toBe(true);
    expect(logs(w.g).map((c) => c.args.find((a) => a.includes('..')))).toEqual([`${landed}..${headSha(repo)}`, `${landed}..${headSha(repo)}`]);
    expect(said.slice(3)).toEqual([headSha(repo)]);
    w.stop();
  });

  it('walks a branch once for every landing on it, and says what each landing read alone says (scale step 1)', async () => {
    // Three tasks landed on main one after another, each its own file, then one edit of the owner's to each file.
    const repo = await fixtureRepo({ 'src/a.ts': 'a0\n', 'src/b.ts': 'b0\n', 'src/c.ts': 'c0\n' }, 'task 1 landed');
    const landed = [headSha(repo)];
    for (const f of ['b', 'c']) {
      await commitFiles(repo, { [`src/${f}.ts`]: `${f}1\n` }, `task landed on ${f}`);
      landed.push(headSha(repo));
    }
    const edits: string[] = [];
    for (const f of ['a', 'b', 'c']) {
      await commitFiles(repo, { [`src/${f}.ts`]: `${f}9\n` }, `the owner's edit to ${f}`);
      edits.push(headSha(repo));
    }
    const h = bootHarness();
    for (const [i, f] of ['a', 'b', 'c'].entries()) merged(h, landed[i] ?? '', Date.now(), { taskId: String(i + 1), branch: `feat/${f}`, files: [`src/${f}.ts`] });
    const w = watchedIn(h, repo);
    await w.look();
    w.stop();
    expect(logs(w.g).filter((c) => c.args.includes('--topo-order'))).toHaveLength(1);
    expect(h.seen.flatMap((e) => (e.type === 'task.edited' ? [[e.taskId, e.sha]] : []))).toEqual([['1', edits[0]], ['2', edits[1]], ['3', edits[2]]]);
  });
});
