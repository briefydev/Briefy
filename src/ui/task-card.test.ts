// One task, one card (task row 62): every fact of a task is drawn inside the card it first appeared as, the daemon's
// news is said once, and a running card shows its steps. Reducer and rows, no loop — what the room draws for the dry
// run's own sequence of events (driven 2026-10-04: eight blocks and eighteen rows for task #1 before this).
import { describe, expect, it } from 'vitest';
import { transcriptBlocks, transcriptRows, type TranscriptOptions } from './conversation.js';
import { peekOf, peekRows, railCells, readyTasks } from './screens/task-card.js';
import type { LiveFact } from './screens/live-fact.js';
import { initial, reduce, type Screen } from './state.js';
import { c } from './paint/model.js';
import type { Stamped } from '../core/events.js';
import { LOOK, stamper } from './screen-fixture.js';
import { asciiTwin } from './paint/twins.js';
import { WAITS_FOR_START } from '../core/words.js';

const ev = stamper();
const rowsText = (s: Screen, o: Omit<TranscriptOptions, 'look'> = {}): string[] =>
  transcriptRows(s, 90, [], { ...LOOK, ...o }).map((r) => r.cells.map((cell) => cell.text).join('').trimEnd());
const blocks = (s: Screen): number => transcriptBlocks(s, 90, [], LOOK).length;
/** A row of a card's frame read without the frame (`card-frame.ts`): its words, as they stand inside it. */
const inside = (r: string): string => r.replace(/^│ /u, '').replace(/ *│$/u, '');

const FILED: readonly Stamped[] = [
  ev({ type: 'turn.started', turnId: 't1', kind: 'task', input: 'make slug trim leading and trailing spaces' }),
  ev({ type: 'task.created', taskId: '1', brief: 'make slug trim', compiled: { task: 'make slug trim leading and trailing spaces', constraints: [], doneWhen: ['test passes'], mode: 'implement' } }),
  ev({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }),
  ev({ type: 'task.started', taskId: '1', workerId: 'w-1', adapter: 'dry-run', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }),
];
/** What the dry run says about #1 between its start and its finish: the tester twice, the review's depth, the review. */
const FACTS: readonly Stamped[] = [
  ev({ type: 'task.alert', taskId: '1', kind: 'declared', detail: 'tester: 6 acceptance tests · before the build' }),
  ev({ type: 'task.alert', taskId: '1', kind: 'declared', detail: 'tester: tests/trim.sh committed · failing — the builder may not edit them' }),
  ev({ type: 'task.alert', taskId: '1', kind: 'declared', detail: 'review: quick · 2 lines changed, a small change — one call on another model' }),
  ev({ type: 'review.priced', taskId: '1', reviewTaskId: '', ms: 0, costUsd: 0, tokens: 0 }),
];
const DONE = ev({ type: 'task.done', taskId: '1', summary: 'slug trims leading and trailing spaces', confidence: 0.9, workerId: 'w-1', kept: { facts: 0, decisions: 0 }, branch: 'feat/slug-trim', firstDone: false, reviewOf: null });
const REVIEWED = ev({ type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'other-model', blockers: 0, fixTaskId: '', findings: [] });
/** The news the daemon wakes the front with for #1, answered locally — a free turn (`harness/front.ts wake`). */
const NEWS_TEXT = 'task #1 done — slug trims leading and trailing spaces · on branch feat/slug-trim: /merge 1 lands it, /drop 1 discards it · /report 1 has the details';
/** A news turn: answered at no cost it is the news said back; a model's answer is its own words about the news. */
const news = (turnId: string, tokens: number, text = NEWS_TEXT, said = tokens === 0 ? text : NEWS_TEXT): readonly Stamped[] => [
  ev({ type: 'turn.started', turnId, kind: 'event', input: `event: ${said}` }),
  ev({ type: 'turn.delta', turnId, text }),
  ev({ type: 'turn.done', turnId, usage: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }),
];

const screenOf = (events: readonly Stamped[]): Screen => events.reduce(reduce, initial('front'));
/** The card's review rows once `events` are in are the verdict's one row: no review head is left standing beside it. */
const oneVerdictRow = (events: readonly Stamped[]): void => {
  const reviews = rowsText(screenOf(events)).map(inside).filter((r) => r.includes('review ·'));
  expect(reviews).toEqual([expect.stringMatching(/^ +review · one call · no blockers$/u)]);
};

describe('one task, one card', () => {
  // The chat must not say the open card again and argue with it ("is queued… Type /resume 186").
  it('a task waiting on your start says so once, on its edge — no fact row repeats it', () => {
    const waiting = [...FILED.slice(0, 3), ev({ type: 'task.alert', taskId: '1', kind: 'no-start', detail: WAITS_FOR_START, why: WAITS_FOR_START })];
    const rows = rowsText(screenOf(waiting));
    expect(rows.join('\n')).toMatch(/needs your ok/u);
    expect(rows.join('\n')).not.toContain(WAITS_FOR_START);
  });

  it('draws every fact of a task inside its card: two blocks for the dry run, the line you typed and #1', () => {
    const s = screenOf([...FILED, ...FACTS, DONE, REVIEWED]);
    expect(blocks(s)).toBe(2);
    const rows = rowsText(s);
    expect(rows.map(inside).filter((r) => r.startsWith('⏺')).map((r) => r.trimEnd())).toEqual(['⏺ #1    slug trims leading and trailing spaces']);
  });

  it('keeps the newest two facts open and folds the rest behind one press, which opens them all', () => {
    const s = screenOf([...FILED, ...FACTS, DONE, REVIEWED]);
    const shut = rowsText(s).join('\n');
    // Three folded: the tester's two and what the compiled block said done means (the card's oldest fact, 2026-10-14).
    expect(shut).toContain('+3 earlier ▸');
    expect(shut).not.toContain('6 acceptance tests');
    expect(shut).toMatch(/ {5}review · .*no blockers/u);
    // The review's clock word goes with its verdict: it read the diff, it is not reading it.
    expect(shut).not.toContain('reading the diff');
    const open = rowsText(s, { folds: { 'front:card:1': true } }).join('\n');
    expect(open).toContain('6 acceptance tests');
    expect(open).toContain('fewer ▾');
  });

  it('never folds a fact that failed', () => {
    const failed = ev({ type: 'task.alert', taskId: '1', kind: 'no-start', detail: 'codex → raw-ollama · couldn\'t start', why: 'exit 1' });
    const s = screenOf([...FILED, failed, ...FACTS]);
    expect(rowsText(s).join('\n')).toContain('codex → raw-ollama');
  });

  it('a finished task is one framed card: its state on the top edge, its headline inside, its edge full', () => {
    const s = screenOf([...FILED, DONE]);
    // Nothing needs you, so there is no `⎿` row: the verdict is the trace's (`forms.ts finished`), the keys the `?`
    // overlay's (slice 6a, design #286).
    expect(rowsText(s).slice(-4)).toEqual([
      expect.stringMatching(/^╭─+ ready to merge ─╮$/u),
      expect.stringMatching(/^│ ⏺ #1 +slug trims/u),
      expect.stringMatching(/^│ {6}done when · test passes +│$/u),
      expect.stringMatching(/^╰━+╯$/u),
    ]);
  });

  // The first-time walk, 2026-11-28: a plan's card was boxed `ready to merge` — a plan commits nothing, and a goal's task
  // lands with its goal. The card reads the board's own rule (`board-waits.ts landsElsewhere`).
  it('says done, never ready to merge, on a finished task with nothing of its own to merge', () => {
    const s = screenOf([...FILED, DONE]);
    const drawn = rowsText(s, { elsewhere: (id) => id === '1' });
    expect(drawn.slice(-4)[0]).toMatch(/^╭─+ done ─╮$/u);
    expect(drawn.join('\n')).not.toContain('ready to merge');
    expect(rowsText(s).slice(-4)[0]).toMatch(/ready to merge/u);
  });

  // The repeat walk, 2026-11-28: `ready to merge` on the edge over `review · #4 · reading the diff`, and once the verdict
  // was in, `review · #4 · no review on record yet` still stood above `review · one call · no blockers`. A one-call review
  // run on a reviewer's row is priced by that row (`#4`, nothing to price it from) and answered as one call.
  it('says in review while its review is out, and the verdict takes the review’s own row', () => {
    const priced = ev({ type: 'review.priced', taskId: '1', reviewTaskId: '4', ms: 0, costUsd: 0, tokens: 0 });
    const out = rowsText(screenOf([...FILED, DONE, priced]), { reviewing: (id) => id === '1' });
    expect(out.find((r) => r.startsWith('╭'))).toMatch(/^╭─+ in review ─╮$/u);
    expect(out.join('\n')).not.toMatch(/ready to merge|no review on record/u);
    oneVerdictRow([...FILED, DONE, priced, REVIEWED]);
  });

  // 2026-12-04: a review asked while the checks ran is priced as its reviewer job (#4); the end says its own head, and may
  // file another job (#5) where the early answer could not be taken. One verdict answers them all: no head is left open.
  it.each([[['']], [['', '5']]])('a review asked early (#4) leaves no head open under its verdict (end heads %j)', (later) => {
    const head = (id: string) => ev({ type: 'review.priced', taskId: '1', reviewTaskId: id, ms: 0, costUsd: 0, tokens: 0 });
    oneVerdictRow([...FILED, head('4'), DONE, ...later.map(head), REVIEWED]);
  });
});

describe('what the R20 review found', () => {
  it('a merge you typed is on the card, and a merged card offers no merge and no peek', () => {
    const peek = peekOf({ file: 'slug.sh', lines: ['+x'] }, 1);
    const s = screenOf([...FILED, DONE, ev({ type: 'task.merged', taskId: '1', branch: 'feat/slug-trim', files: ['slug.sh'], auto: false })]);
    const all = rowsText(s, { peeks: { '1': peek } }).join('\n');
    expect(all).toMatch(/ {5}merged · feat\/slug-trim · slug\.sh/u);
    expect(all).not.toContain('m merge');
    expect(all).not.toContain('┊');
  });

  it('a linear reading opens every card: the transcript and a screen reader have no fold to press', () => {
    const s = screenOf([...FILED, ...FACTS, DONE, REVIEWED]);
    const open = transcriptRows(s, 90, [], { ...LOOK, open: true }).map((r) => r.cells.map((cell) => cell.text).join('')).join('\n');
    expect(open).toContain('6 acceptance tests');
    expect(open).not.toContain('earlier ▸');
    const verbose = transcriptRows(s, 90, [], { ...LOOK, verbose: true }).map((r) => r.cells.map((cell) => cell.text).join('')).join('\n');
    expect(verbose).toContain('6 acceptance tests');
  });

  it('a failed fact keeps its own block where it landed, never folded into a card above', () => {
    const denied = ev({ type: 'task.alert', taskId: '1', kind: 'no-start', detail: 'codex → raw-ollama · couldn\'t start', why: 'exit 1' });
    const s = screenOf([...FILED, ...FACTS, denied]);
    expect(blocks(s)).toBe(3);
    expect(rowsText(s).at(-2)).toBe('⏺ #1    codex → raw-ollama');
  });

  it('the step line and the peek edge read as nothing aloud, and print as one cell in ASCII', () => {
    expect(asciiTwin('━━━┊')).toBe('===:');
  });
});

describe('the news, said once', () => {
  it('a free answer about the card right above it draws nothing, and its chips go to the card', () => {
    const s = screenOf([...FILED, ...FACTS, DONE, REVIEWED, ...news('t2', 0)]);
    const all = rowsText(s).join('\n');
    expect(all).not.toContain('event:');
    expect(all).not.toContain('/drop 1 discards it');
    expect(all).not.toMatch(/0s · 0k · done/u);
    expect(blocks(s)).toBe(2);
  });

  it('an answer the model wrote stands — the news line under it does not', () => {
    const s = screenOf([...FILED, DONE, ...news('t2', 1200, 'Task #1 finished: slug now trims both ends — /merge 1 lands it.')]);
    const all = rowsText(s).join('\n');
    expect(all).toContain('Task #1 finished: slug now trims both ends');
    expect(all).not.toContain('event:');
    expect((all.match(/slug trims leading and trailing spaces · on branch/gu) ?? []).length).toBe(0);
  });

  it('a model that reports no usage still has its sentence drawn — free is the news said back, not a count', () => {
    const s = screenOf([...FILED, DONE, ...news('t2', 0, 'Task #1 finished, and it touched only slug.sh.', NEWS_TEXT)]);
    expect(rowsText(s).join('\n')).toContain('Task #1 finished, and it touched only slug.sh.');
  });

  it('a bare command for an answer keeps the news it answers', () => {
    const s = screenOf([...FILED, DONE, ...news('t2', 300, '→ merge 1')]);
    const all = rowsText(s).join('\n');
    expect(all).toContain('→ merge 1');
    expect(all).toContain('task #1 done — slug trims');
    expect(all).not.toContain('event: task');
  });

  it('news about two tasks stays, and a turn that failed says its news without the wire mark', () => {
    const two = 'task #1 done — a · /report 1 has the details\ntask #2 done — b · /report 2 has the details';
    const s = screenOf([...FILED, DONE, ...news('t2', 0, two)]);
    // A notice a line, one row each: the news Briefy said itself is never a paragraph. Changed on purpose (the design,
    // 2026-10-22): its mark says how it went, and its next command stands dim after its words, not inside a sentence.
    expect(rowsText(s).slice(-2)).toEqual(['✓ #1 done — a   /report 1', '✓ #2 done — b   /report 2']);
    for (const [notice, glyph, ink] of [
      ['goal g1 failed — branch checks failed', '✕', 'fail'],
      ['Goal g1 failed: branch checks failed', '✕', 'fail'],
      ['Keep failed jobs visible failed — branch checks failed', '✕', 'fail'],
      ['Keep failed jobs visible (g1) failed — branch checks failed', '✕', 'fail'],
      ['Fix parser — drops tokens failed — checks red', '✕', 'fail'],
      ['Fix parser — drops tokens — preserve whitespace (g1) failed — branch checks failed', '✕', 'fail'],
      ['Keep failed jobs visible dropped — stopped by you', '✕', 'fail'],
      ['Keep failed jobs visible done — checks passed', '✓', 'ok'],
      ['Explain why goal g1 failed done — checks passed', '✓', 'ok'],
      ['task #3 done — Fixed the test that failed — now stable · on branch feat/stable: /merge 3 lands it', '✓', 'ok'],
      ['goal g1 done — Fixed the test that failed — now stable', '✓', 'ok'],
      ['Keep failed jobs visible done — Fixed the test that failed — now stable', '✓', 'ok'],
      ['Fix parser — drops tokens done — Fixed the test that failed — now stable', '✓', 'ok'],
      ['Fix parser — drops tokens merged — Fixed the test that failed — now stable', '✓', 'ok'],
      ['Fix parser — drops tokens dropped — checks failed — stopped by you', '✕', 'fail'],
      ['Fix parser — drops tokens waits — checks failed — needs your answer', '◉', 'fail'],
      ['Fix parser — drops tokens waits on #2 — checks failed — needs your answer', '◉', 'fail'],
      ['Keep failed jobs visible merged — landed on main', '✓', 'ok'],
      ['goal g9 not met — note: task #2 has no current completion evidence · 1 done · 0 failed — /report g9', '✕', 'fail'],
      ['task #12 done — requirement 3 not met — see notes', '✓', 'ok'],
      ['goal g1 done · 5 done · 0 failed — /merge g1 lands it, /diff g1 reads it', '✓', 'ok'],
      ['Keep done jobs visible waits — needs your answer', '◉', 'fail'],
      ['Keep done jobs visible waits on #2 — needs your answer', '◉', 'fail'],
      ['Keep failed, done and waits words in titles', '⏺', 't4'],
    ] as const) {
      const drawn = transcriptRows(screenOf(news('notice', 0, notice)), 90, [], LOOK);
      expect(drawn[0]?.cells[0], notice).toMatchObject({ text: `${glyph} `, ink });
    }
    const long = screenOf([...FILED, ev({ type: 'turn.started', turnId: 't4', kind: 'chat', input: 'hi' }), ev({ type: 'turn.delta', turnId: 't4', text: 'hello' }), ev({ type: 'turn.done', turnId: 't4', usage: { input: 9, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }), ...news('t5', 0)]);
    expect(rowsText(long).filter((r) => r.includes('/drop 1'))).toEqual([]);
    expect(rowsText(long).at(-1)).toBe('✓ #1 done — slug trims leading and trailing spaces · on branch feat/slug-trim   /merge 1');
    const failed = screenOf([...FILED, DONE, ev({ type: 'turn.started', turnId: 't3', kind: 'event', input: `event: ${NEWS_TEXT}` }), ev({ type: 'turn.error', turnId: 't3', message: 'the front is gone' })]);
    const said = rowsText(failed).join('\n');
    expect(said).toContain('task #1 done — slug trims');
    expect(said).not.toContain('event: task');
  });

  // `/kill g239` has the goal's row and then its news as a second line, and a hold the daemon raises twice is two
  // identical notices of five rows each: each is said once.
  it('a goal you stopped is said once, by its news, and a notice said twice in a row is drawn once, the newer one', () => {
    const dropped = ev({ type: 'goal.dropped', goalId: 'g1', reason: 'stopped by you' });
    const stop = 'goal g1 dropped — stopped by you';
    const once = rowsText(screenOf([dropped, ...news('t2', 0, stop)]));
    // The news stays — the latest answer is the one that offers the next move — and the row it repeats is not drawn.
    expect(once.filter((r) => r.includes('stopped by you'))).toEqual(['✕ goal g1 dropped — stopped by you']);
    // A stop with no news of it keeps its row, and a model's own words about one stand beside that row.
    expect(rowsText(screenOf([dropped])).join('\n')).toContain('stopped by you');
    const worded = rowsText(screenOf([dropped, ...news('t2', 900, 'You stopped that work; nothing of it landed.', stop)])).join('\n');
    expect(worded).toContain('nothing of it landed');
    expect(worded).toContain('stopped by you');
    // News of two things at once repeats no one row.
    expect(rowsText(screenOf([dropped, ...news('t2', 0, `${stop}\ntask #7 stopped by you`)])).filter((r) => r.includes('stopped by you'))).toHaveLength(3);
    const hold = '#4: not taken — the push is unresolved · /pr 4 finds it';
    expect(rowsText(screenOf([...news('t2', 0, hold), ...news('t3', 0, hold)])).filter((r) => r.includes('not taken'))).toHaveLength(1);
    // A line you typed between them makes the second one news again.
    const typed = [ev({ type: 'turn.started', turnId: 't4', kind: 'chat', input: 'and now?' }), ev({ type: 'turn.delta', turnId: 't4', text: 'still held' }), ev({ type: 'turn.done', turnId: 't4', usage: { input: 9, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 })];
    expect(rowsText(screenOf([...news('t2', 0, hold), ...typed, ...news('t5', 0, hold)])).filter((r) => r.includes('not taken'))).toHaveLength(2);
  });
});

describe('the card\'s steps and its peek', () => {
  it('lights the step a running task is on: steps behind in the accent, this one working, the rest quiet', () => {
    expect(railCells('checks').map((cell) => cell.ink)).toEqual(['accent', 'busy', 't4', 't4']);
    expect(railCells('build').map((cell) => cell.ink)).toEqual(['busy', 't4', 't4', 't4']);
    const fact: LiveFact = { verb: 'verify · test', elapsed: '0m42s', spend: [c('t3', '12k')], since: null, step: 'checks' };
    const s = screenOf(FILED);
    const live = transcriptRows(s, 90, [], { ...LOOK, live: () => fact }).map((r) => r.cells.map((cell) => cell.text).join(''));
    // In the card's frame the steps are its bottom edge (the glass chat, 2026-10-14): half full on the checks — two of
    // the rail's four segments — and the live row keeps the room for its facts.
    expect(live.join('\n')).toMatch(/⎿ {2}✳ verify · test · 0m42s/u);
    expect(live.at(-1)).toBe(`╰${'━'.repeat(44)}${'─'.repeat(44)}╯`);
    const quiet = { ...fact, since: '45s since last event' };
    const narrow = transcriptRows(s, 62, [], { ...LOOK, live: () => quiet }).map((r) => r.cells.map((cell) => cell.text).join(''));
    expect(narrow.join('\n')).toMatch(/⎿ {2}✳ verify · test · 0m42s · 12k · 45s since last event/u);
  });

  it('shows a finished task\'s first changed lines while it waits on a merge, and not once it is merged', () => {
    const peek = peekOf({ file: 'slug.sh', lines: [' set -e', '-echo "$1" | tr " " "-"', '+echo "$1" | sed "s/^ *//" | tr " " "-"', '+exit 0', '+# four'] }, 2);
    expect(peek.lines).toHaveLength(3);
    expect(peekRows(peek, 90).map((r) => r.cells.map((cell) => cell.text).join('').trimEnd())).toEqual(['     ┊ slug.sh  +1 more file', '     ┊ -echo "$1" | tr " " "-"', '     ┊ +echo "$1" | sed "s/^ *//" | tr " " "-"', '     ┊ +exit 0']);
    const ready = screenOf([...FILED, DONE]);
    expect(readyTasks(ready.lines)).toEqual(['1']);
    expect(rowsText(ready, { peeks: { '1': peek } }).join('\n')).toContain('┊ slug.sh');
    const merged = reduce(ready, ev({ type: 'task.merged', taskId: '1', branch: 'feat/slug-trim', files: ['slug.sh'], auto: true }));
    expect(readyTasks(merged.lines)).toEqual([]);
    expect(rowsText(merged, { peeks: { '1': peek } }).join('\n')).not.toContain('┊ slug.sh');
  });
});
