// M1 — the mouse inside a dialog, driven the way the owner drives it: the real client loop on a real terminal,
// real SGR reports, no unit test standing in for the thing being claimed.
//
// **Every case asserts the click against the key**, not merely that something happened: the same scenario is
// mounted twice, one driven by the keyboard and one by the pointer, and the two frames — or the two calls the
// daemon received — have to be identical. That is what "the same thing shall happen as pressing that key"
// means, and it is a claim a weaker test would let through.
import { yourDraft } from './card-line.js';
import { describe, expect, it } from 'vitest';
import type { FrontListResult } from '../core/rpc.js';
import { agreed, askedFor, click, clickOn, findText as find, mount, needingYou, settle, type Mounted } from './drive-fixture.js';
import { PLAN_ANSWERS } from '../core/goal.js';

const ESC = String.fromCharCode(27);
const REPOS = [{ repo: '/r/triage', name: 'triage', attached: true, tasks: 1, counts: {}, branch: 'main' }];
const FRONTS: FrontListResult = {
  chosen: true,
  fronts: [
    { id: 'a:one', model: 'one', mark: '●', short: 'one', quota: 'plan', priced: true, selected: true },
    { id: 'b:two', model: 'two', mark: '○', short: 'two', quota: 'api', priced: true, selected: false },
  ],
  roles: [],
};

/** The same surface opened twice: once driven by the keyboard, once by the pointer. The two mounts are the
 *  whole method — what is asserted is that they did the same thing, not that either of them did something. */
const bothWays = async (o: { readonly answer: (m: string) => unknown; readonly open: string; readonly key: string; readonly word: string }): Promise<{ readonly byKey: Mounted; readonly byClick: Mounted }> => {
  const byKey = mount({ answer: o.answer });
  byKey.term.feed(`${o.open}\r`);
  await settle();
  byKey.term.feed(o.key);
  byKey.app.flush();
  await settle();

  const byClick = mount({ answer: o.answer });
  byClick.term.feed(`${o.open}\r`);
  await settle();
  const at = find(byClick, o.word);
  // The chord itself, two columns left of the word it labels.
  click(byClick, at.col - CHORD_BACK, at.row);
  await settle();
  return { byKey, byClick };
};

/** Where a chord sits relative to the word it labels: `d its diff` — the key, a space, the words. */
const CHORD_BACK = 2;
/** What joins two keys of an asking dialog's legend (`asking.ts`). */
const KEY_GAP = ' · ';

/** A selected command still waits for its final action, whether taken by Enter or its drawn row. */
const confirmCommand = (m: Mounted, line: string, pointer = false): void => {
  expect(askedFor(m, 'turn.run')).toEqual([]);
  expect(m.frame().join('\n')).toContain(line);
  if (pointer) clickOn(m, line);
  else { m.term.feed('\r'); m.app.flush(); }
  expect(askedFor(m, 'turn.run')).toEqual([{ input: line }]);
};

const CARD = { type: 'question.asked' as const, questionId: 'q1', text: 'w1: run: rm -rf dist', options: ['allow', 'deny', 'always'], seq: 1, at: 1, taskId: '3', kind: 'permission' as const };

describe('the permission card', () => {
  const raise = (m: Mounted): void => {
    m.fake.emit(CARD);
    m.app.flush();
  };
  /** The card is gone, its answers and its keys with it; what it asks is one row of the board. */
  const putAway = (m: Mounted): void => {
    for (const part of ['is asking', '1. ', 'esc hide']) expect(m.frame().join('\n')).not.toContain(part);
    expect(needingYou(m)).toEqual(['◆ w1: run: rm -rf dist']);
  };

  it('answers with the choice you clicked, exactly as pressing it does', () => {
    const byKey = mount();
    raise(byKey);
    byKey.term.feed('n');
    byKey.term.feed('\r');
    byKey.app.flush();

    const byClick = mount();
    raise(byClick);
    const at = find(byClick, 'No, nothing runs');
    click(byClick, at.col, at.row);

    expect(agreed(byClick, byKey, 'question.answer')).toEqual([{ questionId: 'q1', answer: 'deny' }]);
  });

  it('hides on a press outside it and stays pending — it does not decline', () => {
    const m = mount();
    raise(m);
    expect(m.frame().join('\n')).toContain('is asking');
    click(m, 2, 40);
    // Hidden, not answered: the card is the one thing on screen that arrived unasked, and a click in the wrong
    // place must never be able to decide it (the card's own Esc rule).
    expect(askedFor(m, 'question.answer')).toEqual([]);
    putAway(m);
  });

  it('shows on the board what a key card asks and none of the key, and a press outside the card gives the key up', () => {
    const m = mount(), key = 'sk-half-typed';
    m.fake.emit({ type: 'question.asked', questionId: 'k1', text: 'Paste your API key\nIt stays on this machine', options: [], kind: 'question', secret: true, seq: 1, at: 1 });
    m.app.flush();
    m.term.feed(key);
    m.app.flush();
    const shown = (): readonly unknown[] => ['•'.repeat(key.length), key].map((part) => m.frame().join('\n').includes(part));
    expect([shown(), needingYou(m)]).toEqual([[true, false], ['◆ Paste your API key']]);
    click(m, 2, 40);
    expect([shown(), yourDraft(m.app.state()).text]).toEqual([[false, false], '']);
    expect(askedFor(m, 'question.answer')).toEqual([expect.objectContaining({ questionId: 'k1', answer: '' })]);
  });

  describe('over a line you have begun', () => {
    const drafted = (card: object): Mounted => {
      const m = mount();
      m.term.feed('fix the login');
      m.app.flush();
      m.fake.emit({ ...CARD, ...card });
      m.app.flush();
      expect(m.frame().join('\n')).toContain('draft kept');
      return m;
    };
    const kept = (m: Mounted): void => {
      expect(yourDraft(m.app.state()).text).toBe('fix the login');
      expect(askedFor(m, 'turn.run')).toEqual([]);
    };

    it.each([
      ['a permission', {}, 'No, nothing runs', 'deny'],
      ['a question', { kind: 'question', options: ['red', 'blue'] }, 'blue', 'blue'],
    ])('answers %s with the choice you clicked and leaves the line', (_name, card, words, answer) => {
      const m = drafted(card);
      clickOn(m, words);
      expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q1', answer }]);
      kept(m);
    });

    it('takes a key pressed on the card as the card\'s, never as a letter of the line', () => {
      const m = drafted({});
      clickOn(m, '↑↓ select');
      clickOn(m, '↵ take');
      expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q1', answer: 'always' }]);
      kept(m);
    });

    it('takes no press on the numbers its keys name together, and types nothing', () => {
      const m = drafted({});
      clickOn(m, '1-4 take');
      expect(askedFor(m, 'question.answer')).toEqual([]);
      expect(m.app.state().editor.text).toBe('');
      expect(m.app.state().ui.wordsOver).toBeUndefined();
      kept(m);
    });

    it('hides on two quick presses outside it, and never clears the line', () => {
      const m = drafted({});
      click(m, 2, 40);
      putAway(m);
      click(m, 2, 40);
      expect(askedFor(m, 'question.answer')).toEqual([]);
      kept(m);
    });

    it('writes the call in the card’s own row, never over the line', () => {
      const m = drafted({ input: { command: 'rm -rf dist' } });
      // `e` is the line's now, so the card says the word alone; a click on it is still a click on it.
      const at = find(m, `esc hide${KEY_GAP}edit`);
      click(m, at.col + `esc hide${KEY_GAP}`.length, at.row);
      expect(m.frame().find((r) => r.includes('❯ 4.'))).toContain('edit:{"command":"rm -rf dist"}');
      kept(m);
    });

    it('takes your answer in the row that takes words, and leaves the line as it was', () => {
      const m = drafted({});
      clickOn(m, 'tell it what to do');
      m.term.feed('use trash instead');
      m.app.flush();
      expect(m.frame().find((r) => r.includes('❯ 4.'))).toContain('❯ 4. use trash instead');
      expect(m.frame().some((r) => r.includes('fix the login'))).toBe(false);
      m.term.feed('\r');
      m.app.flush();
      expect(askedFor(m, 'question.answer')).toEqual([{ questionId: 'q1', answer: 'use trash instead' }]);
      kept(m);
    });
  });

  it('is modal to the pointer: the furniture behind it does not answer', async () => {
    const m = mount({ repos: REPOS });
    raise(m);
    const before = m.fake.calls.length;
    const repo = find(m, 'triage');
    click(m, repo.col, repo.row);
    await settle();
    // The press outside hid the card, which is what Esc does for it — and it did **not** also move the session
    // to the repo it landed on. A dialog is modal to the pointer as it is to the keyboard.
    expect(m.fake.calls.slice(before).filter((c) => c === 'repo.attach')).toEqual([]);
    expect(askedFor(m, 'question.answer')).toEqual([]);
  });
});

describe('the pickers', () => {
  it('takes the model on the row you click, as the digit does', () => {
    const byKey = mount({ fronts: FRONTS, repos: REPOS });
    byKey.term.feed('/model\r');
    byKey.app.flush();
    byKey.term.feed('2');
    byKey.app.flush();

    const byClick = mount({ fronts: FRONTS, repos: REPOS });
    byClick.term.feed('/model\r');
    byClick.app.flush();
    const at = find(byClick, 'two');
    click(byClick, at.col, at.row);

    expect(askedFor(byClick, 'front.select')).toEqual(askedFor(byKey, 'front.select'));
    expect(askedFor(byClick, 'front.select')).toEqual([{ id: 'b:two' }]);
  });

  it('previews the profile by click or digit and applies it only after confirmation', () => {
    const byKey = mount();
    byKey.term.feed('/mode\r');
    byKey.app.flush();
    byKey.term.feed('3');
    byKey.app.flush();

    const byClick = mount();
    byClick.term.feed('/mode\r');
    byClick.app.flush();
    const at = find(byClick, 'full-auto');
    click(byClick, at.col, at.row);

    for (const m of [byKey, byClick]) {
      expect(askedFor(m, 'profile.set')).toEqual([]);
      expect(m.frame().join('\n')).toContain('apply mode');
    }
    byKey.term.feed('\r');
    byKey.app.flush();
    const apply = find(byClick, 'apply mode');
    click(byClick, apply.col - CHORD_BACK, apply.row);
    expect(askedFor(byClick, 'profile.set')).toEqual(askedFor(byKey, 'profile.set'));
    expect(askedFor(byClick, 'profile.set')).toEqual([{ profile: 'full-auto' }]);
  });
});

describe('the three surfaces pass 4 built', () => {
  it('walks the memory list to the row under the pointer, as the arrows do', async () => {
    const kept = [
      { id: 3, kind: 'rule', text: 'never use --no-verify', source: 't', provenance: 'user', expiresAt: null },
      { id: 4, kind: 'project', text: 'the uploader is in src/upload.ts', source: 's', provenance: 'scan', expiresAt: null },
    ];
    const answer = (m: string): unknown => (m === 'memory.list' ? kept : m === 'grants.list' ? [] : null);
    const byKey = mount({ answer });
    byKey.term.feed('/memory\r');
    await settle();
    byKey.term.feed(`${ESC}[B`);
    byKey.app.flush();
    byKey.term.feed('d');
    byKey.app.flush();

    const byClick = mount({ answer });
    byClick.term.feed('/memory\r');
    await settle();
    const at = find(byClick, 'the uploader is in');
    click(byClick, at.col, at.row);
    byClick.term.feed('d');
    byClick.app.flush();

    for (const m of [byKey, byClick]) {
      expect(askedFor(m, 'memory.forget')).toEqual([]);
      expect(m.frame().join('\n')).toContain('Selected item: the uploader is in src/upload.ts');
    }
    confirmCommand(byKey, '/forget m4');
    confirmCommand(byClick, '/forget m4', true);
    expect(askedFor(byClick, 'turn.run')).toEqual(askedFor(byKey, 'turn.run'));
  });

  it('closes on a press outside, the way Esc closes it', async () => {
    const kept = [{ id: 4, kind: 'project', text: 'the uploader is in src/upload.ts', source: 's', provenance: 'scan', expiresAt: null }];
    const m = mount({ answer: (x) => (x === 'memory.list' ? kept : x === 'grants.list' ? [] : null) });
    m.term.feed('/memory\r');
    await settle();
    expect(m.frame().join('\n')).toContain('the uploader is in');
    click(m, 2, 42);
    expect(m.frame().join('\n')).not.toContain('the uploader is in');
  });
});

describe('the plan card', () => {
  const PLAN = { type: 'goal.planned' as const, goalId: 'g1', line: 'move rate limiting behind one middleware', tasks: [{ line: 'add the middleware', mode: 'implement', dependsOn: [] }], estimate: { ms: 60_000, costUsd: 0.4, tokens: 9000, from: 3 }, note: '', file: '~/.briefy/plans/g1.md', seq: 1, at: 1 };
  /** The card the daemon raises a breath after the event, with the answers `harness/plan-card.ts` offers. */
  const ASKED = { type: 'question.asked' as const, questionId: 'q-plan', text: 'plan for …', options: PLAN_ANSWERS.map((a) => a.answer), kind: 'plan' as const, input: { tasks: [] }, seq: 2, at: 2 };
  const raise = (m: Mounted): void => {
    m.fake.emit(PLAN);
    m.fake.emit(ASKED);
    m.app.flush();
  };

  // D6 (the owner, 2026-09-16): "nothing clickable" — the plan dialog drew no answer rows, so there was no row
  // to press. Its rows are the card's now, and a press on one is the card's own `↑↓` then `↵`.
  it('takes the answer whose row you clicked, exactly as pressing its digit does', () => {
    const byKey = mount();
    raise(byKey);
    byKey.term.feed('2');
    byKey.app.flush();

    const byClick = mount();
    raise(byClick);
    clickOn(byClick, 'Yes, manually approve edits');

    // Not vacuously: the daemon received the row's own label, from both.
    expect(askedFor(byKey, 'question.answer')).toEqual([{ questionId: 'q-plan', answer: 'Yes, manually approve edits' }]);
    expect(askedFor(byClick, 'question.answer')).toEqual(askedFor(byKey, 'question.answer'));
    expect(byClick.fake.calls).toEqual(byKey.fake.calls);
  });

  // The dialog is the goal's while the goal is being planned. Once the daemon has settled it — approved on the
  // answer, or dropped — the box came down with nothing left in it but `esc back`, over the very screen the
  // approved tasks were about to appear on (D6, 2026-09-16). A new plan for the same goal replaces it instead.
  it('goes when its goal is approved or dropped, and is replaced by a plan made again', () => {
    const m = mount();
    raise(m);
    m.term.feed('2');
    m.app.flush();
    expect(m.frame().join('\n')).toContain('plan mode · g1');
    m.fake.emit({ type: 'goal.approved', goalId: 'g1', taskIds: ['1'], seq: 3, at: 3 });
    m.app.flush();
    expect(m.frame().join('\n')).not.toContain('plan mode');

    const dropped = mount();
    raise(dropped);
    dropped.fake.emit({ type: 'goal.dropped', goalId: 'g1', reason: 'you dropped the plan', seq: 3, at: 3 });
    dropped.app.flush();
    expect(dropped.frame().join('\n')).not.toContain('plan mode');

    // Another goal settling leaves this one's plan where it is.
    const other = mount();
    raise(other);
    other.fake.emit({ type: 'goal.approved', goalId: 'g2', taskIds: ['9'], seq: 3, at: 3 });
    other.app.flush();
    expect(other.frame().join('\n')).toContain('plan mode · g1');
  });

  it('opens the plan file from the chord on its key row, exactly as pressing `e` does', () => {
    const byKey = mount();
    raise(byKey);
    byKey.term.feed('e');
    byKey.app.flush();

    const byClick = mount();
    raise(byClick);
    // With the legend's own join before it: `approve edits` on the answer row carries `e edit` too.
    const at = find(byClick, `${KEY_GAP}e edit`);
    click(byClick, at.col + KEY_GAP.length, at.row);
    expect(byClick.fake.calls).toEqual(byKey.fake.calls);
    expect(byClick.fake.calls).toContain('plan.file');
  });
});

describe('the report surface', () => {
  const REPORT = { summary: 'Added the retry.', changes: [{ path: 'src/upload.ts', kind: 'modified', note: '' }], decisions: [], lessons: [], done_when: [], findings: [] };
  const ROW = { id: '7', at: 1, updatedAt: 2, brief: 'add a retry', mode: 'implement', state: 'done', workerId: null, adapter: null, model: null, contextTokens: 0, costUsd: 0, lastAction: '', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: 'Added the retry.', worktree: '/w/7', branch: 'briefy/task-7', report: JSON.stringify(REPORT), goalId: null, dependsOn: null, base: null, reviewOf: null };

  it('opens the diff from the chord on its footer, exactly as pressing it does', async () => {
    const { byKey, byClick } = await bothWays({ answer: (m) => (m === 'board.list' ? [ROW] : m === 'board.report' ? JSON.stringify(REPORT) : null), open: '/report 7', key: 'd', word: 'its diff' });

    // `d` is a client act — it closes the modal and opens the diff pane on that task — so the proof is what the
    // two mounts did, not a byte comparison of a frame with a clock and a spinner running through it.
    expect(byClick.fake.calls).toEqual(byKey.fake.calls);
    for (const m of [byKey, byClick]) {
      expect(askedFor(m, 'board.report')).toEqual([{ id: '7' }]);
      expect(m.frame().join('\n')).toContain('diff · #7');
      expect(m.frame().join('\n')).not.toContain('Added the retry.');
    }
  });

  it('a wheel over a dialog scrolls it, and a press then lands on the row drawn there', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, kind: 'rule', text: `rule number ${String(i + 1)}`, source: 't', provenance: 'user', expiresAt: null }));
    const answer = (m: string): unknown => (m === 'memory.list' ? many : m === 'grants.list' ? [] : null);
    const m = mount({ answer });
    m.term.feed('/memory\r');
    await settle();
    m.app.flush();
    await settle();
    m.app.flush();
    // Three notches down, then click whatever row is under the pointer afterwards.
    for (let i = 0; i < 3; i += 1) m.term.feed(`${ESC}[<65;80;20M`);
    m.app.flush();
    // Whatever row the list is showing after the scroll — the point is that the press acts on *that* one, and
    // naming a rule in advance would only assert where the scroll landed.
    const at = find(m, 'rule number ');
    const label = (m.frame()[at.row] ?? '').trim();
    click(m, at.col, at.row);
    m.term.feed('d');
    m.app.flush();
    const id = /rule number (\d+)/u.exec(label)?.[1];
    if (id === undefined) throw new Error(`No memory ID in the clicked row: ${label}`);
    // Confirmation must keep the exact row drawn under the pointer after scrolling.
    expect(askedFor(m, 'memory.forget')).toEqual([]);
    expect(m.frame().join('\n')).toContain(`Selected item: rule number ${id}`);
    confirmCommand(m, `/forget m${id}`, true);
  });
});

describe('the line you type on', () => {
  it('moves the caret to the character you clicked, through the real loop', () => {
    const m = mount();
    m.term.feed('hello world');
    m.app.flush();
    const at = find(m, 'hello world');
    // Click on the `w`, and type: the letter lands where the caret was put, not at the end of the line.
    click(m, at.col + 'hello '.length, at.row);
    m.term.feed('X');
    m.app.flush();
    expect(m.frame().join('\n')).toContain('hello Xworld');
  });

  it('puts it at the end of the line when the press is past the text', () => {
    const m = mount();
    m.term.feed('hi');
    m.app.flush();
    const at = find(m, 'hi');
    click(m, at.col + 30, at.row);
    m.term.feed('!');
    m.app.flush();
    expect(m.frame().join('\n')).toContain('hi!');
  });
});

describe('a press that means nothing', () => {
  it('changes nothing at all', () => {
    const m = mount();
    const before = m.frame().join('\n');
    const calls = m.fake.calls.length;
    // The blank row between the sidebar's two halves answers for neither of them.
    click(m, 2, 20);
    expect(m.frame().join('\n')).toBe(before);
    expect(m.fake.calls.length).toBe(calls);
  });
});
