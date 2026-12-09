// What the digest says a tester's tests proved (P10, §25.79 row 1): two facts, each off the event that established
// it — `task.tested` for who wrote them and what they did at the tester's tip, and the verifier's own sentence for
// what the builder did to them — and nothing the digest makes up between the two.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../core/events.js';
import type { Store } from '../memory/store.js';
import { lastUndo } from '../core/undo.js';
import { digestBody, digestText, testsOf } from './digest.js';
import { reportOf } from './results.js';
import { bootHarness, tasksSeenAs } from './fixture.js';
import { heldByTheDay, pastTheDay } from './park.js';
import { pausedOutcome } from './legs.js';
import { TESTS_KEPT } from '../core/words.js';
import { BUDGET } from '../core/budgets.js';
import { fakeDone, preparedDone } from './completion-fixture.js';

const KEPT = '1 test file the tester committed before the build, none edited: sub.test.mjs';

const tested = (taskId: string, o: { readonly red: boolean; readonly seq: number; readonly independent?: false }): Stamped => ({ type: 'task.tested', taskId, by: 'codex:m-test', files: ['sub.test.mjs'], red: o.red, evidence: '', independent: o.independent ?? true, seq: o.seq, at: 0, repo: '' });
const verified = (taskId: string, o: { readonly ok: boolean; readonly evidence: string; readonly seq: number }): Stamped => ({ type: 'task.verified', taskId, passed: o.ok, checks: [{ name: TESTS_KEPT, ok: o.ok, evidence: o.evidence, rule: '' }], seq: o.seq, at: 0, repo: '' });

/** A store holding these events. */
const storeOf = (events: readonly Stamped[]): ReturnType<typeof bootHarness>['store'] => {
  const { store } = bootHarness();
  for (const e of events) store.appendEvent(e);
  return store;
};

const digestOf = (events: readonly Stamped[]): string => digestText(storeOf(events), '', Date.now());

describe('what the tester’s tests proved, in the digest', () => {
  it('names the model, that they failed before the build, and the verifier’s sentence on the newest verdict', () => {
    const text = digestOf([tested('4', { red: true, seq: 1 }), verified('4', { ok: false, evidence: 'the builder edited sub.test.mjs — change the code, not the tests', seq: 2 }), verified('4', { ok: true, evidence: KEPT, seq: 3 })]);
    expect(text).toContain(`#4 tested first by codex:m-test, failing before the build · ${KEPT}`);
    expect(text).not.toContain('the builder edited');
  });

  it('says tests that already passed bound nothing, and a build not judged yet is not borrowed a verdict', () => {
    const text = digestOf([tested('5', { red: false, seq: 1 }), tested('6', { red: true, seq: 2 })]);
    expect(text).toContain('#5 tested first by codex:m-test, already passing before the build — they bound nothing new');
    expect(text).toContain('#6 tested first by codex:m-test, failing before the build · sub.test.mjs — the build is not verified yet');
  });

  // R20 pass 8, filed: a one-model family or `/role tester` puts the tester on the builder's own model, and
  // "tested first by" read as a second mind all the same.
  it('says tests written on the builder’s own model are not independent, and says nothing of the kind otherwise', () => {
    const text = digestOf([tested('8', { red: true, seq: 1, independent: false }), tested('9', { red: true, seq: 2 })]);
    expect(text).toContain('#8 tested first by codex:m-test, the model that builds it — not independent — failing before the build');
    expect(text).toContain('#9 tested first by codex:m-test, failing before the build');
  });

  it('says nothing about tests on a repo where no tester wrote any', () => {
    expect(digestOf([verified('7', { ok: true, evidence: KEPT, seq: 1 })])).not.toContain('tested first');
  });
});

// Filed by p10-follow: the done line and `/decisions` named the tester, and `/report` — where a reader goes for the
// whole of a task — did not.
describe('what the tester’s tests proved, in a task’s report', () => {
  it('is the digest’s own line for that task, alone and in the daemon’s report text', () => {
    const store = storeOf([tested('4', { red: true, seq: 1 }), verified('4', { ok: true, evidence: KEPT, seq: 2 }), tested('5', { red: false, seq: 3 })]);
    expect(testsOf(store, '4')).toBe(`tested first by codex:m-test, failing before the build · ${KEPT}`);
    expect(testsOf(store, '7')).toBe('');
    store.ensureTask('4', 'add subtract', 'implement');
    expect(fakeDone(store, '4', { report: JSON.stringify({ kind: 'report', summary: 'Added subtract.', confidence: 0.9, changes: [], decisions: [], findings: [], lessons: [], open_questions: [], done_when: [] }) }).ok).toBe(true);
    const said = reportOf(store, '4');
    expect(said.ok ? said.value : said.error).toContain(`tests:\n  tested first by codex:m-test, failing before the build · ${KEPT}`);
  });

  // S80: a review that left its confidence out printed `confidence 0.5`, a number nobody said.
  it('says confidence unknown where the report left it out, and the number where it said one', () => {
    const store = storeOf([]);
    store.ensureTask('4', 'review #3', 'review');
    expect(fakeDone(store, '4', { report: JSON.stringify({ kind: 'report', summary: 'Nothing found.', findings: [] }) }).ok).toBe(true);
    store.ensureTask('5', 'review #3', 'review');
    expect(fakeDone(store, '5', { report: JSON.stringify({ kind: 'report', summary: 'Nothing found.', confidence: 0.9 }) }).ok).toBe(true);
    const [left, said] = [reportOf(store, '4'), reportOf(store, '5')].map((r) => (r.ok ? r.value.split('\n')[0] : r.error));
    expect(left).toMatch(/ · confidence unknown$/u);
    expect(said).toMatch(/ · confidence 0\.9$/u);
  });

  // 2026-09-25 (heavy workspaces): both reads took the repo's newest verdicts and kept this task's, so a busy crew's
  // verdicts pushed an older task's out — its report lost its tests, and the digest called it not judged yet.
  it('keeps a task’s own tests and verdict, however many verdicts the rest of the crew had since', () => {
    const crew = Array.from({ length: 2100 }, (_, i) => verified(String(100 + i), { ok: true, evidence: 'another task', seq: 3 + i }));
    const store = storeOf([tested('4', { red: true, seq: 1 }), verified('4', { ok: true, evidence: KEPT, seq: 2 }), ...crew]);
    expect(testsOf(store, '4')).toBe(`tested first by codex:m-test, failing before the build · ${KEPT}`);
    expect(digestText(store, '', Date.now())).toContain(`#4 tested first by codex:m-test, failing before the build · ${KEPT}`);
  });

  // S7 (the plan's second review): where the task's time went, part by part, read off its own events by `/report N`.
  it('says where the task’s time went, each part off its own events', () => {
    const T0 = Date.parse('2026-11-10T09:00:00Z');
    const at = (s: number): number => T0 + s * 1000;
    const own = (e: Record<string, unknown>, o: { readonly seq: number; readonly s: number }): Stamped => asStamped({ taskId: '4', ...e }, { seq: o.seq, at: at(o.s), repo: '' });
    const store = storeOf([
      own({ type: 'task.created', brief: 'add subtract' }, { seq: 1, s: 0 }),
      own({ type: 'task.started', workerId: 'w1', adapter: 'test', cwd: '/w', rulesHash: '', cardHash: '' }, { seq: 2, s: 5 }),
      own({ type: 'worker.tool', workerId: 'w1', name: 'Bash', input: {}, parent: null }, { seq: 3, s: 12 }),
      own({ type: 'task.verifying', checks: ['test'] }, { seq: 4, s: 200 }),
      own({ type: 'task.verified', passed: true, checks: [] }, { seq: 5, s: 260 }),
    ]);
    store.ensureTask('4', 'add subtract', 'implement');
    expect(preparedDone(store, '4', { report: JSON.stringify({ kind: 'report', summary: 'Added subtract.', confidence: 0.9, changes: [], decisions: [], findings: [], lessons: [], open_questions: [], done_when: [] }) })(at(262)).ok).toBe(true);
    const said = reportOf(store, '4');
    expect(said.ok ? said.value : said.error).toContain('time:\n  4m22s from its filing to its last ending\n  queued for a slot 0m00s · to its first action 0m12s · worker 3m08s · review 0m00s · checks 1m00s · waiting on you 0m00s · unattributed 0m02s\n\nusage:');
  });
});

const HOUR_MS = 3_600_000;

/** A decision as a gate writes it, `hours` before now. */
const decided = (taskId: string, o: { readonly what: string; readonly lift: string; readonly seq: number; readonly hours: number }): Stamped => ({ type: 'supervisor.decided', taskId, what: o.what, outcome: o.lift === '' ? 'allowed' : 'parked', rule: o.lift === '' ? 'never ask me' : '', lift: o.lift, until: 0, routine: false, seq: o.seq, at: Date.now() - o.hours * HOUR_MS, repo: '' });

/** The park the day's ceiling wrote on `taskId`, as `gate.ts` words it. */
const dayPark = (taskId: string, o: { readonly seq: number; readonly hours: number }): Stamped => decided(taskId, { what: pastTheDay('$1.00 spent today, of a $0.1 daily ceiling'), lift: 'spend up to $2 a day', ...o });

/** More decisions on another task, just now, than the digest's window reads back. */
const aBusyHour = (from: number): readonly Stamped[] => Array.from({ length: 50 }, (_, i) => decided('9', { what: `ran check ${String(i)}`, lift: '', seq: from + i, hours: 0 }));

describe('the digest’s reversal promises', () => {
  it('ranks a same-rule push above a real merge inverse and a park (E86, B4)', () => {
    const rule = 'never ask me';
    const push = decided('3', { what: 'pushed to origin', lift: '', seq: 23, hours: 0 });
    const park = { ...decided('3', { what: 'would have sent API_KEY out of the jail', lift: 'API_KEY may be read', seq: 21, hours: 0 }), rule };
    const merge: Stamped = { type: 'task.merged', taskId: '3', branch: 'briefy/3', files: ['src/a.ts'], auto: true, seq: 22, at: push.at, repo: '' };
    const body = digestBody([park, merge, push]);
    expect(body).toEqual([
      '#3 decided: pushed to origin — your rule: never ask me',
      '#3 merged briefy/3 on its own — nothing was asked  ^Z',
      '#3 parked: would have sent API_KEY out of the jail — “API_KEY may be read” lets it through',
    ]);
    expect(lastUndo([merge])).toEqual({
      kind: 'call', method: 'task.revert', params: { taskId: '3' }, says: 'undo the merge of #3',
      confirm: 'Undo the merge of #3? A revert commit is added to your branch; nothing is rewritten.',
    });
    expect([park, push].map((e) => lastUndo([e]))).toEqual([
      { kind: 'none', says: 'nothing to undo' },
      { kind: 'none', says: 'nothing to undo' },
    ]);
    const edits = Array.from({ length: 20 }, (_, i) => ({
      ...decided('3', { what: `wrote src/a${String(i)}.ts`, lift: '', seq: i + 1, hours: 0 }), routine: true,
    }));
    expect(digestBody([...edits, push])).toEqual([body[0], '20 routine decisions under “never ask me”']);
  });
});

/** The row the runner pauses a spawn the day refused with (S115), and the failed `held: ` row it left before: a store
 *  keeps that one until its `/resume`, so #1 is held the old way and every other id the new. */
const HELD_ROW = { state: 'paused', summary: pausedOutcome(heldByTheDay('$1.00 spent today, of a $0.1 daily ceiling', 'spend up to $2 a day')) } as const;
const HELD_BEFORE = { state: 'failed', summary: 'held: $1.00 spent today, of a $0.1 daily ceiling — /resume tomorrow' } as const;

/** A store whose `held` rows read as the runner leaves a spawn the day refused, the last of them written to last: a
 *  `/drop`'s reclaim, or the sweep of a dropped goal's tasks, writes to a held row whatever park holds it. */
const heldRows = (events: readonly Stamped[], held: readonly string[]): Pick<Store, 'recent' | 'tasks' | 'events' | 'usage'> => {
  const store = storeOf(events);
  for (const id of held) {
    store.ensureTask(id, 'do a thing', 'implement');
    store.updateTask(id, id === '1' ? HELD_BEFORE : HELD_ROW);
  }
  const last = held.at(-1);
  return tasksSeenAs(store, (r) => (r.id === last ? { ...r, updatedAt: r.updatedAt + HOUR_MS } : r));
};

/** #1 held thirty hours ago, #3 five and #2 two, all out of the window: #2's row filed first and #1's written to last. */
const threeHolds = (): string[] => {
  const parks = [dayPark('1', { seq: 1, hours: 30 }), dayPark('3', { seq: 2, hours: 5 }), dayPark('2', { seq: 3, hours: 2 })];
  return digestText(heldRows([...parks, ...aBusyHour(parks.length + 1)], ['2', '3', '1']), '', Date.now()).split('\n');
};

describe('the day’s parks that still hold tasks, in the digest', () => {
  // R20 re-review of the held-park hoist, must-fix 1: the newest held **row** was read for its park, so a reclaim that
  // wrote to an older held row put its lapsed park in front and said nothing of the one that stands. Nor is the order
  // rows were filed in the order the parks happened.
  it('hoists the newest park that stands across every held row, not the park of the row written to last', () => {
    expect(threeHolds()[0]).toBe('#2 parked: would have started a worker past $1.00 spent today, of a $0.1 daily ceiling — “spend up to $2 a day” lets it through');
  });

  // R20 re-review of the held-park hoist, must-fix 2: a park a day old was dropped with the window, and its task waits
  // on a `/resume` all the same. It is listed with the rest, in words that no longer say the day is today.
  it('lists a park older than a day that still holds its task, without saying its spend is today’s', () => {
    const older = threeHolds().filter((line) => line.startsWith('#1 '));
    expect(older).toEqual(['#1 parked: would have started a worker past that day’s ceiling, 1 day ago — “spend up to $2 a day” lets it through']);
  });

  // R20 re-review of 641c05f, must-fix: only a `/resume` clears a held row — `/drop` takes the checkout, a goal's stop
  // skips failed rows — so a dropped goal of twenty held tasks put twenty old holds in every digest after it, for ever.
  it('names only the newest old holds and folds the rest into one clause', () => {
    const over = 3;
    const ids = Array.from({ length: BUDGET.heldListed + over }, (_, i) => String(i + 1));
    const parks = ids.map((id, i) => dayPark(id, { seq: i + 1, hours: 48 + ids.length - i }));
    const lines = digestText(heldRows([...parks, ...aBusyHour(parks.length + 1)], ids), '', Date.now()).split('\n');
    const named = lines.filter((line) => line.includes('that day’s ceiling'));
    expect(named.map((line) => line.split(' ')[0]).toSorted()).toEqual(ids.slice(-BUDGET.heldListed).map((id) => `#${id}`));
    expect(lines).toContain(`${String(over)} more tasks still held by a day’s ceiling · /resume each`);
  });
});
