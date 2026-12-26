// §1 — plan mode must not leave the cockpit. `screenFromEvent` turned `goal.planned` into a `ScreenView` and
// `frame.ts` drew it as a **full screen**: the sidebar, the crew, the strip and every pane off the terminal,
// for a card about a worker you could then no longer see. The cockpit is the only screen (M17).
//
// Each case fails on a revert of the fix it is about.
import { describe, expect, it } from 'vitest';
import { planFrame } from './frame.js';
import { cockpitScreen } from './cockpit.js';
import { cockpitFrom } from './cockpit-live.js';
import { PLAN_CARD as CARD, PLANNED_GOAL as PLANNED, rowTexts, wideFrame } from '../../evals/frame-fixture.js';
import { screenFromEvent } from './from-events.js';
import { eventModal } from './cockpit-event.js';
import { cardFocusKey } from '../card-keys.js';
import { modalKeys } from '../keymap-dialogs.js';
import { NO_KEYS, routeKey } from '../keymap.js';
import { keyContext } from '../../evals/kit.js';
import type { FrameInput } from './frame.js';
import { mount } from '../../engine/drive-fixture.js';
import { boardRow } from '../../evals/board-fixture.js';

/** A plan file long enough to eat the title, which is what a goal typed as a sentence produces. */
const LONG_FILE = '/tmp/f_plan/plans/g1-add-a-readme-and-then-a-licence-and-then-a-changelog-and-a-contributing-guide.md';

const planned = (over: Partial<FrameInput['ui']> = {}): FrameInput => {
  const f = wideFrame();
  const view = screenFromEvent(PLANNED);
  return { ...f, question: CARD, ui: { ...f.ui, screen: view, ...over } };
};

const drawn = (f: FrameInput): readonly string[] => rowTexts(cockpitScreen(cockpitFrom(f)));
/** The plan card's four answers, one row each. */
const PLAN_ROWS = 4;
/** The rows pinned under the top dialog, as text. */
const pinnedOf = (f: FrameInput): readonly string[] => (cockpitFrom(f).modals?.at(-1)?.pinned ?? []).map((row) => row.map((cell) => cell.text).join(''));

describe('a plan opens as a dialog on the cockpit, never as a screen over it', () => {
  it.each(['awaiting', 'failed', 'dropped'] as const)('settles the plan dialog for its persisted %s outcome', (state) => {
    const m = mount();
    try {
      m.fake.emit(PLANNED);
      expect(m.frame().join('\n')).toContain('plan mode · g1');
      m.fake.emit({ type: 'goal.dropped', goalId: 'g0', state, reason: 'another plan stopped', seq: 2, at: 2 });
      expect(m.app.state().ui.screen?.kind).toBe('plan');
      m.fake.emit({ type: 'goal.dropped', goalId: 'g1', state, reason: 'the plan stopped', seq: 3, at: 3 });
      expect(m.frame().join('\n').includes('plan mode · g1')).toBe(state === 'awaiting');
      expect(m.app.state().ui.screen?.kind ?? null).toBe(state === 'awaiting' ? 'plan' : null);
    } finally { m.app.quit(); }
  });

  it('keeps the sidebar and the strip on screen', () => {
    const f = planned();
    const rows = planFrame(f).map((r) => r.line.map((span) => span.text).join(''));
    // The repo the sidebar names is still drawn, which it could not be while S6 replaced the whole terminal.
    expect(rows.some((line) => line.includes('repos'))).toBe(true);
    expect(rows.some((line) => line.includes('plan mode · g1'))).toBe(true);
  });

  it('shows every character of the plan it asks about', () => {
    const view = screenFromEvent({ ...PLANNED, line: 'ship a\u202eb', note: 'as c\u200bd', tasks: PLANNED.tasks.map((task) => ({ ...task, line: 'run e\u2066f' })) });
    const said = JSON.stringify(view);
    for (const part of ['ship a', 'as c', 'run e']) expect(said).toContain(`${part}${String.raw`\\u{`}`);
    expect(said).not.toMatch(/[\u202e\u200b\u2066]/u);
  });

  it('names the goal and leaves the plan file quiet at the right of the title row', () => {
    const title = drawn(planned()).find((line) => line.includes('plan mode · g1')) ?? '';
    expect(title).toContain('plan mode · g1');
    expect(title).toContain('plans/g1.md');
    expect(title.indexOf('plans/g1.md')).toBeGreaterThan(title.indexOf('plan mode'));
  });

  it('says why the plan is one task to its last word, and names the file the daemon wrote (§25.87 row 6)', () => {
    const note = 'the planner did not answer (the request was refused by the model this repo has on its supervisor) — this runs as one task';
    const view = screenFromEvent({ ...PLANNED, note, file: '/tmp/h/plans/g1-move-rate-limiting.md' });
    const modal = view === null ? null : eventModal(view, { wide: 76, scroll: 0 });
    const texts = (modal?.cells ?? []).map((row) => row.map((cell) => cell.text).join('').trim());
    expect(texts.find((line) => line.startsWith('why'))).toContain('the planner did not answer');
    expect(texts.join(' ').replace(/\s+/gu, ' ')).toContain(note.replace(/^the planner did not answer /u, ''));
    expect(modal?.note).toBe('/tmp/h/plans/g1-move-rate-limiting.md');
  });

  // One fact, every surface (the conflict-settled-once goal): the plan dialog shows what was kept on its own goal.
  it('shows the words kept on its own goal, whole, and none of another goal’s', () => {
    const kept = 'move rate limiting behind one shared middleware\nYou reported a conflict: the tests need bare ids\nThe owner settled it: this holds — the rows drop them';
    const f = planned();
    const mine = drawn({ ...f, watched: { ...f.watched, owners: { g1: kept, g2: 'the other goal’s own words' } } }).join('\n');
    expect(mine).toContain('your word on this goal, kept for every task of it');
    expect(mine).toContain('The owner settled it: this holds');
    expect(mine).not.toContain('the other goal’s own words');
    expect(drawn(f).join('\n')).not.toContain('your word on this goal');
  });

  it('shows its goal’s kept words on the plain plan card too, where the plan dialog is not open', () => {
    const f = wideFrame();
    const card = { ...CARD, goalId: 'g1' };
    const asking = { ...f, question: card, conversation: { ...f.conversation, screen: { ...f.conversation.screen, questions: [card] } } };
    const kept = drawn({ ...asking, watched: { ...asking.watched, owners: { g1: 'Ship it\nThe owner settled it: this holds — keep the ids' } } }).join('\n');
    expect(kept).toContain('your word on this goal, kept for every task of it');
    expect(kept).toContain('keep the ids');
    expect(drawn({ ...asking, watched: { ...asking.watched, owners: { g2: 'the other goal’s own words' } } }).join('\n')).not.toContain('the other goal’s own words');
  });

  it('carries the goal, the steps, the estimate and what it was estimated from', () => {
    const rows = drawn(planned());
    const said = rows.join('\n');
    expect(said).toContain('move rate limiting behind one shared middleware');
    expect(said).toContain('extract the limiter');
    expect(said).toContain('from 12 finished tasks');
    expect(said).toContain('64k');
    // The steps are numbered, and every one of them is drawn — not only the first.
    expect(said).toContain('add the middleware');
    const cells = cockpitFrom(planned()).modals?.at(-1)?.cells.map((row) => row.map((cell) => cell.text).join('')) ?? [];
    // Between the `╌╌╌` rules at the opened dialog's indent, numbered as the reference numbers its plan
    // (`1. `), with the numbering column kept inside it (`dialog.ts indented`).
    expect(cells[0]?.trim().replaceAll('╌', '')).toBe('');
    expect(cells[3]).toBe('   1. extract the limiter into src/limit.ts so both routes can reach it');
    expect(cells[4]).toBe('   2. add the middleware');
  });

  // Walk 2, 2026-11-28: the card's estimate was one row cut at its edge, `~1 min · ~10% of your window  from 2`.
  it('keeps each part of the estimate whole on a narrow card, what it was estimated from under its column', () => {
    const view = screenFromEvent({ ...PLANNED, estimate: { ms: 60_000, costUsd: 0, tokens: 21_000, from: 2 } });
    const rows = (wide: number): readonly string[] => (eventModal(view, { wide, scroll: 0 })?.cells ?? []).map((row) => row.map((cell) => cell.text).join('').trimEnd());
    const estimate = (wide: number): readonly string[] => {
      const all = rows(wide), at = all.findIndex((r) => r.includes('estimate'));
      return all.slice(at, all.findIndex((r) => r.includes('variance'))).map((r) => r.trim());
    };
    expect(estimate(90)).toEqual([expect.stringMatching(/^estimate {2}█+░+ {2}21k {2}~1 min · ~\d+% of your window$/u), 'from 2 finished tasks in this repo']);
    expect(estimate(60)).toEqual([expect.stringMatching(/^estimate {2}█+░+$/u), expect.stringMatching(/^21k {2}~1 min · ~\d+% of your window$/u), 'from 2 finished tasks in this repo']);
  });

  // D6 (the owner, 2026-09-16): the legend said `1 run it  2 run with cards  3 say what to change` over a dialog
  // that drew no answers at all, and `3` dropped the plan. The rows are the card's own answers, the bar is on the
  // one you are on, and the key row reads the same words as the rows — through the one card model (R7).
  it('draws the three answers as rows under the plan, with the bar on the one you are on and a pick per row', () => {
    const picks = cockpitFrom(planned()).modals?.at(-1)?.picks ?? [];
    const rows = pinnedOf(planned());
    // A blank, the sentence, then the numbered answers — the grammar's pinned block at the one indent every
    // dialog has (`dialog.ts`).
    expect(rows).toEqual(['', '   Do you want to proceed?', ' ❯ 1. Yes, and use auto mode', '   2. Yes, manually approve edits', '   3. No, drop this plan', expect.stringMatching(/^ {3}4\. Say what to change — it plans again {2,}space$/u)]);
    // What each row stands for is the row's to say (M1): the answers count from zero, and nothing above them —
    // the plan, the blank, the sentence — is anybody's.
    expect(picks.slice(-PLAN_ROWS)).toEqual([0, 1, 2, 3]);
    expect(picks.slice(0, -PLAN_ROWS).every((pick) => pick === null)).toBe(true);
    // The bar follows the choice.
    expect(pinnedOf(planned({ choice: 1 }))[3]).toBe(' ❯ 2. Yes, manually approve edits');
    // …and all of it is on the screen the client draws, under the plan and above the legend.
    const screen = drawn(planned());
    const at = (text: string): number => screen.findIndex((line) => line.includes(text));
    expect(at('❯ 1. Yes, and use auto mode')).toBeGreaterThan(at('variance'));
    expect(at('No, drop this plan')).toBeLessThan(at('↑↓ select'));
  });

  it('says on its legend the same words its rows say, and offers what a card offers', () => {
    const m = cockpitFrom(planned()).modals?.at(-1);
    // The digits are on the rows themselves now (`1. Yes, and use auto mode`), and so is every other key that takes one, so the legend does not say them twice.
    expect(m?.keys?.map((k) => `${k.key} ${k.word}`)).toEqual(['↵ take', '↑↓ select', 'esc hide', 'e edit']);
    // A dialog you opened: its box wears the accent, not the warn ink a card waits in.
    expect(m?.kind).toBe('opened');
    // A press on one of its rows is a press on a card's row (`pointer-dialog.ts` reads the dialog by this name).
    expect(m?.id).toBe('card');
  });

  it('walks its answers with the arrows and reads its plan with the page keys', () => {
    const on = (key: Partial<typeof NO_KEYS>): ReturnType<typeof routeKey> => {
      const base = keyContext({ question: CARD, focus: 'card', key: { ...NO_KEYS, ...key } });
      return routeKey({ ...base, ui: { ...base.ui, screen: screenFromEvent(PLANNED) } });
    };
    expect(on({ downArrow: true })).toEqual([{ type: 'patch', patch: { choice: 1, answering: null } }]);
    expect(on({ pageDown: true })).toEqual([{ type: 'scroll-modal', by: 1, unit: 'pages' }]);
  });

  // The orchestrator saw `plan /tmp/…/plans/g1-….md` where the title should be: the painter cut the title to make
  // room for the whole note, so a long plan path ate `plan mode · g1` down to its first word.
  it('keeps its title whole and cuts the file first when the row is narrow', () => {
    const f = planned();
    const view = screenFromEvent({ ...PLANNED, file: LONG_FILE });
    for (const columns of [120, 80]) {
      const rows = drawn({ ...f, size: { ...f.size, columns }, ui: { ...f.ui, screen: view } });
      const title = rows.find((line) => line.includes('plan mode')) ?? '';
      expect(title).toContain('plan mode · g1');
      // The file is still there, in the middle-cut shape a path keeps its name under, at the right of the tray's title
      // row (the tray's glass edge holds no words, 2026-10-14).
      expect(title).toContain('…');
      expect(title).toMatch(/guide\.md +│/u);
    }
  });

  it('draws one dialog, not the plan and a plain card over it', () => {
    const modals = cockpitFrom(planned()).modals ?? [];
    expect(modals.filter((m) => m.title.includes('asking'))).toHaveLength(0);
    expect(modals.at(-1)?.title).toBe('plan mode · g1');
  });

  it('goes with its card when the card is put away, and comes back with it', () => {
    const away = cockpitFrom(planned({ cardHidden: 'q-plan' })).modals ?? [];
    expect(away.filter((m) => m.title.startsWith('plan mode'))).toHaveLength(0);
    const back = cockpitFrom(planned()).modals ?? [];
    expect(back.at(-1)?.title).toBe('plan mode · g1');
  });

  // …and it takes its **keys** with it. A hidden dialog that still answered the page keys is keystrokes going
  // nowhere: the pane behind stops paging (R20 review). The arrows are the card's own now — its answers are rows
  // — so the dialog never takes them while a card is up, hidden or not.
  it('leaves the arrows to the card, and the page keys alone once the card is put away', () => {
    const key = (over: Partial<FrameInput['ui']>, flag: Partial<typeof NO_KEYS>): ReturnType<typeof modalKeys> => {
      const base = keyContext({ question: CARD, key: { ...NO_KEYS, ...flag } });
      return modalKeys({ ...base, ui: { ...base.ui, screen: screenFromEvent(PLANNED), ...over } });
    };
    expect(key({}, { upArrow: true })).toBeNull();
    expect(key({}, { pageUp: true })).toEqual([{ type: 'scroll-modal', by: -1, unit: 'pages' }]);
    expect(key({ cardHidden: 'q-plan' }, { pageUp: true })).toBeNull();
  });

  // A dialog is a thing you look at, and a screen reader has none: the three event screens are still built for
  // it, row by row, or `/why` and the gate announce nothing at all (E62, R20 review blocker).
  it.each([
    { line: 'One task. Share the limiter. Keep both routes covered.', held: false, title: 'Share the limiter' },
    { line: '', held: true, title: 'Extract the limiter' },
    { line: '', held: false, title: 'planned work' },
  ])('is read out row by row with canonical title "$title"', ({ line, held, title }) => {
    const m = mount({ caps: { reader: true }, board: held ? [{ ...boardRow(0, 'running'), name: 'Extract the limiter', goalId: PLANNED.goalId }] : [] });
    try {
      m.fake.emit({ ...PLANNED, line });
      m.app.flush();
      const said = m.term.written.join('').replace(/\s+/gu, ' ');
      expect(said).toContain(`planned work ${title}`);
      expect(said).not.toContain('goal Share');
      expect(said).not.toContain('Keep both routes covered');
      expect(said).toContain('extract the limiter into src/limit.ts');
      // The card's own estimate words (the first-time walk, 2026-11-28: the dialog and the card said two estimates).
      expect(said).toContain('64k ~10 min , ~$0.51 from 12 finished tasks in this repo');
      expect(said).toContain('plans/g1.md');
      expect(said).toContain('Yes, manually approve edits');
    } finally { m.app.quit(); }
  });
});

describe('the plan dialog answers as its rows say', () => {
  const on = (input: string): ReturnType<typeof cardFocusKey> => cardFocusKey({ ...keyContext({ question: CARD, focus: 'card' }), input });

  it('1, 2 and 3 send the three answers the rows read — the very labels the daemon offered', () => {
    expect(on('1')).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'q-plan', answer: 'Yes, and use auto mode' }, said: 'briefy · Yes, and use auto mode' });
    expect(on('2')).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'q-plan', answer: 'Yes, manually approve edits' }, said: 'briefy · Yes, manually approve edits' });
    expect(on('3')).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'q-plan', answer: 'No, drop this plan' }, said: 'briefy · No, drop this plan' });
  });

  it('↵ takes the row the bar is on, and Space opens the words row so a sentence is feedback', () => {
    const enter = cardFocusKey({ ...keyContext({ question: CARD, focus: 'card', key: { ...NO_KEYS, return: true } }), ui: { ...keyContext({ question: CARD }).ui, choice: 1 } });
    expect(enter).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'q-plan', answer: 'Yes, manually approve edits' }, said: 'briefy · Yes, manually approve edits' });
    expect(on(' ')).toEqual([{ type: 'patch', patch: { answering: 'q-plan', choice: 3 } }]);
  });

  it('`e` opens the plan document rather than its JSON in the composer', () => {
    expect(on('e')).toEqual([{ type: 'edit-plan' }]);
  });
});
