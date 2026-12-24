// Task row 74 (the owner, 2026-10-06): a right click on a row of the board opens a menu of what a developer does with
// that row next — and nothing they would not ("we shouldnt give option which wont be used") — and an act that cannot be
// undone asks first in a box ("someone may have clicked it accidentally"), which knows full-auto merges by itself.
import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { routeKey, type KeyContext, type Ui } from './keymap.js';
import { confirmKey, rowMenuKey } from './keymap-dialogs.js';
import { confirmOf } from './confirm.js';
import { BOARD_MENU, rowMenuAct, rowMenuLabels, type RowMenuAct, type RowMenuAt, type RowMenuOn } from './screens/row-menu.js';
import type { BoardKind } from './screens/board-model.js';
import type { TaskNode } from './tree.js';
import { restoreTree } from './tree.js';
import { BOARD_COLUMNS, dropCommand } from '../core/board.js';
import { boardRow } from '../evals/board-fixture.js';
import { pointerStand, rectsIn, sgrReport } from '../engine/loop-fixture.js';
import { litMenu } from '../engine/menu-open.js';
import { BOARD_PANE, DIFF_PANE, focusPane, selectBoardTab, selectedIn } from './cockpit-tree.js';
import { cockpitFrom } from './screens/cockpit-live.js';

const on = (of: BoardKind, key = '141'): RowMenuOn => ({ kind: 'board', key, of });
const PR = { number: 7, url: 'https://github.com/o/r/pull/7', branch: 'feat/seven' };
const FROM = { repos: [], workers: [], branchOf: (id: string) => (id === '141' ? 'briefy/141-login' : ''), prs: [PR] };
const labels = (of: BoardKind, o: { readonly room?: boolean; readonly auto?: boolean } = {}): readonly string[] => rowMenuLabels(on(of), { room: o.room === true, auto: o.auto === true });
const item = (of: BoardKind, label: string): number => BOARD_MENU[of].findIndex((x) => x.label === label);
const act = (of: BoardKind, label: string, key = '141'): RowMenuAct | null => rowMenuAct(on(of, key), item(of, label), FROM);

const task = (over: Partial<TaskNode> = {}): TaskNode => ({
  taskId: '141', brief: 'add a login page', state: 'running', workers: [], summary: '', startedAt: 0, endedAt: null, loaded: '', goal: '', lastAction: '', branch: 'briefy/141-login', reviewOf: null, mode: '', paused: { open: 0, since: null, ms: 0 }, dismissed: false, stage: '', checks: [], costUsd: 0, estimateUsd: 0, room: false, name: '', headAt: 0, landsOn: '', inQueue: 0, inHand: false, ...over,
});
const box = (a: RowMenuAct | null, t: TaskNode, auto = false): ReturnType<typeof confirmOf> => (a === null ? null : confirmOf(a, { tasks: { 141: t }, auto }));

// F-e34 ledger: src/evals/e34/run.ts, e34/board/rules, R25 (14e34e407, 2026-08-27; owner 2026-10-22).
// Move pure dropCommand coverage here; kept names below identify every fixture in src/ui/board-menu.test.ts.
// First six triples preserve EXPECTED/right===6; last two fix the other documented exclusions independently.
// All 28 refused pairs keep a nonempty reason (six same-column twins, 22 unsupported); every row must pass.
// Retirement removes only that duplicate runner and package.json eval:e34 / scripts/evals.sh MORE_EVALS e34.
// Shared e3-01/e3-02/e3-03 inputs are unused by its run callback; src/evals/sets/e3.jsonl stays intact.
it('rules/R25: keeps all six board columns', () => { expect(BOARD_COLUMNS).toEqual(['inbox', 'running', 'needs you', 'ready', 'done', 'failed']); });
it.each([
  { from: 'inbox', to: 'running', method: 'task.resume' }, { from: 'running', to: 'inbox', method: 'task.pause' },
  { from: 'needs you', to: 'inbox', method: 'task.pause' }, { from: 'running', to: 'failed', method: 'task.kill' },
  { from: 'ready', to: 'done', method: 'task.merge' }, { from: 'failed', to: 'running', method: 'task.resume' },
  { from: 'inbox', to: 'failed', method: 'task.kill' }, { from: 'needs you', to: 'failed', method: 'task.kill' },
] as const)('rules/R25: $from -> $to calls $method', ({ from, to, method }) => {
  expect(dropCommand(from, to)).toMatchObject({ method });
});
it.each([
  ['inbox', 'inbox', 'same column'], ['inbox', 'needs you', 'nothing moves a task from "inbox" to "needs you"'],
  ['inbox', 'ready', 'nothing moves a task from "inbox" to "ready"'], ['inbox', 'done', 'nothing moves a task from "inbox" to "done"'],
  ['running', 'running', 'same column'], ['running', 'needs you', 'nothing moves a task from "running" to "needs you"'],
  ['running', 'ready', 'nothing moves a task from "running" to "ready"'], ['running', 'done', 'nothing moves a task from "running" to "done"'],
  ['needs you', 'running', 'nothing moves a task from "needs you" to "running"'], ['needs you', 'needs you', 'same column'],
  ['needs you', 'ready', 'nothing moves a task from "needs you" to "ready"'], ['needs you', 'done', 'nothing moves a task from "needs you" to "done"'],
  ['ready', 'inbox', 'nothing moves a task from "ready" to "inbox"'], ['ready', 'running', 'nothing moves a task from "ready" to "running"'],
  ['ready', 'needs you', 'nothing moves a task from "ready" to "needs you"'], ['ready', 'ready', 'same column'],
  ['ready', 'failed', 'nothing moves a task from "ready" to "failed"'], ['done', 'inbox', 'nothing moves a task from "done" to "inbox"'],
  ['done', 'running', 'nothing moves a task from "done" to "running"'], ['done', 'needs you', 'nothing moves a task from "done" to "needs you"'],
  ['done', 'ready', 'nothing moves a task from "done" to "ready"'], ['done', 'done', 'same column'],
  ['done', 'failed', 'nothing moves a task from "done" to "failed"'], ['failed', 'inbox', 'nothing moves a task from "failed" to "inbox"'],
  ['failed', 'needs you', 'nothing moves a task from "failed" to "needs you"'], ['failed', 'ready', 'nothing moves a task from "failed" to "ready"'],
  ['failed', 'done', 'nothing moves a task from "failed" to "done"'], ['failed', 'failed', 'same column'],
] as const)('rules/R25: %s -> %s refuses: %s', (from, to, refused) => {
  expect(dropCommand(from, to)).toEqual({ refused });
});

describe('each board row offers what a developer does with it next', () => {
  it('keeps right-click and . sheets open and drawn on project and worker Boards', () => {
    for (const front of [false, true]) {
      const { s, painter, build } = pointerStand({ size: { cols: 160, rows: 44 } });
      s.set({ tree: restoreTree([boardRow(0, 'done')]) });
      const cockpit = front ? s.state().ui.cockpit : selectedIn(s.state().ui.cockpit, '1');
      const owner = front ? BOARD_PANE : DIFF_PANE;
      s.patch({
        selected: front ? null : '1', boardAt: '1', diffPin: 'on',
        cockpit: focusPane(selectBoardTab(cockpit, 'board'), owner),
      });
      const pointer = build();
      try {
        ['right-click', '.'].forEach((input) => {
          painter.paintNow();
          const rect = rectsIn(s).diff;
          const y = painter.frame().findIndex((line) => line.slice(rect.x, rect.x + rect.w).includes('task 1:'));
          if (y < 0) throw new Error('Board task row is not drawn');
          if (input === 'right-click') pointer(sgrReport(2, rect.x + 4, y));
          else {
            expect(routeKey(s.keyContext('.', NO_KEYS))).toEqual([{ type: 'board-menu' }]);
            const patch = litMenu(s);
            if (patch === null) throw new Error('Lit Board row has no menu');
            s.patch(patch);
          }
          const view = cockpitFrom(s.frame());
          expect(view.boardOwner).toBe(owner);
          expect(s.state().ui.rowMenu).toMatchObject({ kind: 'board', key: '1', of: 'merge' });
          expect(view.boardMenu?.sheet.menu).toEqual(s.state().ui.rowMenu);
          const sheet = view.boardMenu?.sheet;
          if (sheet === undefined) throw new Error('Board menu is not drawn');
          painter.paintNow();
          const drawn = painter.frame().join('\n');
          expect(drawn).toContain(sheet.caption);
          expect(drawn).toContain('merge it');
          s.patch({ cockpit: selectBoardTab(s.state().ui.cockpit, 'changes') });
          expect(s.state().ui.rowMenu).toBeNull();
          expect(cockpitFrom(s.frame()).boardMenu).toBeUndefined();
          painter.paintNow();
          expect(painter.frame().join('\n')).not.toContain('merge it');
          s.patch({ cockpit: selectBoardTab(s.state().ui.cockpit, 'board') });
        });
      } finally {
        painter.stop();
      }
    }
  });

  it.each([
    [false, []], [true, ['open a pull request']], [undefined, ['open a pull request']],
  ] as const)('draws a pull request on finished work only where one can go: origin %s', (origin, offered) => {
    for (const cols of [160, 120]) {
      const { s, painter } = pointerStand({ size: { cols, rows: 44 } });
      try {
        s.set({ tree: restoreTree([boardRow(0, 'done')]) });
        const repo = s.state().attached.folder;
        s.setExtra((x) => ({ ...x, repos: [{ repo, name: 'here', attached: true, tasks: 1, counts: {}, branch: 'main', parent: '', git: 'repo', ...(origin === undefined ? {} : { origin }) }] }));
        s.patch({ selected: null, boardAt: '1', diffPin: 'on', cockpit: focusPane(selectBoardTab(s.state().ui.cockpit, 'board'), BOARD_PANE) });
        painter.paintNow();
        s.patch(litMenu(s) ?? {});
        painter.paintNow();
        const drawn = painter.frame().join('\n');
        expect(['merge it', 'open a pull request', 'open in editor', 'remove from the crew'].filter((label) => drawn.includes(label))).toEqual(['merge it', ...offered, 'open in editor', 'remove from the crew']);
        // The items after the one left out still act as themselves.
        const menu = s.state().ui.rowMenu;
        if (menu === null) throw new Error('no menu is open');
        const at = rowMenuLabels(menu, { room: false }).indexOf('open in editor');
        expect(rowMenuAct(menu, at, FROM)).toEqual({ kind: 'editor', taskId: '1' });
      } finally {
        painter.stop();
      }
    }
  });

  it('walks grouped actions in drawing order, skipping captions and gaps without changing their identities', () => {
    let menu: RowMenuAt = { ...on('merge'), x: 0, y: 0, at: 0 };
    const press = (key: Partial<typeof NO_KEYS>) => routeKey(keyContext({ key: { ...NO_KEYS, ...key }, ui: { ...keyContext().ui, rowMenu: menu } }));
    expect(press({ return: true })).toContainEqual({ type: 'row-menu', menu, item: 0 });
    for (const at of [2, 3, 1, 4, 5, 6, 6]) {
      expect(press({ downArrow: true })).toContainEqual({ type: 'patch', patch: { rowMenu: { ...menu, at } } });
      menu = { ...menu, at };
      const taken = press({ return: true }).find((command) => command.type === 'row-menu');
      expect(taken).toMatchObject({ type: 'row-menu', item: at });
    }
    for (const at of [5, 4, 1, 3, 2, 0, 0]) {
      expect(press({ upArrow: true })).toContainEqual({ type: 'patch', patch: { rowMenu: { ...menu, at } } });
      menu = { ...menu, at };
    }
    expect(box(rowMenuAct(menu, 0, FROM), task())?.title).toBe('Merge #141');
    expect(box(rowMenuAct(menu, 6, FROM), task())?.title).toBe('Remove #141');
    // Sidebar menus retain their original, ungrouped order.
    const worker: RowMenuAt = { kind: 'worker', index: 0, x: 0, y: 0, at: 1 };
    expect(rowMenuKey(keyContext({ key: { ...NO_KEYS, downArrow: true } }), worker))
      .toEqual([{ type: 'patch', patch: { rowMenu: { ...worker, at: 2 } } }]);
  });

  it('takes the sheet’s advertised letters by original identity, without typing them into the draft', () => {
    const menu: RowMenuAt = { kind: 'board', key: '141', of: 'merge', x: 0, y: 0, at: 6 };
    for (const [input, item] of [['m', 0], ['d', 1], ['o', 4], ['b', 5]] as const) {
      const commands = routeKey(keyContext({ input, ui: { ...keyContext().ui, rowMenu: menu } }));
      expect(commands).toEqual([...(input === 'm' ? [] : [{ type: 'patch', patch: { rowMenu: null } }]), { type: 'row-menu', menu, item }]);
    }
    const c = keyContext({ input: 'd' });
    const worker: RowMenuAt = { kind: 'worker', index: 0, x: 0, y: 0, at: 0 };
    expect(rowMenuKey(c, worker)).toBeNull();
    for (const key of [{ ctrl: true }, { meta: true }, { super: true }]) {
      expect(rowMenuKey({ ...c, key: { ...NO_KEYS, ...key } }, menu)).toBeNull();
    }
    expect(rowMenuKey({ ...c, input: '' }, menu)).toBeNull();
    expect(rowMenuKey(c, { ...menu, of: 'queued', at: 0 })).toBeNull();
  });

  it('leads with the move the row waits on, then what you check, then what changes something', () => {
    expect(labels('answer')).toEqual(['answer it', 'diff', 'stop']);
    expect(labels('merge')).toEqual(['merge it', 'diff', 'land it on another branch', 'open a pull request', 'open in editor', 'copy branch name', 'remove from the crew']);
    expect(labels('failed')).toEqual(['try again', 'why it failed', 'open in editor', 'remove from the crew']);
    expect(labels('resume')).toEqual(['continue it', 'diff', 'stop']);
    expect(labels('working')).toEqual(['open it', 'diff', 'tell', 'land it on another branch', 'pause', 'stop']);
    expect(labels('starting')).toEqual(['open it', 'cancel it']);
    expect(labels('stopping')).toEqual(['open it', 'diff']);
    expect(labels('queued')).toEqual(['cancel it']);
    expect(labels('pr')).toEqual(['open in browser', 'copy link', 'copy branch name']);
  });

  it('says what a pause and a stop do to a room, and on full-auto a merge overrules the hold', () => {
    expect(labels('working', { room: true })).toEqual(['open it', 'diff', 'tell', 'land it on another branch', 'close', 'stop for good']);
    expect(labels('merge', { auto: true })[0]).toBe('merge anyway');
    expect(labels('failed', { auto: true })[0]).toBe('try again');
  });

  it('runs the reply’s own lines about that row, and the calls the keys make', () => {
    expect(act('merge', 'merge it')).toEqual({ kind: 'line', text: '/merge 141', finish: false, shown: '/merge 141', asks: { kind: 'merge', taskId: '141' } });
    expect(act('merge', 'open a pull request')).toEqual({ kind: 'line', text: '/pr 141', finish: false, shown: '/pr 141', asks: { kind: 'pr', taskId: '141' } });
    expect(act('failed', 'try again')).toEqual({ kind: 'line', text: '/resume 141', finish: false, shown: '/resume 141' });
    expect(act('failed', 'why it failed')).toEqual({ kind: 'line', text: '/report 141', finish: false, shown: '/report 141' });
    // Words to tell it go in a box of its own (task row 113), where a half-written `/tell 141 ` was left in the composer.
    expect(act('working', 'tell')).toEqual({ kind: 'form', form: 'tell', taskId: '141' });
    expect(act('working', 'pause')).toEqual({ kind: 'call', method: 'task.pause', taskId: '141' });
    expect(act('queued', 'cancel it')).toEqual({ kind: 'call', method: 'task.kill', taskId: '141', asks: { kind: 'stop', taskId: '141' } });
  });

  it('runs the client’s own acts: open, its card, its checkout, its branch', () => {
    expect(act('working', 'open it')).toEqual({ kind: 'open', taskId: '141' });
    expect(act('answer', 'answer it')).toEqual({ kind: 'answer', taskId: '141' });
    expect(act('merge', 'open in editor')).toEqual({ kind: 'editor', taskId: '141' });
    expect(act('merge', 'copy branch name')).toEqual({ kind: 'copy', text: 'briefy/141-login', what: 'the branch name' });
    // A task with no branch yet has nothing to copy, so the item does nothing.
    expect(act('merge', 'copy branch name', '9')).toBeNull();
  });

  it('acts on a pull request by its `#N`: its page, its link, its branch — and nothing for one it cannot find', () => {
    expect(act('pr', 'open in browser', '#7')).toEqual({ kind: 'browser', url: PR.url });
    expect(act('pr', 'copy link', '#7')).toEqual({ kind: 'copy', text: PR.url, what: 'the link to #7' });
    expect(act('pr', 'copy branch name', '#7')).toEqual({ kind: 'copy', text: 'feat/seven', what: 'the branch name' });
    expect(act('pr', 'open in browser', '#8')).toBeNull();
  });
});

describe('what cannot be undone asks first, in words that fit the row and the dial', () => {
  it('asks nothing of what only shows something or comes back', () => {
    for (const [of, label] of [['merge', 'diff'], ['working', 'pause'], ['failed', 'try again'], ['merge', 'copy branch name']] as const) expect(box(act(of, label), task())).toBeNull();
  });

  it('a merge says where it lands; on full-auto, why full-auto held it back', () => {
    const done = task({ state: 'done', lastAction: 'not taken — review found 2 must-fix issues — they wait for you' });
    // A row that never said where it lands (one filed before task row 123) is named the way it always was.
    expect(box(act('merge', 'merge it'), done)).toMatchObject({ title: 'Merge #141', risk: 'lands on your branch now · undo is a revert commit', question: 'Merge briefy/141-login into your branch?', no: 'No, not yet', yes: 'Yes, merge it', at: 0, about: 'add a login page' });
    expect(box(act('merge', 'merge it'), done, true)).toMatchObject({ risk: 'full-auto held it back: review found 2 must-fix issues — they wait for you', question: 'Merge briefy/141-login into your branch anyway?', yes: 'Yes, merge anyway' });
    expect(box(act('merge', 'merge it'), task({ state: 'done', lastAction: 'checks passed' }), true)?.risk).toBe('full-auto has not merged it');
    // The sixth walk, 2026-11-29: a hold that names full-auto itself says it once, never "full-auto held it back: full-auto …".
    expect(box(act('merge', 'merge it'), task({ state: 'done', lastAction: 'not taken — full-auto not switched on: finished work waits for your /merge 141' }), true)?.risk).toBe('full-auto not switched on: finished work waits for your /merge 141');
  });

  it('a merge names the branch it lands on, and lands it elsewhere from the box itself (task row 123)', () => {
    const merging = act('merge', 'merge it');
    const said = box(merging, task({ state: 'done', landsOn: 'main' }));
    expect(said).toMatchObject({ risk: 'lands on main now · undo is a revert commit', question: 'Merge briefy/141-login into main?' });
    // Its third answer opens the branch box, which asks this box again once the branch is changed.
    expect(said?.other).toEqual({ label: 'No, land it on another branch…', act: { kind: 'form', form: 'into', taskId: '141', then: merging } });
    // A goal's task lands with its goal: no other branch is offered.
    expect(box(merging, task({ state: 'done', landsOn: 'main', goal: 'g1' }))?.other).toBeUndefined();
  });

  it('a pull request says it pushes; a stop says what it costs this row', () => {
    expect(box(act('merge', 'open a pull request'), task({ state: 'done' }))?.risk).toBe('pushes its branch to GitHub · cannot be taken back');
    expect(box(act('working', 'stop'), task())).toMatchObject({ title: 'Stop #141', risk: 'stops mid-step · files stay · /resume goes on', yes: 'Yes, stop it' });
    expect(box(act('resume', 'stop'), task({ state: 'paused' }))?.risk).toBe('closes where it stands · worktree stays');
    expect(box(act('queued', 'cancel it'), task({ state: 'queued' }))).toMatchObject({ title: 'Cancel #141', risk: 'leaves the queue before it starts', yes: 'Yes, cancel it' });
    expect(box(act('working', 'stop'), task({ room: true }))).toMatchObject({ title: 'Stop #141 for good', risk: 'CLI closes for good · checkout and branch stay' });
  });

  it('a removal says it is for good, and that an open agent closes first; the name shows which work it is', () => {
    expect(box(act('failed', 'remove from the crew'), task({ state: 'failed', name: 'login' }))).toMatchObject({ title: 'Remove #141', risk: 'row leaves board and crew for good', question: 'Remove it? /report 141 still knows it.', about: 'login · add a login page' });
    expect(box(act('failed', 'remove from the crew'), task({ state: 'running', room: true }))?.risk).toBe('CLI closes · row leaves board and crew for good');
  });
});

describe('the box’s keys', () => {
  const open = (at = 0): Pick<Ui, 'confirm'> => {
    const stop = box(act('working', 'stop'), task());
    if (stop === null) throw new Error('a stop asks first');
    return { confirm: { ...stop, at } };
  };
  const keys = (ui: Pick<Ui, 'confirm'>, input: string, key: Partial<typeof NO_KEYS> = {}): ReturnType<typeof routeKey> => routeKey(keyContext({ input, key: { ...NO_KEYS, ...key }, ui: { ...keyContext().ui, ...ui } }));
  const ran = (cmds: ReturnType<typeof routeKey>): boolean => cmds.some((c) => c.type === 'menu-act');

  it('keeps boxes on No, approves inline merges with Enter, and cancels on Esc', () => {
    expect(ran(keys(open(), '', { return: true }))).toBe(false);
    expect(keys(open(), '', { return: true })).toContainEqual({ type: 'patch', patch: { confirm: null } });
    expect(keys(open(), '', { escape: true })).toContainEqual({ type: 'patch', patch: { confirm: null } });
    expect(ran(keys(open(), 'n'))).toBe(false);
    expect(ran(keys(open(), '1'))).toBe(false);
    const merging = box(act('merge', 'merge it'), task({ state: 'done', landsOn: 'main' }));
    if (merging === null) throw new Error('a merge asks first');
    const menu: RowMenuAt = { ...on('merge'), x: 0, y: 0, at: 0, confirm: merging };
    const inline = (input: string, key: Partial<typeof NO_KEYS>, over: Partial<KeyContext>) => routeKey(keyContext({ ...over, input, key: { ...NO_KEYS, ...key }, ui: { ...keyContext().ui, ...over.ui, rowMenu: menu } }));
    const question = { questionId: 'q1', text: 'may I?', options: ['yes', 'no'] };
    for (const over of [{}, { focus: 'card', question }, { focus: 'card', question: { ...question, secret: true } }, { ui: { ...keyContext().ui, newTask: 'another dialog' } }] as const) {
      expect(inline('', { return: true }, over)).toEqual([{ type: 'patch', patch: { rowMenu: null } }, { type: 'menu-act', act: merging.act }]);
      expect(inline('', { escape: true }, over)).toEqual([{ type: 'patch', patch: { rowMenu: null } }]);
      expect(inline('y', {}, over)).toEqual([]);
      expect(inline('', { downArrow: true }, over)).toEqual([]);
    }
  });

  it('runs the act it was opened on with `y`, `2`, or Enter once the bar is on `Yes`', () => {
    const yes = keys(open(), 'y');
    expect(yes).toContainEqual({ type: 'menu-act', act: { kind: 'call', method: 'task.kill', taskId: '141', asks: { kind: 'stop', taskId: '141' } } });
    expect(ran(keys(open(), '2'))).toBe(true);
    expect(ran(keys(open(1), '', { return: true }))).toBe(true);
    expect(keys(open(), '', { downArrow: true })[0]).toMatchObject({ type: 'patch', patch: { confirm: { at: 1 } } });
  });

  it('holds every other key, so nothing is typed under it', () => {
    expect(keys(open(), 'x')).toEqual([]);
    // A chord is still a chord — `^Y` says it is not bound — and never the box's `y`.
    expect(ran(keys(open(), 'y', { ctrl: true }))).toBe(false);
  });
});

// Task row 123: the merge box's third answer — another branch — by its number, by the arrows and by Enter on it.
describe('the merge box lands it on another branch from the box itself', () => {
  const merging = act('merge', 'merge it');
  const asked = box(merging, task({ state: 'done', landsOn: 'main' }));
  const key = (input: string, over: Partial<KeyContext['key']> = {}): ReturnType<typeof confirmKey> => (asked === null ? [] : confirmKey(keyContext({ input, key: { ...NO_KEYS, ...over } }), asked));

  it('walks three answers and takes the third with `3` or Enter on it: the branch box, which asks the merge again', () => {
    if (asked === null) throw new Error('no box');
    const down = confirmKey(keyContext({ key: { ...NO_KEYS, downArrow: true } }), { ...asked, at: 1 });
    expect(down).toEqual([{ type: 'patch', patch: { confirm: { ...asked, at: 2 } } }]);
    const into = { type: 'menu-act', act: { kind: 'form', form: 'into', taskId: '141', then: merging } };
    expect(key('3')).toEqual([{ type: 'patch', patch: { confirm: null } }, into]);
    expect(confirmKey(keyContext({ key: { ...NO_KEYS, return: true } }), { ...asked, at: 2 })).toEqual([{ type: 'patch', patch: { confirm: null } }, into]);
    expect(key('y')).toEqual([{ type: 'patch', patch: { confirm: null } }, { type: 'menu-act', act: merging }]);
    expect(key('n')).toEqual([{ type: 'patch', patch: { confirm: null } }]);
  });

  it('takes no third answer from a box that has none', () => {
    const stop = box(act('working', 'stop'), task());
    expect(stop === null ? null : confirmKey(keyContext({ input: '3', key: NO_KEYS }), stop)).toEqual([]);
  });
});
