import { describe, expect, it } from 'vitest';
import { LITERAL, prefixCommands, suffix, surfaceOf, type Dir, type Intent, type Surface, type Where } from './keymap-cockpit.js';
import { paneRects, type Node } from './screens/cockpit-panes.js';
import { diffLayout, diffOpen, DOCK_PANE, emptyCockpit, newTab, openingCockpit, panesIn, showIn, tabOf, type Cockpit } from './cockpit-tree.js';
import { DEFAULT_WIDTH, layout } from './screens/layout.js';
import { DOCK_DEFAULT } from './screens/cockpit-dock.js';
import { NO_KEYS, routeKey, type Command, type Ui } from './keymap.js';
import { keyContext } from '../evals/kit.js';
import { emptyEditor, reduceEditor } from './editor.js';

const TREE: Node = { dir: 'beside', at: 0.5, a: { pane: 'a' }, b: { dir: 'under', at: 0.5, a: { pane: 'b' }, b: { pane: 'c' } } };
const WHERE: Where = { rects: paneRects(TREE, { x: 0, y: 0, w: 40, h: 20 }), focused: 'a' };

// F-e31: original FOCUSES (E31/R27, row 64), with the same populated draft,
// front tab and missing CLI. Keep the exact one-sentence command, not silence.
it.each(['input', 'card', 'review', 'files', 'help'] as const)('E31 ^Q in %s explains that no CLI is available', (focus) => {
  const c = keyContext({ focus, input: 'q', key: { ...NO_KEYS, ctrl: true }, editor: reduceEditor(emptyEditor(), { type: 'insert', text: 'hello world' }), adapters: ['codex'], now: 1000 });
  const said = routeKey({ ...c, ui: { ...c.ui, cockpit: { ...c.ui.cockpit, front: true } } });
  expect(said.map((command) => command.type)).toEqual(['say']);
  expect(said[0]?.type === 'say' ? said[0].text : '').toContain('no CLI to go back to');
});

describe('the cockpit’s prefix table', () => {
  it('carries herdr’s own suffixes', () => {
    const table: readonly (readonly [string, Intent])[] = [
      ['b', { kind: 'sidebar' }],
      ['d', { kind: 'diff' }],
      ['z', { kind: 'zoom' }],
      ['v', { kind: 'split', how: 'beside' }],
      ['-', { kind: 'split', how: 'under' }],
      ['x', { kind: 'close' }],
      ['c', { kind: 'tab', how: 'new' }],
      ['n', { kind: 'tab', how: 'next' }],
      ['p', { kind: 'tab', how: 'previous' }],
      ['[', { kind: 'mode', mode: 'copy' }],
      ['r', { kind: 'mode', mode: 'resize' }],
      ['?', { kind: 'open', what: 'help' }],
      ['s', { kind: 'open', what: 'settings' }],
      // Ours (row 20): herdr's shifted `x` closes the larger thing — its tab — and here the larger thing a
      // finished row can lose is its place in the crew.
      ['X', { kind: 'dismiss' }],
    ];
    for (const [key, want] of table) expect(suffix(key, WHERE)).toEqual(want);
  });

  it('h j k l move the focus by rectangle', () => {
    expect(suffix('l', WHERE)).toEqual({ kind: 'focus', pane: 'b' });
    expect(suffix('j', { ...WHERE, focused: 'b' })).toEqual({ kind: 'focus', pane: 'c' });
  });

  it('shift H J K L swap panes — the brief said resize, and herdr swaps', () => {
    for (const d of ['h', 'j', 'k', 'l'] as const) {
      const dir: Dir = d;
      expect(suffix(d.toUpperCase(), WHERE)).toEqual({ kind: 'swap', dir });
    }
  });

  it('resizing is its own mode, under r', () => {
    expect(suffix('r', WHERE)).toEqual({ kind: 'mode', mode: 'resize' });
  });

  it('1 to 9 go to a worker tab, 0 to the Briefy tab, and a space after the prefix to neither', () => {
    expect(suffix('1', WHERE)).toEqual({ kind: 'goto', tab: 1 });
    expect(suffix('9', WHERE)).toEqual({ kind: 'goto', tab: 9 });
    expect(suffix('0', WHERE)).toEqual({ kind: 'goto', tab: 0 });
    // `Number(' ')` is zero: a stray space must not jump to the Briefy tab.
    expect(suffix(' ', WHERE)).toBeNull();
  });

  it('a direction with nothing that way is swallowed, not passed to the pane', () => {
    expect(suffix('h', WHERE)).toBeNull();
    expect(suffix('§', WHERE)).toBeNull();
  });
});

describe('the composer yielding the prefix', () => {
  // The prefix is answered against the cockpit's own state and the terminal it is drawn on, which is what
  // `h j k l` need: the panes on screen, not the ones an arithmetic copy thinks are there.
  const surface = (over: Partial<Ui['cockpit']> = {}): Surface => ({
    ui: { cockpit: { ...emptyCockpit, ...over }, diffPin: 'auto', selected: null, tabBefore: null, cockpitAt: { width: DEFAULT_WIDTH, repos: 0, workers: 0, dock: 0, diff: null } }, dock: 0,
    columns: 120,
    screenRows: 40,
  });
  const press = (input: string, ctrl = false, over: Partial<Ui['cockpit']> = {}) => prefixCommands({ input, ctrl }, surface(over));
  const cockpitOf = (cmds: readonly ReturnType<typeof press>[number][]): Ui['cockpit'] | undefined =>
    cmds.flatMap((c) => (c.type === 'patch' && c.patch.cockpit !== undefined ? [c.patch.cockpit] : []))[0];

  /** The keys in the dock: where they open (T62 row 1), and what `emptyCockpit` already is. Named all the same,
   *  because a case about the dock should say the dock and not lean on a default. */
  const onDock = (): Partial<Ui['cockpit']> => ({ tabs: emptyCockpit.tabs.map((t) => ({ ...t, focused: DOCK_PANE })) });
  /** The keys moved to the work pane, as Tab, a click or `^A h j k l` move them: the other half of every chord
   *  that means one thing in the dock and another in a pane. */
  const onPane = (): Partial<Ui['cockpit']> => ({ tabs: emptyCockpit.tabs.map((t) => ({ ...t, focused: panesIn(t.tree)[0] ?? t.focused })) });

  it('`^A -` folds the dock when the keys are in it, and splits a pane when they are not', () => {
    const folded = cockpitOf(press('-', false, onDock()));
    expect(folded?.dockCollapsed).toBe(true);
    // Folded and pressed again, it comes back — a fold you cannot undo is a region you have lost.
    expect(cockpitOf(press('-', false, { ...onDock(), dockCollapsed: true }))?.dockCollapsed).toBe(false);
    // On a pane it is still the split it has always been.
    const split = cockpitOf(press('-', false, onPane()));
    expect(split?.tabs[0]?.tree).not.toEqual(emptyCockpit.tabs[0]?.tree);
    expect(split?.dockCollapsed).toBe(false);
  });

  it('`^A z` zooms the dock when the keys are in it, and the pane when they are not', () => {
    expect(cockpitOf(press('z', false, onDock()))?.dockZoomed).toBe(true);
    expect(cockpitOf(press('z', false, onPane()))?.tabs[0]?.zoomed).toBe('p1');
    expect(cockpitOf(press('z', false, onPane()))?.dockZoomed).toBe(false);
  });

  it('`^A v` splits the work area from the dock as well — the keys open there (T62 row 1)', () => {
    // A `beside` that answered nothing in the dock left `^A v` dead from the frame the client opens on, which
    // is a reach lost and not a meaning kept. `^A -` is the one suffix that still means the dock there.
    const made = cockpitOf(press('v'));
    expect(made === undefined ? [] : panesIn(tabOf(made).tree)).toHaveLength(2);
    expect(cockpitOf(press('-'))?.dockCollapsed).toBe(true);
  });

  it('`^A x` never closes the dock: it is the only line you can type into', () => {
    const c = cockpitOf(press('x', false, onDock()));
    expect(c?.tabs).toHaveLength(1);
    expect(c?.tabs[0]?.focused).toBe(DOCK_PANE);
  });

  // Row 20: the selected row leaves the crew on `^A X`; the daemon writes and says it (`task.remove`). The chord
  // does not let the selection go itself: a live row is refused, and the diff pane must stay on it — the
  // `task.dismissed` event clears the selection when the row really went (`loop.ts`).
  it('`^A X` asks the daemon to remove the selected row and keeps the selection until the row is gone; says so when nothing is selected', () => {
    const selected = { ...surface(), ui: { ...surface().ui, selected: '7' } };
    expect(prefixCommands({ input: 'X', ctrl: false }, selected)).toEqual([{ type: 'patch', patch: { prefix: false } }, { type: 'call', method: 'task.remove', params: { taskId: '7' } }]);
    expect(press('X')).toEqual([{ type: 'patch', patch: { prefix: false } }, { type: 'say', text: 'no row is selected — click a worker in the crew first' }]);
  });

  // The crew's counts from the keys (2026-10-16): `f` was free after the prefix, and it walks them in turn.
  it('`^A f` opens the workers dropdown on Working', () => {
    expect(suffix('f', WHERE)).toEqual({ kind: 'filter' });
    const [, patch] = press('f');
    expect(patch).toMatchObject({ type: 'patch', patch: { rowMenu: { kind: 'crewFilter', selected: 'working', at: 0 } } });
  });

  // Plan step 2b, the IDE handoff: the engine opens it (`open-in.ts`); the chord only names whose checkout.
  it('`^A o` opens the selected worker\'s checkout in your editor; says so when no worker is in front of you', () => {
    const selected = { ...surface(), ui: { ...surface().ui, selected: '7' } };
    expect(prefixCommands({ input: 'o', ctrl: false }, selected)).toEqual([{ type: 'patch', patch: { prefix: false } }, { type: 'open-checkout', taskId: '7' }]);
    expect(press('o')).toEqual([{ type: 'patch', patch: { prefix: false } }, { type: 'say', text: 'no worker in front of you — pick one in the crew, then ^A o' }]);
  });

  // Task rows 66, 113, tmux's own rename key: the worker in front of you, in the rename box — where its `/rename` line was
  // left in the composer — with its name or one to take; nothing in front says so.
  it('`^A ,` opens the rename box on the worker in front of you; says so when there is none', () => {
    const at = { ...surface(), ui: { ...surface().ui, selected: '7' }, rows: [{ taskId: '7', adapter: 'a', state: 'running', name: '', brief: 'fix the flaky timer test' }] };
    expect(prefixCommands({ input: ',', ctrl: false }, at)).toEqual([{ type: 'patch', patch: { prefix: false } }, { type: 'open-line', box: { kind: 'rename', taskId: '7' } }]);
    expect(press(',')).toEqual([{ type: 'patch', patch: { prefix: false } }, { type: 'say', text: 'no worker in front of you — pick one in the crew, then ^A ,' }]);
  });

  it('`^A` with an arrow moves the nearest edge one cell the arrow’s way, five with shift (T20)', () => {
    const at = { ...surface(), dock: 14, ui: { ...surface().ui, selected: '7', cockpitAt: { width: DEFAULT_WIDTH, repos: 0, workers: 0, dock: 14, diff: null } } };
    const sizesOf = (cmds: readonly ReturnType<typeof press>[number][]): Ui['cockpitAt'] | undefined => cmds.flatMap((c) => (c.type === 'patch' && c.patch.cockpitAt !== undefined ? [c.patch.cockpitAt] : []))[0];
    // From a lone pane: left is the rail, right is the diff's edge, down is the dock's border.
    expect(sizesOf(prefixCommands({ input: '', ctrl: false, arrow: 'left' }, at))?.width).toBe(DEFAULT_WIDTH - 1);
    expect(sizesOf(prefixCommands({ input: '', ctrl: false, shift: true, arrow: 'left' }, at))?.width).toBe(DEFAULT_WIDTH - 5);
    const diffW = layout(120, 40, { diff: true }).diff.w;
    expect(sizesOf(prefixCommands({ input: '', ctrl: false, arrow: 'right' }, at))?.diff).toBe(diffW - 1);
    expect(sizesOf(prefixCommands({ input: '', ctrl: false, arrow: 'down' }, at))?.dock).toBe(13);
    expect(sizesOf(prefixCommands({ input: '', ctrl: false, arrow: 'up' }, at))?.dock).toBe(15);
    // The chord always clears the prefix, and says so where nothing moves that way.
    const nothing = prefixCommands({ input: '', ctrl: false, arrow: 'up' }, { ...at, dock: 0 });
    expect(nothing[0]).toEqual({ type: 'patch', patch: { prefix: false } });
    expect(nothing.some((c) => c.type === 'say' && c.text.includes('nothing to resize'))).toBe(true);
  });

  it('`^A =` puts every edge back where it opens', () => {
    const moved = { ...surface(), ui: { ...surface().ui, cockpitAt: { width: 33, repos: 0, workers: 0, dock: 20, diff: 40 } } };
    const cmds = prefixCommands({ input: '=', ctrl: false }, moved);
    expect(cmds[1]).toMatchObject({ type: 'patch', patch: { cockpitAt: { width: DEFAULT_WIDTH, dock: DOCK_DEFAULT, diff: null } } });
    expect(cmds.at(-1)).toEqual({ type: 'say', text: 'every edge is back where it opens' });
  });

  it('`^A ^A` hands the literal chord on: the editor gets its start-of-line back', () => {
    expect(press(LITERAL, true)).toContainEqual({ type: 'edit', action: { type: 'home' } });
    // The plain suffix is not the literal any more: it attaches, and `keymap.ts`'s `armed` answers it, because
    // attaching needs the selection and the table has none.
    expect(press(LITERAL)).not.toContainEqual({ type: 'edit', action: { type: 'home' } });
  });

  it('every suffix clears the prefix, so a chord that means nothing costs one keystroke and leaks nowhere', () => {
    for (const key of ['b', 'd', 'z', LITERAL, '§']) {
      expect(press(key)[0]).toEqual({ type: 'patch', patch: { prefix: false } });
    }
  });

  it('`d` pins the diff pane against the selection, and again gives the decision back (§B8)', () => {
    // Nothing selected, so the pane is closed and `^A d` pins it open.
    expect(press('d')).toContainEqual({ type: 'patch', patch: { diffPin: 'on' } });
    // **Every press changes what is on screen** (§6, T15). Pinned open on the front, the next press is `auto`
    // again — the selection would close it, so the decision goes back. Pinned closed on the front, `auto`
    // would *keep* it closed, so the press pins it open instead: it used to hand back to the selection
    // there and the screen did not move.
    const pinned = (pin: 'on' | 'off', selected: string | null): readonly Command[] => prefixCommands({ input: 'd', ctrl: false }, { ...surface(), ui: { ...surface().ui, diffPin: pin, selected } });
    expect(pinned('on', null)).toContainEqual({ type: 'patch', patch: { diffPin: 'auto' } });
    expect(pinned('off', null)).toContainEqual({ type: 'patch', patch: { diffPin: 'on' } });
    // A worker selected: the pane is open on its own, so `^A d` pins it *closed* — and pinned closed, the next
    // press gives it back to the selection, which opens it.
    const onWorker: Surface = { ...surface(), ui: { ...surface().ui, selected: '4' } };
    expect(prefixCommands({ input: 'd', ctrl: false }, onWorker)).toContainEqual({ type: 'patch', patch: { diffPin: 'off' } });
    expect(pinned('off', '4')).toContainEqual({ type: 'patch', patch: { diffPin: 'auto' } });
    // Pinned open with a worker selected, `auto` would keep it open: the press pins it closed. This is the
    // case the diff's own `»` folds through (T15) — a fold glyph that left the pane open was no fold.
    expect(pinned('on', '4')).toContainEqual({ type: 'patch', patch: { diffPin: 'off' } });
    // The pane follows the selection with nothing pinned, which is what `auto` means.
    expect(diffOpen('auto', null)).toBe(false);
    expect(diffOpen('auto', '4')).toBe(true);
    // What the layout is told (T15): the rail stands only where a folded pane has a selection to unfold to.
    expect(diffLayout('off', '4')).toEqual({ diff: false, rail: true });
    expect(diffLayout('auto', '4')).toEqual({ diff: true, rail: false });
    expect(diffLayout('off', null)).toEqual({ diff: false, rail: false });
    expect(diffLayout('on', null)).toEqual({ diff: true, rail: false });
    expect(diffOpen('off', '4')).toBe(false);
    expect(diffOpen('on', null)).toBe(true);
  });

  it('`b` folds the sidebar', () => {
    expect(cockpitOf(press('b'))?.collapsed).toBe(true);
    expect(cockpitOf(press('b', false, { collapsed: true }))?.collapsed).toBe(false);
  });

  it('`v` and `-` split, `x` closes, and the keys always land on a pane that is on screen', () => {
    const split = cockpitOf(press('v', false, onPane()));
    expect(split === undefined ? [] : panesIn(tabOf(split).tree)).toHaveLength(2);
    expect(split === undefined ? '' : tabOf(split).focused).toBe(panesIn(tabOf(split ?? emptyCockpit).tree)[1]);
    const closed = cockpitOf(prefixCommands({ input: 'x', ctrl: false }, surface(split)));
    expect(closed === undefined ? [] : panesIn(tabOf(closed).tree)).toHaveLength(1);
  });

  it('the last pane of the last tab closes it onto the Briefy tab, which always has something to draw (2026-10-04)', () => {
    expect(cockpitOf(press('x', false, onPane()))).toMatchObject({ tabs: [], front: true });
    // The dock is never closed: `x` with the keys there closes nothing.
    expect(cockpitOf(press('x'))).toEqual(emptyCockpit);
  });

  it('`z` zooms the focused pane and `z` again puts the layout back exactly as it was', () => {
    const split = cockpitOf(press('v', false, onPane())) ?? emptyCockpit;
    const zoomed = cockpitOf(prefixCommands({ input: 'z', ctrl: false }, surface(split))) ?? emptyCockpit;
    expect(tabOf(zoomed).zoomed).toBe(tabOf(split).focused);
    expect(cockpitOf(prefixCommands({ input: 'z', ctrl: false }, surface(zoomed)))?.tabs[0]?.tree).toEqual(tabOf(split).tree);
  });

  it('`c` opens a tab, `n` and `p` walk the strip round through the Briefy tab, `1` goes to the first, `0` home', () => {
    const two = cockpitOf(press('c')) ?? emptyCockpit;
    expect(two.tabs).toHaveLength(2);
    expect(two.at).toBe(1);
    expect(two.front).toBe(false);
    // The strip is briefy · 1 · 2: past the last worker tab is the Briefy tab, and before the first too.
    expect(cockpitOf(prefixCommands({ input: 'n', ctrl: false }, surface(two)))?.front).toBe(true);
    expect(cockpitOf(prefixCommands({ input: 'p', ctrl: false }, surface(two)))).toMatchObject({ at: 0, front: false });
    expect(cockpitOf(prefixCommands({ input: '1', ctrl: false }, surface(two)))).toMatchObject({ at: 0, front: false });
    const home = cockpitOf(prefixCommands({ input: '0', ctrl: false }, surface(two)));
    expect(home?.front).toBe(true);
    expect(cockpitOf(prefixCommands({ input: 'n', ctrl: false }, surface(home ?? two)))).toMatchObject({ at: 0, front: false });
  });

  it('`h j k l` move the keys between the panes that are actually on screen', () => {
    const split = cockpitOf(press('v', false, onPane())) ?? emptyCockpit;
    const [left, right] = panesIn(tabOf(split).tree);
    expect(tabOf(split).focused).toBe(right);
    expect(cockpitOf(prefixCommands({ input: 'h', ctrl: false }, surface(split)))).toSatisfy((c: Ui['cockpit']) => tabOf(c).focused === left);
  });

  it('`H J K L` trade what two panes are showing, and the keys follow what moved', () => {
    const split = cockpitOf(press('v', false, onPane())) ?? emptyCockpit;
    const [left = '', right = ''] = panesIn(tabOf(split).tree);
    const named = { ...split, tabs: split.tabs.map((t) => ({ ...t, panes: { ...t.panes, [left]: { subject: null, back: 0 }, [right]: { subject: '9', back: 7 } } })) };
    const swapped = cockpitOf(prefixCommands({ input: 'H', ctrl: false }, surface(named))) ?? emptyCockpit;
    expect(tabOf(swapped).panes[left]).toEqual({ subject: '9', back: 7 });
    expect(tabOf(swapped).focused).toBe(left);
  });

  it('`[` and `r` are modes you can get out of with the same chord', () => {
    expect(cockpitOf(press('r'))?.mode).toBe('resize');
    expect(cockpitOf(press('[', false, { mode: 'copy' }))?.mode).toBe('keys');
  });

  it('`?` opens the keys and `s` the settings dialog', () => {
    // A worker's tab is in front here, so the one keys overlay opens on the worker view's keys (slice 6a).
    expect(press('?')).toContainEqual({ type: 'patch', patch: { focus: 'help', keysOn: 'worker', keysAt: { folds: {}, top: 0 } } });
    expect(press('?', false, { front: true })).toContainEqual({ type: 'patch', patch: { focus: 'help', keysOn: 'chat', keysAt: { folds: {}, top: 0 } } });
    expect(press('s')).toContainEqual({ type: 'patch', patch: { settings: { tab: 0, row: 0, search: null, input: null } } });
  });

  // Slice 6a (design #286): the overlay lists the keys of the surface that had them — the card, a worker you are in
  // front of, a task row, and otherwise the chat.
  it('`?` names the surface it was pressed on: card, worker, task row or chat', () => {
    const briefy = surface({ front: true }).ui;
    expect(surfaceOf(briefy)).toBe('chat');
    expect(surfaceOf(briefy, 'card')).toBe('card');
    expect(surfaceOf(briefy, 'pty')).toBe('worker');
    expect(surfaceOf(briefy, 'worker')).toBe('worker');
    expect(surfaceOf(surface().ui)).toBe('worker');
    expect(surfaceOf(briefy, 'agents')).toBe('row');
    // A row left selected by a click is not the surface while the composer has the keys: `?` there is the chat's.
    expect(surfaceOf({ ...briefy, selected: '61' })).toBe('chat');
    expect(surfaceOf({ ...briefy, selected: '61' }, 'agents')).toBe('row');
    // The card holds the keys wherever it is drawn: over a worker's tab too.
    expect(surfaceOf(surface().ui, 'card')).toBe('card');
  });

  // Task row 80: `^A ;` is the tab you were on before this one — tmux's last-pane key — kept by `ui-patch.ts`.
  describe('`;`', () => {
    /** The Briefy tab in front, and three agents' tabs: `t2` shows #141, `t3` #142, `t4` #143. */
    const three: Cockpit = ['141', '142', '143'].reduce((c, task) => ({ ...showIn(newTab(c, { label: `⬢ #${task}` }), task), front: true }), openingCockpit);
    const t2 = tabOf({ ...three, at: 0, front: false }).id;
    const back = (over: Partial<Ui['cockpit']>, before: string | null, rows: Surface['rows'] = []) => {
      const at = surface(over);
      return prefixCommands({ input: ';', ctrl: false }, { ...at, ui: { ...at.ui, tabBefore: before }, rows, terminals: [] });
    };

    it('goes back to the tab you were on', () => {
      expect(cockpitOf(back({ ...three, at: 1, front: false }, 'briefy'))?.front).toBe(true);
      const there = cockpitOf(back(three, t2));
      expect(there === undefined ? null : tabOf(there).id).toBe(t2);
    });

    it('brings an agent’s tab to the front with the keys in its CLI, as `1`…`9` do', () => {
      expect(back(three, t2, [{ taskId: '141', adapter: 'codex', state: 'running', room: true }])).toContainEqual({ type: 'call', method: 'task.attach', params: { taskId: '141' } });
    });

    it('says so where there is no tab to go back to — none yet, or one closed since', () => {
      const said = { type: 'say', text: 'no tab to go back to — ^A n and ^A p walk the strip' };
      expect(back(three, null)).toContainEqual(said);
      expect(back(three, 't99')).toContainEqual(said);
    });
  });
});
