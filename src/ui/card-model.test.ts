import { describe, expect, it } from 'vitest';
import { saidFor } from './card-keys.js';
import { addressedCard, answerable, barAt, choicesFor, typedHint, walkable } from './card-model.js';
import { PLAN_ANSWERS } from '../core/goal.js';
import type { Question } from './state.js';

const permission = (input?: unknown): Question => ({
  questionId: 'p-1',
  text: 'worker-5: run: npm install · shell in the worktree',
  options: ['allow', 'deny', 'always'],
  kind: 'permission',
  detail: { who: 'worker-5', run: 'run: npm install', reach: 'shell in the worktree', reversible: false },
  ...(input === undefined ? {} : { input }),
});

describe('the one card model (S5, S6)', () => {
  // `allow` reads `yes`, not `once`: the cost column beside it already says "this once", and a label that
  // repeated it was one of the words the owner cut from the card (2026-09-04).
  // Two forms, because the two surfaces have different room: the floor's card gives each answer a line and
  // reads it as a sentence; the room's inline card puts them all on one line and takes the one-word form.
  it('draws a permission as a sentence a line, with a one-word form for the inline card', () => {
    const bare = choicesFor(permission());
    // The words row is the refusal it is, in the reference CLI's own words (the owner, 2026-09-16).
    expect(bare.map((c) => `${c.key} ${c.label}`)).toEqual(['y Yes, once', 'a Yes, and remember this', 'n No, nothing runs', 's No, and tell it what to do differently']);
    // The words row's short form is what the key row reads beside `space` — one reading for every choice (D6).
    expect(bare.map((c) => c.short)).toEqual(['once', 'always', 'no', 'answer in words']);
    // `always` is the one answer that changes tomorrow, and it says how far it reaches: the line under its row.
    expect(bare.map((c) => c.cost)).toEqual([undefined, 'this repo, this exact line, for 7 days', undefined, undefined]);
    const withInput = choicesFor(permission({ command: 'npm install' }));
    // A command has no change to open, so no `v`: only an edit the card cut short offers it (`cockpit-card.test.ts`).
    expect(withInput.map((c) => c.key)).toEqual(['y', 'a', 'n', 's', 'e']);
    expect(withInput.filter((c) => c.quiet === true).map((c) => c.key)).toEqual(['e']);
    // Only three of them send an answer; `s` opens the composer instead, and a digit picks by this list.
    expect(answerable(permission({ x: 1 })).map((c) => c.answer)).toEqual(['allow', 'always', 'deny']);
    // The arrows land on those three and on `s`, and never on the two that only show something.
    expect(walkable(permission({ x: 1 })).map((c) => c.key)).toEqual(['y', 'a', 'n', 's']);
  });

  it('draws the answers for the rest of a session and for the project, each with what it covers under it', () => {
    const drawn = choicesFor({ ...permission(), options: ['allow', 'session', 'project', 'deny'], consequences: { session: 'Bash(make tidy:*)', project: 'Bash(make tidy:*), saved in the file' } });
    expect(drawn.map((c) => [c.key, c.label, c.cost])).toEqual([
      ['y', 'Yes, once', undefined], ['r', 'Yes, for the rest of its session', 'Bash(make tidy:*)'], ['a', 'Yes, always in this project', 'Bash(make tidy:*), saved in the file'], ['n', 'No, nothing runs', undefined], ['s', 'No, and tell it what to do differently', undefined],
    ]);
  });

  it('numbers a plan card and leaves a free-text question to words alone', () => {
    const plan: Question = { questionId: 'q1', text: 'goal…', options: ['start', 'not yet'], kind: 'plan' };
    // A plan-kind card takes words too, so it offers the same `s say` row the permission does.
    expect(choicesFor(plan).map((c) => c.key)).toEqual(['1', '2', 's']);
    // `y` answers as `y` on the wire and reads as the word — `y yes  n no`, never `y y  n n` (the owner's screenshot).
    const yn: Question = { questionId: 'q3', text: 'undo this?', options: ['y', 'n'] };
    expect(choicesFor(yn).map((c) => `${c.key} ${c.label} → ${c.answer}`)).toEqual(['y Yes → y', 'n No → n']);
    expect(choicesFor(yn).map((c) => c.short)).toEqual(['yes', 'no']);
    // A permission that offers the letters alone reads as the same words, and sends the same letters.
    expect(answerable({ ...permission(), options: ['y', 'n'] }).map((c) => [c.label, c.short, c.answer])).toEqual([['Yes', 'yes', 'y'], ['No', 'no', 'n']]);
    // The verifier's card (fix 5): its three answers by their own letter, each with what it does under it.
    const verify: Question = { questionId: 'verify-12-0', text: 'the verifier refused the report — `test` failed\ntest:\nFAIL sum', options: ['retry', 'accept', 'kill'], kind: 'question', consequences: { retry: 'sends it back with what failed', accept: 'takes the work as done', kill: 'stops it and keeps the branch' } };
    expect(choicesFor(verify).map((c) => `${c.key} ${c.label} → ${c.answer}`)).toEqual(['r retry → retry', 'a accept → accept', 'k kill → kill', 's Tell it what to do instead → ']);
    expect(choicesFor(verify).map((c) => c.cost)).toEqual(['sends it back with what failed', 'takes the work as done', 'stops it and keeps the branch', undefined]);
    // An option the model named takes its words from the card alone, whatever the word is.
    const named = { ...yn, options: ['constructor', 'toString'], consequences: { toString: 'prints it' } };
    expect(choicesFor(named).slice(0, 2)).toEqual([{ key: '1', answer: 'constructor', short: 'constructor', label: 'constructor' }, { key: '2', answer: 'toString', short: 'toString', label: 'toString', cost: 'prints it' }]);
    expect(saidFor(named, 'constructor')).toMatch(/ · constructor$/u);
    const free: Question = { questionId: 'q2', text: 'which auth scheme?', options: [], kind: 'question' };
    // Words alone: its one row opens the field and sends nothing by itself (#62 — with no row, ↵ took nothing).
    expect(choicesFor(free).map((c) => ({ label: c.label, answer: c.answer, words: c.words }))).toEqual([{ label: 'Type your answer', answer: '', words: true }]);
    expect(typedHint(free)).toContain('type your answer');
    // The permission hint leads with space, because y/a/n eat a sentence's first letter otherwise.
    expect(typedHint(permission())).toMatch(/^space, /u);
    expect(typedHint(plan)).toContain('feedback');
  });

  // D6 (the owner, 2026-09-16): the plan dialog's legend said `run it · run with cards · say what to change` over
  // rows that said `Yes, and use auto mode · Yes, manually approve edits · No, drop this plan`, and `3` dropped
  // the plan. The goal's plan card reads the daemon's own table for its rows, its short forms and its words row.
  it("draws the goal's plan card from the one table the daemon offers its answers from", () => {
    const plan: Question = { questionId: 'q4', text: 'plan for …', options: PLAN_ANSWERS.map((a) => a.answer), kind: 'plan', input: { tasks: [] } };
    const rows = choicesFor(plan);
    expect(rows.map((c) => `${c.key} ${c.label}`)).toEqual(['1 Yes, and use auto mode', '2 Yes, manually approve edits', '3 No, drop this plan', 's Say what to change — it plans again', 'e edit the plan file']);
    expect(rows.map((c) => c.short)).toEqual(['auto', 'with cards', 'drop', 'say what to change', 'edit']);
    // The digits answer with the very labels; the words row and `e` send nothing by themselves.
    expect(answerable(plan).map((c) => c.answer)).toEqual(PLAN_ANSWERS.map((a) => a.answer));
    expect(walkable(plan).map((c) => c.key)).toEqual(['1', '2', '3', 's']);
    expect(rows.find((c) => c.key === 'e')?.quiet).toBe(true);
  });
});

describe('when a card is addressed — one reading for the keys, the router and the composer (D2, 2026-09-16)', () => {
  const free: Question = { questionId: 'q62', text: 'which test runner?', options: [], kind: 'question' };
  const fresh = { answering: null, choice: 0, cardHidden: null };

  it('is addressed the moment its bar stands on the field, which is where a words-only card begins', () => {
    // The owner's card had one row, "▸ Type your answer", with the bar on it — and the line typed under it was
    // filed as task #2. A bar on the field is an address whether or not a key put it there.
    expect(addressedCard(fresh, free)).toBe(true);
    expect(addressedCard(fresh, permission())).toBe(false);
    // The permission card's field is its last walkable row: walked there, the same card is addressed.
    expect(addressedCard({ ...fresh, choice: walkable(permission()).length - 1 }, permission())).toBe(true);
    // Taken with Space, `s` or ⏎: the explicit address still counts on its own card, and never on another's.
    expect(addressedCard({ ...fresh, answering: 'p-1' }, permission())).toBe(true);
    expect(addressedCard({ ...fresh, answering: 'q62' }, permission())).toBe(false);
  });

  it('is never addressed while hidden, and a kind-less y/n card never is at all', () => {
    expect(addressedCard({ ...fresh, cardHidden: 'q62' }, free)).toBe(false);
    expect(addressedCard({ ...fresh, answering: 'q62', cardHidden: 'q62' }, free)).toBe(false);
    expect(addressedCard(fresh, { questionId: 'q3', text: 'undo this?', options: ['y', 'n'] })).toBe(false);
    expect(addressedCard(fresh, null)).toBe(false);
  });

  it('holds the bar to the last row when `choice` came from a card with more rows', () => {
    expect(barAt(free, 7)).toBe(0);
    expect(barAt(permission(), 1)).toBe(1);
    expect(barAt(permission(), 9)).toBe(walkable(permission()).length - 1);
  });
});
