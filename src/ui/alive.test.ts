// The room is alive (the ratified spec, 2026-09-14): the dock echoes a line the moment it is sent (C2), keeps
// exactly one ticking row per running task that upgrades in place into its digest (C4), and ticks a review's
// row the same way (C5). Reducer and rows, no loop: what changes is which lines exist and what they say.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { LOOK, stamper } from './screen-fixture.js';
import { GLYPH } from '../core/glyphs.js';
import { c } from './paint/model.js';
import { tailRows, transcriptRows } from './conversation.js';
import { liveRowsOf, type LiveFact } from './screens/live-fact.js';
import { emptyWatched } from './screens/live-worker.js';
import { emptyTree, reduceTree } from './tree.js';
import { initial, reduce, reduceClient, type Keyed, type Screen } from './state.js';

/** One event after another, a second apart, as the bus stamps them. */
const ev = stamper();
const text = (s: Screen, o: { readonly live?: (taskId: string) => LiveFact | null; readonly folds?: Readonly<Record<string, boolean>>; readonly width?: number; readonly room?: number } = {}): string =>
  transcriptRows(s, o.width ?? 100, [], { ...LOOK, ...(o.live === undefined ? {} : { live: o.live }), ...(o.folds === undefined ? {} : { folds: o.folds }), ...(o.room === undefined ? {} : { room: o.room }) })
    .map((r) => r.cells.map((cell) => cell.text).join('').trimEnd())
    .join('\n');
const pairs = (s: Screen): readonly Keyed[] => s.lines.filter((l) => l.kind === 'pair');

const FILED: readonly Stamped[] = [
  ev({ type: 'turn.started', turnId: 't1', kind: 'task', input: 'build a small todo app' }),
  ev({ type: 'task.created', taskId: '62', brief: 'build a small todo app', compiled: { task: 'build a small todo app', constraints: [], doneWhen: ['it runs'], mode: 'implement' } }),
  ev({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }),
  ev({ type: 'task.started', taskId: '62', workerId: 'w-62', adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }),
];
const DONE = ev({ type: 'task.done', taskId: '62', summary: 'the todo app runs', confidence: 0.9, workerId: 'w-62', kept: { facts: 1, decisions: 0 }, branch: 'briefy/task-62', firstDone: false, reviewOf: null });
const RUNNING: LiveFact = { verb: 'bash npm test', elapsed: '3m12s', spend: [c('t3', '$0.84')], since: '45s since last event' };

describe('the running-task row (C4)', () => {
  it('is one keyed pair the moment the task starts, and the digest upgrades it in place', () => {
    const started = FILED.reduce(reduce, initial('front'));
    expect(pairs(started).map((l) => (l.kind === 'pair' ? [l.key, l.verb, l.subject] : []))).toEqual([['done:62', '#62', 'build a small todo app']]);
    const at = started.lines.findIndex((l) => l.kind === 'pair');
    const done = reduce(started, DONE);
    // The same row, the same place, now the digest: no new row, no jump.
    expect(pairs(done)).toHaveLength(1);
    expect(done.lines.findIndex((l) => l.kind === 'pair')).toBe(at);
    expect(done.lines[at]).toMatchObject({ key: 'done:62', subject: 'the todo app runs', result: '', right: '' });
  });

  it('ticks as text from the live fact: the verb, both counters and the spend', () => {
    const s = FILED.reduce(reduce, initial('front'));
    expect(text(s, { live: () => RUNNING })).toMatch(/⏺ #62 +build a small todo app +│\n│ {3}⎿ {2}✳ bash npm test · 3m12s · \$0\.84 · 45s since last event/u);
  });

  it('keeps one fact a row and sheds the clock when narrow, and says everything from 60 columns up', () => {
    const s = FILED.reduce(reduce, initial('front'));
    const at = (width: number): string => text(s, { live: () => RUNNING, width });
    expect(at(50)).toMatch(/⎿ {2}✳ bash npm test +│\n│ {6}\$0\.84 +│/u);
    expect(at(50)).not.toContain('3m12s');
    expect(at(50)).not.toContain('since last event');
    for (const width of [80, 120]) expect(at(width)).toContain('✳ bash npm test · 3m12s · $0.84 · 45s since last event');
  });

  it('says `working…` until the worker has said what it is on', () => {
    const s = FILED.reduce(reduce, initial('front'));
    expect(text(s, { live: () => ({ ...RUNNING, verb: 'working…', since: null }) })).toMatch(/⎿ {2}✳ working… · 3m12s · \$0\.84 +│$/mu);
  });

  it('settles once the task has ended: the digest carries no live line', () => {
    const s = reduce(FILED.reduce(reduce, initial('front')), DONE);
    expect(text(s, { live: () => RUNNING })).not.toContain('✳');
    // Its headline alone: never the trace's `verified · kept 1 fact`, nor the keys, which are the `?` overlay's.
    expect(text(s, { live: () => RUNNING })).toMatch(/⏺ #62 +the todo app runs/u);
    expect(text(s, { live: () => RUNNING })).not.toContain('d diff');
    expect(text(s, { live: () => RUNNING })).not.toContain('verified');
  });

  it('a failure upgrades the same row in place', () => {
    const started = FILED.reduce(reduce, initial('front'));
    const failed = reduce(started, ev({ type: 'task.failed', taskId: '62', message: 'the worker gave up' }));
    expect(pairs(failed)).toHaveLength(1);
    expect(failed.lines.find((l) => l.kind === 'pair')).toMatchObject({ key: 'done:62', ink: 'fail', result: 'The worker gave up' });
  });
});

describe('the review row (C5)', () => {
  it('reads the diff, with its own clock, until the verdict replaces it', () => {
    const s = [...FILED, DONE, ev({ type: 'review.priced', taskId: '62', reviewTaskId: '65', ms: 120_000, costUsd: 0, tokens: 12_000 })].reduce(reduce, initial('front'));
    const live = (taskId: string): LiveFact | null => (taskId === '65' ? { ...RUNNING, elapsed: '2m00s' } : null);
    // Inside #62's card since task row 62: one dim row under the task's own, never a block of its own.
    expect(text(s, { live })).toMatch(/⏺ #62 +the todo app runs +│\n(?:.*\n)*│ {6}review · #65 · reading the diff · 2m00s/u);
    expect(text(s, { live })).not.toContain('⏺ review');
    const judged = reduce(s, ev({ type: 'task.reviewed', taskId: '62', reviewTaskId: '65', adapter: 'raw-ollama', blockers: 0, fixTaskId: '', findings: [] }));
    expect(text(judged, { live })).not.toContain('reading the diff');
    expect(text(judged, { live })).toMatch(/ {5}review · #65 · .*no blockers/u);
  });
});

describe('the local echo (C2)', () => {
  it('prints the line the moment it is sent, and the daemon\'s own start does not double it', () => {
    const echoed = reduceClient(initial('front'), { type: 'local.echo', text: 'why is the build slow' });
    expect(text(echoed)).toBe('❯ why is the build slow');
    const confirmed = reduce(echoed, ev({ type: 'turn.started', turnId: 't2', kind: 'chat', input: 'why is the build slow' }));
    expect(confirmed.lines.filter((l) => l.kind === 'you')).toHaveLength(1);
    expect(confirmed.busy).toBe(true);
  });

  it('never echoes a command whose answer has a surface of its own', () => {
    expect(reduceClient(initial('front'), { type: 'local.echo', text: '/why m3' }).lines).toHaveLength(0);
  });

  // A line that waits in the daemon behind another client's turn (row 41): that turn's lines land under its echo, so
  // the echo is no longer the last line when its own `turn.started` comes.
  it('a line that waited behind another client\'s turn is one line, over its own answer', () => {
    const mine = 'why is the build slow';
    const echoed = reduceClient(initial('front'), { type: 'local.echo', text: mine });
    const theirs = [
      ev({ type: 'turn.started', turnId: 't3', kind: 'chat', input: 'what merged today' }),
      ev({ type: 'turn.delta', turnId: 't3', text: 'two branches' }),
      ev({ type: 'turn.done', turnId: 't3', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }),
    ];
    const confirmed = [...theirs, ev({ type: 'turn.started', turnId: 't4', kind: 'chat', input: mine })].reduce(reduce, echoed);
    expect(confirmed.lines.flatMap((l) => (l.kind === 'you' ? [l.text] : []))).toEqual(['what merged today', mine]);
    expect(confirmed.lines.at(-1)).toMatchObject({ kind: 'you', text: mine });
  });
});

describe('the addendum, section A', () => {
  const delta = (text: string): Stamped => ev({ type: 'turn.delta', turnId: 't9', text });
  const streaming = (text: string): Screen => [ev({ type: 'turn.started', turnId: 't9', kind: 'chat', input: 'compare them' }), delta(text)].reduce(reduce, initial('front'));
  const REPLY = 'Two options:\n\n| name | cost |\n| --- | --- |\n| a | $1 |\n| bb | $10 |\n\nThe second';
  /** The stream of `answer`, ended by a turn of one millisecond: quick enough to end on its answer. */
  const ended = (answer: string): Screen => reduce(streaming(answer), ev({ type: 'turn.done', turnId: 't9', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }));

  it('A1: rows settled at a newline never move again; a table is one row that counts it until it is drawn whole', () => {
    const rows = (t: string): readonly string[] => text(streaming(t)).split('\n');
    // A paragraph and the blank line after it are settled: everything drawn for them is a prefix of every
    // later frame, and only the tail row — the cursor's — changes.
    const r1 = rows('Two options:\n\n');
    const r2 = rows('Two options:\n\n| name | cost |\n| --- | --- |\n| a | $1 |\n');
    expect(r2.slice(0, r1.length - 1)).toEqual(r1.slice(0, -1));
    // No row of a table is drawn while one more row could widen its columns (task row 81): one row counts it.
    expect(r2.at(-1)).toBe(`  table · 1 row${GLYPH.cursor}`);
    const r3 = rows('Two options:\n\n| name | cost |\n| --- | --- |\n| a | $1 |\n| bb | $1');
    expect(r3.slice(0, r2.length - 1)).toEqual(r2.slice(0, -1));
    expect(r3.at(-1)).toBe(`  table · 2 rows${GLYPH.cursor}`);
    expect(r3.join('\n')).not.toContain('|');
    // The blank line settles the table, drawn whole where its count stood; the partial line after it is the tail.
    const r4 = rows(REPLY);
    expect(r4.slice(0, r2.length - 1)).toEqual(r2.slice(0, -1));
    expect(r4).toContain('  bb     $10');
    // The last word is held while it may still grow: `second` is drawn when a blank or the reply's end says it is whole.
    expect(r4.at(-1)).toBe(`  The${GLYPH.cursor}`);
  });

  it('A2: settling a stream changes nothing but the cursor — and adds the turn\'s own end under it', () => {
    const live = streaming(REPLY);
    // A turn of twelve seconds: long enough to end on a line of its own (`conversation.ts TURN_SAID_MS`).
    const settled = reduce(live, ev({ type: 'turn.done', turnId: 't9', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 12_000 }));
    // The reply's rows are byte for byte what they were, less the cursor — its last row only grown by the word held
    // while it might still grow (task row 81); under them, how long it is (T62 row 3), the blank and the `✳ … · done`
    // line the working row settled into (2026-09-16), with no token count.
    const before = text(live).replace(GLYPH.cursor, '').split('\n');
    const after = text(settled).split('\n');
    expect(after.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
    expect(after[before.length - 1]?.startsWith(before.at(-1) ?? '?')).toBe(true);
    expect(after.slice(before.length - 1)).toEqual(['  The second', '  8 lines — scroll up for the start', '', expect.stringMatching(/^✻ Worked for 12s · done \d\d:\d\d$/u)]);
  });

  it('A2: an answer shows its table as it streams, and its end takes back nothing it showed — a quick one adds nothing (task row 81)', () => {
    const answer = 'Two options.\n\n| name | cost |\n| --- | --- |\n| a | $1 |\n\nThe second is cheaper.';
    const live = text(streaming(answer)).replace(GLYPH.cursor, '').split('\n');
    // The table is the answer: in view, never behind `why ▸`. The last word waits to be whole.
    expect(live).toEqual(['❯ compare them', '', '⏺ Two options.', '', '  name  cost', '  ────  ────', '  a       $1', '', '  The second is']);
    const settled = ended(answer);
    // A turn under ten seconds ends on its answer: no `✳ … · done` line, no blank row for one (the glass chat, 2026-10-14).
    expect(text(settled).split('\n')).toEqual([...live.slice(0, -1), '  The second is cheaper.']);
  });

  it('A2: a long answer folds as it streams, so its end takes back nothing it showed (task row 81)', () => {
    const steps = Array.from({ length: 23 }, (_, i) => `step ${String(i + 1)}`);
    const answer = `Two options.\n\n${steps.join('\n')}\n\n| name | cost |\n| --- | --- |\n| a | $1 |\n\nThe second is cheaper.`;
    const live = text(streaming(answer)).split('\n');
    expect(live).toEqual(['❯ compare them', '', '⏺ Two options.', '', ...steps.map((step) => `  ${step}`), '  why ▸']);
    const settled = ended(answer);
    // Its end adds the line it ends on, after the fold (`screens/streamed.ts writtenFold`), and how long it is (T62 row
    // 3): the rows it draws, more than the dock shows at rest. The rows shown live stay as they were, in order.
    const ending = ['', '  The second is cheaper.'];
    expect(text(settled).split('\n')).toEqual([...live, ...ending, '  28 lines — scroll up for the start']);
    // The first-time walk, 2026-11-28: on the Briefy tab the dock is the whole work area, the whole answer was in view,
    // and `22 lines` stood under it saying nothing. Measured against the dock as it stands, it says only what is so.
    expect(text(settled, { room: 40 }).split('\n')).toEqual([...live, ...ending]);
    expect(text(settled, { room: 25 }).split('\n')).toEqual([...live, ...ending, '  28 lines — scroll up for the start']);
    // Opened, the rest is under the fold, the table whole.
    const opened = text(settled, { folds: { 'front:why:t9': true } }).split('\n');
    expect(opened.slice(27, 29)).toEqual(['  why ▾', '']);
    expect(opened).toContain('  a       $1');
  });

  it('A5: the live edge keeps its height when idle, so nothing below it moves when work starts', () => {
    const idle = tailRows({ screen: initial('front'), width: 80, now: 0, turnStartedAt: null, queue: [], welcome: [], ...LOOK });
    const busy = tailRows({ screen: { ...initial('front'), busy: true }, width: 80, now: 4000, turnStartedAt: 0, queue: [], welcome: [], ...LOOK });
    expect(idle.length).toBe(busy.length);
    expect(idle.every((r) => r.cells.length === 0)).toBe(true);
    expect(busy.some((r) => r.cells.some((cell) => cell.text === 'Thinking…'))).toBe(true);
  });

  it('A7: an open card outranks the worker\'s own verb on the ticking row', () => {
    const s = [...FILED, ev({ type: 'question.asked', questionId: 'q7', text: 'may I delete dist?', options: ['allow', 'deny'], taskId: '62', kind: 'permission' })].reduce(reduce, initial('front'));
    const fact = liveRowsOf({ tree: FILED.reduce(reduceTree, emptyTree()), watched: emptyWatched, now: 9000, questions: s.questions })('62');
    expect(fact?.verb).toBe('waiting on you · may I delete dist?');
  });
});
