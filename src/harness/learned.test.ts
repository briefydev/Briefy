// The loop that ends re-explaining: what the user had to say once more is not left out again.
//
// The half that matters is the **second** one. A proposal the user accepts and that then fails to reach the next
// brief's omission list is worth nothing — the user's words never reaching the thing that acts on them — so the
// end-to-end test below files a task, undoes its merge, answers `y`, files the work again and reads the
// **compiled brief**. Not the store.
import { describe, expect, it } from 'vitest';
import { digestText } from './digest.js';
import { mergeTask, revertMerge } from './results.js';
import { readyTask } from './task-fixture.js';
import type { Stamped } from '../core/events.js';
import { tempRepo } from '../workers/fixture.js';
import { answering, bootHarness, recording, reportJson, settled, type TestHarness } from './fixture.js';
import { candidateOf, carriedFor, createLoop, loopNumbers, tagsFor } from './learned.js';
import { createCompiler } from './spec-expand.js';
import { parseSpec } from './spec.js';
import { SPEC } from '../core/budgets.js';
import { rowWait } from './row-wait.js';

/** A harness with the loop running on it and every card answered the same way. */
const looped = (answer: string): TestHarness => {
  const h = answering(bootHarness(), answer);
  createLoop({ store: h.store, bus: h.bus, curator: h.curator, asker: h.asker, repo: h.repo });
  return h;
};

/** One delivered task, on the files it touched: the state every source is read against. */
const delivered = (h: TestHarness, paths: readonly string[] = ['src/ui/editor.ts'], taskId = '1'): TestHarness => {
  h.store.ensureTask(taskId, 'add the composer', 'implement');
  h.store.updateTask(taskId, { report: reportJson(paths) });
  return h;
};

/** `taskId`'s merge on the log, Briefy's own where `auto`, as `events` reads it back. */
const mergedBy = (h: TestHarness, taskId: string, o: { readonly auto: boolean }): void => {
  const e = { type: 'task.merged' as const, taskId, branch: `briefy/task-${taskId}`, files: [], auto: o.auto, at: Date.now(), repo: h.repo };
  h.store.appendEvent({ ...e, seq: h.store.nextSeq(e, { persist: false }) ?? 0 });
};

/** …Briefy merging it, and the user undoing that merge. */
const reverted = async (h: TestHarness, taskId = '1'): Promise<TestHarness> => {
  mergedBy(h, taskId, { auto: true });
  h.bus.emit({ type: 'task.reverted', taskId, branch: `briefy/task-${taskId}`, summary: 'the composer' });
  await settled();
  return h;
};

/** What the loop offers for #1's undone merge. */
const UNDONE = 'not land the composer the way #1 did — its merge was undone';

const kept = (h: TestHarness): readonly string[] => {
  const rows = h.store.byKind('feedback', h.repo);
  return rows.ok ? rows.value.map((m) => m.text) : [];
};

/** How many times a line was put to the user: the record the digest reads and "proposed once" stands on. */
const proposals = (h: TestHarness): number => h.seen.filter((e) => e.type === 'feedback.proposed').length;

/** Once the bus settles, nothing was put to the user and nothing kept. */
const askedNothing = async (h: TestHarness): Promise<void> => {
  await settled();
  expect([proposals(h), kept(h)]).toEqual([0, []]);
};

/** What the first card put to the user reads, and the answers it offered. */
const asked = (h: TestHarness): { text: string; options: readonly string[] } => {
  const card = h.seen.find((e) => e.type === 'question.asked');
  return card?.type === 'question.asked' ? { text: card.text, options: card.options } : { text: '', options: [] };
};

/** `reviewed` reviewed with one blocker on the file it touched, and `fix` filed to fix it. */
const reviewFixed = (h: TestHarness, reviewed = '1', fix = '3'): TestHarness => {
  h.store.updateTask(reviewed, { reviewFindings: JSON.stringify([{ path: 'src/ui/editor.ts', line: 4, severity: 'blocker', claim: 'the caret is off by one on a wide glyph' }]) });
  h.store.ensureTask(fix, `fix what the review of #${reviewed} found`, 'implement');
  h.store.updateTask(fix, { reviewOf: reviewed });
  return h;
};

describe('the things that mean the user had to say something again', () => {
  const store = () => delivered(bootHarness()).store;

  // What the user told reaches the task it was told to, as written; nothing reads its words into a standing line.
  it('reads nothing in a /tell, whoever said it and however it reads', () => {
    for (const told of [{}, { by: 'briefy' as const }, { atCard: true as const }, { atResume: true as const }]) {
      expect(candidateOf(store(), { type: 'task.told', taskId: '1', text: 'the composer is so small … remove this line', ...told, seq: 1, at: 1 })).toBe(null);
      expect(candidateOf(store(), { type: 'task.told', taskId: '1', text: 'left and right handle should be resizable', ...told, seq: 1, at: 1 })).toBe(null);
    }
  });

  // Task row 114: a refusal is a check holding a line that already stands — the repo's, a rule of yours, or Briefy's
  // contract — and every line it offered was a check's own name ("pass summary before reporting done", 34 specs).
  it('reads nothing in a refusal, whichever check refused', () => {
    const refused = (check: { readonly name: string; readonly rule: string; readonly evidence: string }): Stamped => ({ type: 'task.verified', taskId: '1', passed: false, checks: [{ ...check, ok: false }], seq: 2, at: 2 });
    expect(candidateOf(store(), refused({ name: 'summary', rule: '', evidence: 'report omits: package-lock.json' }))).toBe(null);
    expect(candidateOf(store(), refused({ name: 'npm test', rule: '', evidence: '1 failing' }))).toBe(null);
    expect(candidateOf(store(), refused({ name: 'rule', rule: 'never commit a .env file', evidence: '' }))).toBe(null);
  });

  // The user's own merge of the fix is the acceptance: the fix task files itself for every blocker, so the filing
  // proves nothing — a wrong review would be offered as a rule before anybody read it.
  it('reads a review gap only once the user merged the fix it asked for, never on the filing', () => {
    const h = reviewFixed(delivered(bootHarness()));
    const merged: Stamped = { type: 'task.merged', taskId: '3', branch: 'fix/caret', files: [], auto: false, seq: 3, at: 3 };
    const c = candidateOf(h.store, merged);
    expect(c).toMatchObject({ source: 'review', taskId: '1', mode: 'implement', shall: 'not leave what the review found in src/ui/editor.ts: the caret is off by one on a wide glyph', paths: ['src/ui/editor.ts'] });
    expect(c === null ? [] : tagsFor(c)).toEqual(['mode:implement', 'path:src/ui/editor.ts']);
    // A merge Briefy decided, a merge of the reviewed task itself, and the filing are none of them the user's word.
    expect(candidateOf(h.store, { ...merged, auto: true })).toBe(null);
    expect(candidateOf(h.store, { ...merged, taskId: '1' })).toBe(null);
    expect(candidateOf(h.store, { type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'a', blockers: 1, blocking: 1, fixTaskId: '3', findings: [], seq: 2, at: 2 })).toBe(null);
  });

  // Developer drive, 2026-12-10: a new feature in the same files came back as "#16: you changed its work after it landed".
  const undid: Stamped = { type: 'task.reverted', taskId: '1', branch: 'briefy/task-1', summary: 'the composer', seq: 4, at: 4 };
  it('reads a merge Briefy decided on that the user undid', () => {
    const h = delivered(bootHarness());
    mergedBy(h, '1', { auto: true });
    expect(candidateOf(h.store, undid)).toMatchObject({ source: 'reversal', shall: UNDONE });
  });

  // One the user merged is their own to undo, and a goal's part has no merge of its own: a goal undone asks nothing.
  it('reads nothing in an undo of the user’s own merge, or of a goal’s part', () => {
    const h = delivered(bootHarness());
    expect(candidateOf(h.store, undid)).toBe(null);
    mergedBy(h, '1', { auto: false });
    expect(candidateOf(h.store, undid)).toBe(null);
  });

  it('finds nothing in an event that is not one of them', () => {
    expect(candidateOf(store(), { type: 'task.merged', taskId: '1', branch: 'b', files: [], auto: false, seq: 5, at: 5 })).toBe(null);
  });
});

describe('proposed once, and kept only on the user’s y', () => {
  it('keeps the line on y, tagged with the mode and the paths', async () => {
    const h = await reverted(delivered(looped('y')));
    expect(kept(h)).toEqual([UNDONE]);
    // What the user actually reads: where it came from, what it would cover, and the line itself.
    expect(asked(h)).toEqual({ text: `#1: you undid a merge briefy decided on. Keep it as a standing line for every implement task touching src/ui/editor.ts?\n  ${UNDONE}`, options: ['y', 'n'] });
    const rows = h.store.byKind('feedback', h.repo);
    expect(rows.ok && rows.value[0]?.tags).toEqual(['mode:implement', 'path:src/ui/editor.ts']);
  });

  // The one thing this may not do is accept a proposed rule by itself: the user says `y`.
  it('keeps nothing on anything that is not y', async () => {
    const h = await reverted(delivered(looped('n')));
    expect(kept(h)).toEqual([]);
    // …and the proposal was still announced, so the digest can say it was put.
    expect(proposals(h)).toBe(1);
  });

  // A kept rule answers no card: a loop that accepted its own lines would be teaching itself what the user meant.
  it('is not answered by a kept rule that says never to ask', async () => {
    const h = delivered(looped(''));
    h.curator.propose({ text: 'never ask me', kind: 'rule', tags: [], source: 'test' });
    await reverted(h);
    expect(kept(h)).toEqual([]);
  });

  // A line told to a worker must not come back as "keep it as a standing line for every implement task?". A /tell is an
  // order to the task it was told to.
  it('puts no card up for a /tell, told to one task or to two, and their y keeps nothing', async () => {
    const h = delivered(delivered(looped('y')), ['src/ui/editor.ts'], '2');
    for (const taskId of ['1', '2']) {
      h.bus.emit({ type: 'task.told', taskId, text: 'show meaningful info' });
      h.bus.emit({ type: 'task.told', taskId, text: 'put the question in open_questions and carry on', by: 'briefy' });
    }
    await askedNothing(h);
  });

  // A goal the user merged, undone: its parts are reverted with it, and none was a merge Briefy decided on.
  it('puts no card up for the five tasks a goal carried, undone with it', async () => {
    const h = looped('y'), ids = ['1', '2', '3', '4', '5'];
    for (const taskId of ids) delivered(h, ['src/ui/editor.ts'], taskId);
    for (const taskId of ids) h.bus.emit({ type: 'task.reverted', taskId, branch: `briefy/task-${taskId}`, summary: 'the composer' });
    await askedNothing(h);
  });

  it('proposes one line once, however many times the same thing happens', async () => {
    const h = delivered(looped('y'));
    for (const n of [0, 1, 2]) {
      await reverted(h);
      expect(n).toBeLessThan(3);
    }
    expect(kept(h)).toEqual([UNDONE]);
    expect(proposals(h)).toBe(1);
  });
});

describe('which corrections a later task carries, and which it does not', () => {
  const rows = [
    { text: 'remove this line', tags: ['mode:implement', 'path:src/ui/editor.ts'] },
    { text: 'render an empty state', tags: ['mode:implement'] },
    { text: 'not leave what the review found', tags: ['mode:implement', 'path:src/harness/verify.ts'] },
    { text: 'keep the goal branch clean', tags: ['mode:review'] },
  ];

  // A path-tagged correction reaches a task by recall, which reads its tags; the task's line is not read for paths.
  it('carries the standing ones tagged for this mode, and none tagged with a path', () => {
    expect(carriedFor(rows, { mode: 'implement' })).toEqual(['render an empty state']);
    expect(carriedFor(rows, { mode: 'review' })).toEqual(['keep the goal branch clean']);
  });

  // **The case only the tags can answer.** The store's index covers a fact's text and its tags, so a *path* tag is
  // findable by a line that names the path, and `mode:implement` is findable only by a line that happens to say
  // "implement". This is what `carriedFor` is for, and reverting it turns this red.
  it('carries a standing correction with no path into a later task that shares no word with it', async () => {
    const dir = await tempRepo();
    const h = bootHarness();
    h.curator.propose({ text: 'show meaningful info', kind: 'feedback', tags: ['mode:implement'], source: 'test' });
    const compile = createCompiler({ store: h.store, bus: h.bus, repo: dir });
    h.store.ensureTask('9', 'x', 'implement');
    const { brief } = await compile({ taskId: '9', line: 'widen the caret', mode: 'implement', cwd: dir, base: '' });
    expect(parseSpec(brief)?.omissions.map((o) => o.shall) ?? []).toContain('show meaningful info');
  });
});

// ── the half that matters ────────────────────────────────────────────────────────────────────────────────────

/** The Omission lines `compile` writes for `line` as task `taskId`: the user's corrections alone, never over the cap. */
const omissionsOf = async (compile: ReturnType<typeof createCompiler>, taskId: string, line: string, cwd: string): Promise<readonly string[]> => {
  const { brief } = await compile({ taskId, line, mode: 'implement', cwd, base: '' });
  const omissions = parseSpec(brief)?.omissions.map((o) => o.shall) ?? [];
  expect(omissions.length).toBeLessThanOrEqual(SPEC.omissions);
  return omissions;
};
describe('a correction on one filing reaches the next filing’s brief (the item’s own Evidence)', () => {
  it('carries the line the user kept on y into the next task’s omission list', async () => {
    const dir = await tempRepo();
    const h = looped('y');
    const compile = createCompiler({ store: h.store, bus: h.bus, repo: dir });
    const LINE = 'widen the caret';

    // The first filing touched no file, so what it teaches stands for every task of its mode.
    delivered(h, []);
    expect(await omissionsOf(compile, '1', LINE, dir)).not.toContain(UNDONE);
    await reverted(h);

    // The user said `y` — and the very next filing of that work carries it, in its omission list, in the brief.
    expect(kept(h)).toEqual([UNDONE]);
    h.store.ensureTask('2', LINE, 'implement');
    expect(await omissionsOf(compile, '2', LINE, dir)).toContain(UNDONE);
    const { brief } = await compile({ taskId: '2', line: LINE, mode: 'implement', cwd: dir, base: '' });
    // …and it is in the brief the worker reads, not only in the parsed spec.
    expect(brief).toContain(UNDONE);
  });
});

/** A week of work, as the rows the daemon would have written: #1 went in one go, #2 was refused once and passed
 *  on the retry, one correction was proposed, and both tasks spent tokens. */
const seeded = (): TestHarness => {
  const h = bootHarness();
  const at = Date.now();
  const rows: readonly Stamped[] = [
    // #1 went in one go; #2 was refused once and passed on the retry.
    { type: 'task.verified', taskId: '1', passed: true, checks: [], seq: 1, at },
    { type: 'task.verified', taskId: '2', passed: false, checks: [], seq: 2, at },
    { type: 'task.verified', taskId: '2', passed: true, checks: [], seq: 3, at },
    { type: 'task.done', taskId: '1', summary: 's', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 4, at },
    { type: 'task.done', taskId: '2', summary: 's', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 5, at },
    { type: 'feedback.proposed', taskId: '2', shall: 'render an empty state', source: 'rejection', mode: 'implement', paths: [], seq: 6, at },
    { type: 'worker.usage', taskId: '1', workerId: 'w', usage: { input: 9_000, output: 1_000, cacheRead: 0, cacheWrite: 0 }, contextTokens: 9_000, costUsd: 0, model: null, window: null, seq: 7, at },
    { type: 'worker.usage', taskId: '2', workerId: 'w', usage: { input: 18_000, output: 2_000, cacheRead: 0, cacheWrite: 0 }, contextTokens: 18_000, costUsd: 0, model: null, window: null, seq: 8, at },
  ];
  for (const e of rows) h.store.appendEvent({ ...e, repo: h.repo });
  // What `legs-usage.ts relayUsage` writes beside each billed `worker.usage`: the ledger row the week's tokens are read from.
  for (const [taskId, input, output] of [['1', 9_000, 1_000], ['2', 18_000, 2_000]] as const) {
    h.store.ensureTask(taskId, 'a task', 'implement');
    h.store.addUsage({ taskId, workerId: 'w', path: 'worker', role: 'builder', input, output, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
  }
  return h;
};

// ── the three numbers ────────────────────────────────────────────────────────────────────────────────────────

/** The seeded week's three numbers: #1 in one go of two, one re-explain over two tasks, 30,000 tokens over two. */
const SEEDED_WEEK = { oneGo: '50% (1/2)', reExplains: '0.5', tokensPerTask: '15000.0', reviewBlocked: 'nothing yet', reverted: 'nothing yet' };

describe('the three numbers the digest opens with', () => {
  it('counts the one-go rate off the first verdict, the re-explains per task and the tokens per accepted task', () => {
    expect(loopNumbers(seeded().store, '', Date.now())).toEqual(SEEDED_WEEK);
  });

  // A task the verifier refused once and passed on the retry did **not** go in one go; counting its last verdict
  // would report the retry as the success, which is the number reading better the worse the week went.
  it('says so plainly when there is nothing to count yet', () => {
    const h = bootHarness();
    expect(loopNumbers(h.store, '', Date.now())).toEqual({ oneGo: 'nothing yet', reExplains: 'nothing yet', tokensPerTask: 'nothing yet', reviewBlocked: 'nothing yet', reverted: 'nothing yet' });
  });

  it('counts only this week', () => {
    const WEEK_AND_A_DAY = 8 * 24 * 60 * 60 * 1000;
    expect(loopNumbers(seeded().store, '', Date.now() + WEEK_AND_A_DAY)).toMatchObject({ oneGo: 'nothing yet' });
  });

  // 2026-09-25 (heavy workspaces): the week was the newest 2000 events of these kinds, usage rows among them — twenty
  // workers' gauges fill that in minutes, and the week's verdicts and dones fell out of it.
  it('counts the whole week however busy it was', () => {
    const h = seeded();
    const at = Date.now();
    for (let i = 0; i < 2500; i += 1) h.store.appendEvent({ type: 'worker.usage', taskId: '9', workerId: 'w', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: i, costUsd: 0, model: null, window: null, seq: 100 + i, at, repo: h.repo });
    expect(loopNumbers(h.store, '', Date.now())).toEqual(SEEDED_WEEK);
  });
});

// The learning plan's yardstick (2026-10-06): a change to what Briefy learns stays only if these move on real use.
describe('the two outcomes the learning plan is judged by', () => {
  const at = Date.now();
  const reviewed = (taskId: string, blocking: number, seq: number): Stamped => ({ type: 'task.reviewed', taskId, reviewTaskId: `r${taskId}`, adapter: 'codex', blockers: blocking, blocking, fixTaskId: '', findings: [], seq, at, repo: '' });
  const merged = (taskId: string, seq: number): Stamped => ({ type: 'task.merged', taskId, branch: `b${taskId}`, files: [], auto: false, seq, at, repo: '' });
  const reverted = (taskId: string, seq: number): Stamped => ({ type: 'task.reverted', taskId, branch: `b${taskId}`, summary: 'merge undone', seq, at, repo: '' });

  it('counts a review blocked off each task’s first review, and the week’s merges undone since', () => {
    const h = bootHarness();
    // #1 blocked first and passed after its fix; #2 passed first time: one of two blocked.
    for (const e of [reviewed('1', 2, 1), reviewed('1', 0, 2), reviewed('2', 0, 3), merged('1', 4), merged('2', 5), reverted('2', 6), reverted('3', 7)]) h.store.appendEvent(e);
    // #3's undo is of a merge outside the week: it is not this week's to count.
    expect(loopNumbers(h.store, '', at)).toMatchObject({ reviewBlocked: '50% (1/2)', reverted: '50% (1/2)' });
  });

  // The one number: of the week's merges, those the user never had to edit afterwards.
  it('prints them on their own row under the three', () => {
    expect(digestText(bootHarness().store, '', at)).toContain('review blocked first time: nothing yet · merges undone: nothing yet');
  });
});

// The Accept line: "WHEN the digest opens, IT SHALL show per repo: the one-go rate this week, re-explains per
// task, tokens per accepted task." The numbers are computed where the store is (`harness/`), not in `src/ui`,
// which is pure and has no store — the away line's one clause is written down for that lane. §26.
describe('what the digest shows when it opens', () => {
  // What waits on the user's answer is its card; the digest says only a lesson noted while nobody was asked.
  it('shows the three numbers, a lesson noted while nobody was asked, and none as waiting on a y', () => {
    const h = seeded();
    const lesson: Omit<Extract<Stamped, { type: 'feedback.proposed' }>, 'seq'> = { type: 'feedback.proposed', taskId: '7', shall: 'render an empty state', source: 'rejection', mode: 'implement', paths: ['src/ui/editor.ts'], at: Date.now(), repo: h.repo };
    h.store.appendEvent({ ...lesson, seq: 9 });
    h.store.appendEvent({ ...lesson, taskId: '8', shall: 'say the empty state', paths: [], asked: false, seq: 10 });
    const text = digestText(h.store, '', Date.now());
    expect(text).not.toContain('on your y');
    expect(text).not.toContain('#7 ');
    expect(text).toContain('#8 noted, not asked: say the empty state — for every implement task');
    // Three lessons over two accepted tasks: the quiet lesson counts as any other.
    expect(text).toContain('one go: 50% (1/2) · re-explains per task: 1.5 · tokens per accepted task: 15000.0');
  });

  // A week with no decisions still has a one-go rate, so the numbers are there whether or not anything decided.
  it('shows them on a repo where briefy has decided nothing', () => {
    expect(digestText(bootHarness().store, '', Date.now())).toContain('one go: nothing yet');
  });
});

describe('a merge the user undid finally says so', () => {
  // Not "the bus emits what it is told to" — **`revertMerge` emits it**, on a real repo with a real merge to undo.
  // Before this the row's summary changed and nothing said so: no client learnt of it, and the loop that learns
  // from a reversed decision had nothing to read. `bus` was already in the function's deps and unused.
  it('is emitted by the revert itself, so the loop can read it', async () => {
    const { repo, store, id } = await readyTask();
    const { bus, seen } = recording();
    expect((await mergeTask({ store, bus }, repo, id)).ok).toBe(true);
    // The branch is read off the row rather than spelled out: what a task's branch is called is the naming
    // item's (`e5-identity`), and this is about the event existing at all.
    const rows = store.tasks();
    const branch = (rows.ok ? rows.value.find((r) => r.id === id)?.branch : '') ?? '';
    expect((await revertMerge({ store, bus }, repo, id)).ok).toBe(true);
    expect(seen.filter((e) => e.type === 'task.reverted')).toMatchObject([{ taskId: id, branch }]);
    expect(branch).not.toBe('');
    // …and the commit is off the row with the merge: a done row that names one waits in the merge queue.
    const after = store.tasks();
    const row = after.ok ? after.value.find((r) => r.id === id) : undefined;
    expect(row === undefined ? 'no row' : [row.state, row.landed, rowWait(row)]).toEqual(['done', '', undefined]);
  });
});

// One task's merged fix is a note to that task; a second task of that mode producing the same finding is the
// proof it holds, and the user's y on the card is what keeps it.
describe('a review’s finding needs two tasks before it is offered (S9)', () => {
  /** #1 and #2 delivered on the same file, each reviewed with the same blocker, and #3 and #4 filed to fix them. */
  const twoReviewed = (h: TestHarness): TestHarness => reviewFixed(reviewFixed(delivered(delivered(h), ['src/ui/editor.ts'], '2')), '2', '4');
  const FOUND = 'not leave what the review found in src/ui/editor.ts: the caret is off by one on a wide glyph';
  /** The user merging #4, the second task's fix. */
  const secondFixMerged = async (h: TestHarness): Promise<TestHarness> => {
    h.bus.emit({ type: 'task.merged', taskId: '4', branch: 'fix/caret-2', files: [], auto: false });
    await settled();
    return h;
  };

  it('holds one task’s merged fix back, and offers the finding once a second task’s fix is merged', async () => {
    const h = twoReviewed(looped('y'));
    h.bus.emit({ type: 'task.merged', taskId: '3', branch: 'fix/caret', files: [], auto: false });
    await settled();
    expect(proposals(h)).toBe(0);
    await secondFixMerged(h);
    expect([proposals(h), kept(h)]).toEqual([1, [FOUND]]);
    expect(asked(h).text).toBe(`#2: the review found this and you merged its fix. Keep it as a standing line for every implement task touching src/ui/editor.ts?\n  ${FOUND}`);
  });

  it('counts a merged fix from before a restart as the first task', async () => {
    const h = twoReviewed(answering(bootHarness(), 'y'));
    h.store.appendEvent({ type: 'task.merged', taskId: '3', branch: 'fix/caret', files: [], auto: false, seq: 1, at: Date.now(), repo: h.repo });
    createLoop({ store: h.store, bus: h.bus, curator: h.curator, asker: h.asker, repo: h.repo });
    expect(kept(await secondFixMerged(h))).toEqual([FOUND]);
  });
});
