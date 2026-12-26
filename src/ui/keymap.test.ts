import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import type { Profile } from '../harness/modes.js';
import { routeKey, type Command, type KeyContext } from './keymap.js';
import { call, DOUBLE_MS } from './keymap-cmd.js';
import { PICKER_SHUT } from './keymap-screens.js';
import type { Login } from './state.js';
import { BOARD_PANE, BOARD_TABS, DIFF_PANE, DOCK_PANE, emptyCockpit, focusPane, openingCockpit, scrolledIn, selectBoardTab, showIn, tabOf, type Cockpit } from './cockpit-tree.js';
import { UI } from '../core/budgets.js';
import { frontList } from '../evals/frame-fixture.js';
import { visible } from './key-report.js';
import { emptyEditor, reduceEditor, type EditorAction } from './editor.js';
import { BINDINGS } from './keys.js';
import { forTask } from './offer.js';
import { offerShown } from './keymap-offer.js';
import { textOf } from './paint/model.js';
import { decisionOf, offerRows } from './screens/offer-card.js';

// F-e39 ledger: src/evals/e39/run.ts PRESSES, e39-01/§12 phase 0, R27 (638dad3f4, 2026-08-28).
// Each original name/byte/input/flag/command is kept below; fixture: keyContext with adapters ['raw-openai'].
// Destination: src/ui/keymap.test.ts / "E39 recorded input (e39-01 / §12 phase 0)" / "$name".
// Retire only the duplicate routeKey(...).some(type === want) judge; replay the recorded Ink pairs unchanged.
describe('E39 recorded input (e39-01 / §12 phase 0)', () => {
  it.each([
    { name: '^Space (NUL, reported as a backtick)', bytes: '\u0000', input: '`', key: { ...NO_KEYS, ctrl: true }, want: 'patch' },
    { name: '^Space (NUL, reported as @)', bytes: '\u0000', input: '@', key: { ...NO_KEYS, ctrl: true }, want: 'patch' },
    { name: '^G', bytes: '\u0007', input: 'g', key: { ...NO_KEYS, ctrl: true }, want: 'edit-plan' },
    { name: '^Z', bytes: '\u001a', input: 'z', key: { ...NO_KEYS, ctrl: true }, want: 'call' },
    { name: '^F', bytes: '\u0006', input: 'f', key: { ...NO_KEYS, ctrl: true }, want: 'patch' },
    { name: 'Enter', bytes: '\r', input: '', key: { ...NO_KEYS, return: true }, want: 'submit' },
    { name: 'Esc', bytes: '\u001b', input: '', key: { ...NO_KEYS, escape: true }, want: 'patch' },
  ])('$name', ({ bytes, input, key, want }) => {
    expect(routeKey(keyContext({ adapters: ['raw-openai'], input, key })).some((c) => c.type === want), `${visible(bytes)} → ${want}`).toBe(true);
  });
});

// The design, 2026-10-22: ^O is the reference CLIs' one detail switch — every fold on the worker panes open, then shut.
describe('^O', () => {
  it('opens every fold, and a second press shuts them', () => {
    const press = (o: { readonly details: boolean }) => routeKey(keyContext({ input: 'o', key: { ...NO_KEYS, ctrl: true }, ui: { ...keyContext().ui, details: o.details } }));
    expect(press({ details: false })).toContainEqual({ type: 'patch', patch: { details: true } });
    expect(press({ details: true })).toContainEqual({ type: 'patch', patch: { details: false } });
  });
});

// F-e61 ledger — E61/M13.6, plan §0f/§4a, 31.4; W3 prefix and T19 row 3
// (owner, 2026-09-20). src/evals/e61/run.ts's CONTROL/EDITING/HISTORY/PANES/
// MODES/FULL and router MULTILINE/SIGILS rows move into this same binding table:
// each exact original chord is kept under its corpus id in "$keys delivers its
// promised command", with its original keyContext overrides and predicate.
// e61-control/control, e61-editing/editing, e61-history/history,
// e61-multiline/multiline, e61-panes/panes, e61-sigils/sigils,
// e61-modes/modes, e61-full-screen/full-screen and e61-aliases/aliases are
// the nine original src/evals/sets/e61.jsonl id/input pairs.
// Non-router destinations: editor.test.ts's "turns a trailing backslash + Enter
// into a newline and maps keys to actions" keeps "one\\" as well as its old
// regression; complete.test.ts's "e61-sigils / $chord" keeps all popup inputs.
// ALIASES moves to "e61-aliases / $chord keeps exact commands and expiry" below:
// one two, task 3/raw-openai/running, now=10000, recent Esc=9900, late Esc=9200.
// Reason for removal: every original check calls these same pure unit seams.
// All existing focus matrices, inputs and regressions survive; no empty group
// substitutes for a chord. Each original predicate remains independently gated.
describe('E61 chord groups', () => {
  const at = (over: Partial<KeyContext>): (() => KeyContext) => () => keyContext(over);
  const modified = (input: string, modifier: 'ctrl' | 'meta'): Partial<KeyContext> => ({ input, key: { ...NO_KEYS, [modifier]: true } });
  const ctrl = (input: string): Partial<KeyContext> => modified(input, 'ctrl');
  const meta = (input: string): Partial<KeyContext> => modified(input, 'meta');
  const typed = (text: string) => reduceEditor(emptyEditor(), { type: 'set', text });
  const withText = (over: Partial<KeyContext>): Partial<KeyContext> => ({ editor: typed('one two'), ...over });
  const searching = (query: string): Partial<KeyContext> => {
    const editor = { ...typed(''), history: ['git status', 'npm test'] };
    return { editor, ui: { ...keyContext().ui, search: { query, index: 0 } } };
  };
  const editing = (type: EditorAction['type']) => (cmds: readonly Command[]): boolean => cmds.some((c) => c.type === 'edit' && c.action.type === type);
  const scrolled = { ...keyContext().ui, cockpit: scrolledIn(keyContext().ui.cockpit, DOCK_PANE, 5, { total: 50, shown: 10 }) };
  const home = (cmds: readonly Command[]): boolean => cmds.some((c) => c.type === 'patch' && c.patch.screen === null && c.patch.cockpit !== undefined && tabOf(c.patch.cockpit).panes[DOCK_PANE]?.back === 0);
  const rows = [{ taskId: '3', adapter: 'raw-openai', state: 'running' }];
  const presses: readonly (readonly [string, () => KeyContext, readonly Command['type'][], ((cmds: readonly Command[]) => boolean)?])[] = [
    ['e61-control / ^C interrupts a turn', at({ ...ctrl('c'), busy: true }), ['call'], (c) => c.some((x) => x.type === 'call' && x.method === 'turn.cancel')],
    ['e61-control / ^C clears the draft', at(withText(ctrl('c'))), ['edit'], editing('clear')],
    ['e61-control / ^D deletes forward with text', at(withText(ctrl('d'))), ['edit'], editing('delete')],
    ['e61-control / ^L redraws', at({ ...ctrl('l'), ui: scrolled }), ['patch'], home],
    ['e61-control / ^L redraws under the new-task form', at({ ...ctrl('l'), ui: { ...scrolled, newTask: '' } }), ['patch'], home],
    ['e61-control / ^Z undoes the last thing that changed something', at(ctrl('z')), ['call'], (c) => c.some((x) => x.type === 'call' && x.method === 'undo')],
    ['e61-control / Esc interrupts', at({ key: { ...NO_KEYS, escape: true }, busy: true }), ['call'], (c) => c.some((x) => x.type === 'call' && x.method === 'turn.cancel')],
    ['e61-control / Esc Esc rewinds the draft', at(withText({ key: { ...NO_KEYS, escape: true }, now: 10_000, ui: { ...keyContext().ui, lastEsc: 9900 } })), ['clearDraft']],
    ['e61-control / ^S stashes', at(withText(ctrl('s'))), ['edit'], editing('stash')],
    ['e61-control / ^G opens the plan', at(ctrl('g')), ['edit-plan']],
    ['e61-editing / ^A ^A home', at({ ...withText(ctrl('a')), ui: { ...keyContext().ui, prefix: true } }), ['edit'], editing('home')],
    ['e61-editing / ^E opens the draft in your editor', at(withText(ctrl('e'))), ['edit-draft']],
    ['e61-editing / End end', at(withText({ key: { ...NO_KEYS, end: true } })), ['edit'], editing('end')],
    ['e61-editing / ^K kills to the end', at(withText(ctrl('k'))), ['edit'], editing('killToEnd')],
    ['e61-editing / ^U kills to the start', at(withText(ctrl('u'))), ['edit'], editing('killToStart')],
    ['e61-editing / ^W kills the word back', at(withText(ctrl('w'))), ['edit'], editing('killWordBack')],
    ['e61-editing / ^Y yanks', at(withText(ctrl('y'))), ['edit'], editing('yank')],
    ['e61-editing / ⌥Y turns the kill ring', at(withText(meta('y'))), ['edit'], editing('yankPop')],
    ['e61-editing / ⌥B word back', at(withText(meta('b'))), ['edit'], editing('wordBack')],
    ['e61-editing / ⌥F word forward', at(withText(meta('f'))), ['edit'], editing('wordForward')],
    ['e61-editing / ⌥D kills the word forward', at(withText(meta('d'))), ['edit'], editing('killWordForward')],
    ['e61-editing / ^_ undoes an edit', at(withText(ctrl('_'))), ['edit'], editing('undo')],
    ['e61-history / ↑ the previous line', at({ key: { ...NO_KEYS, upArrow: true } }), ['edit'], editing('up')],
    ['e61-history / ↓ the next line', at({ key: { ...NO_KEYS, downArrow: true } }), ['edit'], editing('down')],
    ['e61-history / ^P the previous line', at(ctrl('p')), ['edit'], editing('up')],
    ['e61-history / ^N the next line', at(ctrl('n')), ['edit'], editing('down')],
    ['e61-history / ^R opens the search', at(ctrl('r')), ['patch'], (c) => c.some((x) => x.type === 'patch' && 'search' in x.patch)],
    ['e61-history / ^R again cycles', at({ ...searching('git'), ...ctrl('r') }), ['patch'], (c) => c.some((x) => x.type === 'patch' && x.patch.search?.index === 1)],
    ['e61-history / typing filters', at({ ...searching('gi'), input: 't' }), ['patch'], (c) => c.some((x) => x.type === 'patch' && x.patch.search?.query === 'git')],
    ['e61-history / Tab takes the match', at({ ...searching('git'), key: { ...NO_KEYS, tab: true } }), ['complete']],
    ['e61-history / Enter runs the match', at({ ...searching('git'), key: { ...NO_KEYS, return: true } }), ['submit']],
    ['e61-history / Esc closes the search', at({ ...searching('git'), key: { ...NO_KEYS, escape: true } }), ['patch'], (c) => c.some((x) => x.type === 'patch' && x.patch.search === null)],
    ['e61-multiline / ⇧Enter is a newline', at(withText({ key: { ...NO_KEYS, return: true, shift: true } })), ['edit'], editing('newline')],
    ['e61-multiline / ⌥Enter is a newline', at(withText({ key: { ...NO_KEYS, return: true, meta: true } })), ['edit'], editing('newline')],
    ['e61-multiline / ^J is always a newline', at(withText({ input: '\n' })), ['edit'], editing('newline')],
    ['e61-panes / ^A arms the cockpit\'s prefix', at(ctrl('a')), ['patch'], (c) => c.some((x) => x.type === 'patch' && x.patch.prefix === true)],
    ['e61-panes / ^A v splits the pane', at({ input: 'v', key: NO_KEYS, ui: { ...keyContext().ui, prefix: true } }), ['patch'], (c) => c.some((x) => x.type === 'patch' && x.patch.cockpit !== undefined)],
    ['e61-panes / ^A c opens a tab', at({ input: 'c', key: NO_KEYS, ui: { ...keyContext().ui, prefix: true } }), ['patch'], (c) => c.some((x) => x.type === 'patch' && (x.patch.cockpit?.tabs.length ?? 0) > 1)],
    ['e61-panes / ^T, ^B and ^O are gone, and say so', at(ctrl('t')), ['say'], (c) => c.some((x) => x.type === 'say' && x.text.includes('not bound'))],
    ['e61-panes / ⌥R reviews the last task', at({ ...meta('r'), rows }), ['review'], (c) => c.some((x) => x.type === 'review' && x.taskId === '3')],
    ['e61-panes / ⌥C the constraints', at(meta('c')), ['edit', 'submit'], editing('set')],
    ['e61-panes / ^K the deck on an empty line', at(ctrl('k')), ['patch'], (c) => c.some((x) => x.type === 'patch' && x.patch.deck === true)],
    ['e61-panes / ^F frees the mouse', at(ctrl('f')), ['patch'], (c) => c.some((x) => x.type === 'patch' && 'mouse' in x.patch)],
    ['e61-panes / ^Q detaches', at({ ...ctrl('q'), focus: 'pty', ui: { ...keyContext().ui, focus: 'pty', selected: '3', attached: '3' } }), ['patch'], (c) => c.some((x) => x.type === 'patch' && x.patch.focus === 'input')],
    ['e61-sigils / # is typed, and routed as a correction', at({ input: '#' }), ['edit'], editing('insert')],
    ['e61-modes / ⇧⇥ moves the dial', at({ key: { ...NO_KEYS, tab: true, shift: true } }), ['patch'], (c) => c.some((x) => x.type === 'patch' && x.patch.dial === true && x.patch.dialPick === 'full-auto') && c.every((x) => x.type !== 'call')],
    ['e61-full-screen / Esc closes a full screen', at({ key: { ...NO_KEYS, escape: true }, ui: { ...keyContext().ui, screen: { kind: 'why', why: { name: '', count: '', statement: '', born: { date: '', note: '' }, enforcement: [], scope: [], keys: [] } } } }), ['patch'], (c) => c.some((x) => x.type === 'patch' && x.patch.screen === null)],
  ];
  it.each(presses.map(([keys, context, expected, holds]) => ({ keys, context, expected, holds })))('$keys delivers its promised command', ({ keys, context, expected, holds }) => {
    if (expected.length === 0) throw new Error(`${keys} promises nothing`);
    const commands = routeKey(context());
    expect(commands.map((c) => c.type)).toEqual(expect.arrayContaining([...expected]));
    if (holds !== undefined) expect(holds(commands)).toBe(true);
  });
  it.each(['b', 'f', 'd', 'y', 'r', 'c'])('e61-aliases / ⌥%s is a chord only with ⌥ held: its glyph and Esc then the letter are typed', (letter) => {
    const over = { editor: typed('one two'), rows, now: 10_000 };
    expect(routeKey(keyContext({ ...over, ...meta(letter) }))).not.toEqual([]);
    const afterEsc = routeKey(keyContext({ ...over, input: letter, key: NO_KEYS, ui: { ...keyContext().ui, lastEsc: 9900 } }));
    expect(afterEsc).toContainEqual({ type: 'edit', action: { type: 'insert', text: letter } });
  });
  it.each(['∫', 'ƒ', '∂', '¥', '®', 'ç'])('types %s into the draft and keeps the draft', (glyph) => {
    const commands = routeKey(keyContext({ editor: typed('one two'), rows, now: 10_000, input: glyph, key: NO_KEYS }));
    expect(commands).toContainEqual({ type: 'edit', action: { type: 'insert', text: glyph } });
    expect(commands.filter((c) => c.type === 'submit' || c.type === 'line' || c.type === 'review' || (c.type === 'edit' && c.action.type !== 'insert'))).toEqual([]);
  });
});

// F-e31 ledger — E31/R11/R27, T18 (2026-09-18), board (2026-09-24), row 64.
// Each original PRESSES.keys identity, context and promised command below moves to
// "E31 documented bindings > %s delivers its promised command". The original
// table gate is "leaves no documented keyboard binding without a nonempty promise".
// The five original unsupported ^Q focuses move to keymap-cockpit.test.ts, named
// "E31 ^Q in $focus explains that no CLI is available". The shared E3 data stays.
// Removal reason: the eval calls only routeKey; all existing board/config/diff/
// opened/stack/cockpit focus-specific inputs and regressions remain unchanged.
describe('E31 documented bindings', () => {
  const base = (): KeyContext => keyContext({ editor: reduceEditor(emptyEditor(), { type: 'insert', text: 'hello world' }), adapters: ['codex'], now: 1000 });
  const board = focusPane(openingCockpit, BOARD_PANE);
  const boardPresses: readonly (readonly [string, string, Partial<KeyContext['key']>, Command])[] = [
    ['↑↓', '', { downArrow: true }, { type: 'patch', patch: { boardAt: '82' } }],
    ['.', '.', {}, { type: 'board-menu' }],
    ['s', 's', {}, { type: 'open-switch', taskId: '81' }],
    ['n', 'n', {}, { type: 'open-new-task' }],
    ['a chip’s letter', 'd', {}, { type: 'line', text: '/diff 81' }],
    ['/ · Backspace', '/', {}, { type: 'patch', patch: { cockpit: { ...board, boardView: { query: '' } } } }],
    ['Space · t', ' ', {}, { type: 'patch', patch: { cockpit: { ...board, boardView: { peek: '81' } } } }],
    ['x · m', 'x', {}, { type: 'patch', patch: { cockpit: { ...board, boardView: { marked: ['81'] } } } }],
    ['[ ]', ']', {}, { type: 'patch', patch: { cockpit: selectBoardTab(board, 'changes') } }],
    ['Tab', '', { tab: true }, { type: 'patch', patch: { cockpit: focusPane(board, DOCK_PANE) } }],
  ];
  it.each(boardPresses)('%s delivers its board action', (_keys, input, key, expected) => {
    const ui = { ...keyContext().ui, cockpit: board };
    const rows = ['81', '82'].map((id) => ({ key: id, chips: [{ key: 'd', label: 'Diff', line: `/diff ${id}` }], opens: id, loud: false }));
    expect(routeKey(keyContext({ ui, board: rows, input, key: { ...NO_KEYS, ...key } }))).toEqual([expected]);
  });
  const presses: readonly (readonly [string, (c: KeyContext) => KeyContext, readonly Command['type'][]])[] = [
    ['F2', (c) => ({ ...c, named: 'f2' }), ['open-new-task']],
    ['Enter', (c) => ({ ...c, key: { ...NO_KEYS, return: true } }), ['submit']],
    ['\\ Enter · ⇧Enter · ⌥Enter · ^J', (c) => ({ ...c, input: '\n' }), ['edit']],
    ['Esc', (c) => ({ ...c, key: { ...NO_KEYS, escape: true }, busy: true }), ['call']],
    ['Esc Esc', (c) => ({ ...c, key: { ...NO_KEYS, escape: true }, ui: { ...c.ui, lastEsc: 900 } }), ['clearDraft']],
    ['Home End · ^A ^A · ⌥↑ ⌥↓', (c) => ({ ...c, key: { ...NO_KEYS, end: true } }), ['edit']],
    ['^V', (c) => ({ ...c, input: 'v', key: { ...NO_KEYS, ctrl: true } }), ['paste-picture']],
    ['^E', (c) => ({ ...c, input: 'e', key: { ...NO_KEYS, ctrl: true } }), ['edit-draft']],
    ['^C', (c) => ({ ...c, input: 'c', key: { ...NO_KEYS, ctrl: true } }), ['edit']],
    ['^D', (c) => ({ ...c, input: 'd', key: { ...NO_KEYS, ctrl: true } }), ['edit']],
    ['↑ ↓ · ^P ^N', (c) => ({ ...c, key: { ...NO_KEYS, upArrow: true } }), ['edit']],
    ['← → · ⌥← ⌥→ · ⌥B ⌥F', (c) => ({ ...c, key: { ...NO_KEYS, leftArrow: true } }), ['edit']],
    ['^W ^U ^K · ⌥D · ^Y · ^_', (c) => ({ ...c, input: 'w', key: { ...NO_KEYS, ctrl: true } }), ['edit']],
    ['^S', (c) => ({ ...c, input: 's', key: { ...NO_KEYS, ctrl: true } }), ['edit']],
    ['/', (c) => ({ ...c, input: '/' }), ['edit']],
    ['@path · @5', (c) => ({ ...c, input: '@' }), ['edit']],
    ['! command', (c) => ({ ...c, input: '!' }), ['edit']],
    ['?', (c) => ({ ...c, input: '?', editor: emptyEditor() }), ['patch']],
    ['Tab · Enter', (c) => ({ ...c, key: { ...NO_KEYS, tab: true }, editor: emptyEditor(), guess: 'merge it to main' }), ['edit']],
    ['↓ then y m d r p', (c) => ({ ...c, input: 'm', editor: emptyEditor(), chips: [{ key: 'm', label: 'Merge?', line: '/merge 3', at: 3 }], ui: { ...c.ui, offerOn: { at: 3, index: 0 } } }), ['line']],
    ['Tab · Shift+Tab', (c) => ({ ...c, key: { ...NO_KEYS, tab: true, shift: true } }), ['patch']],
    ['↑↓ Enter · 1-9 · Tab ←→', (c) => ({ ...c, key: { ...NO_KEYS, return: true }, ui: { ...c.ui, picking: true }, fronts: { chosen: true, fronts: [{ id: 'plan:one', model: 'one', mark: '', short: '', quota: 'plan', priced: true, selected: true }], roles: [] } }), ['pick']],
    ['^A then b d z x X o , c n p ; 0-9 v - h j k l H J K L [ r ? s t f a ←→↑↓ =', (c) => ({ ...c, input: 'a', key: { ...NO_KEYS, ctrl: true } }), ['patch']],
    ['↑↓ · Enter · . · a chip\'s letter · Esc', (c) => ({ ...c, key: { ...NO_KEYS, downArrow: true }, board: [{ key: '81', chips: [], opens: '81', loud: false }, { key: '83', chips: [], opens: '83', loud: false }], ui: { ...c.ui, cockpit: focusPane({ ...emptyCockpit, front: true }, BOARD_PANE) } }), ['patch']],
    ['click a call · Enter on a hovered call · ^C · y · drag', (c) => ({ ...c, input: 'y', key: NO_KEYS, editor: emptyEditor(), ui: { ...c.ui, selection: { pane: 'p1', from: { pane: 'p1', index: 0, column: 0 }, to: { pane: 'p1', index: 0, column: 3 } } } }), ['copy-selection']],
    ['a', (c) => ({ ...c, input: 'a', key: NO_KEYS, editor: emptyEditor(), rows: [{ taskId: '9', adapter: 'codex', state: 'running' }], terminals: ['codex'], ui: { ...c.ui, prefix: true, selected: '9' } }), ['patch']],
    ['^L', (c) => ({ ...c, input: 'l', key: { ...NO_KEYS, ctrl: true } }), ['patch']],
    ['j k · y n e d · esc q', (c) => ({ ...c, input: 'j', key: NO_KEYS, focus: 'review', ui: { ...c.ui, focus: 'review' } }), ['review-key']],
    ['^Z', (c) => ({ ...c, input: 'z', key: { ...NO_KEYS, ctrl: true } }), ['call']],
    ['^Space', (c) => ({ ...c, input: '`', key: { ...NO_KEYS, ctrl: true } }), ['patch']],
    ['^F', (c) => ({ ...c, input: 'f', key: { ...NO_KEYS, ctrl: true } }), ['patch', 'say']],
    ['^G', (c) => ({ ...c, input: 'g', key: { ...NO_KEYS, ctrl: true } }), ['edit-plan']],
    ['^R', (c) => ({ ...c, input: 'r', key: { ...NO_KEYS, ctrl: true } }), ['patch']],
    ['⌥Y', (c) => ({ ...c, input: 'y', key: { ...NO_KEYS, meta: true } }), ['edit']],
    ['⌥R', (c) => ({ ...c, input: 'r', key: { ...NO_KEYS, meta: true }, rows: [{ taskId: '3', adapter: 'raw-openai', state: 'running' }] }), ['review']],
    ['⌥C', (c) => ({ ...c, input: 'c', key: { ...NO_KEYS, meta: true } }), ['edit', 'submit']],
    [':name', (c) => ({ ...c, input: ':' }), ['edit']],
    ['⌥E · → on a Deck file', (c) => ({ ...c, input: 'e', key: { ...NO_KEYS, meta: true } }), ['patch']],
    ['^Q', (c) => ({ ...c, input: 'q', key: { ...NO_KEYS, ctrl: true }, focus: 'pty', ui: { ...c.ui, focus: 'pty', selected: '9', attached: '9' } }), ['patch']],
    ['PgUp PgDn · ^End', (c) => ({ ...c, key: { ...NO_KEYS, pageUp: true } }), ['patch']],
    ['↑↓ Enter · y a n · 1-9 · v e · space', (c) => ({ ...c, input: 'y', focus: 'card', editor: emptyEditor(), question: { questionId: 'q1', text: 'go?', options: ['allow', 'deny', 'always'] } }), ['patch']],
    ['1-9 · t', (c) => ({ ...c, input: '1', ui: { ...c.ui, cockpit: board, cardHidden: 'q1' }, question: { questionId: 'q1', taskId: '81', text: 'Which fixture?', options: ['use fixture'] }, board: [{ key: '81', opens: '81', loud: true, chips: [], answers: ['use fixture'] }] }), ['call']],
  ];
  it.each(presses)('%s delivers its promised command', (keys, context, expected) => {
    if (expected.length === 0) throw new Error(`${keys} promises nothing`);
    expect(routeKey(context(base())).map((c) => c.type)).toEqual(expect.arrayContaining([...expected]));
  });
  it('leaves no documented keyboard binding without a nonempty promise', () => {
    const untested = BINDINGS.filter((b) => !['click', 'wheel', 'drag'].some((g) => b.keys.includes(g)))
      .filter((b) => !presses.some(([keys, , expected]) => keys === b.keys && expected.length > 0) && !boardPresses.some(([keys]) => keys === b.keys));
    expect(untested).toEqual([]);
  });
});

describe('what a terminal sends that is not typing', () => {
  it('swallows a late kitty keyboard reply instead of putting it in the draft', () => {
    // Ghostty answered `CSI ? u` after Ink stopped waiting; `[?0u` landed in the composer and the `/` typed
    // after it opened no menu (R27, the owner). Ink strips the escape, so both forms must be caught.
    expect(routeKey(keyContext({ input: '[?0u' }))).toEqual([]);
    expect(routeKey(keyContext({ input: '\u001b[?1;3u' }))).toEqual([]);
    // A bracket you typed is still a bracket.
    expect(routeKey(keyContext({ input: '[' }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: '[' } });
  });
});

describe('attaching to a worker', () => {
  const onWorker = (o: { readonly input?: string; readonly prefix?: boolean; readonly terminals?: readonly string[] } = {}): ReturnType<typeof keyContext> =>
    keyContext({
      input: o.input ?? '',
      ui: { ...keyContext().ui, selected: 't1', cockpit: showIn(keyContext().ui.cockpit, 't1'), prefix: o.prefix ?? false },
      rows: [{ taskId: 't1', adapter: 'codex', state: 'running' }],
      terminals: o.terminals ?? ['codex'],
    });
  // Going in folds the chat, so the terminal has the dock's rows back (2026-10-01).
  const attached = { type: 'patch', patch: { attached: 't1', selected: 't1', focus: 'pty', away: null, cockpit: { ...showIn(keyContext().ui.cockpit, 't1'), dockCollapsed: true } } };

  it('never takes the first `a` of a message: it is a suffix, not a letter', () => {
    // The blocker this replaced: `a` was a bare letter guarded only by an empty draft, so with a terminal
    // worker selected the first `a` of "add tests", "also…" or "a bug in…" attached instead of typing.
    expect(routeKey(onWorker({ input: 'a' }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'a' } });
    expect(routeKey(onWorker({ input: 'a' }))).not.toContainEqual(attached);
  });

  it('attaches on `^A a`, and says so rather than nothing when there is no terminal to attach to', () => {
    expect(routeKey(onWorker({ input: 'a', prefix: true }))).toContainEqual(attached);
    // What it attaches to is **what the focused pane is showing** (§3), which is where the selection put it.
    // A worker whose adapter has no terminal is a sentence, not a silence.
    expect(routeKey(onWorker({ input: 'a', prefix: true, terminals: [] }))).toContainEqual({ type: 'say', text: '#t1 has no terminal to attach to' });
  });
});

const LOGIN: Login = { candidate: 'plan-a:model-a', model: 'model-a', signIn: { command: 'vendor', args: ['login'] }, alternative: { id: 'plan-b:model-b', model: 'model-b' } };

describe('the login card', () => {
  /** Enter on the row a letter lit. */
  const taken = (key: string, login = LOGIN): ReturnType<typeof routeKey> => {
    const c = keyContext({ login, focus: 'card', key: { ...NO_KEYS, return: true } });
    return routeKey({ ...c, ui: { ...c.ui, loginPick: { id: login.candidate, key } } });
  };
  const UNLIT = { type: 'patch', patch: { loginPick: undefined } };

  it('lights a row on its letter, and does nothing else until Enter', () => {
    for (const key of ['l', 'u', 'n']) expect(routeKey(keyContext({ input: key, login: LOGIN, focus: 'card' }))).toEqual([{ type: 'patch', patch: { loginPick: { id: LOGIN.candidate, key } } }]);
    // A row lit on another login's card is no pick on this one.
    const c = keyContext({ login: LOGIN, focus: 'card', key: { ...NO_KEYS, return: true } });
    expect(routeKey({ ...c, ui: { ...c.ui, loginPick: { id: 'plan-c:model-c', key: 'l' } } }).map((x) => x.type)).not.toContain('sign-in');
  });

  it('signs in here on l, switches on u, goes away on n or Esc, and never eats a letter once you are typing', () => {
    expect(taken('l')).toEqual([UNLIT, { type: 'sign-in', candidate: 'plan-a:model-a', program: { command: 'vendor', args: ['login'] } }]);
    expect(taken('u')).toEqual([UNLIT, { type: 'dismiss-login' }, { type: 'call', method: 'front.select', params: { id: 'plan-b:model-b' } }]);
    expect(taken('n')).toEqual([UNLIT, { type: 'dismiss-login' }]);
    expect(routeKey(keyContext({ input: '', key: { ...NO_KEYS, escape: true }, login: LOGIN, focus: 'card' }))).toEqual([{ type: 'dismiss-login' }]);
    // With no other login, `u` is not an answer; with no command, `l` says what to do instead of running nothing.
    expect(routeKey(keyContext({ input: 'u', login: { ...LOGIN, alternative: null }, focus: 'card' }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'u' } });
    expect(taken('l', { ...LOGIN, signIn: null }).map((c) => c.type)).toContain('say');
    // The card has the keys only while the draft is empty: focus is the composer's again as soon as you type.
    expect(routeKey(keyContext({ input: 'l', login: LOGIN, focus: 'input' }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'l' } });
  });

  it('runs /key for a key the vendor refused, on l', () => {
    const keyed: Login = { ...LOGIN, signIn: null, key: { name: 'Vendor API key', word: 'vendor' } };
    expect(taken('l', keyed)).toEqual([UNLIT, { type: 'dismiss-login' }, { type: 'edit', action: { type: 'set', text: '/key vendor' } }, { type: 'submit' }]);
  });
});

const PERMISSION = { questionId: 'p-7', text: 'worker-5: run: npm install · shell in the worktree', options: ['allow', 'deny', 'always'], kind: 'permission' as const, input: { command: 'npm install' } };

describe('the mode dial walks with the keyboard, not one chord alone (R27)', () => {
  const dial = (over: Partial<ReturnType<typeof keyContext>['key']>, profile: Profile = 'auto-edits'): ReturnType<typeof routeKey> =>
    routeKey(keyContext({ key: { ...NO_KEYS, ...over }, ui: { ...keyContext().ui, dial: true, profile } }));

  it('previews with arrows without changing the active mode', () => {
    expect(dial({ downArrow: true })).toEqual([{ type: 'patch', patch: { dialPick: 'full-auto' } }]);
    expect(dial({ upArrow: true })).toEqual([{ type: 'patch', patch: { dialPick: 'manual' } }]);
    expect(dial({ upArrow: true }, 'manual')).toEqual([{ type: 'patch', patch: { dialPick: 'plan' } }]);
  });

  it('a digit previews; Enter applies; Escape cancels', () => {
    expect(routeKey(keyContext({ input: '3', ui: { ...keyContext().ui, dial: true, profile: 'manual' } }))).toEqual([{ type: 'patch', patch: { dialPick: 'full-auto' } }]);
    const taken = dial({ return: true }, 'plan');
    expect(taken).toContainEqual({ type: 'call', method: 'profile.set', params: { profile: 'plan' } });
    expect(taken).toContainEqual({ type: 'patch', patch: { dial: false, dialPick: null } });
    const cancelled = routeKey(keyContext({ key: { ...NO_KEYS, escape: true }, ui: { ...keyContext().ui, dial: true, profile: 'manual', dialPick: 'full-auto' } }));
    expect(cancelled).toEqual([{ type: 'patch', patch: { dial: false, dialPick: null } }]);
  });

  // The owner, 2026-11-30: ↵ on full-auto switches it on from any position, in one act — the dial, then the switch.
  it('Enter on full-auto moves the dial and takes the switch, in that order', () => {
    const taken = routeKey(keyContext({ key: { ...NO_KEYS, return: true }, ui: { ...keyContext().ui, dial: true, profile: 'auto-edits', dialPick: 'full-auto' } }));
    expect(taken.flatMap((c) => (c.type === 'call' ? [c.method] : []))).toEqual(['profile.set', 'profile.confirm']);
  });

});

describe('a permission card is a prompt, not a legend (R27)', () => {
  it('walks the choices with the arrows and takes the one the bar is on with Enter', () => {
    // Every move says whether the card is addressed: landing on the field makes the line you type its answer,
    // stepping off it makes a line new work again.
    const down = routeKey(keyContext({ key: { ...NO_KEYS, downArrow: true }, question: PERMISSION, focus: 'card' }));
    expect(down).toEqual([{ type: 'patch', patch: { choice: 1, answering: null } }]);
    // Four rows are walkable — yes, always, no, and the field — so up from the first wraps onto the field.
    const wrap = routeKey(keyContext({ key: { ...NO_KEYS, upArrow: true }, question: PERMISSION, focus: 'card' }));
    expect(wrap).toEqual([{ type: 'patch', patch: { choice: 3, answering: 'p-7' } }]);
    const taken = routeKey(keyContext({ key: { ...NO_KEYS, return: true }, question: PERMISSION, focus: 'card', ui: { ...keyContext().ui, choice: 1 } }));
    // The corner's line rides the call and is said when the daemon answers ok — not on the key (#79, 2026-09-20).
    expect(taken).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'p-7', answer: 'always' }, said: 'briefy · allowed, and remembered' });
    expect(taken.some((c) => c.type === 'say')).toBe(false);
  });

  it('says what a card’s answer made true where the card names it, not the label (drive row 18)', () => {
    const handover = { questionId: 'dial-switch', text: 'hand it over?', options: ['switch it on', 'not yet'], kind: 'question' as const, outcomes: { 'switch it on': 'full-auto is on for this repo' } };
    expect(routeKey(keyContext({ input: '1', question: handover, focus: 'card' }))).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'dial-switch', answer: 'switch it on' }, said: 'briefy · full-auto is on for this repo' });
    expect(routeKey(keyContext({ input: '2', question: handover, focus: 'card' }))).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'dial-switch', answer: 'not yet' }, said: 'briefy · not yet' });
  });

  it('answers a card from another repo through that repo: the keys carry its `repo`, as the click path always did (#79)', () => {
    const elsewhere = { ...PERMISSION, taskId: '79', repo: '/Users/o/.briefy/sites' };
    expect(routeKey(keyContext({ input: '2', question: elsewhere, focus: 'card' }))).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'p-7', answer: 'always', repo: '/Users/o/.briefy/sites' }, said: '#79 · allowed, and remembered' });
  });

  it('goes to an answer on its letter, answers on a digit, and lets a space start the words that refuse with a reason', () => {
    expect(routeKey(keyContext({ input: 'n', question: PERMISSION, focus: 'card' }))).toEqual([{ type: 'patch', patch: { choice: 2 } }]);
    expect(routeKey(keyContext({ input: '3', question: PERMISSION, focus: 'card' }))).toContainEqual({ type: 'call', method: 'question.answer', params: { questionId: 'p-7', answer: 'deny' }, said: 'briefy · denied' });
    // Space is not an answer: it lands on the card's field — the same place the arrows reach — and addresses
    // the card, so your words are its answer on Enter (17.3). Until that address a typed line is new work: a
    // card that quietly ate a brief cost the owner two tasks.
    expect(routeKey(keyContext({ input: ' ', question: PERMISSION, focus: 'card' }))).toContainEqual({ type: 'patch', patch: { answering: PERMISSION.questionId, choice: 3 } });
    // Addressed, a letter is a letter: `y` types rather than answering.
    const addressed = keyContext({ input: 'y', question: PERMISSION, focus: 'card' });
    expect(routeKey({ ...addressed, ui: { ...addressed.ui, answering: PERMISSION.questionId } })).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'y' } });
  });

  it('with the bar on `Yes, once`, a letter that is not an answer goes nowhere: the card stands in the line’s place', () => {
    // `y` picks; `x` begins no line you cannot see, and never opens the row that takes words.
    const typed = routeKey(keyContext({ input: 'x', question: PERMISSION, focus: 'card' }));
    expect(typed.some((c) => c.type === 'edit')).toBe(false);
    expect(typed.some((c) => c.type === 'patch' && 'answering' in c.patch)).toBe(false);
    expect(typed.some((c) => c.type === 'call')).toBe(false);
    // Walked onto the field — by the arrows, or a click that landed there — the same card takes `y` as a letter,
    // with or without `answering`: the bar is the fact the composer draws, so it is the fact the keys read.
    const onField = keyContext({ input: 'y', question: PERMISSION, focus: 'card' });
    expect(routeKey({ ...onField, ui: { ...onField.ui, choice: 3 } })).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'y' } });
  });
});

/** The card a task raises before it starts: no choices, only words (`harness/spec-expand.ts`). */
const WORDS = { questionId: 'q62', taskId: '1', text: 'Before task #1 starts, 1 thing the repo and memory do not settle:\n1. which test runner to use', options: [], kind: 'question' as const };

describe('a words-only card takes what you type at it (D2, the owner, 2026-09-16)', () => {
  it('sends the first letter to the editor as the first letter of the answer, not as a key', () => {
    // The owner saw the bar on "▸ Type your answer", typed the answer, pressed Enter — and the line was filed
    // as task #2, the card stayed up, and a second worker was spawned for a sentence. The card's only row is the
    // field and the bar is on it from the start, so a letter typed there can mean nothing but the answer.
    const typed = routeKey(keyContext({ input: 'u', question: WORDS, focus: 'card' }));
    expect(typed).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'u' } });
    expect(typed.some((c) => c.type === 'call')).toBe(false);
    // `y` and `n` on a words-only card used to answer as `y`/`n` — the first letter of "yes, use vitest" would
    // have gone to the daemon as the whole answer. It is a letter now, like every other.
    expect(routeKey(keyContext({ input: 'y', question: WORDS, focus: 'card' }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'y' } });
  });

  it('hidden with Esc, a letter is new work and Enter brings the card back — it answers nothing unseen (§6)', () => {
    const hidden = keyContext({ input: 'u', question: WORDS, focus: 'card' });
    expect(routeKey({ ...hidden, ui: { ...hidden.ui, cardHidden: 'q62' } })).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'u' } });
    expect(routeKey({ ...hidden, input: '', key: { ...NO_KEYS, return: true }, ui: { ...hidden.ui, cardHidden: 'q62' } })).toEqual([{ type: 'patch', patch: { cardHidden: null } }]);
  });
});

describe('↑ takes a queued line back (C3)', () => {
  it('is the unqueue command on an empty composer with lines waiting, and history otherwise', () => {
    const up = { ...NO_KEYS, upArrow: true };
    expect(routeKey(keyContext({ key: up, queued: 2 }))).toEqual([{ type: 'unqueue' }]);
    expect(routeKey(keyContext({ key: up, queued: 0 }))).toContainEqual({ type: 'edit', action: { type: 'up' } });
  });

  it('stops the answer on Esc, lines waiting or not, and on Enter only with a line waiting, an empty draft and a press of its own', () => {
    const esc = { ...NO_KEYS, escape: true };
    const enter = { ...NO_KEYS, return: true };
    expect(routeKey(keyContext({ key: esc, busy: true, queued: 2 }))).toEqual([call('turn.cancel')]);
    const stop = call('turn.cancel', { turnId: 't7' }), waiting = { key: enter, busy: true, turn: 't7', queued: 2, now: 50_000 };
    const after = (ms: number): ReturnType<typeof keyContext>['ui'] => ({ ...keyContext().ui, lastEnter: 50_000 - ms });
    expect(routeKey(keyContext({ ...waiting, ui: after(DOUBLE_MS) }))).toEqual([{ type: 'send-now' }, stop]);
    expect(routeKey(keyContext({ ...waiting, ui: after(DOUBLE_MS - 1) }))).toEqual([{ type: 'submit' }]);
    expect(routeKey(keyContext({ ...waiting, queued: 0, ui: after(DOUBLE_MS) }))).toEqual([{ type: 'submit' }]);
    // No turn to name yet: a stop that names none is refused.
    expect(routeKey(keyContext({ ...waiting, turn: null, ui: after(DOUBLE_MS) }))).toEqual([{ type: 'submit' }]);
    expect(routeKey(keyContext({ key: esc, busy: true, queued: 0 }))).toEqual([call('turn.cancel')]);
    expect(routeKey(keyContext({ key: enter, busy: true, queued: 2, editor: { ...keyContext().editor, text: 'more' } }))).toEqual([{ type: 'submit' }]);
  });

  it('leaves Enter to a card that is up: it answers the card, or brings a hidden one back, and never stops the answer', () => {
    const at = (over: Partial<ReturnType<typeof keyContext>['ui']>): ReturnType<typeof routeKey> =>
      routeKey(keyContext({ key: { ...NO_KEYS, return: true }, busy: true, turn: 't7', queued: 2, now: 50_000, question: PERMISSION, focus: 'card', ui: { ...keyContext().ui, ...over } }));
    const taken = at({ choice: 1 });
    expect(taken).toEqual(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, question: PERMISSION, focus: 'card', ui: { ...keyContext().ui, choice: 1 } })));
    expect(taken).toContainEqual(expect.objectContaining({ type: 'call', method: 'question.answer' }));
    expect(at({ cardHidden: PERMISSION.questionId })).toEqual([{ type: 'patch', patch: { cardHidden: null } }]);
  });

  // Front-door E2: on 2026-10-27 ten ^C each stopped whichever waiting line had just begun. A stop names the turn on show.
  it('stops the turn on show by its id, from ^C and Esc alike', () => {
    const turn = 't7';
    const stop = call('turn.cancel', { turnId: turn });
    // …and says how to quit, so a second ^C while that stands quits (walk 5).
    expect(routeKey(keyContext({ input: 'c', key: { ...NO_KEYS, ctrl: true }, busy: true, turn, now: 50_000 }))).toEqual([stop, { type: 'patch', patch: { lastCtrlC: 50_000, ctrlCTurn: turn } }, { type: 'say', text: 'Press ^C again to quit', note: 'hint' }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, escape: true }, busy: true, queued: 0, turn }))).toEqual([stop]);
  });
});

describe('the decision under the latest reply (the design, 2026-10-22)', () => {
  const chips = [{ key: 'm', label: 'Merge into main?', line: '/merge 12', at: 40 }, { key: 'd', label: 'Diff', line: '/diff 12', at: 40 }];
  const on = (index: number): ReturnType<typeof keyContext>['ui'] => ({ ...keyContext().ui, offerOn: { at: 40, index } });
  // The owner, 2026-11-12: the line you type on is yours. An offer has no keys until `↓` steps onto it.
  it('takes the question on Enter only once you have stepped onto it, and puts the offer away on Esc — never mid-turn', () => {
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, chips }))).toEqual([{ type: 'submit' }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, chips, ui: on(0) }))).toEqual([{ type: 'line', text: '/merge 12' }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, escape: true }, chips }))).toEqual([{ type: 'patch', patch: { offerShut: 40 } }]);
    // Walk 7, 2026-11-29: with a task selected, Esc let the selection go and "Resume #10?  Not now esc" stood on.
    expect(routeKey(keyContext({ key: { ...NO_KEYS, escape: true }, chips, ui: { ...keyContext().ui, selected: '7' } }))).toEqual([{ type: 'patch', patch: { offerShut: 40 } }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, chips, ui: on(0), busy: true }))).not.toContainEqual({ type: 'line', text: '/merge 12' });
    // Chips that ask nothing are no decision: Enter is what it always was.
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, chips: [{ key: 'd', label: 'Report', line: '/report 12' }] }))).toEqual([{ type: 'submit' }]);
  });
  // The first run's dry run says "press d to read the diff, then m to merge it", and holds every typed line back.
  it('gives a chip its letter at once in the dry run, where no line is typed — and nowhere else, and never Enter', () => {
    const letter = (input: string, ui = keyContext().ui): ReturnType<typeof routeKey> => routeKey(keyContext({ input, editor: emptyEditor(), chips, ui }));
    const dryRun = { ...keyContext().ui, tour: { back: '/r/mine' } };
    expect(letter('d', dryRun)).toEqual([{ type: 'line', text: '/diff 12' }]);
    expect(letter('m', dryRun)).toEqual([{ type: 'line', text: '/merge 12' }]);
    expect(letter('d')).not.toContainEqual({ type: 'line', text: '/diff 12' });
    expect(letter('x', dryRun).some((c) => c.type === 'line')).toBe(false);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, chips, ui: dryRun }))).toEqual([{ type: 'submit' }]);
  });
  // Walk 6: under a done task the card drew `1. Merge into main  m`, and `m` was typed into the box. A letter is drawn
  // exactly where it runs — one reading for the card and the keys (`offer.ts offerLettersOf`), so they cannot part.
  it('draws a letter on the card only where the letter runs, and the `→` only where you stand: never mid-turn', () => {
    const drawn = (c: KeyContext): string => offerRows(chips, { width: 80, peeks: () => null, lines: [], ...offerShown(c) }).map(textOf).join('\n');
    const runs = (c: KeyContext): boolean => routeKey({ ...c, input: 'm', editor: emptyEditor() }).some((x) => x.type === 'line');
    const tour = { ...keyContext().ui, tour: { back: '/r/mine' } };
    for (const [c, live, stood] of [[keyContext({ chips }), false, false], [keyContext({ chips, ui: on(0) }), true, true], [keyContext({ chips, ui: tour }), true, false], [keyContext({ chips, ui: on(0), busy: true }), false, false]] as const) {
      expect([/Merge into main +m/u.test(drawn(c)), /Diff +d/u.test(drawn(c)), runs(c), drawn(c).includes('→')]).toEqual([live, live, live, stood]);
      expect(drawn(c)).toMatch(/Not now +esc/u);
    }
  });
  it('says under the options what each number and Enter do from where you are, and nothing where a number is typed', () => {
    const three = [...chips, { key: 'y', label: '1 finding. Fix it?', line: 'fix the 1 finding of #12', at: 40 }];
    const legend = (c: KeyContext, width = 80): string => offerRows(c.chips, { width, peeks: () => null, lines: [], ...offerShown(c) }).map(textOf).slice(-1 - Number(width < 40)).map((r) => r.trim()).join(' ');
    const runs = (c: KeyContext, input: string): boolean => routeKey({ ...c, input }).some((x) => x.type === 'line' || (x.type === 'patch' && 'offerShut' in x.patch));
    const off = keyContext({ chips: three });
    expect(legend(off)).toBe('press a number to choose, twice for 1 and 3');
    expect(['1', '2', '3', '4'].map((n) => runs(off, n))).toEqual([false, true, false, true]);
    expect(legend(off, 36)).toBe('press a number to choose, twice for 1 and 3');
    for (const index of [0, 1, 2, 3]) {
      const stood = keyContext({ chips: three, ui: on(index) });
      expect(legend(stood)).toBe(`press ${String(index + 1)} or ↵ to choose · ↑↓ to move`);
      expect(runs(stood, String(index + 1))).toBe(true);
      expect(routeKey({ ...stood, key: { ...NO_KEYS, return: true } })).toEqual(routeKey({ ...stood, input: String(index + 1) }));
    }
    const light = keyContext({ chips: [{ key: 'd', label: 'Read it?', line: '/diff 12', at: 40 }] });
    expect(legend(light)).toBe('press a number to choose');
    expect(runs(light, '1')).toBe(true);
    for (const c of [keyContext({ chips: three, busy: true }), keyContext({ chips: three, editor: { ...keyContext().editor, text: 'take ' } })]) {
      expect(legend(c)).toBe('');
      expect(runs(c, '2')).toBe(false);
      expect(offerRows(three, { width: 80, peeks: () => null, lines: [], ...offerShown(c) })).toHaveLength(offerRows(three, { width: 80, peeks: () => null, lines: [], ...offerShown(off) }).length);
    }
  });
  // The reference dialogs' own keys: ↑/↓ move the `→`, held at both ends, and Enter takes the option it stands on.
  it('steps on with ↓, walks the `→` to `Not now` where it is held, steps off with ↑ from the first, and Enter takes what it stands on', () => {
    const arrow = (k: 'upArrow' | 'downArrow', ui = keyContext().ui): ReturnType<typeof routeKey> => routeKey(keyContext({ key: { ...NO_KEYS, [k]: true }, chips, ui }));
    expect(arrow('downArrow')).toEqual([{ type: 'patch', patch: { offerOn: { at: 40, index: 0 } } }]);
    expect(arrow('downArrow', on(0))).toEqual([{ type: 'patch', patch: { offerOn: { at: 40, index: 1 } } }]);
    expect(arrow('downArrow', on(2))).toEqual([{ type: 'patch', patch: { offerOn: { at: 40, index: 2 } } }]);
    expect(arrow('upArrow', on(1))).toEqual([{ type: 'patch', patch: { offerOn: { at: 40, index: 0 } } }]);
    // ↑ off the first option gives the line back; not on the offer, ↑ is the line's own.
    expect(arrow('upArrow', on(0))).toEqual([{ type: 'patch', patch: { offerOn: { at: 40, index: -1 } } }]);
    expect(arrow('upArrow').some((c) => c.type === 'patch' && 'offerOn' in c.patch)).toBe(false);
    expect(arrow('upArrow', on(-1)).some((c) => c.type === 'patch' && 'offerOn' in c.patch)).toBe(false);
    const enter = (ui: ReturnType<typeof keyContext>['ui']): ReturnType<typeof routeKey> => routeKey(keyContext({ key: { ...NO_KEYS, return: true }, chips, ui }));
    expect(enter(on(1))).toEqual([{ type: 'line', text: '/diff 12' }]);
    expect(enter(on(2))).toEqual([{ type: 'patch', patch: { offerShut: 40 } }]);
    // Stood on an earlier reply's offer is not stood on this one; with a line typed, ↑ is the line's own.
    expect(enter({ ...keyContext().ui, offerOn: { at: 7, index: 1 } })).toEqual([{ type: 'submit' }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, upArrow: true }, chips, editor: { ...keyContext().editor, text: 'x' } })).some((c) => c.type === 'patch' && 'offerOn' in c.patch)).toBe(false);
  });
  // The card draws its numbers, and a number is its option at once, as the reference dialogs take one; past `Not now` a
  // digit is typed, and mid-turn every digit is. The owner, 2026-11-30: "let numbers choose straight away" — before, a
  // number did nothing until `↓`.
  it('takes an option by its number, `Not now` by its own, and types any other digit — stepped on or not', () => {
    const digit = (input: string, o: { readonly busy?: boolean; readonly off?: boolean } = {}): ReturnType<typeof routeKey> => routeKey(keyContext({ input, chips, busy: o.busy === true, ...(o.off === true ? {} : { ui: on(0) }) }));
    expect(digit('2', { off: true })).toEqual([{ type: 'line', text: '/diff 12' }]);
    expect(digit('2')).toEqual([{ type: 'line', text: '/diff 12' }]);
    expect(digit('3')).toEqual([{ type: 'patch', patch: { offerShut: 40 } }]);
    expect(digit('4')).toContainEqual({ type: 'edit', action: { type: 'insert', text: '4' } });
    expect(digit('1', { busy: true })).not.toContainEqual({ type: 'line', text: '/merge 12' });
  });
  it('runs one line on a digit with nothing typed, and types a letter, and a digit after text', () => {
    const lines = (c: KeyContext): number => routeKey(c).filter((x) => x.type === 'line').length;
    const typed = (c: KeyContext, text: string): number => routeKey(c).filter((x) => x.type === 'edit' && x.action.type === 'insert' && x.action.text === text).length;
    expect(lines(keyContext({ input: '2', chips }))).toBe(1);
    // A merge publishes, so it is never one key: its number steps onto it, and the same number again takes it.
    expect(routeKey(keyContext({ input: '1', chips }))).toEqual([{ type: 'patch', patch: { offerOn: { at: 40, index: 0 } } }]);
    expect(routeKey(keyContext({ input: '1', chips, ui: on(0) }))).toEqual([{ type: 'line', text: '/merge 12' }]);
    expect(routeKey(keyContext({ input: '1', chips, ui: on(1) }))).toEqual([{ type: 'patch', patch: { offerOn: { at: 40, index: 0 } } }]);
    expect([lines(keyContext({ input: 'm', chips })), typed(keyContext({ input: 'm', chips }), 'm')]).toEqual([0, 1]);
    const after = keyContext({ input: '1', chips, editor: { ...keyContext().editor, text: 'take ' } });
    expect([lines(after), typed(after, '1')]).toEqual([0, 1]);
  });
});

describe("`+`'s dialog refuses a command in place (R27, the owner: `/model` was filed as task #60)", () => {
  const box = (line: string): ReturnType<typeof routeKey> => routeKey(keyContext({ key: { ...NO_KEYS, return: true }, ui: { ...keyContext().ui, newTask: line } }));
  const REFUSAL = { type: 'say', text: 'that is a command; type it in the composer' };

  it('files nothing for a line that opens with `/`, and leaves the line where it was typed', () => {
    expect(box('/model')).toEqual([REFUSAL]);
    expect(box('  /kill all  ')).toEqual([REFUSAL]);
    // In place: no patch, so the box is still open with the line still in it to be retyped or cleared.
    expect(box('/model').some((c) => c.type === 'patch' || c.type === 'file-task')).toBe(false);
  });

  it('still files the work it is for — including a path, which is not a command', () => {
    expect(box('add a file named hello.txt')).toEqual([
      { type: 'patch', patch: { newTask: null, focus: 'input' } },
      { type: 'file-task', text: 'add a file named hello.txt' },
    ]);
    // The box's rule is the blunt one the brief asks for — *any* leading slash — so a line that opens with an
    // absolute path is refused here too. It is not lost: the composer takes it, and the router reads it as the
    // task it is (`router.ts` path rule). A refusal costs one retype; a command filed as work cost a commit.
    expect(box('/Users/me/repo/src/a.ts is wrong')).toEqual([REFUSAL]);
    // Nothing typed is still nothing to file, and says its own thing.
    expect(box('   ')).toEqual([{ type: 'say', text: 'type what the task is' }]);
  });
});

describe('Esc on the picker', () => {
  const picker = (o: { readonly chosen: boolean }): ReturnType<typeof routeKey> => routeKey(keyContext({ key: { ...NO_KEYS, escape: true }, ui: { ...keyContext().ui, picking: true }, fronts: frontList({ worker: 'v:small', by: 'follows the model you chose', chosen: o.chosen }) }));

  it.each([false, true])('only closes it, a chat model chosen before or not (%s)', (chosen) => {
    expect(picker({ chosen })).toEqual([{ type: 'patch', patch: PICKER_SHUT }]);
  });
});

describe('the chips under the latest reply (T19 row 2)', () => {
  const chips = [{ key: 'y', label: '2 findings. Fix them?', line: 'fix the 2 findings of #23', at: 9 }, { key: 'd', label: 'Diff', line: '/diff 23', at: 9 }];
  const stood = { ...keyContext().ui, offerOn: { at: 9, index: 0 } };
  it('runs the chip’s line on its letter once you have stepped onto the offer', () => {
    expect(routeKey(keyContext({ input: 'y', chips, ui: stood }))).toEqual([{ type: 'line', text: 'fix the 2 findings of #23' }]);
    expect(routeKey(keyContext({ input: 'd', chips, ui: stood }))).toEqual([{ type: 'line', text: '/diff 23' }]);
  });
  // The owner, 2026-11-12: `m` of `make it faster` merged a task. The first key of a line is typed, whatever is offered.
  it('types every letter of a line you begin, whatever the offer under the reply holds', () => {
    for (const input of ['y', 'd']) expect(routeKey(keyContext({ input, chips }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: input } });
    const merge = [{ key: 'm', label: 'Merge into main?', line: '/merge 12', at: 9 }, { key: 'p', label: 'Pause', line: '/pause 12', at: 9 }];
    for (const input of ['m', 'p']) expect(routeKey(keyContext({ input, chips: merge }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: input } });
    // A number steps onto a merge before it takes it; past its options it is typed.
    expect(routeKey(keyContext({ input: '1', chips: merge }))).toEqual([{ type: 'patch', patch: { offerOn: { at: 9, index: 0 } } }]);
    expect(routeKey(keyContext({ input: '5', chips: merge }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: '5' } });
  });
  it('never takes on one key a line that spends, publishes or deletes, by what its command declares; a read is one key', () => {
    const offered = (line: string): { readonly first: ReturnType<typeof routeKey>; readonly second: ReturnType<typeof routeKey> } => {
      const one = [{ key: 'r', label: 'Go on?', line, at: 9 }];
      return { first: routeKey(keyContext({ input: '1', chips: one })), second: routeKey(keyContext({ input: '1', chips: one, ui: stood })) };
    };
    // Words for the model start paid work, as a command that declares it does.
    for (const line of ['/resume 5', '/merge 12', '/pr 12', '/drop 12', '/race tidy the tests', 'fix the 2 findings of #23']) {
      expect(offered(line).first).toEqual([{ type: 'patch', patch: { offerOn: { at: 9, index: 0 } } }]);
      expect(offered(line).second).toEqual([{ type: 'line', text: line }]);
    }
    for (const line of ['/diff 23', '/report 23', '/pause 23']) expect(offered(line).first).toEqual([{ type: 'line', text: line }]);
  });
  it('a row of chips that asks nothing is stepped onto the same way, and its Enter is the submit it always was', () => {
    const plain = [{ key: 'd', label: 'Diff', line: '/diff 23', at: 9 }, { key: 'p', label: 'Pause', line: '/pause 23', at: 9 }];
    expect(routeKey(keyContext({ key: { ...NO_KEYS, downArrow: true }, chips: plain }))).toEqual([{ type: 'patch', patch: { offerOn: { at: 9, index: 0 } } }]);
    expect(routeKey(keyContext({ input: 'p', chips: plain, ui: stood }))).toEqual([{ type: 'line', text: '/pause 23' }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, chips: plain, ui: stood }))).toEqual([{ type: 'submit' }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, upArrow: true }, chips: plain, ui: stood }))).toEqual([{ type: 'patch', patch: { offerOn: { at: 9, index: -1 } } }]);
  });
  it('types the letter instead when there is a draft, a popup, a turn in flight, a worker addressed, or no such chip', () => {
    const typed = { type: 'edit', action: { type: 'insert', text: 'y' } };
    expect(routeKey(keyContext({ input: 'y', chips, ui: stood, editor: { ...keyContext().editor, text: 'f' } }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'y' } });
    expect(routeKey(keyContext({ input: 'y', chips, ui: stood, busy: true }))).toContainEqual(typed);
    expect(routeKey(keyContext({ input: 'y', chips, ui: { ...stood, attached: '4' } }))).toContainEqual(typed);
    expect(routeKey(keyContext({ input: 'm', chips, ui: stood }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'm' } });
    expect(routeKey(keyContext({ input: 'y', chips: [] }))).toContainEqual(typed);
  });
});

// **The guard** (the owner, 2026-11-12: "I don't want any problems to ever come again"). Not one case but the rule: with
// any offer under the reply and any guess in the box, every key you can type on an empty line does exactly what it does
// with nothing offered. A new chip, a new card or a new key cannot take a letter of yours without failing here.
describe('an offer or a guess never takes a key of the line you type on', () => {
  const row = (state: string): Parameters<typeof forTask>[1] => ({ taskId: '12', state, paused: false, landsOn: 'main', goal: '' });
  const offers: readonly (readonly [string, KeyContext['chips']])[] = [
    ...['done', 'failed', 'paused', 'running', 'merged'].map((state) => [state, forTask('12', row(state)).map((chip) => ({ ...chip, at: 40 }))] as const),
    ['findings', [{ key: 'y', label: '2 findings. Fix them?', line: 'fix the 2 findings of #12', at: 40 }, { key: 'k', label: 'Keep it as a rule', line: 'remember this rule: x', at: 40 }, { key: 'f', label: 'As a fact', line: 'remember as a fact: x', at: 40 }]],
  ];
  const PRINTABLE = Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i));

  // Changed on purpose (the owner, 2026-11-30: "let numbers choose straight away"): a decision's own numbers — its
  // options and `Not now` — take one at once; every other key, every letter among them, is still typed.
  it.each(offers)('every printable key but a decision’s own numbers is what it is with nothing offered: a %s task’s offer', (_state, chips) => {
    expect(chips.length).toBeGreaterThan(0);
    const numbers = (decisionOf(chips)?.options.length ?? -1) + 1;
    for (const input of PRINTABLE) {
      const routed = routeKey(keyContext({ input, chips, guess: 'merge it to main' }));
      if (/^[1-9]$/u.test(input) && Number(input) <= numbers) expect(routed, `the number ${input}`).toHaveLength(1);
      else expect(routed, `the key ${JSON.stringify(input)}`).toEqual(routeKey(keyContext({ input })));
    }
  });

  it.each(offers)('Enter on the empty line is the plain submit, and never a command: a %s task’s offer', (_state, chips) => {
    const enter = routeKey(keyContext({ key: { ...NO_KEYS, return: true }, chips, guess: 'merge it to main' }));
    expect(enter).toEqual([{ type: 'submit' }]);
    expect(enter.some((c) => c.type === 'line')).toBe(false);
  });

  it('only ↓ reaches an offer, and it runs nothing by itself', () => {
    for (const [, chips] of offers) {
      expect(routeKey(keyContext({ key: { ...NO_KEYS, downArrow: true }, chips }))).toEqual([{ type: 'patch', patch: { offerOn: { at: 40, index: 0 } } }]);
    }
  });
});

describe('the guess at your next line (task row 96)', () => {
  const guess = 'merge it to main';
  // The owner, 2026-11-12: Enter on an empty line never acts by itself. A guess is taken with Tab, then sent.
  it('Tab takes it into the box, and Enter alone never sends it', () => {
    expect(routeKey(keyContext({ key: { ...NO_KEYS, tab: true }, guess }))).toEqual([{ type: 'edit', action: { type: 'set', text: guess } }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, guess }))).toEqual([{ type: 'submit' }]);
  });
  it('with no guess drawn, Tab and Enter are what they were: the next region, and the submit', () => {
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, guess: null }))).toEqual([{ type: 'submit' }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, tab: true } }))).not.toContainEqual({ type: 'edit', action: { type: 'set', text: guess } });
  });
  it('a draft, the welcome’s dry run and a hovered call keep their Enter', () => {
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, guess, editor: { ...keyContext().editor, text: 'no' } }))).toEqual([{ type: 'submit' }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, guess, ui: { ...keyContext().ui, welcome: { found: [] } } }))).toEqual([{ type: 'tour', action: 'start' }]);
  });
});

describe('^E and the line’s ends (T19 row 3)', () => {
  it('opens the draft in your editor on ^E, by the flag or the raw byte', () => {
    expect(routeKey(keyContext({ input: 'e', key: { ...NO_KEYS, ctrl: true } }))).toEqual([{ type: 'edit-draft' }]);
    expect(routeKey(keyContext({ input: String.fromCharCode(5) }))).toEqual([{ type: 'edit-draft' }]);
  });
  it('takes Home and End to the line’s ends, and leaves ^End to the pane', () => {
    expect(routeKey(keyContext({ key: { ...NO_KEYS, home: true } }))).toContainEqual({ type: 'edit', action: { type: 'home' } });
    expect(routeKey(keyContext({ key: { ...NO_KEYS, end: true } }))).toContainEqual({ type: 'edit', action: { type: 'end' } });
    expect(routeKey(keyContext({ key: { ...NO_KEYS, end: true, ctrl: true } }))).toEqual([expect.objectContaining({ type: 'patch' })]);
  });
});

describe('no key reaches a worker (the owner, 2026-09-20)', () => {
  // T18 row 1 gave `^C` the running worker on the focused pane, paused at its next checkpoint. The owner took
  // it away: a worker is interfered with through its own row's menu — "pause it", "stop it" — and nowhere
  // else, so a chord doing the same thing is a second handle on a door that is meant to have one. Nothing
  // gated the chord when it existed, which is why it could be removed without a test noticing; this is here so
  // the rule cannot drift back the same way.
  const RUNNING = { taskId: '7', adapter: 'raw-openai', state: 'running' };
  // The worker has to be the one *in front of you* for the old chord to have fired at all — an empty cockpit
  // would make this pass whatever the code does. `showIn` puts it on the focused pane, as clicking its row does.
  const WATCHING = { ...keyContext().ui, cockpit: showIn(keyContext().ui.cockpit, RUNNING.taskId) };
  // Far enough past `lastCtrlC` that the quit is armed rather than taken: this is about the worker, not the quit.
  const LATER = 10_000;
  const ctrl = (input: string): Parameters<typeof keyContext>[0] => ({ input, key: { ...NO_KEYS, ctrl: true }, rows: [RUNNING], now: LATER, ui: WATCHING });

  it('^C on a running worker interrupts nothing of the worker’s', () => {
    const cmds = routeKey(keyContext(ctrl('c')));
    expect(cmds.some((c) => c.type === 'call')).toBe(false);
    // What it still does with nothing of Briefy's own in flight: arm the quit.
    expect(cmds).toContainEqual({ type: 'say', text: 'Press ^C again to quit', note: 'hint' });
  });

  it('and no key at all calls task.pause or task.kill', () => {
    const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
    const presses = [
      ...letters.map((input) => ({ input, rows: [RUNNING], now: LATER, ui: WATCHING })),
      ...letters.map((input) => ctrl(input)),
      ...letters.map((input) => ({ input, key: { ...NO_KEYS, meta: true }, rows: [RUNNING], now: LATER, ui: WATCHING })),
      ...(['escape', 'return', 'tab', 'backspace', 'delete'] as const).map((k) => ({ key: { ...NO_KEYS, [k]: true }, rows: [RUNNING], now: LATER, ui: WATCHING })),
    ];
    const reached = presses.flatMap((over) => routeKey(keyContext(over))).filter((c) => c.type === 'call' && (c.method === 'task.pause' || c.method === 'task.kill'));
    expect(reached).toEqual([]);
  });
});

// Walk 5: with the keys in the right-hand pane `^C` said nothing and never quit — while a turn was open it only stopped
// it — and an ask read before it was answered had lapsed by the second press.
describe('^C ^C from every pane', () => {
  const AT = 100_000;
  const PANES: readonly Cockpit[] = [...BOARD_TABS.map((tab) => selectBoardTab(focusPane(openingCockpit, BOARD_PANE), tab)), focusPane(showIn(openingCockpit, '7'), DIFF_PANE)];
  /** `was`: the turn the ask was raised on, the turn on show being `t9`. */
  const press = (cockpit: Cockpit, o: { readonly asked?: number; readonly busy?: boolean; readonly draft?: string; readonly was?: string | null } = {}): readonly Command[] =>
    routeKey(keyContext({ input: 'c', key: { ...NO_KEYS, ctrl: true }, now: AT, busy: o.busy ?? true, turn: 't9', editor: reduceEditor(emptyEditor(), { type: 'set', text: o.draft ?? '' }), ui: { ...keyContext().ui, cockpit, lastCtrlC: o.asked ?? 0, ctrlCTurn: o.was === undefined ? 't9' : o.was } }));
  const STOP = call('turn.cancel', { turnId: 't9' });
  const ASK = { type: 'say', text: 'Press ^C again to quit', note: 'hint' } as const;

  it.each(PANES.map((cockpit) => ({ cockpit, pane: `${cockpit.front ? 'front' : 'worker'} ${tabOf(cockpit).boardTab ?? 'changes'}` })))('stops the turn and says how to quit, and the next press while that stands quits — $pane', ({ cockpit }) => {
    expect(press(cockpit, { was: null })).toEqual([STOP, { type: 'patch', patch: { lastCtrlC: AT, ctrlCTurn: 't9' } }, ASK]);
    expect(press(cockpit, { asked: AT - 3_000 })).toEqual([{ type: 'quit' }]);
  });

  // A line queued behind the stopped turn starts the moment it ends: the next press is about that turn, not the ask.
  it('stops a turn begun since the ask and asks again, and quits once nothing runs', () => {
    const [cockpit = openingCockpit] = PANES;
    expect(press(cockpit, { asked: AT - 2_000, was: 't8' })).toEqual([STOP, { type: 'patch', patch: { lastCtrlC: AT, ctrlCTurn: 't9' } }, ASK]);
    expect(press(cockpit, { asked: AT - 2_000, busy: false })).toEqual([{ type: 'quit' }]);
  });

  // The ask is said only where the next press quits: with a line typed, that press clears the line first.
  it('stops a turn and keeps a typed line without asking, and the next press clears it and asks', () => {
    const [cockpit = openingCockpit] = PANES;
    expect(press(cockpit, { draft: 'fix the', was: null })).toEqual([STOP, { type: 'patch', patch: { lastCtrlC: 0, ctrlCTurn: 't9' } }]);
    expect(press(cockpit, { draft: 'fix the' })).toEqual([{ type: 'edit', action: { type: 'clear' } }, { type: 'patch', patch: { lastCtrlC: AT, ctrlCTurn: 't9' } }, ASK]);
  });

  it('clears a line typed under the ask before it quits, and asks again once the ask has gone', () => {
    const [cockpit = openingCockpit] = PANES;
    expect(press(cockpit, { busy: false, asked: AT - 1_000, draft: 'fix the' })).toContainEqual({ type: 'edit', action: { type: 'clear' } });
    expect(press(cockpit, { busy: false, asked: AT - UI.toastMs })).toContainEqual(ASK);
  });
});

describe('Esc on the crew', () => {
  const esc = (crewFilter: 'done' | null): ReturnType<typeof routeKey> => routeKey(keyContext({ key: { ...NO_KEYS, escape: true }, focus: 'agents', ui: { ...keyContext().ui, focus: 'agents', crewFilter } }));

  it('lets this client’s filter go first, and the keys stay on the crew', () => {
    expect(esc('done')).toEqual([{ type: 'patch', patch: { crewFilter: null } }]);
  });

  it('with no filter, steps back to the composer as it always did', () => {
    expect(esc(null)).toEqual([{ type: 'patch', patch: { focus: 'input' } }]);
  });
});
