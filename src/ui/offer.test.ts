import { describe, expect, it } from 'vitest';
import { carrierIn, forTask, guessOf, landingFacts, offerRow, offersOf, type Chip } from './offer.js';
import { knownIn } from './derive.js';
import { decisionOf, offerRows } from './screens/offer-card.js';
import { textOf } from './paint/model.js';
import { carriersRestored } from './tree-carrier.js';
import type { Keyed } from './state.js';
import type { TaskNode } from './tree.js';

const row = (taskId: string, state: string, paused = false): { readonly taskId: string; readonly state: string; readonly paused: boolean } => ({ taskId, state, paused });
/** A done task its review counted findings on, as the board row carries them (`board-row.ts rowReview`). */
const reviewed = (taskId: string, blocking: number, other: number): ReturnType<typeof row> & { readonly review: { readonly blocking: number; readonly other: number } } => ({ ...row(taskId, 'done'), review: { blocking, other } });
/** The keys offered, in order. */
const keysOf = (i: Parameters<typeof offersOf>[0]): readonly string[] => offersOf(i).map((c) => c.key);

describe('the next move as a chip (T19 row 2)', () => {
  it('offers to fix the findings a review came back with, naming the task, and the task’s own moves after it', () => {
    const chips = offersOf({ reply: 'review of #23: 1 must-fix — both in src/limit.ts', said: 'review it', tasks: [reviewed('23', 1, 1)], selected: '23' });
    expect(chips).toEqual([
      { key: 'y', label: '2 findings. Fix them?', line: 'fix the 2 findings of #23' },
      { key: 'd', label: 'Diff', line: '/review 23' },
    ]);
  });
  // The first-time walk, 2026-11-28: "1 finding. Fix them?" stood first — Enter's choice — over one note the reviewer had
  // set down to a nit (decision 21: a note blocks nothing), and stood on after the merge.
  it('puts the merge before notes that block nothing, says one finding as one, and offers no fix once the work landed', () => {
    expect(offersOf({ reply: 'review of #23: no must-fix · 1 note', said: '', tasks: [reviewed('23', 0, 1)], selected: '23' })).toEqual([
      { key: 'm', label: 'Merge?', line: '/merge 23' },
      { key: 'd', label: 'Diff', line: '/review 23' },
      { key: 'y', label: '1 finding. Fix it?', line: 'fix the 1 finding of #23' },
    ]);
    expect(keysOf({ reply: 'merged task #23', said: '', tasks: [{ ...reviewed('23', 0, 1), state: 'merged' }], selected: '23' })).toEqual(['d']);
  });
  // The first-time walk, 2026-11-28: `Merge into main` stood under task #1 while its review still ran; and `Merge #12?` under
  // the news of a goal's final check, a review with nothing of its own to land.
  // The repeat walk, 2026-11-28: a finished plan still offered `Diff d` — a plan and a review change nothing.
  it('offers no merge while the review is out, nor for a plan or a review — nor their diff, which they have none of', () => {
    expect(keysOf({ reply: 'task #1 done', said: '', tasks: [{ ...row('1', 'done'), reviewing: true }], selected: '1' })).toEqual(['d']);
    for (const mode of ['review', 'investigate']) {
      expect(['done', 'running', 'failed'].map((state) => keysOf({ reply: 'task #12', said: '', tasks: [{ ...row('12', state), mode }], selected: '12' })), mode).toEqual([[], ['p'], ['r']]);
    }
  });
  it('offers no merge and no diff for a finished task that changed nothing, and both for any other', () => {
    const offered = (unchanged?: true): readonly string[] => keysOf({ reply: 'task #12 done', said: '', tasks: [{ ...row('12', 'done'), unchanged }], selected: '12' });
    expect([offered(true), offered()]).toEqual([[], ['m', 'd']]);
  });
  // An investigation's files are committed at its report, and `/merge` lands them: the count on its row is the same commits'.
  it('offers the merge and the diff of an investigation whose branch changed files, and still none of a review', () => {
    const of = (mode: string, files: number, goal = ''): readonly string[] =>
      keysOf({ reply: 'task #7 done', said: '', tasks: [offerRow({ tasks: { 7: { state: 'done', summary: '', paused: { open: 0, since: null, ms: 0 }, landsOn: 'main', goal, mode, stage: '', change: { added: files, removed: 0, files } } } }, '7')], selected: '7' });
    expect([of('investigate', 2), of('investigate', 0), of('investigate', 2, 'g1'), of('review', 2)]).toEqual([['m', 'd'], [], ['d'], []]);
  });
  // A film's take that stands only under the reply that spells its `#` would be drawn nowhere once the chat's next
  // answer says `/drop 6`, live and after a restart alike. The newest waiting take is what such an answer is about.
  // The offer is shown once, not under every answer. Only the reply the room reopened on carries it (`reopened`); heard
  // live, it stands under its own reply alone.
  it('keeps the newest waiting take under an answer about the work that names no task, read back on a restart', () => {
    const ask = 'Your film is ready — 30.0 s · 1080×1920 · sound — saved as a draft: Exports/Drafts/a.mp4. Keep it as final?';
    const film = { ...row('6', 'done'), ask }, other = row('1', 'merged');
    const chips = offersOf({ reply: 'A realistic film needs real photos. `/drop 6` discards the cartoon one.', said: 'it looks cartoonic', tasks: [other, film], selected: null, reopened: true });
    expect(chips.filter((c) => c.label === ask && c.line === '/merge 6').length).toBe(1);
    // Of two takes waiting, the newest is the one just offered; a command's own answer is about no work, and offers none.
    const two = offersOf({ reply: 'a realistic film needs photos', said: 'it looks cartoonic', tasks: [{ ...film, taskId: '3' }, film], selected: null, reopened: true });
    expect(two.filter((c) => c.key === 'm').map((c) => c.line)).toEqual(['/merge 6']);
    expect(keysOf({ reply: 'chat: fable', said: '/models', tasks: [film], selected: null, reopened: true })).toEqual([]);
  });
  it('shows the take under its own reply once, under three later plain replies not at all, and once after a restart', () => {
    const ask = 'Your film is ready — 30.0 s · sound — saved as a draft: Exports/Drafts/a.mp4. Keep it as final?';
    const tasks = [row('1', 'merged'), { ...row('6', 'done'), ask }];
    const shown = (i: { readonly reply: string; readonly reopened?: boolean; readonly said?: string; readonly news?: readonly { readonly taskId: string }[] }): number => offersOf({ said: 'it looks cartoonic', tasks, selected: null, ...i }).filter((c) => c.label === ask).length;
    expect(shown({ reply: 'Task 6 made your film.', said: 'event: task #6 done — your film', news: [{ taskId: '6' }] })).toBe(1);
    const later = ['It is 30 seconds long.', 'Yes, it has sound.', 'Say /drop 6 to discard it.'];
    expect(later.map((reply) => shown({ reply })).reduce((a, b) => a + b, 0)).toBe(0);
    // A restart lost the offer (#547): the last reply read back carries it once; the next one heard live does not.
    expect([shown({ reply: later[2] ?? '', reopened: true }), shown({ reply: 'Any other questions?' })]).toEqual([1, 0]);
  });

  // The repeat walk, 2026-11-28: memory's answer `kept #13 for linkbox2: …` stood over `Diff d` — task #13's, a review.
  it('offers a resume under every stop but one you made', () => {
    const under = (state: TaskNode['state'], summary: string): readonly string[] =>
      keysOf({ reply: '#7 stopped', said: '', tasks: [offerRow({ tasks: { 7: { state, summary, paused: { open: 0, since: null, ms: 0 }, landsOn: '', goal: '', mode: 'implement', stage: '' } } }, '7')], selected: '7' });
    expect(under('failed', 'verifier: test failed')).toEqual(['r', 'd']);
    expect(under('failed', 'the agent stopped')).toEqual(['r', 'd']);
    expect(under('paused', 'paused by a restart — /resume 7')).toEqual(['r', 'd']);
    // The sixth walk, 2026-11-29: `/kill 23`, then "Resume #23?". A stop you made offers no resume, as its news names none.
    expect([under('failed', 'killed by you: stopped with /kill'), under('failed', 'killed by you while paused')]).toEqual([['d'], ['d']]);
  });

  // Memory says `m13` since walk 6; an answer saved before that says `#13`, and is read again from the log.
  it('reads no task out of memory’s answer: its number is the kept line’s', () => {
    const kept = { reply: 'kept #13 for linkbox2: never change package.json', said: 'never change package.json', tasks: [row('13', 'done')], selected: '13' };
    expect([keysOf(kept), keysOf({ ...kept, memory: true })]).toEqual([['m', 'd'], []]);
  });
  // Read off the row its review wrote (`fixedBy`), not off the reply's words: "fix task #9 filed" is said nowhere now.
  it('does not offer a fix the daemon has already filed', () => {
    expect(keysOf({ reply: 'review of #7: 1 must-fix → #9 takes them', said: '', tasks: [{ ...reviewed('7', 1, 0), fixedBy: '9' }, row('9', 'running')], selected: '7' })).toEqual(['d']);
  });
  // The developer drive, 2026-12-10: "Fix them" chosen drew "3 findings. Fix them?" under its own answer, and a refused
  // `/merge 18` drew the same merge offer under the refusal.
  it('never offers again the line its answer is to', () => {
    expect(keysOf({ reply: 'Sent the 2 findings to #23.', said: 'fix the 2 findings of #23', tasks: [reviewed('23', 0, 2)], selected: '23' })).toEqual(['m', 'd']);
    expect(keysOf({ reply: 'not merge #3 into main: red on the merged tree; nothing landed', said: '/merge 3', tasks: [row('3', 'done')], selected: '3' })).toEqual([]);
  });
  // A goal's own audit task that reports "14 findings" in its summary must not draw `14 findings. Fix them? [y]` and
  // `Merge [m]` under it — a fix filed beside the goal, or one piece of the goal landed by itself. Chips come off the
  // row's typed fields: its goal, and what its review counted.
  it('offers no fix for a number in the words and no merge for a goal’s task', () => {
    const news = 'task #2188 done — Board pane P1 audit: comparison table, 14 findings and 5 Board-only build tasks · on branch chore/audit-board-rows: it lands with goal g176 · /report 2188 has the details';
    expect(offersOf({ reply: news, said: `event: ${news}`, news: [{ taskId: '2188' }], tasks: [{ ...row('2188', 'done'), goal: 'g176' }], selected: null })).toEqual([{ key: 'd', label: 'Diff', line: '/review 2188' }]);
    expect(offersOf({ reply: 'it found 3 issues in the plan', said: '', tasks: [row('5', 'done')], selected: '5' }).map((c) => c.key)).toEqual(['m', 'd']);
    const inGoal = offersOf({ reply: 'its notes are on the row', said: 'how did it go', tasks: [{ ...reviewed('6', 0, 3), goal: 'g1' }], selected: '6' });
    expect(inGoal.map((c) => c.line)).toEqual(['/review 6']);
  });
  // A must-fix the row's own review counted makes the merge not the next move, whatever the reply says; a clean review
  // makes it one.
  it('offers no merge while a must-fix stands, and offers it again once the review is clean', () => {
    const tasks = [row('3', 'done'), row('4', 'running')];
    expect(offersOf({ reply: 'The review is clean', said: '', tasks: [{ ...reviewed('3', 3, 0), fixedBy: '4' }, row('4', 'running')], selected: '3' }).map((c) => c.key)).toEqual(['d']);
    expect(offersOf({ reply: 'the 2 blockers are fixed', said: '', tasks: [reviewed('3', 0, 0)], selected: '3' }).map((c) => c.key)).toEqual(['m', 'd']);
    // Task row 105: a failed branch's news cannot offer to merge a finished task.
    // What the news is about comes with it, as the daemon sent it: its words are never read for a task or a failure.
    const failed = 'goal g1 failed — its branch fails its own checks: test ✗ (…)';
    for (const reply of [`${failed}\nTask #3 added that test.`, 'Task #3 added that test; see /why g1.']) {
      expect(offersOf({ reply, said: `event: ${failed}`, news: [{ failed: true }], tasks, selected: '3' }), reply).toEqual([{ key: 'd', label: 'Diff', line: '/review 3' }]);
    }
    for (const [said, news] of [
      ['', undefined],
      ['how did #3 go', undefined],
      ['event: task #3 done — checks passed', [{ taskId: '3' }]],
      ['event: goal g1 done — Fixed the test that failed — now stable', [{}]],
      [`event: ${failed}`, undefined],
      ['event: Fix parser — drops tokens failed — checks red', [{ taskId: '3' }]],
    ] as const) {
      expect(offersOf({ reply: 'Task #3 added the test.', said, ...(news === undefined ? {} : { news }), tasks, selected: '3' }), said).toEqual([
        { key: 'm', label: 'Merge?', line: '/merge 3' },
        { key: 'd', label: 'Diff', line: '/review 3' },
      ]);
    }
  });
  it('reads the task off Briefy\'s own news or the selection, never off a reply\'s or a person\'s words', () => {
    expect(offersOf({ reply: 'it failed on the second test', said: 'what happened to #4', tasks: [row('4', 'failed')], selected: '4' }).map((c) => c.line)).toEqual(['/resume 4', '/diff 4']);
    expect(offersOf({ reply: 'PR #67 is green', said: 'how is the PR', tasks: [row('67', 'done')], selected: null })).toEqual([]);
    expect(offersOf({ reply: 'it failed', said: 'what happened to #4', tasks: [row('4', 'failed')], selected: null })).toEqual([]);
    expect(offersOf({ reply: 'still going', said: 'how is it', tasks: [row('5', 'running')], selected: '5' }).map((c) => c.line)).toEqual(['/diff 5', '/pause 5']);
    // Running work asks nothing: its moves are shortcuts, never a `Pause #5?` card whose Enter pauses it.
    expect(decisionOf(offersOf({ reply: 'still going', said: 'how is it', tasks: [row('5', 'running')], selected: '5' }))).toBeNull();
    expect(decisionOf(offersOf({ reply: 'it failed on the second test', said: 'what happened to #4', tasks: [row('4', 'failed')], selected: '4' }))?.question.line).toBe('/resume 4');
    // A card open on it holds its clock: the card is the next move, so nothing is offered beside it (task row 107).
    expect(offersOf({ reply: 'it asks you two things first', said: '', tasks: [row('6', 'running', true)], selected: '6' })).toEqual([]);
    // Whatever its state (the fifth walk, 2026-11-29): "Merge #19 into main?" stood beside the ready card of the CLI you
    // drove, and that card held the keys. Its findings are the card's to say too.
    expect(offersOf({ reply: '#19 is ready', said: '', tasks: [{ ...row('19', 'done', true), review: { blocking: 1, other: 1 } }], selected: '19' })).toEqual([]);
    expect(offersOf({ reply: 'paused at its checkpoint', said: '', tasks: [row('7', 'paused')], selected: '7' }).map((c) => c.line)).toEqual(['/resume 7', '/diff 7']);
    expect(offersOf({ reply: 'merged', said: '', tasks: [row('8', 'merged')], selected: '8' }).map((c) => c.line)).toEqual(['/report 8']);
  });
  // The live room, 2026-11-26: "Fix it?" stood under "how do I run the tests?", because its answer showed a command.
  it('offers nothing under a plain answer, however much code it shows: a chip is about work, never a guess', () => {
    expect(offersOf({ reply: 'Because retry() calls handle() directly — src/routes/upload.ts:47.', said: 'why does it bypass the limiter', tasks: [], selected: null })).toEqual([]);
    expect(offersOf({ reply: 'Run it:\n\n```sh\nnpm test\n```', said: 'how do I run the tests', tasks: [], selected: null })).toEqual([]);
    expect(offersOf({ reply: 'sonnet-5 answers you', said: 'what model', tasks: [], selected: null })).toEqual([]);
    expect(offersOf({ reply: '', said: 'x', tasks: [], selected: '1' })).toEqual([]);
  });
  it('reads every task its news names, each by its own ending', () => {
    const tasks = [row('3', 'merged'), row('4', 'done'), row('5', 'done')];
    expect(offersOf({ reply: 'both landed', said: 'event', news: [{ taskId: '3' }, { taskId: '4' }], tasks, selected: null })).toContainEqual({ key: 'm', label: '#4: Merge?', line: '/merge 4' });
    // One task's failure takes no other's merge away.
    expect(offersOf({ reply: 'one failed', said: 'event', news: [{ taskId: '4', failed: true }, { taskId: '5' }], tasks, selected: null }).filter((c) => c.key === 'm')).toEqual([{ key: 'm', label: '#5: Merge?', line: '/merge 5' }]);
  });
  it('gives each key to one chip', () => {
    const keys = offersOf({ reply: '3 issues in #2', said: '', tasks: [row('2', 'done')], selected: '2' }).map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  // The drive's row 11 (2026-09-22): with #12 finished and selected, `↳ Merge? [m] · Diff [d]` was drawn under
  // the output of `/models` and `/budget` — a next move offered for a task the answer above it was never about.
  // Each case fails on a one-line revert of `inherits`. A mashed line is a chat turn now, answered like any other.
  describe('offers nothing under an answer that was never about the work (row 11)', () => {
    const done = [row('12', 'done')];
    const under = (said: string, reply: string): readonly string[] => offersOf({ reply, said, tasks: done, selected: '12' }).map((c) => c.key);

    it('says nothing under a command’s own output', () => {
      expect(under('/models', 'sonnet-5 answers you · opus-5 · fable-5 are available')).toEqual([]);
      expect(under('/budget', '$2.87 spent so far this month')).toEqual([]);
    });

    it('says nothing under a command that names a listed model by a name with a space', () => {
      const fronts = { notice: '', chosen: true, fronts: [{ id: 'codex-thread:cli', model: 'default', mark: '', short: 'Some CLI · installed CLI', quota: 'plan' as const, priced: false, selected: true }], roles: [] };
      const keys = (said: string): readonly string[] => offersOf({ reply: 'Chat model is now Some CLI', said, tasks: done, selected: '12', known: knownIn({ rows: [], fronts }) }).map((c) => c.key);
      expect(keys('/use Some CLI')).toEqual([]);
      expect(keys('/use Some CLI for this')).toEqual(['m', 'd']);
    });

    it('says nothing under new work filed', () => {
      expect(under('delegate: add a remove(id) method', 'filed')).toEqual([]);
    });

    // …and the fallback it narrows is untouched: the reply is about the selected task and simply does not
    // spell its number, which is the case the chip exists for.
    it('still lets a question about the work reach the row you had selected', () => {
      expect(under('how is it going', 'still going, on the second test')).toEqual(['m', 'd']);
    });
  });
});

describe('the guess at your next line (task row 96)', () => {
  const lines = [{ kind: 'you', text: 'add a retry', at: 0, seq: 1 }, { kind: 'reply', turnId: 't1', text: 'Done. Push it?', done: true, seq: 2 }] as const satisfies readonly Keyed[];
  const open = { draft: '', focus: 'input', attached: null, busy: false, popup: false, card: false };
  const guess = { turnId: 't1', line: 'push it' };
  it('is the latest settled reply’s, on an empty composer that is yours', () => {
    expect(guessOf({ lines, guess, open })).toBe('push it');
  });
  it('is gone for an older reply, a reply still streaming, a draft, a turn in flight, a worker addressed, a popup or a card', () => {
    const gone = [
      guessOf({ lines, guess: { ...guess, turnId: 't0' }, open }),
      guessOf({ lines: [lines[0], { ...lines[1], done: false }], guess, open }),
      guessOf({ lines, guess, open: { ...open, draft: 'p' } }),
      guessOf({ lines, guess, open: { ...open, busy: true } }),
      guessOf({ lines, guess, open: { ...open, attached: '4' } }),
      guessOf({ lines, guess, open: { ...open, popup: true } }),
      guessOf({ lines, guess, open: { ...open, card: true, focus: 'card' } }),
      guessOf({ lines, guess: null, open }),
    ];
    expect(gone.every((g) => g === null)).toBe(true);
  });
});

describe('work whose request mentions a pull request', () => {
  it('offers the merge first: the brief is not read, and /pr is typed or carded', () => {
    const tree: Parameters<typeof offerRow>[0] = { tasks: { 1: { state: 'done', summary: '', paused: { open: 0, since: null, ms: 0 }, landsOn: 'main', goal: '', mode: 'implement', stage: '' } } };
    expect(offersOf({ reply: 'task #1 is ready', said: '', tasks: [offerRow(tree, '1')], selected: '1' }).map((c) => c.line)).toEqual(['/merge 1', '/review 1']);
  });
});

// What a finished task offers, state by state, against what would really land it: `/merge` on a conflict is refused again,
// a fix that lands both takes its place, and why full-auto held work back is said on the card in the daemon's words.
describe('the merge a finished task offers, and why it waits', () => {
  type Row = Parameters<typeof offerRow>[0]['tasks'][string];
  const PAUSED = { open: 0, since: null, ms: 0 };
  const task = (state: Row['state'], more: Partial<Row> = {}): Row => ({ state, summary: '', paused: PAUSED, landsOn: 'main', goal: '', mode: 'implement', stage: '', ...more });
  const fix = (state: Row['state'], more: Partial<Row> = {}): Row => task(state, { origin: { kind: 'land', ref: '3' }, ...more });
  const CONFLICT = 'not taken — task #3 did not merge — it conflicts with main in README.md · task #10 brings main into it and keeps both sides — /merge 10 lands both once it is checked and reviewed';
  const YOURS = 'not taken — task #3 did not merge — it conflicts with main in README.md · it is yours: `git merge feat/three` in your checkout and keep both sides — /diff 3 reads it';
  const UNREAD = 'not taken — not reviewed: the reviewer could not read book.xlsx';
  const DIRTY = 'not taken — forecast/ is uncommitted in your checkout · Briefy tries the merge again by itself once your changes are committed';
  const why = (said: string): string => said.slice('not taken — '.length);
  const TABLE: readonly (readonly [string, Readonly<Record<string, Row>>, readonly string[], string | undefined])[] = [
    ['1 review still out', { 3: task('done', { stage: 'review' }) }, ['/review 3'], undefined],
    ['2 reviewed, full-auto about to merge', { 3: task('done') }, ['/merge 3', '/review 3'], undefined],
    ['3 conflict, its fix still going', { 3: task('done', { conflicted: true, lastAction: CONFLICT }), 10: fix('running') }, ['/report 10', '/review 3'], why(CONFLICT)],
    ['3 conflict, its fix waiting on you', { 3: task('done', { conflicted: true, lastAction: CONFLICT }), 10: fix('paused') }, ['/report 10', '/review 3'], why(CONFLICT)],
    ['3 conflict, its fix done with its review out', { 3: task('done', { conflicted: true, lastAction: CONFLICT }), 10: fix('done', { stage: 'review' }) }, ['/report 10', '/review 3'], why(CONFLICT)],
    ['3 conflict, its fix done and in a conflict of its own', { 3: task('done', { conflicted: true, lastAction: CONFLICT }), 10: fix('done', { conflicted: true, lastAction: YOURS }) }, ['/report 10', '/review 3'], why(CONFLICT)],
    ['3 conflict, its fix done with no change', { 3: task('done', { conflicted: true, lastAction: CONFLICT }), 10: fix('done', { unchanged: true }) }, ['/report 10', '/review 3'], why(CONFLICT)],
    ['3 conflict, its fix done', { 3: task('done', { conflicted: true, lastAction: CONFLICT }), 10: fix('done') }, ['/merge 10', '/review 3'], why(CONFLICT)],
    ['4 conflict, yours', { 3: task('done', { conflicted: true, lastAction: YOURS }) }, ['/review 3'], why(YOURS)],
    ['4 conflict, its fix failed', { 3: task('done', { conflicted: true, lastAction: YOURS }), 10: fix('failed') }, ['/review 3'], why(YOURS)],
    ['5 review unread', { 3: task('done', { lastAction: UNREAD }) }, ['/merge 3', '/review 3'], why(UNREAD)],
    ['5 checkout not clean', { 3: task('done', { lastAction: DIRTY }) }, ['/merge 3', '/review 3'], why(DIRTY)],
    ['6 must-fix, its fix filed', { 3: task('done', { fixedBy: '9', lastAction: UNREAD }) }, ['/merge 3', '/review 3'], why(UNREAD)],
    ['7 manual, nothing held', { 3: task('done') }, ['/merge 3', '/review 3'], undefined],
    ['8 conflict with no reason read', { 3: task('done', { conflicted: true }) }, ['/merge 3', '/review 3'], undefined],
    ['merged, by hand or not', { 3: task('merged') }, ['/report 3'], undefined],
  ];
  /** The work's row as the tree keeps it: its fix's carrier settled on its node, as a restore does. */
  const settled = (tasks: Readonly<Record<string, Row>>): Readonly<Record<string, Row>> => {
    const kept = { ...tasks };
    carriersRestored(kept, Object.keys(kept));
    return kept;
  };
  const offered = (tasks: Readonly<Record<string, Row>>): readonly Chip[] => forTask('3', offerRow({ tasks: settled(tasks) }, '3'));

  it.each(TABLE)('%s', (_state, tasks, lines, reason) => {
    const chips = offered(tasks);
    expect(chips.map((c) => c.line)).toEqual(lines);
    expect(chips.find((c) => c.why !== undefined)?.why).toBe(reason);
  });

  // The offer reads no profile: each row stands on every dial. Only a review still out, whose verdict brings the card, and
  // merged work offer no way on.
  it('always leaves finished, unmerged work a way on screen to land it', () => {
    for (const [state, tasks] of TABLE.filter(([, t]) => t[3]?.state === 'done' && t[3].stage !== 'review')) {
      const chips = offered(tasks);
      expect(chips.some((c) => c.line.startsWith('/merge ') || c.why !== undefined), state).toBe(true);
    }
  });

  it('draws the reason whole above a Diff that asks nothing, where the conflict is yours', () => {
    const drawn = offerRows(offered({ 3: task('done', { conflicted: true, lastAction: YOURS }) }), { width: 60, peeks: () => null, lines: [], on: null }).map(textOf).join(' ').replace(/\s+/gu, ' ');
    expect(drawn).toContain(why(YOURS));
    expect(drawn).toContain('Diff');
  });

  it('puts the keep card’s question on the same rule, with the reason on it', () => {
    const ask = 'Your workbook is ready — saved as a draft: Exports/Drafts/plan.xlsx. Keep it as final?';
    const row = { ...offerRow({ tasks: { 3: task('done', { lastAction: DIRTY }) } }, '3'), ask };
    const keep = offersOf({ reply: 'task #3 is ready', said: '', tasks: [row], selected: '3' }).find((c) => c.line === '/merge 3');
    expect([keep?.label, keep?.why]).toEqual([ask, why(DIRTY)]);
    const carried = { ...offerRow({ tasks: settled({ 3: task('done', { conflicted: true, lastAction: CONFLICT }), 10: fix('running') }) }, '3'), ask };
    expect(offersOf({ reply: 'task #3 is ready', said: '', tasks: [carried], selected: '3' }).map((c) => c.line)).not.toContain('/merge 3');
  });

  it('reads the fix and the conflict off the work’s own node, and finds a fix among board rows only while it can land', () => {
    expect(landingFacts(settled({ 3: task('done', { conflicted: true }), 10: fix('done') }), '3')).toEqual({ carrier: { id: '10', done: true }, conflicted: true });
    expect(landingFacts({ 3: task('done', { conflicted: true }), 10: fix('done') }, '3')).toEqual({ conflicted: true });
    expect(carrierIn({ 3: task('done'), 10: fix('merged') }, '3')).toBeUndefined();
  });

  it('lets the fix still able to land it carry the work, where two were filed', () => {
    expect(landingFacts(settled({ 3: task('done', { conflicted: true, lastAction: CONFLICT }), 10: fix('failed'), 11: fix('done') }), '3').carrier).toEqual({ id: '11', done: true });
    expect(landingFacts(settled({ 3: task('done', { conflicted: true, lastAction: CONFLICT }), 10: fix('running'), 11: fix('done') }), '3').carrier).toEqual({ id: '11', done: true });
  });
});

describe('the merge chip says where it lands', () => {
  it('reads `Merge into main?` on a row that said its landing, and `Merge?` on one that did not', () => {
    const chips = (landsOn?: string): readonly string[] => offersOf({ reply: 'task #4 is ready', said: '', tasks: [{ taskId: '4', state: 'done', paused: false, ...(landsOn === undefined ? {} : { landsOn }) }], selected: '4' }).map((c) => c.label);
    expect(chips('main')).toEqual(['Merge into main?', 'Diff']);
    expect(chips()).toEqual(['Merge?', 'Diff']);
    expect(chips('')).toEqual(['Merge?', 'Diff']);
  });
});
