// `/decisions`: what Briefy decided for you, and the report's own confidence line.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../core/events.js';
import type { Store } from '../memory/store.js';
import { lastUndo, UNDO_TAIL } from '../core/undo.js';
import { digestBody, digestText } from './digest.js';
import { decisionLine } from '../core/digest-lines.js';
import { reportOf } from './results.js';
import { bootHarness, tasksSeenAs } from './fixture.js';
import { heldByTheDay, pastTheDay } from './park.js';
import { pausedOutcome } from './legs.js';
import { BUDGET } from '../core/budgets.js';
import { fakeDone, preparedDone } from './completion-fixture.js';

/** A store holding these events. */
const storeOf = (events: readonly Stamped[]): ReturnType<typeof bootHarness>['store'] => {
  const { store } = bootHarness();
  for (const e of events) store.appendEvent(e);
  return store;
};

describe('a task’s report', () => {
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

  it('says the door its task was filed through and whose words its done-when and limits are, and says so where none was kept', () => {
    const store = storeOf([]);
    const report = JSON.stringify({ kind: 'report', summary: 'Added subtract.', confidence: 0.9 });
    // Both briefs carry a done-when: whose it is, is the row's door, never the words.
    const brief = 'add subtract\nDone when: subtract(3, 1) is 2';
    expect([store.ensureTask('4', brief, 'implement', { kind: 'delegated', ref: 't7' }).ok, fakeDone(store, '4', { report }).ok]).toEqual([true, true]);
    expect([store.ensureTask('5', brief, 'implement', { kind: 'typed', ref: 't8' }).ok, fakeDone(store, '5', { report }).ok]).toEqual([true, true]);
    expect([store.ensureTask('6', brief, 'implement').ok, fakeDone(store, '6', { report }).ok]).toEqual([true, true]);
    const filed = ['4', '5', '6'].map((id) => { const said = reportOf(store, id); return (said.ok ? said.value : said.error).split('\nfiled:\n')[1]?.split('\n')[0]; });
    expect(filed).toEqual([
      '  filed by the chat, from the line it answered (t7) · its done-when and limits are the chat’s, not yours',
      '  filed by your own line (t8) · its done-when and limits are yours',
      '  filed before Briefy kept where work comes from: its origin, and whose words its done-when and limits are, are unknown',
    ]);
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

/** A decision as a gate wrote it, `hours` before now — read back from the store, so the `rule` one stored before
 *  rules were text names is parsed as it would be. */
const decided = (taskId: string, o: { readonly what: string; readonly lift: string; readonly seq: number; readonly hours: number; readonly rule?: string }): Stamped =>
  asStamped({ type: 'supervisor.decided', taskId, what: o.what, outcome: o.lift === '' ? 'allowed' : 'parked', rule: o.rule ?? '', lift: o.lift, until: 0 }, { seq: o.seq, at: Date.now() - o.hours * HOUR_MS, repo: '' });

/** The park the day's ceiling wrote on `taskId`, as `gate.ts` words it. */
const dayPark = (taskId: string, o: { readonly seq: number; readonly hours: number }): Stamped => decided(taskId, { what: pastTheDay('$1.00 spent in the last 24 hours, of a $0.1 daily ceiling'), lift: 'spend up to $2 a day', ...o });

/** More decisions on another task, just now, than the digest's window reads back. */
const aBusyHour = (from: number): readonly Stamped[] => Array.from({ length: 50 }, (_, i) => decided('9', { what: `ran check ${String(i)}`, lift: '', seq: from + i, hours: 0 }));

describe('the digest’s reversal promises', () => {
  // Stored before rules were text, a decision names the rule then read; it prints as plainly as one stored since.
  it('ranks a push above a real merge inverse and a park, and prints none by a rule from before (E86, B4)', () => {
    const rule = 'never ask me';
    const push = decided('3', { what: 'pushed to origin', lift: '', seq: 23, hours: 0, rule });
    const park = decided('3', { what: 'would have sent API_KEY out of the jail', lift: 'API_KEY may be read', seq: 21, hours: 0, rule });
    const merge: Stamped = { type: 'task.merged', taskId: '3', branch: 'briefy/3', files: ['src/a.ts'], auto: true, seq: 22, at: push.at, repo: '' };
    const body = digestBody([park, merge, push]);
    expect(body).toEqual([
      '#3 decided: pushed to origin',
      '#3 merged briefy/3 on its own — nothing was asked  ^Z',
      '#3 parked: would have sent API_KEY out of the jail — “API_KEY may be read” lets it through',
    ]);
    expect(lastUndo([merge])).toEqual({
      kind: 'call', method: 'task.revert', params: { taskId: '3' }, says: 'undo the merge of #3',
      confirm: 'Undo the merge of #3? What it landed is reverted on top of your branch; nothing is rewritten.',
    });
    expect([park, push].map((e) => lastUndo([e]))).toEqual([
      { kind: 'none', says: 'nothing to undo' },
      { kind: 'none', says: 'nothing to undo' },
    ]);
  });
});

/** The row the runner pauses a spawn the day refused with (S115), and the failed `held: ` row it left before: a store
 *  keeps that one until its `/resume`, so #1 is held the old way and every other id the new. */
const HELD_ROW = { state: 'paused', summary: pausedOutcome(heldByTheDay('$1.00 spent in the last 24 hours, of a $0.1 daily ceiling', 'spend up to $2 a day')) } as const;
const HELD_BEFORE = { state: 'failed', summary: 'held: $1.00 spent today, of a $0.1 daily ceiling — /resume tomorrow' } as const;

/** A store whose `held` rows read as the runner leaves a spawn the day refused, the last of them written to last: a
 *  `/drop`'s reclaim, or the sweep of a dropped goal's tasks, writes to a held row whatever park holds it. */
const heldRows = (events: readonly Stamped[], held: readonly string[]): Pick<Store, 'recent' | 'decidedCount' | 'parksWaiting' | 'tasks' | 'events' | 'usage'> => {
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
    expect(threeHolds()[0]).toBe('#2 parked: would have started a worker past $1.00 spent in the last 24 hours, of a $0.1 daily ceiling — “spend up to $2 a day” lets it through');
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

// What fills the window the digest reads never hides what it promises: a PR's step and a held task's park.
describe('the digest past a busy window', () => {
  const alerts = (taskId: string, from: number, n: number): readonly Stamped[] =>
    Array.from({ length: n }, (_, i) => asStamped({ type: 'task.alert', taskId, kind: 'no-start', detail: 'waits on a slot' }, { seq: from + i, at: Date.now(), repo: '' }));

  it('says a PR’s step behind two hundred other alerts and a window of decisions', () => {
    const step = asStamped({ type: 'task.alert', taskId: '5', kind: 'pr', detail: 'opened PR #3' }, { seq: 1, at: Date.now(), repo: '' });
    expect(digestText(storeOf([step, ...alerts('6', 2, 200), ...aBusyHour(202)]), '', Date.now()).split('\n')).toContain('#5 opened PR #3');
  });

  it('finds a held task’s park behind more of its own alerts than it reads of its log', () => {
    const lines = digestText(heldRows([dayPark('2', { seq: 1, hours: 2 }), ...alerts('2', 2, 9), ...aBusyHour(11)], ['2']), '', Date.now()).split('\n');
    expect(lines[0]).toBe('#2 parked: would have started a worker past $1.00 spent in the last 24 hours, of a $0.1 daily ceiling — “spend up to $2 a day” lets it through');
  });
});

describe('a decision line', () => {
  it('says nothing about an event that is not a decision', () => {
    expect(decisionLine({ type: 'task.failed', taskId: '1', message: 'x', seq: 1, at: 1 })).toBeNull();
  });
});

describe('the digest’s count and what it leaves out', () => {
  const allowed = (from: number, n: number, repo = ''): readonly Stamped[] =>
    Array.from({ length: n }, (_, i) => asStamped({ type: 'supervisor.decided', taskId: '9', what: `ran check ${String(from + i)}`, outcome: 'allowed', lift: '', until: 0 }, { seq: from + i, at: Date.now(), repo }));
  const at = (seq: number): { readonly seq: number; readonly at: number; readonly repo: string } => ({ seq, at: Date.now(), repo: '' });
  /** The lines of the digest up to its count, and the count. */
  const read = (events: readonly Stamped[], shown?: number): { readonly lines: readonly string[]; readonly count: string } => {
    const all = digestText(storeOf(events), '', Date.now(), shown === undefined ? {} : { shown }).split('\n'), gap = all.indexOf('');
    return { lines: all.slice(0, gap), count: all[gap + 1] ?? '' };
  };

  it('lists the one decision beside forty PR steps newer than it: the steps have a window of their own', () => {
    const steps = Array.from({ length: 40 }, (_, i) => asStamped({ type: 'task.alert', taskId: '5', kind: 'pr', detail: `step ${String(i + 2)}` }, at(i + 2)));
    const { lines, count } = read([...allowed(1, 1), ...steps]);
    expect([lines.length, lines.filter((line) => /ran check 1\b/u.test(line)).length, count]).toEqual([41, 1, '1 decided · also listed: 40 PR steps']);
  });

  it('shows forty decisions whole, and of forty-one says the oldest is not listed and the number that shows it', () => {
    const whole = read(allowed(1, 40));
    expect([whole.lines.length, whole.count]).toEqual([40, '40 decided']);
    const over = read(allowed(1, 41));
    expect([over.lines.length, over.lines.some((line) => /ran check 1\b/u.test(line)), over.count]).toEqual([40, false, '41 decided · 1 older decision not listed — /decisions 80 shows twice as many']);
    const asked = read(allowed(1, 41), 41);
    expect([asked.lines.length, asked.count]).toEqual([41, '41 decided']);
  });

  it('lists a merge behind thirty-nine allowed acts, and says it is not listed behind forty', () => {
    const merge = asStamped({ type: 'task.merged', taskId: '1', branch: 'briefy/1', files: ['a.ts'], auto: true }, at(1));
    const behind = (n: number): ReturnType<typeof read> => read([merge, ...allowed(2, n)]);
    expect([behind(39).lines.some((line) => line.includes('merged briefy/1 on its own')), behind(39).count]).toEqual([true, '39 decided · also listed: 1 merge']);
    expect([behind(40).lines.some((line) => line.includes('merged briefy/1')), behind(40).count]).toEqual([false, '40 decided · older merges not listed — /decisions 80 shows twice as many']);
  });

  it('meets both limits at once: forty decisions and forty-one PR steps are eighty lines, the oldest step not listed', () => {
    const steps = Array.from({ length: 41 }, (_, i) => asStamped({ type: 'task.alert', taskId: '5', kind: 'pr', detail: `step ${String(i + 41)}` }, at(i + 41)));
    const { lines, count } = read([...allowed(1, 40), ...steps]);
    expect([lines.length, lines.some((line) => line.endsWith('step 41')), count]).toEqual([80, false, '40 decided · also listed: 40 PR steps · older PR steps not listed — /decisions 80 shows twice as many']);
  });

  /** A park on #`taskId` that waits on its lift until `until`. */
  const park = (taskId: string, seq: number, until: number): Stamped =>
    asStamped({ type: 'supervisor.decided', taskId, what: `would have read API_KEY for #${taskId}`, outcome: 'parked', lift: 'API_KEY may be read', until }, at(seq));

  it('says a park whose wait is over as past, and counts it apart, never under an empty count', () => {
    expect(read([park('3', 1, Date.now() - 1)])).toEqual({ lines: ['#3 parked: would have read API_KEY for #3 — “API_KEY may be read” would have let it through'], count: '1 earlier park, no longer waiting' });
  });

  it('counts a park still waiting apart from one whose wait is over, each said as it stands', () => {
    const { lines, count } = read([park('4', 1, Date.now() + HOUR_MS), park('3', 2, Date.now() - 1)]);
    expect(lines.toSorted()).toEqual([
      '#3 parked: would have read API_KEY for #3 — “API_KEY may be read” would have let it through',
      '#4 parked: would have read API_KEY for #4 — “API_KEY may be read” lets it through',
    ]);
    expect(count).toBe('1 parked, each with what lets it through beside it · 1 earlier park, no longer waiting');
  });

  it('counts a question withdrawn and answered again once as decided and once as withdrawn', () => {
    const made = (seq: number): Stamped => asStamped({ type: 'decision.made', taskId: '3', question: 'retry?', answer: 'yes', until: 0, reason: 'safest' }, at(seq));
    const withdrawn = asStamped({ type: 'decision.reversed', taskId: '3', question: 'retry?', withdrawn: 'yes', instead: '' }, at(2));
    const { lines, count } = read([made(1), withdrawn, made(3)]);
    expect([lines.length, count]).toEqual([3, '1 decided · 1 withdrawn']);
    // Ranked as before, the withdrawal first; only the answer that stands says `^Z` takes it back.
    expect(lines).toEqual(['#3 withdrew “yes” on “retry?” — the question is yours again', '#3 answered “retry?”: yes — safest  ^Z', '#3 answered “retry?”: yes — safest']);
  });

  it('marks a merge `^Z` would revert, and not one that was reverted already or lies further back than `^Z` reads', () => {
    const merge = (seq: number): Stamped => asStamped({ type: 'task.merged', taskId: '1', branch: 'briefy/1', files: ['a.ts'], auto: true }, at(seq));
    const reverted = asStamped({ type: 'task.reverted', taskId: '1', branch: 'briefy/1', summary: '' }, at(2));
    const line = '#1 merged briefy/1 on its own — nothing was asked';
    expect(read([merge(1), reverted, merge(3)]).lines).toEqual([`${line}  ^Z`, line]);
    // `^Z` reads the newest UNDO_TAIL events an undo could be about: behind that many others a merge is out of its reach.
    const others = (n: number): readonly Stamped[] => Array.from({ length: n }, (_, i) => asStamped({ type: 'task.reverted', taskId: String(100 + i), branch: 'b', summary: '' }, at(i + 2)));
    expect([read([merge(1), ...others(UNDO_TAIL - 1)]).lines, read([merge(1), ...others(UNDO_TAIL)]).lines]).toEqual([[`${line}  ^Z`], [line]]);
  });

  // `^Z` names a review and goes no further: nothing spends it, so pressed again it names it again.
  it('marks no line behind a review, which `^Z` stops at, and marks a decision made after it', () => {
    const made = (taskId: string, seq: number): Stamped => asStamped({ type: 'decision.made', taskId, question: 'retry?', answer: 'yes', until: 0, reason: 'safest' }, at(seq));
    const review = asStamped({ type: 'task.reviewed', taskId: '7', reviewTaskId: '8', adapter: 'codex', blockers: 0, blocking: 0, fixTaskId: '', findings: [] }, at(2));
    expect(read([made('3', 1), review, made('4', 3)]).lines).toEqual(['#4 answered “retry?”: yes — safest  ^Z', '#3 answered “retry?”: yes — safest']);
  });

  it('counts none of another repo’s decisions', () => {
    expect(read([...allowed(1, 2), ...allowed(3, 5, '/other')]).count).toBe('2 decided');
  });

  it('says a store it cannot read could not be read, and counts nothing', () => {
    const store = storeOf(allowed(1, 2));
    store.close();
    expect(digestText(store, '', Date.now())).toMatch(/^briefy's decisions could not be read \(.+\)$/u);
  });
});
