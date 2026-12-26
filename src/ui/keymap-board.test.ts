// The board's keys (the Briefy tab, 2026-09-24): it has them only once Tab or a click gave them to it; the arrows walk
// it, ⏎ opens the lit row on a worker tab, a chip's letter runs the chip's line like the reply's own chip, and any
// other letter goes back to the composer and is typed there — the board never swallows typing.
import { yourDraft } from '../engine/card-line.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { keyContext } from '../evals/kit.js';
import { fakeClient, TEST_CAPS } from '../evals/frame-fixture.js';
import { createSession } from '../engine/session.js';
import { routeKey, NO_KEYS, type Command, type KeyContext, type Ui } from './keymap.js';
import { boardKey, TYPED, type BoardKey } from './keymap-board.js';
import { cockpitEscape, prefixCommands } from './keymap-cockpit.js';
import { BOARD_PANE, DIFF_PANE, DOCK_PANE, boardLocalTo, boardTabOf, emptyCockpit, focusPane, openingCockpit, scrolledIn, selectBoardTab, selectedIn, tabOf, workerOfTab } from './cockpit-tree.js';
import { patchedUi } from './ui-patch.js';
import type { Verified } from './verification.js';
import { boardDetails, boardFold } from './board-actions.js';
import { focusOf, openDiff } from './derive.js';

const ROWS: readonly BoardKey[] = [
  { key: '81', section: 'needs you', chips: [{ key: 'd', label: 'Diff', line: '/diff 81' }, { key: 'p', label: 'Pause', line: '/pause 81' }], opens: '81', loud: false },
  { key: '83', section: 'needs you', chips: [{ key: 'm', label: 'Merge?', line: '/merge 83' }, { key: 'd', label: 'Diff', line: '/diff 83' }], opens: '83', loud: true },
  { key: '#2', section: 'pull requests', chips: [], opens: '84', loud: false },
];

const onBoard = focusPane(openingCockpit, BOARD_PANE);
const at = (o: Partial<KeyContext> & { readonly boardAt?: string | null; readonly inChat?: boolean } = {}): KeyContext => {
  const base = keyContext();
  const { boardAt, inChat, ...over } = o;
  return keyContext({ board: ROWS, ...over, ui: { ...base.ui, cockpit: inChat === true ? openingCockpit : onBoard, boardAt: boardAt ?? null, ...over.ui } });
};
const press = (input: string, key: Partial<KeyContext['key']> = {}, o: Parameters<typeof at>[0] = {}): Command[] | typeof TYPED | null => boardKey(at({ ...o, input, key: { ...NO_KEYS, ...key } }));
const patchOf = (cmds: Command[] | typeof TYPED | null): Partial<Ui> | undefined => {
  for (const c of Array.isArray(cmds) ? cmds : []) if (c.type === 'patch') return c.patch;
  return undefined;
};
const mode = (view: NonNullable<Ui['cockpit']['boardView']>, over: Partial<KeyContext> = {}): KeyContext => {
  const base = at(over);
  return { ...base, ui: { ...base.ui, cockpit: { ...base.ui.cockpit, boardView: view } } };
};
const modePress = (view: Parameters<typeof mode>[0], input: string, key: Partial<KeyContext['key']> = {}, over: Partial<KeyContext> = {}) =>
  boardKey(mode(view, { ...over, input, key: { ...NO_KEYS, ...key } }));

it.each([
  ['s', [{ type: 'open-switch', taskId: '83' }]],
  ['n', [{ type: 'open-new-task' }]],
] as const)('opens the existing task forms with %s on the board', (input, commands) => {
  expect(routeKey(at({ input, boardAt: '83' }))).toEqual(commands);
});

it('keeps task form shortcuts useful on empty rows and out of filter text', () => {
  expect(routeKey(at({ input: 'n', board: [] }))).toEqual([{ type: 'open-new-task' }]);
  expect(routeKey(at({ input: 's', board: [{ key: 'plan', opens: '', chips: [], loud: true }] }))).toEqual([
    { type: 'say', text: 'this row has no task to switch' },
  ]);
  expect(patchOf(modePress({ query: '' }, 'n'))?.cockpit?.boardView?.query).toBe('n');
});

it.each(['board', 'changes', 'review', 'checks'] as const)('opens %s help in its focused pane, even with a retained draft', (tab) => {
  const base = at();
  const cockpit = selectBoardTab(onBoard, tab);
  const context = at({ ui: { ...base.ui, cockpit }, input: '?', editor: { ...base.editor, text: 'keep this draft', cursor: 15 } });
  expect(routeKey(context)).toEqual([{ type: 'patch', patch: { focus: 'help', keysOn: tab, keysAt: { folds: {}, top: 0 } } }]);
  expect(prefixCommands({ input: '?', ctrl: false }, { ui: context.ui, columns: 120, screenRows: 40, dock: 0 }))
    .toContainEqual({ type: 'patch', patch: { focus: 'help', keysOn: tab, keysAt: { folds: {}, top: 0 } } });
  const chat = { ...context, editor: base.editor, ui: { ...context.ui, cockpit: focusPane(cockpit, DOCK_PANE) } };
  expect(routeKey(chat)).toEqual([{ type: 'patch', patch: { focus: 'help', keysOn: 'chat', keysAt: { folds: {}, top: 0 } } }]);
});

it.each([['[', 'checks', ']'], [']', 'changes', '[']])('cycles %s to %s from filter and peek while retaining their board state', (input, destination, back) => {
  for (const view of [{ query: 'retry' }, { peek: '81' }]) {
    const context = mode(view, { input });
    const cycled = patchedUi(context.ui, patchOf(routeKey(context)) ?? {});
    expect(boardTabOf(cycled.cockpit)).toBe(destination);
    expect(cycled.cockpit.boardView).toEqual(view);
    const returned = patchedUi(cycled, patchOf(routeKey({ ...context, input: back, ui: cycled })) ?? {});
    expect(boardTabOf(returned.cockpit)).toBe('board');
    expect(returned.cockpit.boardView).toEqual(view);
  }
  expect(patchOf(modePress({ query: 'retry' }, '?'))?.cockpit?.boardView?.query).toBe('retry?');
  expect(modePress({ peek: '81' }, '?')).toEqual([{ type: 'patch', patch: { focus: 'help', keysOn: 'board', keysAt: { folds: {}, top: 0 } } }]);
});

it.each(['answer', 'asks', 'card', 'landing'])('opens the displayed changes key on a %s row without a chip', (kind) => {
  const context = at({ input: 'd', board: [{ key: '81', chips: [], opens: '81', loud: true, kind }] });
  const cockpit = patchOf(routeKey(context))?.cockpit;
  expect(cockpit === undefined ? null : boardTabOf(cockpit)).toBe('changes');
  expect(cockpit === undefined ? null : tabOf(cockpit).focused).toBe(BOARD_PANE);
});

it('answers the selected row’s visible choices through the card and refuses stale or missing choices', () => {
  const question = { questionId: 'q81', taskId: '81', repo: '/other', kind: 'question' as const, text: 'Which fixture?', options: ['use fixture', 'cancel'] };
  const base = at({ question, board: ROWS.map((row) => row.key === '81' ? { ...row, answers: question.options } : row) });
  const ui = { ...base.ui, cardHidden: question.questionId };
  const context = { ...base, ui, focus: focusOf(ui, base, base.editor) };
  expect(routeKey({ ...context, input: '?' })).toEqual([{ type: 'patch', patch: { focus: 'help', keysOn: 'board', keysAt: { folds: {}, top: 0 } } }]);
  for (const cockpit of [focusPane(onBoard, DOCK_PANE), focusPane(emptyCockpit, DIFF_PANE)]) {
    expect(routeKey({ ...context, input: '1', ui: { ...ui, cockpit } })).toEqual([{ type: 'patch', patch: { cardHidden: null, choice: 0 } }]);
  }
  expect(routeKey({ ...context, key: { ...NO_KEYS, downArrow: true }, ui: { ...ui, cardHidden: null } })).toEqual([
    { type: 'patch', patch: { choice: 1, answering: null } },
  ]);
  expect(routeKey({ ...context, input: '1' })).toEqual([
    { type: 'call', method: 'question.answer', params: { questionId: 'q81', answer: 'use fixture', repo: '/other' }, said: '#81 · use fixture' },
    { type: 'patch', patch: { choice: 0, answering: null, cardHidden: null, modalScroll: 0 } },
  ]);
  expect(routeKey({ ...context, input: 't' })).toEqual([
    { type: 'patch', patch: { cockpit: focusPane(onBoard, DOCK_PANE) } },
    { type: 'patch', patch: { summoned: 'q81', cardHidden: null, choice: 0, answering: null, modalScroll: 0 } },
    { type: 'patch', patch: { answering: 'q81', choice: 2 } },
  ]);
  expect(routeKey({ ...context, input: '9' })).toEqual([{ type: 'say', text: 'that answer is no longer available' }]);
  expect(routeKey({ ...context, input: '1', question: { ...question, options: ['new choice'] } })).toEqual([{ type: 'say', text: 'that answer is no longer available' }]);
  expect(routeKey({ ...context, input: '1', question: null, focus: focusOf(ui, { question: null, login: null }, base.editor) })).toEqual([{ type: 'say', text: 'that question is no longer available' }]);
  const kindless = { questionId: question.questionId, taskId: question.taskId, options: question.options, text: question.text };
  expect(routeKey({ ...context, input: 't', question: kindless })).toEqual([{ type: 'say', text: 'this card does not take a written answer' }]);
});

it('opens a card that takes several with the picked answer ticked, and sends nothing yet', () => {
  const question = { questionId: 'q81', taskId: '81', kind: 'question' as const, text: 'Which checks?', options: ['lint', 'types'], several: true as const };
  const base = at({ question, board: ROWS.map((row) => row.key === '81' ? { ...row, answers: question.options } : row) });
  const ui = { ...base.ui, cardHidden: question.questionId };
  expect(routeKey({ ...base, ui, focus: focusOf(ui, base, base.editor), input: '2' })).toEqual([
    { type: 'patch', patch: { cockpit: focusPane(onBoard, DOCK_PANE) } },
    { type: 'patch', patch: { summoned: 'q81', cardHidden: null, choice: 0, answering: null, modalScroll: 0 } },
    { type: 'patch', patch: { ticks: { q81: ['types'] }, choice: 1, answering: null } },
  ]);
});

const sessionHere = (): ReturnType<typeof createSession> => createSession({
  client: fakeClient(() => null).client, caps: TEST_CAPS,
  repo: '/project', candidate: 'fake:one', adapters: [], pending: [],
  fronts: null, board: [], profile: 'auto-edits', tail: [],
}, { cols: 120, rows: 40 });

it('answers and opens words for the selected pending plan beyond the hidden oldest card', () => {
  const oldest = { questionId: 'q-old', kind: 'plan' as const, text: 'plan for "oldest"', options: ['approve', 'cancel'], input: { tasks: [] } };
  const selected = { ...oldest, questionId: 'q-selected', text: 'plan for "selected"', repo: '/project' };
  const session = sessionHere();
  for (const [seq, question] of [oldest, selected].entries()) session.event({ ...question, type: 'question.asked', seq: seq + 1, at: seq + 1 });
  session.patch({ cockpit: onBoard, boardAt: selected.questionId, cardHidden: oldest.questionId });
  session.updateEditor((editor) => ({ ...editor, text: 'keep this draft', cursor: 15 }));
  const digit = session.keyContext('1', NO_KEYS);
  expect(digit.question?.questionId).toBe(oldest.questionId);
  expect(digit.board?.find((row) => row.key === selected.questionId)?.answers).toEqual(['approve', 'cancel']);
  expect(routeKey(digit)).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'q-selected', answer: 'approve', repo: '/project' }, said: 'briefy · approve' });
  expect(routeKey({ ...digit, questions: [oldest] })).toEqual([{ type: 'say', text: 'that question is no longer available' }]);
  expect(routeKey({ ...digit, input: 't', questions: [oldest] })).toEqual([{ type: 'say', text: 'that question is no longer available' }]);
  expect(routeKey({ ...digit, questions: [oldest, { ...selected, options: ['new choice'] }] })).toEqual([{ type: 'say', text: 'that answer is no longer available' }]);
  for (const command of routeKey(session.keyContext('t', NO_KEYS))) if (command.type === 'patch') session.patch(command.patch);
  const words = session.keyContext('', NO_KEYS);
  expect(words.question?.questionId).toBe(selected.questionId);
  expect(words.ui.answering).toBe(selected.questionId);
  expect(words.ui.cardHidden).toBeNull();
  expect(tabOf(words.ui.cockpit).focused).toBe(DOCK_PANE);
  expect([yourDraft(session.state()).text, words.editor.text]).toEqual(['keep this draft', '']);
});

it('takes no answer on the row of a chat’s card, and brings that card up on Enter, put away or behind another', () => {
  const first = { questionId: 'q-first', text: 'reach a.example:443?', options: ['y', 'n'], repo: '/project' };
  const second = { ...first, questionId: 'q-second', text: 'Run this outside the sandbox?\nmake deploy' };
  for (const key of [first.questionId, second.questionId]) {
    const session = sessionHere();
    for (const [seq, question] of [first, second].entries()) session.event({ ...question, type: 'question.asked', seq: seq + 1, at: seq + 1 });
    session.patch({ cockpit: onBoard, boardAt: key, cardHidden: first.questionId });
    for (const digit of ['1', '2']) expect(routeKey(session.keyContext(digit, NO_KEYS)).filter((c) => c.type === 'call')).toEqual([]);
    for (const command of routeKey(session.keyContext('', { ...NO_KEYS, return: true }))) if (command.type === 'patch') session.patch(command.patch);
    const up = session.keyContext('', NO_KEYS);
    expect([up.question?.questionId, up.ui.cardHidden, tabOf(up.ui.cockpit).focused]).toEqual([key, null, DOCK_PANE]);
  }
});

it('routes Changes arrows and Enter locally, then Esc returns to Board with its row intact', () => {
  const base = at();
  const context = at({
    ui: { ...base.ui, boardAt: '83', cockpit: selectBoardTab(onBoard, 'changes') },
    boardPane: { rows: [], at: '83', focused: true, reading: { taskId: '83', hunks: [], files: [
      { file: 'first.ts', added: 1, removed: 0 }, { file: 'second.ts', added: 2, removed: 0 },
    ] } },
  });
  const ui = patchedUi(context.ui, patchOf(routeKey({ ...context, key: { ...NO_KEYS, downArrow: true } })) ?? {});
  expect(tabOf(ui.cockpit).boardLocal?.changes).toEqual({ selected: 'second.ts', top: 0 });
  const whole = patchedUi(ui, patchOf(routeKey({ ...context, ui, key: { ...NO_KEYS, return: true } })) ?? {});
  expect(tabOf(whole.cockpit).boardLocal?.changes).toEqual({ selected: 'second.ts', top: 0, whole: true });
  const preview = patchedUi(whole, patchOf(routeKey({ ...context, ui: whole, key: { ...NO_KEYS, return: true } })) ?? {});
  expect(tabOf(preview.cockpit).boardLocal?.changes?.whole).toBe(false);
  const back = patchedUi(preview, patchOf(routeKey({ ...context, ui: preview, key: { ...NO_KEYS, escape: true } })) ?? {});
  expect(boardTabOf(back.cockpit)).toBe('board');
  expect(back.boardAt).toBe('83');
  expect(tabOf(back.cockpit).focused).toBe(BOARD_PANE);
  expect(boardKey({ ...context, ui: { ...context.ui, cockpit: focusPane(context.ui.cockpit, DOCK_PANE) }, key: { ...NO_KEYS, downArrow: true } })).toBeNull();
});

// Walk 6: `/diff g1` from the chat opened the goal's tab with the chat folded, and Esc took three presses to get home —
// Changes → Board, then the folded chat box on that tab (the next line went from there), then the Briefy tab.
it('goes home from a change `/diff` opened in one Esc, the chat open beside a goal; the file list’s own ⏎ still steps back', () => {
  const files = [{ file: 'a.ts', added: 1, removed: 0 }, { file: 'b.ts', added: 1, removed: 0 }];
  const press = (ui: Ui, key: Partial<KeyContext['key']>): Ui => patchedUi(ui, patchOf(routeKey({ ...at(), ui, boardPane: { reading: { files, hunks: [], taskId: '83' }, at: '83', rows: [], focused: true }, key: { ...NO_KEYS, ...key } })) ?? {});
  const goalFrom = (ui: Ui): Ui => {
    const goal = patchedUi(ui, openDiff(ui, 'g1'));
    expect([goal.cockpit.front, workerOfTab(goal.cockpit), tabOf(goal.cockpit).focused, goal.cockpit.dockCollapsed]).toEqual([false, 'g1', DIFF_PANE, false]);
    // ↓ walks the change's list; the way back is the tab's, not the list's place, so it holds.
    const back = press(press(goal, { downArrow: true }), { escape: true });
    expect([back.cockpit.front, tabOf(back.cockpit).focused, back.focus, back.cockpit.tabs.some((t) => t.asked !== undefined)]).toEqual([true, DOCK_PANE, 'input', false]);
    return back;
  };
  const home = goalFrom(at({ inChat: true }).ui);
  // The board's own layers close first: its filter is the Briefy tab's board's too, and left set would open that filtered.
  const again = patchedUi(home, openDiff(home, 'g1'));
  const unfiltered = press({ ...again, cockpit: { ...selectBoardTab(again.cockpit, 'board'), boardView: { query: 'retry' } } }, { escape: true });
  expect([unfiltered.cockpit.front, unfiltered.cockpit.boardView?.query]).toEqual([false, undefined]);
  expect(press(unfiltered, { escape: true }).cockpit.front).toBe(true);
  // An unnamed worker's tab, its chat folded, takes the goal in place (`showIn`): the same tab, and still one Esc home.
  goalFrom({ ...home, cockpit: { ...selectedIn(emptyCockpit, '83'), dockCollapsed: true } });
  // A worker's tab, its change opened from a row (no mark), then its file list's ⏎: Esc steps back on that tab.
  const row = patchedUi(home, openDiff(home, '83', false));
  const whole = press({ ...row, cockpit: focusPane(row.cockpit, DIFF_PANE) }, { return: true });
  expect(tabOf(whole.cockpit).boardLocal?.changes).toEqual({ whole: true, top: 0 });
  const stepped = press(whole, { escape: true });
  expect([stepped.cockpit.front, workerOfTab(stepped.cockpit), boardTabOf(stepped.cockpit)]).toEqual([false, '83', 'board']);
});

it('switches right-region tabs while retaining the Board window and independent task scrolling', () => {
  const board = scrolledIn(onBoard, BOARD_PANE, -4, { total: 100, shown: 10 });
  const moved = patchOf(press(']', {}, { ui: { ...at().ui, cockpit: board } }))?.cockpit;
  if (moved === undefined) throw new Error('tab switch did not patch the cockpit');
  expect(boardTabOf(moved)).toBe('changes');
  const changes = scrolledIn(moved, BOARD_PANE, -7, { total: 100, shown: 10 });
  const checks = scrolledIn(selectBoardTab(changes, 'checks'), BOARD_PANE, -2, { total: 100, shown: 10 });
  expect(tabOf(checks).boardLocal).toEqual({ changes: { top: 7 }, checks: { top: 2 } });
  expect(tabOf(selectBoardTab(checks, 'board')).panes[BOARD_PANE]?.back).toBe(4);
  expect(tabOf(selectBoardTab(checks, 'changes')).boardLocal?.changes?.top).toBe(7);
});

it.each([
  [']', ['changes', 'review', 'checks', 'board']],
  ['[', ['checks', 'review', 'changes', 'board']],
] as const)('cycles %s in order without moving the row, worker or retained windows', (input, order) => {
  const board = scrolledIn(onBoard, BOARD_PANE, -4, { total: 100, shown: 10 });
  const changes = scrolledIn(selectBoardTab(board, 'changes'), BOARD_PANE, -7, { total: 100, shown: 10 });
  const checks = scrolledIn(selectBoardTab(changes, 'checks'), BOARD_PANE, -2, { total: 100, shown: 10 });
  let ui: Ui = { ...at().ui, selected: '84', boardAt: '83', cockpit: selectBoardTab(checks, 'board') };
  for (const expected of order) {
    const commands = routeKey(at({ ui, input }));
    expect(commands).toHaveLength(1);
    const change = patchOf(commands);
    if (change === undefined) throw new Error('tab switch must patch the UI');
    ui = patchedUi(ui, change);
    expect(boardTabOf(ui.cockpit)).toBe(expected);
    expect(ui.boardAt).toBe('83');
    expect(ui.selected).toBe('84');
    expect(tabOf(ui.cockpit).focused).toBe(BOARD_PANE);
    expect(tabOf(ui.cockpit).boardLocal).toEqual({ changes: { top: 7 }, checks: { top: 2 } });
    expect(tabOf(ui.cockpit).panes[BOARD_PANE]?.back).toBe(4);
  }
  expect(boardKey(at({ input: ']', inChat: true }))).toBeNull();
  for (const key of [{ ctrl: true }, { meta: true }]) {
    expect(press(']', key, { ui })).toBeNull();
  }
});

it.each(['review', 'checks'] as const)('moves Up from the displayed %s selection after its list shrinks', (tab) => {
  const findings = ['first.ts', 'second.ts'].map((path) => ({ path, line: 1, severity: 'must-fix', claim: path }));
  const verdict: Verified = { type: 'task.verified', taskId: '81', passed: false, checks: findings.map((f) => ({ name: f.path, ok: false, evidence: f.path, rule: '' })), seq: 1, at: 1 };
  const base = at();
  const cockpit = boardLocalTo(selectBoardTab(onBoard, tab), { selected: '9' });
  const moved = patchOf(press('', { upArrow: true }, {
    ui: { ...base.ui, cockpit },
    boardPane: { rows: [], at: null, focused: true, reading: { taskId: '81', hunks: [], review: { checkout: '', reviewer: '', findings } }, verification: { verdict, seqs: [1] } },
  }))?.cockpit;
  expect(moved === undefined ? null : tabOf(moved).boardLocal?.[tab]?.selected).toBe('0');
});

it('moves Checks from its implicit first failure before storing a local selection', () => {
  const verdict: Verified = { type: 'task.verified', taskId: '81', passed: false, checks: [
    { name: 'types', ok: true, evidence: 'clean', rule: '' },
    { name: 'tests', ok: false, evidence: 'failed', rule: '' },
    { name: 'lint', ok: true, evidence: 'clean', rule: '' },
  ], seq: 1, at: 1 };
  const moved = patchOf(press('', { downArrow: true }, {
    ui: { ...at().ui, cockpit: selectBoardTab(onBoard, 'checks') },
    boardPane: { rows: [], at: null, focused: true, verification: { verdict, seqs: [1] } },
  }))?.cockpit;
  expect(moved === undefined ? null : tabOf(moved).boardLocal?.checks?.selected).toBe('2');
});

describe('board layers', () => {
  it('folds a named or current lane, retains other layers and refuses invalid or empty targets', () => {
    const context = mode({ query: 'retry', marked: ['83'] });
    const folded = patchOf([...boardFold(context)]);
    expect(folded).toMatchObject({ boardAt: null, cockpit: { boardView: {
      query: 'retry', marked: ['83'], folded: { 'needs you': true },
    } } });
    const closed = { ...context, ui: { ...context.ui, ...folded } };
    expect(patchOf([...boardFold(closed, 'needs you')])?.cockpit?.boardView?.folded).toEqual({ 'needs you': false });
    expect(patchOf([...boardFold(context, 'pull requests')])?.cockpit?.boardView?.folded).toEqual({ 'pull requests': false });
    for (const target of ['', 'unknown']) expect(boardFold(context, target)).toEqual([{ type: 'say', text: 'choose a board lane to fold' }]);
    expect(boardFold(context, 'landing')).toEqual([{ type: 'say', text: 'that lane has no items to fold' }]);
    expect(boardFold({ ...context, board: [], boardAll: [] })).toEqual([{ type: 'say', text: 'choose a board lane to fold' }]);
  });

  it('opens peek from details for the current item, retaining layers and refusing unavailable workers', () => {
    const context = mode({ query: 'retry', marked: ['83'] });
    const commands = boardDetails(context, '83');
    const patched = patchOf([...commands]);
    expect(patched).toMatchObject({ boardAt: '83', cockpit: {
      boardView: { query: 'retry', marked: ['83'], peek: '83' }, briefy: { focused: BOARD_PANE },
    } });
    const opened = { ...context, ui: { ...context.ui, ...patched } };
    expect(patchOf([...boardDetails(opened)])).toMatchObject({ cockpit: { boardView: { peek: undefined } } });
    const escaped = routeKey({ ...opened, input: '', key: { ...NO_KEYS, escape: true } });
    expect(patchOf(escaped)?.cockpit?.boardView).toEqual({ query: 'retry', marked: ['83'], peek: undefined });
    expect(boardDetails(context, 'gone')).toEqual([{ type: 'say', text: 'that item is no longer on the board' }]);
    expect(boardDetails({ ...context, board: [], boardAll: [] })).toEqual([{ type: 'say', text: 'that item is no longer on the board' }]);
    expect(boardDetails({ ...context, boardAll: [{ key: 'g1', opens: '', chips: [], loud: false }] }, 'g1')).toEqual([
      { type: 'say', text: 'this row has no worker to peek at — Enter opens it in the chat' },
    ]);
  });

  it('toggles only the selected mark, preserving a filter and marks outside it', () => {
    expect(patchOf(modePress({ marked: ['83'] }, 'x'))?.cockpit?.boardView?.marked).toEqual(['83', '81']);
    expect(patchOf(modePress({ marked: ['81', '83'] }, 'x'))?.cockpit?.boardView?.marked).toEqual(['83']);
    expect(patchOf(modePress({ marked: ['83'] }, 'x', {}, { board: ROWS.filter((r) => r.key === '83') }))?.cockpit?.boardView?.marked).toEqual([]);
  });

  it('sends exactly one existing merge line per marked ready row, even outside the filter', () => {
    const ready: BoardKey = { key: '61', kind: 'merge', opens: '61', loud: true, chips: [{ key: 'm', line: '/merge 61', label: 'merge' }] };
    const landing = { ...ready, key: '62', kind: 'landing' };
    expect(modePress({ marked: ['83', '81', '61', '62', 'gone'] }, 'm', {}, { board: [], boardAll: [...ROWS, ready, landing] })).toEqual([
      { type: 'line', text: '/merge 83' }, { type: 'line', text: '/merge 61' },
    ]);
    expect(modePress({ marked: ['81', 'gone'] }, 'm')).toEqual([{ type: 'say', text: 'none of the marked rows is ready to merge' }]);
  });

  it('treats chip and mode letters as query text, handles Unicode backspace, and walks only matching rows', () => {
    expect(patchOf(modePress({ marked: ['83'] }, '/'))?.cockpit?.boardView).toEqual({ marked: ['83'], query: '' });
    for (const input of ['x', 'm', ' ', '/', 'retry']) {
      expect(patchOf(modePress({ query: 'fix' }, input))?.cockpit?.boardView?.query).toBe(`fix${input}`);
    }
    expect(patchOf(modePress({ query: 'fix🙂' }, '', { backspace: true }))?.cockpit?.boardView?.query).toBe('fix');
    expect(patchOf(modePress({ query: 'retry' }, '', { downArrow: true }, { board: ROWS.slice(1) }))).toEqual({ boardAt: '#2' });
    expect(modePress({ query: 'retry' }, '', { return: true }, { board: ROWS.filter((r) => r.key === '83') })).toEqual([{ type: 'patch', patch: { selected: '83', boardAt: null } }]);
    expect(modePress({ query: 'missing' }, '', { return: true }, { board: [] })).toEqual([]);
    expect(modePress({ query: '' }, 'a', { ctrl: true })).toBeNull();
  });

  it('peeks the worker, closes with space, opens with Enter and tells without restoring the glass', () => {
    expect(patchOf(modePress({}, ' '))?.cockpit?.boardView?.peek).toBe('81');
    expect(patchOf(modePress({ peek: '81', marked: ['83'] }, ' '))?.cockpit?.boardView).toEqual({ peek: undefined, marked: ['83'] });
    const opened = modePress({ peek: '83' }, '', { return: true });
    expect(patchOf(opened)?.cockpit?.boardView?.peek).toBeUndefined();
    expect(Array.isArray(opened) ? opened.slice(1) : opened).toEqual([{ type: 'patch', patch: { selected: '83', boardAt: null } }]);
  });

  it('tells from peek and reports workers that disappeared or have no stream', () => {
    const told = patchOf(modePress({ peek: '81', query: 'retry' }, 't'));
    expect(told?.attached).toBe('81');
    expect(told?.focus).toBe('input');
    expect(told?.cockpit?.boardView).toEqual({ peek: undefined, query: 'retry' });
    expect(told?.cockpit === undefined ? '' : tabOf(told.cockpit).focused).toBe(DOCK_PANE);
    expect(modePress({ peek: 'gone' }, 't')?.[0]).toEqual({ type: 'say', text: 'that worker is no longer on the board' });
    expect(modePress({}, ' ', {}, { board: [{ key: 'qp', opens: '', chips: [], loud: true }] })).toEqual([
      { type: 'say', text: 'this row has no worker to peek at — Enter opens it in the chat' },
    ]);
  });

  it.each(['failed', 'resume'])('starts the line that reaches a %s task, from its row and from peek, and addresses no worker that is gone', (kind) => {
    const board: readonly BoardKey[] = [{ key: '85', kind, opens: '85', loud: true, chips: [] }];
    const opens = [modePress({ peek: '85' }, 't', {}, { board }), ...(kind === 'failed' ? [press('t', {}, { board })] : [])];
    for (const sent of opens) {
      expect(sent).toContainEqual({ type: 'edit', action: { type: 'set', text: '/resume 85 ' } });
      const told = patchOf(sent);
      expect(told?.attached).toBeUndefined();
      expect(told?.cockpit === undefined ? '' : tabOf(told.cockpit).focused).toBe(DOCK_PANE);
      expect(told?.cockpit?.boardView?.peek).toBeUndefined();
    }
  });

  it('keeps the line you are typing in the chat: the failed row’s is refused, not typed over it', () => {
    const board: readonly BoardKey[] = [{ key: '85', kind: 'failed', opens: '85', loud: true, chips: [] }];
    const editor = { ...at().editor, text: 'keep this draft', cursor: 15 };
    expect(press('t', {}, { board, editor })).toEqual([{ type: 'say', text: 'send or clear the line in the chat first — then t starts /resume 85' }]);
  });

  it.each(['landing', 'starting', 'queued'])('takes no t in peek on a %s row: nothing there can hear it', (kind) => {
    const board: readonly BoardKey[] = [{ key: '86', kind, opens: '86', loud: false, chips: [] }];
    expect(modePress({ peek: '86' }, 't', {}, { board })).toEqual([{ type: 'say', text: '#86 is not running — nothing to tell it' }]);
  });

  it.each(['working', 'answer', 'asks', 'turn', 'merge'])('still tells a %s row’s worker from peek', (kind) => {
    const board: readonly BoardKey[] = [{ key: '87', kind, opens: '87', loud: false, chips: [] }];
    expect(patchOf(modePress({ peek: '87' }, 't', {}, { board }))?.attached).toBe('87');
  });

  it('clears one layer on global Escape before giving the keys back to chat', () => {
    const view = { peek: '81', query: 'retry', marked: ['83'] };
    const esc = (v: Parameters<typeof mode>[0]) => routeKey(mode(v, { input: '', key: { ...NO_KEYS, escape: true } }));
    expect(patchOf(esc(view))?.cockpit?.boardView).toEqual({ ...view, peek: undefined });
    expect(patchOf(esc({ ...view, peek: undefined }))?.cockpit?.boardView).toEqual({ ...view, peek: undefined, query: undefined });
    expect(patchOf(esc({ marked: ['83'] }))?.cockpit?.boardView?.marked).toEqual([]);
    expect(patchOf(esc({}))?.cockpit).toEqual(focusPane({ ...onBoard, boardView: {} }, DOCK_PANE));
  });
});

describe('the board’s keys', () => {
  it('are nobody’s until the board has the keys: in the chat the arrows and letters are the composer’s', () => {
    expect(press('m', {}, { inChat: true })).toBeNull();
    expect(press('', { downArrow: true }, { inChat: true })).toBeNull();
  });

  it('walk the rows with ↑ and ↓ in the order they are drawn, and stop at either end', () => {
    expect(patchOf(press('', { downArrow: true }))).toEqual({ boardAt: '83' });
    expect(patchOf(press('', { downArrow: true }, { boardAt: '#2' }))).toEqual({ boardAt: '#2' });
    expect(patchOf(press('', { upArrow: true }, { boardAt: '81' }))).toEqual({ boardAt: '81' });
    expect(patchOf(press('', { upArrow: true }, { boardAt: '#2' }))).toEqual({ boardAt: '83' });
  });

  it.each([true, false])('bring a list the wheel moved back to the lit row on the project front %s', (front) => {
    const owner = front ? BOARD_PANE : DIFF_PANE;
    const focused = focusPane(selectBoardTab({ ...emptyCockpit, front }, 'board'), owner);
    const wheeled = scrolledIn(focused, owner, -12, { total: 100, shown: 10 });
    const patch = patchOf(press('', { downArrow: true }, { ui: { ...keyContext().ui, cockpit: wheeled } }));
    expect(patch?.boardAt).toBe('83');
    // No cockpit in the patch is the wheel's place kept, and the arrows walking a row the list no longer shows.
    const after = patch?.cockpit ?? wheeled;
    expect(tabOf(after).panes[owner]).toBeUndefined();
    expect(tabOf(after).focused).toBe(owner);
  });

  // The board as one scrolling list (the owner, 2026-10-28): a lane is crossed in one key, not a row at a time.
  it('jump a lane at a time with ⇧↓ and ⇧↑, to a lane\'s first row, and stay at either end', () => {
    expect(patchOf(press('', { downArrow: true, shift: true }, { boardAt: '81' }))).toEqual({ boardAt: '#2' });
    expect(patchOf(press('', { downArrow: true, shift: true }, { boardAt: '#2' }))).toBeUndefined();
    expect(patchOf(press('', { upArrow: true, shift: true }, { boardAt: '83' }))).toEqual({ boardAt: '81' });
    expect(patchOf(press('', { upArrow: true, shift: true }, { boardAt: '#2' }))).toEqual({ boardAt: '81' });
    expect(patchOf(press('', { upArrow: true, shift: true }, { boardAt: '81' }))).toBeUndefined();
  });

  it('open the lit row’s task with ⏎ — a pull request opens the task that opened it', () => {
    expect(patchOf(press('', { return: true }, { boardAt: '81' }))).toEqual({ selected: '81' });
    expect(patchOf(press('', { return: true }, { boardAt: '#2' }))).toEqual({ selected: '84' });
  });

  // The owner, 2026-10-23: what is no task yet — a card no row carries, a goal being planned — is in the chat.
  it('give the keys to the chat for a row that is no task yet, where its card and its planning line are', () => {
    const board: readonly BoardKey[] = [...ROWS, { key: 'qp', chips: [], opens: '', loud: true }];
    expect(patchOf(press('', { return: true }, { boardAt: 'qp', board }))?.cockpit).toEqual(focusPane(onBoard, DOCK_PANE));
  });

  it('move this window to the repo of a row that is another repo’s', () => {
    const board: readonly BoardKey[] = [...ROWS, { key: '/w/kanban', repo: '/w/kanban', kind: 'elsewhere', chips: [], opens: '', loud: true }];
    expect(press('', { return: true }, { boardAt: '/w/kanban', board })).toEqual([{ type: 'line', text: '/repo /w/kanban' }]);
  });

  it('open one of your own agents on its own tab, as a click on its row does (task row 65)', () => {
    const rows = [{ taskId: '81', adapter: 'codex', state: 'running', room: true }];
    expect(press('', { return: true }, { boardAt: '81', rows })).toEqual([{ type: 'go-room', taskId: '81' }]);
    expect(patchOf(press('', { return: true }, { boardAt: '83', rows }))).toEqual({ selected: '83', boardAt: null });
  });

  // Task row 80: a row that waits on you, opened, is in your hands — the board lets go of its light, so the way back
  // lights what needs you next. A row opened to watch keeps it.
  it('let go of the light when the row opened waits on you — an agent’s or Briefy’s own', () => {
    expect(patchOf(press('', { return: true }, { boardAt: '83' }))).toEqual({ selected: '83', boardAt: null });
    const rows = [{ taskId: '83', adapter: 'codex', state: 'running', room: true }];
    expect(press('', { return: true }, { boardAt: '83', rows })).toEqual([{ type: 'patch', patch: { boardAt: null } }, { type: 'go-room', taskId: '83' }]);
  });

  it('run the lit row’s chip by its letter, as a line through the router — never a call of their own', () => {
    expect(press('m', {}, { boardAt: '83' })).toEqual([{ type: 'line', text: '/merge 83' }]);
    expect(press('d', {}, { boardAt: '81' })).toEqual([{ type: 'line', text: '/diff 81' }]);
    // `m` on a row that offers no merge is not a merge: the letter is the composer's.
    expect(press('m', {}, { boardAt: '81' })).toBe(TYPED);
  });

  it.each(['card', 'dial'] as const)('leaves 1, 2 and Space to the %s over the inspector', (dialog) => {
    const question = { questionId: 'q-dialog', text: 'May the fixture run?', options: ['allow', 'deny'], kind: 'question' as const };
    const board: readonly BoardKey[] = [{ key: '81', opens: '81', loud: true, chips: [
      { key: '1', label: 'first', line: '/pause 81' }, { key: '2', label: 'second', line: '/resume 81' },
    ] }];
    for (const input of ['1', '2', ' ']) {
      const base = at({ board, question, focus: 'card', input });
      const c = dialog === 'card' ? base : { ...base, question: null, focus: 'input' as const, ui: { ...base.ui, dial: true } };
      expect(boardKey(c)).toBeNull();
      const cmds = routeKey(c);
      if (dialog === 'card') {
        if (input === ' ') expect(cmds).toEqual([{ type: 'patch', patch: { answering: question.questionId, choice: 2 } }]);
        else expect(cmds).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: question.questionId, answer: input === '1' ? 'allow' : 'deny' }, said: input === '1' ? 'briefy · allowed once' : 'briefy · denied' });
      } else {
        const profile = input === '1' ? 'manual' : 'auto-edits';
        expect(cmds).toEqual(input === ' ' ? [] : [
          { type: 'patch', patch: { dialPick: profile } },
        ]);
      }
    }
  });

  // Task row 74: `.` is what a right click on the lit row opens — its menu — and only where there is a row.
  it('open the lit row’s menu with `.`, and type it where the board has no row', () => {
    expect(press('.', {}, { boardAt: '83' })).toEqual([{ type: 'board-menu' }]);
    expect(press('.', {}, { board: [] })).toBe(TYPED);
  });

  it('hand any other letter back to the composer, where it is typed', () => {
    const cmds = routeKey(at({ input: 'h', key: NO_KEYS }));
    expect(cmds[0]).toEqual({ type: 'patch', patch: { cockpit: focusPane(onBoard, DOCK_PANE) } });
    expect(cmds.some((c) => c.type === 'edit')).toBe(true);
  });

  it('leave Tab, the page keys and the chords to everything else', () => {
    expect(press('', { tab: true })).toBeNull();
    expect(press('', { pageDown: true })).toBeNull();
    expect(press('a', { ctrl: true })).toBeNull();
  });

  it('give the keys back to the chat on Esc, one level, before anything else it would let go', () => {
    // A selection is there to let go of too; the board's own level goes first.
    const esc = cockpitEscape(at({ key: { ...NO_KEYS, escape: true }, ui: { ...at().ui, selected: '84' } }));
    expect(esc).toEqual([{ type: 'patch', patch: { cockpit: focusPane(onBoard, DOCK_PANE) } }]);
    expect(tabOf(focusPane(onBoard, DOCK_PANE)).focused).toBe(DOCK_PANE);
  });
});

describe('the chords on the Briefy tab', () => {
  const surface = { ui: { ...keyContext().ui, cockpit: openingCockpit }, columns: 160, screenRows: 40, dock: 0 };
  const said = (input: string): string => {
    for (const c of prefixCommands({ input, ctrl: false }, surface)) if (c.type === 'say') return c.text;
    return '';
  };

  it('say why a chord that shapes panes does nothing there, and where panes are', () => {
    for (const key of ['v', '-', 'x', 'z', 'r']) expect(said(key)).toBe('the Briefy tab is the conversation, whole — ^A c opens a tab for panes');
  });

  it('fold the board with `^A d`, and say so in the board’s words', () => {
    const cmds = prefixCommands({ input: 'd', ctrl: false }, surface);
    expect(cmds).toContainEqual({ type: 'patch', patch: { diffPin: 'off' } });
    expect(said('d')).toBe('board folded to its rail — ^A d brings it back');
  });
});

// F-e33 control ledger — owner 2026-10-22; E33 (R11, pain 15, §4a S4), src/evals/e33/run.ts, e33/tasks/screen.
// Destination: src/ui/keymap-board.test.ts, each table label below is both the exact original predicate and
// exact kept case name. Removal reason: routeKey executes the original agents context here, without runEval.
// Fixture unchanged: 12 running rows alternating codex/raw-openai; adapters raw-openai/raw-ollama;
// focus AND ui.focus agents, selected 9. Expectations name the selected row, not merely a command type.
// The eight model/render predicates and their fixture ledger live in screens/board-model.test.ts.
describe('E33 screen controls (R11, pain 15, §4a S4)', () => {
  it.each([
    ['↓ selects the next row', '', { ...NO_KEYS, downArrow: true }, { type: 'patch', patch: { selected: '10' } }],
    ['Enter opens the worker', '', { ...NO_KEYS, return: true }, { type: 'patch', patch: { focus: 'worker' } }],
    ['Space tells it', ' ', NO_KEYS, { type: 'patch', patch: { attached: '9', focus: 'input' } }],
    ['s opens the switch form on it', 's', NO_KEYS, { type: 'open-switch', taskId: '9' }],
    ['x stops', 'x', NO_KEYS, { type: 'call', method: 'task.kill', params: { taskId: '9' } }],
  ] as const)('%s', (_name, input, key, expected) => {
    const base = keyContext({
      input, key, focus: 'agents', adapters: ['raw-openai', 'raw-ollama'],
      rows: Array.from({ length: 12 }, (_, i) => ({ taskId: String(i + 1), adapter: i % 2 === 0 ? 'codex' : 'raw-openai', state: 'running' })),
    });
    expect(routeKey({ ...base, ui: { ...base.ui, focus: 'agents', selected: '9' } })).toContainEqual(expected);
  });
});

const answerIn = z.object({ questionId: z.literal('q81'), answer: z.string() });
// The card and the board stand on one screen: a digit that is a no on one is never a yes on the other.
it.each([
  ['a permission', { type: 'permission.request' as const, requestId: 'q81', taskId: '81', workerId: 'w81', tool: 'Bash', what: 'npm i', blastRadius: 'this worktree', reversible: true, input: {} }, ['allow', 'always', 'deny']],
  ['a question', { type: 'question.asked' as const, questionId: 'q81', taskId: '81', kind: 'question' as const, text: 'Which?', options: ['red', 'blue', 'green'] }, ['red', 'blue', 'green']],
  ['a yes or no', { type: 'question.asked' as const, questionId: 'q81', taskId: '81', text: 'Go on?', options: ['y', 'n'] }, ['y', 'n']],
])('gives each digit the answer it has on the card: %s', (_name, card, order) => {
  const session = sessionHere();
  session.event({ type: 'task.created', taskId: '81', brief: 'x', compiled: null, seq: 1, at: 1 });
  session.event({ ...card, seq: 2, at: 2 });
  const sent = (digit: string): unknown => routeKey(session.keyContext(digit, NO_KEYS)).flatMap((cmd) => (cmd.type === 'call' && cmd.method === 'question.answer' ? [answerIn.parse(cmd.params).answer] : []))[0];
  const digits = ['1', '2', '3', '4', '5'];
  const onCard = digits.map(sent);
  expect(onCard).toEqual(digits.map((_, i) => order[i]));
  session.patch({ cockpit: onBoard, boardAt: '81' });
  expect(session.keyContext('1', NO_KEYS).board?.find((row) => row.key === '81')?.answers).toEqual(order);
  expect(digits.map(sent)).toEqual(onCard);
});
