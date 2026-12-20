import { describe, expect, it } from 'vitest';
import { guessOf, offerRow, offersOf } from './offer.js';
import { decisionOf } from './screens/offer-card.js';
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
  // The walk, 2026-11-30: the film's take stood only under the reply that spelt `#6`; the chat's next answer said `/drop 6`,
  // and the take was drawn nowhere — live and after a restart alike. The newest waiting take is what such an answer is about.
  // The owner, 2026-11-30: "show the offer only once" — the take then hung under every answer. Only the reply the room
  // reopened on carries it (`reopened`); heard live, it stands under its own reply alone.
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
    const shown = (i: { readonly reply: string; readonly reopened?: boolean; readonly said?: string }): number => offersOf({ said: 'it looks cartoonic', tasks, selected: null, ...i }).filter((c) => c.label === ask).length;
    expect(shown({ reply: 'Task 6 made your film.', said: 'event: task #6 done — your film' })).toBe(1);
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
  // The owner's screenshot, 2026-10-27 21:24: g176's own audit task #2188 reported "14 findings" in its summary, and the
  // chat drew `14 findings. Fix them? [y]` and `Merge [m]` under it — a fix filed beside the goal, or one piece of the goal
  // landed by itself. Chips come off the row's typed fields: its goal, and what its review counted.
  it('offers no fix for a number in the words and no merge for a goal’s task', () => {
    const news = 'task #2188 done — Board pane P1 audit: comparison table, 14 findings and 5 Board-only build tasks · on branch chore/audit-board-rows: it lands with goal g176 · /report 2188 has the details';
    expect(offersOf({ reply: news, said: `event: ${news}`, tasks: [{ ...row('2188', 'done'), goal: 'g176' }], selected: null })).toEqual([{ key: 'd', label: 'Diff', line: '/review 2188' }]);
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
    // Task row 105: a failed branch's news, in either wording, cannot offer to merge a finished task.
    const legacyFailures = [
      'Goal g1 failed. All 4 tasks finished, but tests fail on the combined branch.',
      'Goal g1 failed: the branch checks are red.',
      'goal g1 failed — its branch fails its own checks: test ✗ (…)',
    ];
    for (const failed of [
      ...legacyFailures,
      'Keep failed jobs visible failed — its branch fails its own checks: test ✗ (…)',
      'Keep failed jobs visible (g1) failed — its branch fails its own checks: test ✗ (…)',
      'planned work failed — its branch fails its own checks: test ✗ (…)',
      'Fix parser — drops tokens failed — checks red',
      'Fix parser — drops tokens — preserve whitespace (g1) failed — its branch fails its own checks: test ✗ (…)',
    ]) {
      expect(offersOf({ reply: `${failed}\nTask #3 added that test.`, said: `event: ${failed}`, tasks, selected: '3' }), failed).toEqual([{ key: 'd', label: 'Diff', line: '/review 3' }]);
      expect(offersOf({ reply: 'Task #3 added that test; see /why g1.', said: `event: ${failed}`, tasks, selected: '3' }), failed).toEqual([{ key: 'd', label: 'Diff', line: '/review 3' }]);
    }
    for (const success of [
      'Goal g1 is done: all 4 tasks landed.',
      'Keep failed jobs visible done — checks passed.',
      'Explain why goal g1 failed done — checks passed.',
      'Keep failed, done and waits words in titles',
      'The earlier run failed — a rerun fixed it.',
      'The rerun passed.\nThe earlier run failed — a rerun fixed it.',
    ]) {
      for (const said of [
        '',
        'how did #3 go',
        'event: task #3 done — checks passed',
        'event: task #3 done — Fixed the test that failed — now stable · on branch feat/stable: /merge 3 lands it',
        'event: goal g1 done — Fixed the test that failed — now stable',
        'event: Keep failed jobs visible done — Fixed the test that failed — now stable',
        'event: Fix parser — drops tokens done — Fixed the test that failed — now stable',
        'event: Fix parser — drops tokens merged — Fixed the test that failed — now stable',
        'event: Fix parser — drops tokens dropped — checks failed — stopped by you',
        'event: Fix parser — drops tokens waits — checks failed — needs your answer',
        'event: Fix parser — drops tokens waits on #4 — checks failed — needs your answer',
      ]) {
        expect(offersOf({ reply: `${success}\nTask #3 added the test.`, said, tasks, selected: '3' }), success).toEqual([
          { key: 'm', label: 'Merge?', line: '/merge 3' },
          { key: 'd', label: 'Diff', line: '/review 3' },
        ]);
      }
    }
  });
  it('reads the task off Briefy\'s own news or the selection, never off a reply\'s or a person\'s words', () => {
    expect(offersOf({ reply: 'it failed on the second test', said: 'what happened to #4', tasks: [row('4', 'failed')], selected: '4' }).map((c) => c.line)).toEqual(['/resume 4', '/diff 4']);
    expect(offersOf({ reply: 'PR #67 is green', said: 'how is the PR', tasks: [row('67', 'done')], selected: null })).toEqual([]);
    expect(offersOf({ reply: 'it failed', said: 'what happened to #4', tasks: [row('4', 'failed')], selected: null })).toEqual([]);
    expect(offersOf({ reply: 'still going', said: 'how is it', tasks: [row('5', 'running')], selected: '5' }).map((c) => c.line)).toEqual(['/diff 5', '/pause 5']);
    // Running work asks nothing (the owner, 2026-11-11): its moves are shortcuts, never a `Pause #5?` card whose Enter pauses it.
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

// Task row 123: the chip that lands finished work names the branch it lands on, where the daemon said it.
// The 17-job matrix, 2026-11-30: "add a --json flag and open a PR" finished on "Merge #1 into main?" alone.
describe('work whose request asked for a pull request', () => {
  const node = (brief: string, publishes?: 'pr' | 'push', pushed?: string): Parameters<typeof offerRow>[0] => ({ tasks: { 1: { state: 'done', summary: '', paused: { open: 0, since: null, ms: 0 }, landsOn: 'main', goal: '', mode: 'implement', stage: '', brief, ...(publishes === undefined ? {} : { publishes }), ...(pushed === undefined ? {} : { pushed }) } } });
  const offered = (brief: string, publishes?: 'pr' | 'push') => offersOf({ reply: 'task #1 is ready', said: '', tasks: [offerRow(node(brief, publishes), '1')], selected: '1' });
  const ASKED = 'Add a --json flag to the CLI, then open a PR.\nConstraint: Never add co-author lines to commits or the PR\nDone when: A PR is open with the change';
  it('leads with opening it, or with the push where origin is no GitHub; the merge stays an option', () => {
    const chips = offered(ASKED, 'pr');
    expect(chips.map((c) => [c.label, c.line])).toEqual([['Open the pull request for #1?', '/pr 1'], ['Merge into main?', '/merge 1'], ['Diff', '/review 1']]);
    expect(decisionOf(chips)?.question.line).toBe('/pr 1');
    expect(offered(ASKED).map((c) => c.label)).toHaveLength(3);
    expect(offered(ASKED, 'push').map((c) => c.label)[0]).toBe('Push the branch of #1 to origin?');
  });
  // The third 17-job matrix, 2026-11-30: "Push the branch of #1 to origin?" under a head origin/json-flag already held.
  it('offers no push origin already holds: the merge comes first', () => {
    expect(offersOf({ reply: 'task #1 is ready', said: '', tasks: [offerRow(node(ASKED, 'push', 'json-flag'), '1')], selected: '1' }).map((c) => c.line)).toEqual(['/merge 1', '/review 1']);
    expect(offered(ASKED, 'pr').map((c) => c.line)[0]).toBe('/pr 1');
    // The fourth matrix, 2026-12-01: once Briefy pushed it and opened its PR as the work finished, no PR is offered again.
    expect(offersOf({ reply: 'task #1 is ready', said: '', tasks: [offerRow(node(ASKED, 'pr', 'briefy/task-1'), '1')], selected: '1' }).map((c) => c.line)).toEqual(['/merge 1', '/review 1']);
  });
  it('offers the merge first where the request asked for none, or refused one', () => {
    for (const brief of ['Add a --json flag to the CLI', 'Add a --json flag; never open a PR', 'Add a flag and don’t make a pull request']) {
      expect(offered(brief, 'pr').map((c) => c.line), brief).toEqual(['/merge 1', '/review 1']);
    }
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
