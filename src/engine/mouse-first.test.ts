// Mouse-first (R11, the owner 2026-09-14: "mouse click should work even for models and for everything"). Every
// case is the real client loop on a real terminal, driven twice — once by the key, once by the pointer — and
// what is asserted is that the two did the same thing (`drive-fixture.ts`, M1's method). Each one is a row or a
// button that was on screen and answered nothing, or answered for its neighbour.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FrontListResult } from '../core/rpc.js';
import { NEW_WORD } from '../ui/screens/cockpit-sidebar.js';
import { agreed, askedFor, clickOn, emitted, findText as find, mount, needingYou, settle, type Mounted } from './drive-fixture.js';

const ESC = String.fromCharCode(27);
const CTRL_A = String.fromCharCode(1);
const DOWN = `${ESC}[B`;
const RIGHT_ARROW = `${ESC}[C`;
const TAB = '\t';
const REPOS = [{ repo: '/r/triage', name: 'triage', attached: true, tasks: 1, counts: {}, branch: 'main' }];

/** A one-clock-cycle drive: the keys, flushed. */
const keys = (m: Mounted, ...typed: readonly string[]): void => {
  for (const k of typed) m.term.feed(k);
  m.app.flush();
};

describe('the model picker', () => {
  /** More candidates than there are digits — an Ollama install is one — so the tenth row has no key of its own. */
  const MANY: FrontListResult = {
    chosen: true,
    fronts: Array.from({ length: 11 }, (_, i) => ({ id: `v:m${String(i + 1)}`, model: `model-${String(i + 1)}`, mark: '○', short: `model-${String(i + 1)}`, quota: 'api', priced: true, selected: i === 0 })),
    roles: [],
  };

  it('takes a row past the ninth on one click, as walking to it and pressing ↵ does', () => {
    const byKey = mount({ fronts: MANY, repos: REPOS });
    keys(byKey, '/model\r');
    keys(byKey, ...Array.from({ length: 9 }, () => DOWN), '\r');

    const byClick = mount({ fronts: MANY, repos: REPOS });
    keys(byClick, '/model\r');
    clickOn(byClick, 'model-10');
    expect(agreed(byClick, byKey, 'front.select')).toEqual([{ id: 'v:m10' }]);
  });
});

describe('a card that names its consequences', () => {
  const CARD = { type: 'question.asked' as const, questionId: 'q9', text: 'the merge of #4 conflicts with main', options: ['keep', 'take back'], consequences: { keep: 'the branch stays as it is', 'take back': 'the merge is reverted on main' }, seq: 1, at: 1, taskId: '4', kind: 'question' as const };
  /** The card up, and the bar walked down onto its last choice — whose consequence is then drawn under it, so
   *  the choices are no longer the last rows of the card. */
  const onLast = (m: Mounted): Mounted => {
    emitted(m, CARD);
    keys(m, DOWN);
    return m;
  };
  const answered = (m: Mounted): readonly unknown[] => askedFor(m, 'question.answer');

  it('answers with the row you clicked when the row you are on carries a consequence line under it', () => {
    // A press counted from the bottom of the card landed on the wrong choice — or on nothing.
    const byKey = onLast(mount());
    keys(byKey, '1');
    const byClick = onLast(mount());
    clickOn(byClick, 'keep');
    expect(agreed(byClick, byKey, 'question.answer')).toEqual([{ questionId: 'q9', answer: 'keep' }]);
  });

  it('never answers with the neighbour of the row you clicked', () => {
    const m = onLast(mount());
    clickOn(m, 'take back');
    expect(answered(m)).toEqual([{ questionId: 'q9', answer: 'take back' }]);
  });

  it('takes the row under the bar from its `↵ take` button, and hides from `esc hide`', () => {
    const byKey = mount();
    emitted(byKey, CARD);
    keys(byKey, '\r');
    const byClick = mount();
    emitted(byClick, CARD);
    clickOn(byClick, '↵ take');
    expect(agreed(byClick, byKey, 'question.answer')).toEqual([{ questionId: 'q9', answer: 'keep' }]);

    const hidden = mount();
    emitted(hidden, CARD);
    for (const part of ['1. keep', '2. take back']) expect(hidden.frame().join('\n')).toContain(part);
    clickOn(hidden, 'esc hide');
    expect(answered(hidden)).toEqual([]);
    // The card is gone, its answers and its keys with it; what it asks is one row of the board.
    for (const part of ['1. keep', '2. take back', 'the branch stays as it is', 'esc hide']) expect(hidden.frame().join('\n')).not.toContain(part);
    expect(needingYou(hidden)).toEqual(['◆ the merge of #4 conflicts with main']);
  });
});

describe('the settings dialog', () => {
  // Since 2026-10-01 the theme is a row of the Look tab, all its choices on the row, and a choice is run as the
  // command it is with no turn in the conversation (`settings.set`) — the tab and the choice are both clicks.
  it('applies the choice you click, as tab and → do', () => {
    const byKey = mount({ repos: REPOS });
    keys(byKey, CTRL_A, 's');
    keys(byKey, TAB, TAB, TAB, TAB, RIGHT_ARROW);

    const byClick = mount({ repos: REPOS });
    keys(byClick, CTRL_A, 's');
    clickOn(byClick, ' Look ');
    clickOn(byClick, 'paper');
    expect(agreed(byClick, byKey, 'settings.set')).toEqual([{ line: '/theme paper' }]);
    expect(askedFor(byClick, 'turn.run')).toEqual([]);
  });
});

describe('the folder browser', () => {
  let root = '';
  const was = process.env['BRIEFY_TUI_PICKER'];
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'briefy-browse-'));
    for (const name of ['alpha', 'beta']) mkdirSync(join(root, name));
    // Something inside `beta`, so opening it shows a row that only that folder has.
    mkdirSync(join(root, 'beta', 'inside-beta'));
    process.env['BRIEFY_TUI_PICKER'] = '1';
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    if (was === undefined) delete process.env['BRIEFY_TUI_PICKER'];
    else process.env['BRIEFY_TUI_PICKER'] = was;
  });

  it('walks to the folder you click, and a second click on it opens it, as ↓ and → do', async () => {
    const byKey = mount({ repo: root, repos: [{ repo: root, name: 'here', attached: true, tasks: 0, counts: {}, branch: 'main' }] });
    clickOn(byKey, NEW_WORD.trim());
    await settle();
    keys(byKey, DOWN, RIGHT_ARROW);
    await settle();

    const byClick = mount({ repo: root, repos: [{ repo: root, name: 'here', attached: true, tasks: 0, counts: {}, branch: 'main' }] });
    clickOn(byClick, NEW_WORD.trim());
    await settle();
    clickOn(byClick, 'beta/');
    clickOn(byClick, 'beta/');
    await settle();

    for (const m of [byKey, byClick]) expect(m.frame().join('\n')).toContain('inside-beta/');
    expect(byClick.frame()).toEqual(byKey.frame());
  });
});

describe('a picker drawn on the composer\'s own rows', () => {
  const FOLDERS = [{ path: '/f/alpha', name: 'alpha', repo: true, added: false }, { path: '/f/beta', name: 'beta', repo: true, added: false }];
  const answer = (m: string): unknown => (m === 'folders.list' ? FOLDERS : null);

  it('runs the row you click, as ↓ and ↵ do', async () => {
    const byKey = mount({ answer, repos: REPOS });
    keys(byKey, '/repo add ');
    await settle();
    keys(byKey, DOWN, '\r');
    await settle();

    const byClick = mount({ answer, repos: REPOS });
    keys(byClick, '/repo add ');
    await settle();
    clickOn(byClick, 'beta');
    await settle();

    const sent = (m: Mounted): readonly unknown[] => m.fake.asked.filter((a) => a.method !== 'folders.list' && a.method !== 'repos.list' && a.method !== 'repo.files').map((a) => [a.method, a.params]);
    expect(sent(byClick)).toEqual(sent(byKey));
    expect(JSON.stringify(sent(byClick))).toContain('/f/beta');
  });
});

describe('the crew', () => {
  // Workers that have just started: a fixed 2025 stamp drew `quiet 586238m`, an age no row is laid out for (S166).
  const at = Date.now();
  const started = (taskId: string, workerId: string, adapter: string, seq: number) =>
    ({ type: 'task.started' as const, taskId, workerId, adapter, cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, seq, at: at + seq, repo: '/r/triage' });
  /** Two tasks, and the first handed to a second worker: the tree keeps the retired one, the crew does not. */
  const crew = (m: Mounted): void => {
    emitted(
      m,
      { type: 'task.created', taskId: '1', brief: 'one', compiled: null, seq: 1, at, repo: '/r/triage' },
      { type: 'task.created', taskId: '2', brief: 'two', compiled: null, seq: 2, at, repo: '/r/triage' },
      started('1', 'w1', 'codex', 3),
      started('2', 'w2', 'raw-openai', 4),
      started('1', 'w1b', 'raw-ollama', 5),
    );
  };

  it('selects the worker on the row you click, not the one at that index in the tree', () => {
    const m = mount({ repos: REPOS });
    crew(m);
    // On a worker tab, opened by a click on one row; the next click is on the *other* row.
    clickOn(m, 'raw-ollama');
    expect(m.frame().join('\n')).toContain('#1 ·');
    clickOn(m, 'raw-openai');
    expect(m.frame().join('\n')).toContain('#2 ·');
  });

  it('opens the row menu on the same worker, and its items act on it', () => {
    const m = mount({ repos: REPOS });
    crew(m);
    const row = find(m, 'raw-openai');
    m.term.feed(`${ESC}[<2;${String(row.col + 1)};${String(row.row + 1)}M`);
    m.term.feed(`${ESC}[<2;${String(row.col + 1)};${String(row.row + 1)}m`);
    m.app.flush();
    clickOn(m, 'stop');
    // A stop cannot be undone, so the box asks first (task row 74): its `Yes`, clicked, is the stop.
    expect(askedFor(m, 'task.kill')).toEqual([]);
    clickOn(m, 'Yes, stop it');
    expect(askedFor(m, 'task.kill')).toEqual([{ taskId: '2' }]);
  });
});
