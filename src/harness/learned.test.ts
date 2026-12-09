// Part E item 2 — the loop that ends re-explaining. The owner: *"I waste ten times explaining what I want and it
// always leaves one or more thing out."*
//
// The half that matters is the **second** one. A proposal the owner accepts and that then fails to reach the next
// brief's omission list is P13's finding in a new place — the owner's words never reaching the thing that acts on
// them — so the end-to-end test below files a task, takes the rejection, answers `y`, files the work again and
// reads the **compiled brief**. Not the store.
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { digestText } from './digest.js';
import { mergeTask, revertMerge } from './results.js';
import { readyTask } from './task-fixture.js';
import type { Stamped } from '../core/events.js';
import { tempRepo } from '../workers/fixture.js';
import { answering, bootHarness, recording, reportJson, settled, type TestHarness } from './fixture.js';
import { candidateOf, carriedFor, createLoop, loopNumbers, oneOff, pathTag, phrase, tagsFor } from './learned.js';
import { createCompiler } from './spec-expand.js';
import { parseSpec } from './spec.js';
import { SPEC } from '../core/budgets.js';
import { parseJsonl } from '../evals/runner.js';
import { minedRow } from '../evals/mined.js';
import { rowWait } from './row-wait.js';

// F-e81/6 ledger: each unchanged JSONL id maps to "carries $id through two deliveries, acceptance and the next brief".
// input/said/mode/paths are its fixture, omission its exact predicate, voice/source/lineSource its dated evidence.
// All 38 loop cases move here; asserting each one covers E81's ≥90% gate. The real source-note audit stays in E81.
const corrections = await parseJsonl('src/evals/sets/e81.jsonl', minedRow.extend({
  said: z.string(),
  omission: z.string(),
  mode: z.string(),
  paths: z.array(z.string()),
  voice: z.enum(['verbatim', 'recorded']),
  lineSource: z.string(),
}));

/** Words that ask for every one of Briefy's usual omission lines: a usual line goes in only where the request asks for
 *  it (decision 26), and these cases need the template contesting the cap beside the owner's corrections. */
const ASKS_ALL = ', with its empty state, errors, invalid input, tests, docs and types';

/** A harness with the loop running on it and every card answered the same way. */
const looped = (answer: string): TestHarness => {
  const h = answering(bootHarness(), answer);
  createLoop({ store: h.store, bus: h.bus, curator: h.curator, asker: h.asker, repo: h.repo });
  return h;
};

/** One delivered task, on the files it touched: the state every one of the four sources is read against. */
const delivered = (h: TestHarness, paths: readonly string[] = ['src/ui/editor.ts']): TestHarness => {
  h.store.ensureTask('1', 'add the composer', 'implement');
  h.store.updateTask('1', { report: reportJson(paths) });
  return h;
};

/** …and the owner saying something about it mid-task, which is a `/tell`. */
const told = async (h: TestHarness, text: string, taskId = '1'): Promise<TestHarness> => {
  h.bus.emit({ type: 'task.told', taskId, text });
  await settled();
  return h;
};

/** …and saying it again to #2, on the same files: a line for every task of a kind needs two tasks to say so (S9). */
const toldTwice = async (h: TestHarness, text: string): Promise<TestHarness> => {
  h.store.ensureTask('2', 'add the composer again', 'implement');
  h.store.updateTask('2', { report: reportJson(['src/ui/editor.ts']) });
  return told(await told(h, text), text, '2');
};

const kept = (h: TestHarness): readonly string[] => {
  const rows = h.store.byKind('feedback', h.repo);
  return rows.ok ? rows.value.map((m) => m.text) : [];
};

/** How many times a line was put to the owner: the record the digest reads and "proposed once" stands on. */
const proposals = (h: TestHarness): number => h.seen.filter((e) => e.type === 'feedback.proposed').length;

/** What the first card put to the owner reads, and the answers it offered. */
const asked = (h: TestHarness): { text: string; options: readonly string[] } => {
  const card = h.seen.find((e) => e.type === 'question.asked');
  return card?.type === 'question.asked' ? { text: card.text, options: card.options } : { text: '', options: [] };
};

/** #1 reviewed with one blocker on the file it touched, and #3 filed to fix it. */
const reviewFixed = (h: TestHarness): TestHarness => {
  h.store.updateTask('1', { reviewFindings: JSON.stringify([{ path: 'src/ui/editor.ts', line: 4, severity: 'blocker', claim: 'the caret is off by one on a wide glyph' }]) });
  h.store.ensureTask('3', 'fix what the review of #1 found', 'implement');
  h.store.updateTask('3', { reviewOf: '1' });
  return h;
};

describe('the owner’s words, phrased as an acceptance line (P13’s lesson, one layer up)', () => {
  // The owner ends on the instruction and what came before it is why — across every drive in `notes/sessions/`.
  it('takes the instruction and everything after it', () => {
    expect(phrase('the composer is so small … remove this line')).toBe('remove this line');
    expect(phrase('weird text; show meaningful info')).toBe('show meaningful info');
    expect(phrase("doesn't make any sense, show something simpler")).toBe('show something simpler');
    // A list after the instruction is part of it: cutting at the comma kept `with allow` and threw away the rest.
    expect(phrase('midway it tells me to do things — it should prompt for permission with allow, deny, or type something else')).toBe('it should prompt for permission with allow, deny, or type something else');
    // A negated instruction keeps its negation, or the brief carries the opposite of what was asked for.
    expect(phrase('tell him to delete those rows… dont wait for my approval from now on')).toBe('tell him to delete those rows… dont wait for my approval from now on');
  });

  it('keeps a clause that is already a requirement exactly as written', () => {
    expect(phrase('left and right handle should be resizable')).toBe('left and right handle should be resizable');
    expect(phrase('keyboard controls … should be automatically inside the popup context')).toBe('should be automatically inside the popup context');
  });

  // **The honest reading, and it is the common one.** A defect report is not a requirement, and inventing one
  // from it would be writing a sentence the owner did not — the over-reach P13 refused.
  it('says plainly when the line is not a requirement, rather than inventing one', () => {
    expect(phrase('i am unable to scroll panes independently')).toBe('honour that i am unable to scroll panes independently');
    expect(phrase('icon in header is not working')).toBe('honour that icon in header is not working');
  });
});

describe('the four things that mean the owner had to say something again', () => {
  const store = () => delivered(bootHarness()).store;

  it('reads a /tell as the owner’s own requirement, on the files the task touched', () => {
    const c = candidateOf(store(), { type: 'task.told', taskId: '1', text: 'the composer is so small … remove this line', seq: 1, at: 1 });
    expect(c).toMatchObject({ source: 'tell', shall: 'remove this line', mode: 'implement', paths: ['src/ui/editor.ts'] });
    expect(tagsFor(c ?? { shall: '', source: 'tell', taskId: '', mode: '', paths: [] })).toEqual(['mode:implement', 'path:src/ui/editor.ts']);
  });

  // A /resume's words are a go-ahead for that run (#279, 2026-10-15 16:44), never a requirement to learn.
  it('reads nothing in the words of a /resume', () => {
    expect(candidateOf(store(), { type: 'task.told', taskId: '1', text: 'Take your option (a), I authorise it', atResume: true, seq: 1, at: 1 })).toBe(null);
  });

  // S47/S67/S108: "Not that edit: …" undoes one edit; offered as a standing line for every task, it would make that
  // reversal permanent. The comma form too: `phrase` keeps only what follows it, so the raw words are what is read.
  it('reads nothing in a correction of the last edit', () => {
    for (const text of ['Not that edit: keep the retry loop and drop the new flag', 'No, not that edit, keep the old timeout']) {
      expect(candidateOf(store(), { type: 'task.told', taskId: '1', text, seq: 1, at: 1 }), text).toBe(null);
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

  // The owner's own merge of the fix is the acceptance (2026-09-24 drive): the fix task files itself for every
  // blocker, so the filing proves nothing — a wrong review was offered as a rule before anybody read it.
  it('reads a review gap only once the owner merged the fix it asked for, never on the filing', () => {
    const h = reviewFixed(delivered(bootHarness()));
    const merged: Stamped = { type: 'task.merged', taskId: '3', branch: 'fix/caret', files: [], auto: false, seq: 3, at: 3 };
    expect(candidateOf(h.store, merged)).toMatchObject({ source: 'review', taskId: '1', mode: 'implement', shall: 'not leave what the review found in src/ui/editor.ts: the caret is off by one on a wide glyph', paths: ['src/ui/editor.ts'] });
    // A merge Briefy decided, a merge of the reviewed task itself, and the filing are none of them the owner's word.
    expect(candidateOf(h.store, { ...merged, auto: true })).toBe(null);
    expect(candidateOf(h.store, { ...merged, taskId: '1' })).toBe(null);
    expect(candidateOf(h.store, { type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'a', blockers: 1, blocking: 1, fixTaskId: '3', findings: [], seq: 2, at: 2 })).toBe(null);
  });

  it('reads what the owner changed after it landed, in the words of their own commit (S5)', () => {
    const c = candidateOf(store(), { type: 'task.edited', taskId: '1', sha: 'abc', files: ['src/ui/editor.ts'], subject: 'keep the caret on the glyph', seq: 4, at: 4 });
    expect(c).toMatchObject({ source: 'edited', shall: 'do it the way you corrected #1 after it landed: keep the caret on the glyph', paths: ['src/ui/editor.ts'] });
  });

  it('reads a merge the owner undid', () => {
    const c = candidateOf(store(), { type: 'task.reverted', taskId: '1', branch: 'briefy/task-1', summary: 'the composer', seq: 4, at: 4 });
    expect(c).toMatchObject({ source: 'reversal', shall: 'not land the composer the way #1 did — its merge was undone' });
  });

  // Row 41's leftover, fixed in row 79: the chat's own wording of a tell, and Briefy's withdrawal of an answer, came back
  // as "you had to say this mid-task" — a card built from words the owner never typed.
  it('finds nothing in a tell whose words are Briefy’s', () => {
    expect(candidateOf(store(), { type: 'task.told', taskId: '1', text: 'remove this line', by: 'briefy', seq: 1, at: 1 })).toBe(null);
  });

  it('finds nothing in an event that is not one of the four', () => {
    expect(candidateOf(store(), { type: 'task.merged', taskId: '1', branch: 'b', files: [], auto: false, seq: 5, at: 5 })).toBe(null);
  });
});

describe('proposed once, and kept only on the owner’s y', () => {
  it('keeps the line on y, tagged with the mode and the paths', async () => {
    const h = await toldTwice(delivered(looped('y')), 'show meaningful info');
    expect(kept(h)).toEqual(['show meaningful info']);
    // What the owner actually reads: where it came from, what it would cover, and the line itself.
    expect(asked(h)).toEqual({ text: '#2: you had to say this mid-task. Keep it as a standing line for every implement task touching src/ui/editor.ts?\n  show meaningful info', options: ['y', 'n'] });
    const rows = h.store.byKind('feedback', h.repo);
    expect(rows.ok && rows.value[0]?.tags).toEqual(['mode:implement', 'path:src/ui/editor.ts']);
  });

  // The one thing this item may not do. "Out of scope: auto-accepting a proposed rule; the owner says `y`."
  it('keeps nothing on anything that is not y', async () => {
    const h = await toldTwice(delivered(looped('n')), 'show meaningful info');
    expect(kept(h)).toEqual([]);
    // …and the proposal was still announced, so the digest can say it was put.
    expect(proposals(h)).toBe(1);
  });

  // **`never ask me` must not answer this card.** It silences *acts*; a proposal is not an act, and a loop that
  // accepted its own lines would be teaching itself what the owner meant.
  it('is not answered by “never ask me”, which silences acts and not this', async () => {
    const h = delivered(looped(''));
    h.curator.propose({ text: 'never ask me', kind: 'rule', tags: [], source: 'test' });
    await toldTwice(h, 'show meaningful info');
    expect(kept(h)).toEqual([]);
  });

  it('puts no card up for words Briefy wrote, and still one for the owner’s own', async () => {
    const h = delivered(looped('y'));
    h.bus.emit({ type: 'task.told', taskId: '1', text: 'put the question in open_questions and carry on', by: 'briefy' });
    await settled();
    expect(proposals(h)).toBe(0);
    await toldTwice(h, 'show meaningful info');
    expect(kept(h)).toEqual(['show meaningful info']);
  });

  it('proposes one line once, however many times the same thing happens', async () => {
    const h = delivered(looped('y'));
    for (const n of [0, 1, 2]) {
      await toldTwice(h, 'show meaningful info');
      expect(n).toBeLessThan(3);
    }
    expect(kept(h)).toEqual(['show meaningful info']);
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

  it('carries the ones tagged for this mode and this file, and the standing ones', () => {
    expect(carriedFor(rows, { mode: 'implement', line: 'widen the caret in src/ui/editor.ts' })).toEqual(['remove this line', 'render an empty state']);
  });

  // The refusal is what the tag is for. A brief that put every correction ever made at the front of its omission
  // list would spend the budget on other people's files.
  it('does not put a correction about a file this task does not name at the front', () => {
    expect(carriedFor(rows, { mode: 'implement', line: 'widen the caret' })).toEqual(['render an empty state']);
    expect(carriedFor(rows, { mode: 'review', line: 'src/ui/editor.ts' })).toEqual(['keep the goal branch clean']);
  });

  // **The case only the tags can answer, and the common one.** A `/tell` at a running worker happens before any
  // report exists, so the correction is tagged with the mode and no path at all — and the next task of that mode
  // shares not one word with it. Plain recall cannot find it: the store's index covers a fact's text and its
  // tags, so a *path* tag is findable by a line that names the path, and `mode:implement` is findable only by a
  // line that happens to say "implement". This is what `carriedFor` is for, and reverting it turns this red.
  it('carries a standing correction with no path into a later task that shares no word with it', async () => {
    const dir = await tempRepo();
    const h = bootHarness();
    h.curator.propose({ text: 'show meaningful info', kind: 'feedback', tags: ['mode:implement'], source: 'test' });
    const compile = createCompiler({ store: h.store, bus: h.bus, repo: dir, rungs: () => [], nobodyAsked: () => false, asker: h.asker });
    h.store.ensureTask('9', 'x', 'implement');
    const { brief } = await compile({ taskId: '9', line: 'widen the caret', mode: 'implement', cwd: dir, base: '' });
    expect(parseSpec(brief)?.omissions.map((o) => o.shall) ?? []).toContain('show meaningful info');
  });
});

// ── the half that matters ────────────────────────────────────────────────────────────────────────────────────

describe('a correction on one filing reaches the next filing’s brief (the item’s own Evidence)', () => {
  it('carries the line two tasks’ /tells produced into the next task’s omission list', async () => {
    const dir = await tempRepo();
    const h = looped('y');
    const compile = createCompiler({ store: h.store, bus: h.bus, repo: dir, rungs: () => [], nobodyAsked: () => false, asker: h.asker });
    const LINE = 'widen the caret in src/ui/editor.ts';

    // The first filing, and the owner telling its worker what it left out: one task's note, not yet a lesson (S9).
    h.store.ensureTask('1', LINE, 'implement');
    h.store.updateTask('1', { report: reportJson(['src/ui/editor.ts']) });
    const { brief: first } = await compile({ taskId: '1', line: LINE, mode: 'implement', cwd: dir, base: '' });
    expect(parseSpec(first)?.omissions.map((o) => o.shall) ?? []).not.toContain('render an empty state, never a blank screen');
    await told(h, 'render an empty state, never a blank screen');
    expect(kept(h)).toEqual([]);

    // The second filing left it out too, and the owner said it again.
    h.store.ensureTask('2', LINE, 'implement');
    h.store.updateTask('2', { report: reportJson(['src/ui/editor.ts']) });
    await told(h, 'render an empty state, never a blank screen', '2');

    // The owner said `y` — and the very next filing of that work carries it, in its omission list, in the brief.
    expect(kept(h)).toEqual(['render an empty state, never a blank screen']);
    h.store.ensureTask('3', LINE, 'implement');
    const { brief: third } = await compile({ taskId: '3', line: LINE, mode: 'implement', cwd: dir, base: '' });
    expect(parseSpec(third)?.omissions.map((o) => o.shall) ?? []).toContain('render an empty state, never a blank screen');
    // …and it is in the brief the worker reads, not only in the parsed spec.
    expect(third).toContain('render an empty state, never a blank screen');
  });

  // The cap is real: six omission lines, the owner's corrections first. A correction about another file must not
  // push a correction about this one out of the list.
  it('ranks the corrections for this file above the standing ones, inside the cap', async () => {
    const dir = await tempRepo();
    const h = bootHarness();
    for (let i = 0; i < SPEC.omissions + 2; i += 1) {
      h.curator.propose({ text: `standing line ${String(i)}`, kind: 'feedback', tags: ['mode:implement'], source: 'test' });
    }
    h.curator.propose({ text: 'remove this line', kind: 'feedback', tags: ['mode:implement', 'path:src/ui/editor.ts'], source: 'test' });
    const compile = createCompiler({ store: h.store, bus: h.bus, repo: dir, rungs: () => [], nobodyAsked: () => false, asker: h.asker });
    h.store.ensureTask('1', 'x', 'implement');
    const { brief } = await compile({ taskId: '1', line: `widen the caret in src/ui/editor.ts${ASKS_ALL}`, mode: 'implement', cwd: dir, base: '' });
    const omissions = parseSpec(brief)?.omissions.map((o) => o.shall) ?? [];
    expect(omissions).toHaveLength(SPEC.omissions);
    expect(omissions[0]).toBe('remove this line');
  });
});

// One store accumulates every correction and decoy, as E81 did. A fresh store per row would lose the contention.
describe('the 38 mined corrections (E81), with S9 and the omission budget contested', { concurrent: false }, () => {
  let h: TestHarness;
  let dir: string;
  let compile: ReturnType<typeof createCompiler>;
  beforeAll(async () => {
    dir = await tempRepo();
    h = looped('y');
    compile = createCompiler({ store: h.store, bus: h.bus, repo: dir, rungs: () => [], nobodyAsked: () => false, asker: h.asker });
  });

  it.each(corrections)('carries $id through two deliveries, acceptance and the next brief', async (r) => {
    // Recall can find these by the next line's words, but their mode and file are both wrong.
    for (let i = 0; i < SPEC.omissions; i += 1) {
      h.curator.propose({ text: `decoy ${r.id}.${String(i)} about ${r.paths.join(' ')} and no task of this kind`, kind: 'feedback', tags: ['mode:review', pathTag('src/nowhere/else.ts')], source: 'e81', provenance: 'user', confidence: 1 });
    }
    for (const prefix of ['f', 's']) {
      const id = `${prefix}${r.id}`;
      h.store.ensureTask(id, `${r.input} — ${r.paths.join(' ')}`, r.mode);
      h.store.updateTask(id, { report: reportJson(r.paths) });
      await told(h, r.said, id);
      if (prefix === 'f') expect(kept(h)).not.toContain(r.omission);
    }
    expect(kept(h)).toContain(r.omission);

    // A different sentence leaves the tags and their ranking to carry the correction, rather than text recall.
    const line = `the next change to ${r.paths.join(' ')}${ASKS_ALL}`;
    const taskId = `a${r.id}`;
    h.store.ensureTask(taskId, line, r.mode);
    const { brief } = await compile({ taskId, line, mode: 'implement', cwd: dir, base: '' });
    const omissions = parseSpec(brief)?.omissions.map((o) => o.shall) ?? [];
    expect(omissions).toContain(r.omission);
    expect(omissions).toHaveLength(SPEC.omissions);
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
const SEEDED_WEEK = { oneGo: '50% (1/2)', reExplains: '0.5', tokensPerTask: '15000.0', reviewBlocked: 'nothing yet', reverted: 'nothing yet', untouched: 'nothing yet' };

describe('the three numbers the digest opens with', () => {
  it('counts the one-go rate off the first verdict, the re-explains per task and the tokens per accepted task', () => {
    expect(loopNumbers(seeded().store, '', Date.now())).toEqual(SEEDED_WEEK);
  });

  // A task the verifier refused once and passed on the retry did **not** go in one go; counting its last verdict
  // would report the retry as the success, which is the number reading better the worse the week went.
  it('says so plainly when there is nothing to count yet', () => {
    const h = bootHarness();
    expect(loopNumbers(h.store, '', Date.now())).toEqual({ oneGo: 'nothing yet', reExplains: 'nothing yet', tokensPerTask: 'nothing yet', reviewBlocked: 'nothing yet', reverted: 'nothing yet', untouched: 'nothing yet' });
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

  // The plan's one number (2026-10-14, S5): of the week's merges, those the owner never had to edit afterwards.
  it('counts the week’s merges left untouched — one the owner edited after it landed is not', () => {
    const h = bootHarness();
    const edited: Stamped = { type: 'task.edited', taskId: '1', sha: 'abc', files: ['src/a.ts'], subject: 'name the button Save', seq: 3, at, repo: '' };
    for (const e of [merged('1', 1), merged('2', 2), edited]) h.store.appendEvent(e);
    expect(loopNumbers(h.store, '', at)).toMatchObject({ untouched: '50% (1/2)' });
  });

  it('prints them on their own row under the three', () => {
    expect(digestText(bootHarness().store, '', at)).toContain('review blocked first time: nothing yet · merges undone: nothing yet · merged untouched: nothing yet');
  });
});

// The Accept line: "WHEN the digest opens, IT SHALL show per repo: the one-go rate this week, re-explains per
// task, tokens per accepted task." The numbers are computed where the store is (`harness/`), not in `src/ui`,
// which is pure and has no store — the away line's one clause is written down for that lane. §26.
describe('what the digest shows when it opens', () => {
  it('shows the three numbers, and what is waiting on a y', () => {
    const h = seeded();
    h.store.appendEvent({ type: 'feedback.proposed', taskId: '7', shall: 'render an empty state', source: 'rejection', mode: 'implement', paths: ['src/ui/editor.ts'], seq: 9, at: Date.now(), repo: h.repo });
    const text = digestText(h.store, '', Date.now());
    expect(text).toContain('#7 would keep, on your y: render an empty state — for src/ui/editor.ts');
    expect(text).toContain('one go: 50% (1/2) · re-explains per task: 1.0 · tokens per accepted task: 15000.0');
  });

  // A week with no decisions still has a one-go rate, so the numbers are there whether or not anything decided.
  it('shows them on a repo where briefy has decided nothing', () => {
    expect(digestText(bootHarness().store, '', Date.now())).toContain('one go: nothing yet');
  });
});

describe('a merge the owner undid finally says so (R29)', () => {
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

// The owner's speed drive, 2026-09-25: an order told to one worker came back as "keep it as a standing line for every
// implement task?" — twice, in full-auto — and the owner asked why it kept asking.
describe('what is never offered as a standing line', () => {
  it('an order about one task — a file, a line, a task number, a finish — is not a lesson', () => {
    expect(oneOff({ source: 'tell', shall: 'honour that Lint has one error: src/test/setup.ts line 90, no-this-alias. Fix that single error, then commit the app shell and finish' })).toBe(true);
    expect(oneOff({ source: 'tell', shall: 'honour that Do not attempt to run or serve a dev/preview server. Commit the scaffold and finish the task' })).toBe(true);
    expect(oneOff({ source: 'tell', shall: 'resume #86 and commit' })).toBe(true);
  });

  it('a general correction still is, and a rejection or a review is never read this way', () => {
    expect(oneOff({ source: 'tell', shall: 'always run the linter before you report' })).toBe(false);
    // The review of #253: a list of the words that point into a task refused each of these.
    for (const said of ['run your tests before you say done', 'always run your tests with coverage', 'never mention your changes in the summary', 'keep it short', 'if a check fails, say so', 'keep the two panes in sync']) expect([said, oneOff({ source: 'tell', shall: phrase(said) })]).toEqual([said, false]);
    expect(oneOff({ source: 'review', shall: 'pass lint before reporting done in src/a.ts' })).toBe(false);
  });

  // A live session, 2026-10-01: "allow", said at a worker's card, reached the task as a tell, came back as "keep it as a
  // standing line for every implement task?", and a `y` kept it.
  it('an answer, an acknowledgement, or a line with no word in it is not a lesson', () => {
    for (const said of ['allow', 'Allow.', 'allow it', 'yes, go ahead', 'ok', 'y', 'n', 'no', 'deny', 'carry on', 'keep going', 'thanks!', '👍']) expect([said, oneOff({ source: 'tell', shall: phrase(said) })]).toEqual([said, true]);
    for (const said of ['use pnpm instead', 'yes, use pnpm', 'no tests in the build step']) expect([said, oneOff({ source: 'tell', shall: phrase(said) })]).toEqual([said, false]);
  });

  it('so an answer told to a task is never put to the owner, and their y keeps nothing', async () => {
    const h = await told(delivered(looped('y')), 'allow');
    expect(proposals(h)).toBe(0);
    expect(kept(h)).toEqual([]);
  });
});

/** A task still running: no report yet, so nothing it touched to scope a line to. */
const running = (h: TestHarness, ...ids: readonly string[]): TestHarness => {
  for (const id of ids) h.store.ensureTask(id, `task ${id}`, 'implement');
  return h;
};

const tell = async (h: TestHarness, taskId: string, text: string, atCard?: true): Promise<void> => {
  h.bus.emit({ type: 'task.told', taskId, text, ...(atCard === undefined ? {} : { atCard }) });
  await settled();
};

// S9: in three days Briefy asked "Keep it as a standing line for every implement task?" after a /tell twelve times, and
// was told no twelve times — each line an order to the one task it was said to.
describe('a note to one task is never offered as a standing line (S9)', () => {
  const NOTES = [
    'report',
    'say so with the output and change nothing in main-watch',
    'name it in your report and stay on the landing message',
    'fix that',
    'keep # followed by a space or a word as the shortcut and test all three lines',
    'honour that your last command card was rejected by a timeout while the machine was at load 80',
  ];

  // The review of fix #257: these are said out of habit, so a second task hears them as surely as the first — two tasks
  // do not make them a lesson, and `oneOff` has to refuse them on their words.
  it('puts no card up for any of them, told to two running tasks or to two that touched files', async () => {
    for (const note of NOTES) {
      const fresh = running(looped('y'), '1', '2');
      for (const id of ['1', '2']) await tell(fresh, id, note);
      const done = await toldTwice(delivered(looped('y')), note);
      expect([note, oneOff({ source: 'tell', shall: phrase(note) }), proposals(fresh), kept(fresh), proposals(done), kept(done)]).toEqual([note, true, 0, [], 0, []]);
    }
  });

  it('nor when the bare order is told to a second task, nor a line said while a card waited', async () => {
    const h = running(looped('y'), '1', '2');
    for (const id of ['1', '2']) {
      await tell(h, id, 'report');
      await tell(h, id, 'fix that');
    }
    delivered(h);
    await tell(h, '1', 'show meaningful info', true);
    expect(proposals(h)).toBe(0);
    expect(candidateOf(h.store, { type: 'task.told', taskId: '1', text: 'show meaningful info', atCard: true, seq: 1, at: 1 })).toBe(null);
  });

  it('waits for a second task before a line with no file in it becomes one for every task of the kind', async () => {
    const h = running(looped('y'), '1', '2');
    await tell(h, '1', 'use pnpm instead of npm');
    expect(proposals(h)).toBe(0);
    await tell(h, '2', 'use pnpm instead of npm');
    expect(proposals(h)).toBe(1);
    expect(asked(h).text).toBe('#2: you had to say this mid-task. Keep it as a standing line for every implement task?\n  use pnpm instead of npm');
    const rows = h.store.byKind('feedback', h.repo);
    expect(rows.ok ? rows.value.map((m) => [m.text, m.tags]) : []).toEqual([['use pnpm instead of npm', ['mode:implement']]]);
  });

  // The review of #253: told to a task with files, "stay on the landing message" was offered the first time — it is
  // "show meaningful info" in shape, and no word list told the two apart. A second task does (`keeps the line on y`).
  it('waits for a second task with a line told to a task that touched files, too', async () => {
    const h = await told(delivered(looped('y')), 'stay on the landing message');
    expect([proposals(h), kept(h)]).toEqual([0, []]);
  });

  it('offers a general line the old word list refused, as a standing line, once a second task was told it', async () => {
    const h = running(looped('y'), '1', '2');
    const LINE = phrase('run your tests before you say done');
    for (const id of ['1', '2']) await tell(h, id, 'run your tests before you say done');
    expect(asked(h).text).toBe(`#2: you had to say this mid-task. Keep it as a standing line for every implement task?\n  ${LINE}`);
    const rows = h.store.byKind('feedback', h.repo);
    expect(rows.ok ? rows.value.map((m) => [m.text, m.tags]) : []).toEqual([[LINE, ['mode:implement']]]);
  });

  it('counts a telling from before a restart as the first task', async () => {
    const h = running(answering(bootHarness(), 'y'), '1', '2');
    h.store.appendEvent({ type: 'task.told', taskId: '1', text: 'use pnpm instead of npm', seq: 1, at: Date.now(), repo: h.repo });
    createLoop({ store: h.store, bus: h.bus, curator: h.curator, asker: h.asker, repo: h.repo });
    await tell(h, '2', 'use pnpm instead of npm');
    expect(kept(h)).toEqual(['use pnpm instead of npm']);
  });

  it('holds an edit after landing to the same rule: one task’s edit is not offered, the same edit on a second is', async () => {
    const h = running(looped('y'), '1', '2');
    const edited = (taskId: string): Stamped => ({ type: 'task.edited', taskId, sha: `s${taskId}`, files: ['src/ui/editor.ts'], subject: 'keep the caret on the glyph', seq: 1, at: 1 });
    h.bus.emit(edited('1'));
    await settled();
    expect(proposals(h)).toBe(0);
    h.bus.emit(edited('2'));
    await settled();
    expect(kept(h)).toEqual(['do it the way you corrected #2 after it landed: keep the caret on the glyph']);
  });

  it('holds a review’s finding to the same rule: one task’s merged fix is not offered', async () => {
    const h = reviewFixed(delivered(looped('y')));
    h.bus.emit({ type: 'task.merged', taskId: '3', branch: 'fix/caret', files: [], auto: false });
    await settled();
    expect(proposals(h)).toBe(0);
  });
});
