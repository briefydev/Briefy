import { describe, expect, it } from 'vitest';
import { idleOf, placeholderOf, routeLine } from './derive.js';
import { keyContext } from '../evals/kit.js';
import { frontList } from '../evals/frame-fixture.js';
import { PLACEHOLDER_MAX } from './screens/cockpit-strip.js';
import { cellsIn } from '../core/width.js';
import { emptyCockpit } from './cockpit-tree.js';
import type { Question } from './state.js';
import { restoreTree } from './tree.js';
import { boardRow, observedTasks } from '../evals/board-fixture.js';

it.each([2_000, 20_000])('stops looking for activity at the first active task among %i rows', (count) => {
  const tree = restoreTree(Array.from({ length: count }, (_, i) => boardRow(i, 'running')));
  let reads = 0;
  const tasks = observedTasks(tree, () => { reads += 1; });
  expect(idleOf({ busy: false, tree: { ...tree, tasks } })).toBe(false);
  expect(reads).toBe(1);
  reads = 0;
  expect(idleOf({ busy: true, tree: { ...tree, tasks } })).toBe(false);
  expect(reads).toBe(0);
  expect(idleOf({ busy: false, tree: restoreTree([boardRow(0, 'done')]) })).toBe(true);
});

const question: Question = { questionId: 'p-9', text: 't', options: ['allow', 'deny', 'always'], kind: 'permission' };
/** The card a task raises before it starts: no choices, only words — the one the owner answered on 2026-09-16. */
const WORDS: Question = { questionId: 'q62', text: 'Before task #1 starts, 1 thing the repo and memory do not settle:\n1. which test runner to use', options: [], kind: 'question', taskId: '1' };
/** The bar on the first row, nothing addressed, nothing hidden: how every card arrives. */
const empty = { fronts: null, selected: null, rows: [], answering: null, choice: 0, cardHidden: null, cockpit: emptyCockpit, diffPin: 'auto' as const };
/** The permission card's field is its fourth walkable row: yes, always, no, then "Tell it what to do instead". */
const ON_FIELD = 3;

describe('where one submitted line goes', () => {
  it('answers a words-only card with the line typed at it, because its bar is already on the field (D2, the owner, 2026-09-16)', () => {
    // The owner read "▸ Type your answer" with the bar on it, typed the answer and pressed Enter — and the line
    // was filed as task #2 and a second worker spawned for a sentence. The card's only row is the field.
    expect(routeLine('vitest, the repo already has it', { ...empty, question: WORDS, attached: null, busy: false })).toEqual({ go: 'answer', id: 'q62' });
    // A mixed card walked onto its field is addressed the same way, with or without the key that put it there.
    expect(routeLine('use pnpm', { ...empty, question, attached: null, busy: false, choice: ON_FIELD })).toEqual({ go: 'answer', id: 'p-9' });
    // Hidden with Esc, a card takes nothing — not even with an address left over from before it was put away.
    // The composer says "Enter brings it back", never that it is listening (§6).
    expect(routeLine('build a hello world app', { ...empty, question: WORDS, attached: null, busy: false, cardHidden: 'q62' }).go).toBe('turn');
    expect(routeLine('build a hello world app', { ...empty, question, attached: null, busy: false, answering: 'p-9', choice: ON_FIELD, cardHidden: 'p-9' }).go).toBe('turn');
  });

  it('answers the open card with your words once you addressed it, and starts work until then', () => {
    // Space addresses the card (`ui.answering`); the key table has always said "or space, then your words".
    expect(routeLine('use pnpm, not npm', { ...empty, question, attached: null, busy: true, answering: 'p-9' })).toEqual({ go: 'answer', id: 'p-9' });
    // Unaddressed, a typed line is new work: a card that quietly ate a brief cost the owner two tasks (2026-09-03).
    expect(routeLine('build a hello world app', { ...empty, question, attached: null, busy: false }).go).toBe('turn');
    // An address to another card is not this one's.
    expect(routeLine('use pnpm', { ...empty, question, attached: null, busy: false, answering: 'other' }).go).toBe('turn');
    // The card you just addressed wins over a worker you addressed earlier (the owner's drive, 2026-09-03).
    expect(routeLine('use pnpm', { ...empty, question, attached: '7', busy: false, answering: 'p-9' })).toEqual({ go: 'answer', id: 'p-9' });
    // Commands and your own shell still reach past the card.
    // `/diff <id>` is the client's own act now (§7): it opens the pane rather than asking for the change as text.
    expect(routeLine('/diff 1', { ...empty, question, attached: null, busy: false }).go).toBe('open');
    expect(routeLine('/trace 1', { ...empty, question, attached: null, busy: false }).go).toBe('turn');
    // A sentence that starts with a command's name opened that command's screen. It is a turn, as the daemon reads it.
    for (const line of ['/report on the outage', '/report outage', '/memory leak in the worker', '/memory leaks', '/diff is empty']) {
      expect([line, routeLine(line, { ...empty, question: null, attached: null, busy: false })]).toEqual([line, { go: 'turn', id: '' }]);
      expect([line, routeLine(line, { ...empty, question: null, attached: null, busy: true })]).toEqual([line, { go: 'queue', id: '' }]);
    }
    expect(['/report 1', '/memory', '/memory rule'].map((line) => routeLine(line, { ...empty, question: null, attached: null, busy: false }).go)).toEqual(['open', 'open', 'open']);
    expect(routeLine('!ls', { ...empty, question, attached: null, busy: false }).go).toBe('turn');
    // A kind-less y/n confirmation never eats a chat line — it does not say it takes words (R20 review).
    const confirm: Question = { questionId: 'q9', text: 'undo this?', options: ['y', 'n'] };
    expect(routeLine('what changed?', { ...empty, question: confirm, attached: null, busy: false }).go).toBe('turn');
  });

  it('tells the addressed worker while it runs, queues while busy, runs otherwise', () => {
    const running = { ...empty, rows: [{ taskId: '7', state: 'running' }] };
    expect(routeLine('go on', { ...running, question, attached: '7', busy: false })).toEqual({ go: 'tell', id: '7' });
    // An address outlives its worker: a line to one that has finished is new work, not a tell the daemon refuses
    // and the composer loses (R20 review, blocker).
    const finished = { ...empty, rows: [{ taskId: '7', state: 'done' }] };
    expect(routeLine('go on', { ...finished, question, attached: '7', busy: false }).go).toBe('turn');
    expect(routeLine('next thing', { ...empty, question: null, attached: null, busy: true }).go).toBe('queue');
    expect(routeLine('add a test', { ...empty, question: null, attached: null, busy: false }).go).toBe('turn');
    expect(routeLine('/exit', { ...empty, question: null, attached: null, busy: false }).go).toBe('quit');
  });

  // The dry run runs on no model: `/model` there opened a picker with no row, drawn nowhere, that still held Esc — the
  // line did nothing and the next Esc did nothing either (task row 55). It says why instead, and opens nothing.
  it('opens the picker only with a model in it, and says why otherwise', () => {
    const none = { ...empty, question: null, attached: null, busy: false };
    expect(routeLine('/model', { ...none, fronts: frontList() })).toEqual({ go: 'open', id: '', opens: { picking: true, pick: -1, pickFor: 0 } });
    const unlisted = routeLine('/model', { ...none, fronts: { ...frontList(), fronts: [] } });
    expect([unlisted.go, unlisted.opens]).toEqual(['say', undefined]);
    expect(unlisted.said).toContain('no model to pick');
    expect(routeLine('/model', none).said).toContain('still being listed');
    // With an argument it is a move the daemon makes, as before.
    expect(routeLine('/model add box http://localhost:1', { ...none, fronts: { ...frontList(), fronts: [] } }).go).toBe('turn');
  });
});

describe('the quiet line on an empty composer', () => {
  const ui = keyContext().ui;
  // P3: the line invites rather than warns, and there is exactly one of them a state. The states are who has
  // the keys — attached to a worker, a card holding them, a turn running, or nobody.
  const states = {
    nothing: placeholderOf(ui, { busy: false, focus: 'input' }),
    attached: placeholderOf({ ...ui, attached: '60' }, { busy: false, focus: 'input' }),
    running: placeholderOf(ui, { busy: true, focus: 'input' }),
    card: placeholderOf(ui, { busy: false, focus: 'card', card: question }),
    open: placeholderOf({ ...ui, answering: 'p-9', choice: ON_FIELD }, { busy: false, focus: 'card', card: question }),
  } as const;

  it('says the card is open once ⏎ opened it, or the key reads as having done nothing (#62, the owner)', () => {
    expect(states.open).toBe('Type your answer, then Enter');
    // The card you opened outranks a worker you attached to earlier, exactly as `routeLine` sends the line.
    expect(placeholderOf({ ...ui, answering: 'p-9', choice: ON_FIELD, attached: '60' }, { busy: false, focus: 'card', card: question })).toBe(states.open);
    // An opening left over from a card answered elsewhere is not this card's: its keys are still answers, so
    // saying "type your answer" over it would let the first `y` of a sentence allow a permission (R20 review).
    expect(placeholderOf({ ...ui, answering: 'q62' }, { busy: false, focus: 'card', card: question })).toBe(states.card);
  });

  it('says "type your answer" over a words-only card from the start, never "answer the card, or type" (D2, the owner, 2026-09-16)', () => {
    // The bar is on the field before any key is pressed, and typing there can mean nothing but the answer — so
    // the line has to say so before the first letter, not after a ⏎ nothing on screen asked for. "Answer the
    // card, or type" over that card is what sent the owner's answer off as task #2.
    expect(placeholderOf(ui, { busy: false, focus: 'card', card: WORDS })).toBe(states.open);
    // A mixed card with its bar on a choice keeps the other line: there `y` allows and a sentence is new work.
    expect(placeholderOf(ui, { busy: false, focus: 'card', card: question })).toBe(states.card);
    // Put away with Esc it is not listening, whatever the bar or the address says; the one way back is the line.
    expect(placeholderOf({ ...ui, cardHidden: 'q62' }, { busy: false, focus: 'card', card: WORDS })).toBe('A card is waiting — Enter brings it back');
    expect(placeholderOf({ ...ui, answering: 'p-9', choice: ON_FIELD, cardHidden: 'p-9' }, { busy: false, focus: 'card', card: question })).toBe('A card is waiting — Enter brings it back');
  });

  it('says one simple thing a state', () => {
    // The design, 2026-10-22: the reference CLIs' own invitations, and `/` the way to every command.
    expect(states.nothing).toBe('Ask Briefy, or / for commands');
    expect(states.attached).toBe('Message #60');
    expect(states.running).toBe('Add a follow-up, or / for commands');
    expect(states.card).toBe('Answer the card, or type');
    // A card is the thing waiting on you even mid-turn, and the worker you are attached to outranks both:
    // `routeLine` gives `tell` only while attached, so that is the only state whose Enter reaches a worker.
    expect(placeholderOf(ui, { busy: true, focus: 'card' })).toBe(states.card);
    expect(placeholderOf({ ...ui, attached: '60' }, { busy: true, focus: 'card' })).toBe(states.attached);
  });

  it('warns about nothing, and fits the line it is drawn on', () => {
    for (const line of Object.values(states)) {
      // A warning is not a placeholder (the owner, 2026-09-08): no em dash and no negation, in any state. A hyphen inside a
      // word — `follow-up` — is no dash.
      expect(line).not.toMatch(/—|(?<!\w)-|-(?!\w)|\bnot\b/u);
      // The composer cuts at forty cells, so a line longer than that is a word cut mid-token (§12).
      expect(cellsIn(line)).toBeLessThanOrEqual(PLACEHOLDER_MAX);
    }
  });
});
