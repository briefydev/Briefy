// The pointer's shape (task row 71): a hand over what a click acts on, the text beam over the line you type into,
// the arrow everywhere else — said in OSC 22 as the pointer moves and read back here out of the bytes the terminal
// was sent. Every case aims through the hit test the press itself reads; the first holds the whole promise: over
// every distinct thing on five cockpits, the hand is where a press acts and nowhere else.
import { describe, expect, it } from 'vitest';
import { screenResult } from '../core/rpc.js';
import type { Stamped } from '../core/events.js';
import { TEST_CAPS } from '../evals/frame-fixture.js';
import type { Caps } from '../ui/caps.js';
import { DOCK_PANE, focusPane, selectedIn, tabOf } from '../ui/cockpit-tree.js';
import { SETTINGS_OPEN } from '../ui/settings-keys.js';
import { targetAt, type Target } from '../ui/screens/cockpit-hit.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { pointerStand, sgrReport, taskStarted } from './loop-fixture.js';
import { crewOf } from './pointing.js';
import type { Session } from './session.js';

const SIZE = { cols: 160, rows: 44 };
const SEEDED: Caps = { ...TEST_CAPS, pointer: true };
/** SGR: a bare move is the motion flag on "no button"; a right press is button 2. */
const HOVER = 35;
const RIGHT = 2;
const ID = '69';
const OSC_22 = /\u001b\]22;([^\u0007]*)\u0007/gu;

/** A worker on #69 whose pane draws a command and an edit: rows a press folds once the pane has the keys. */
const crew: readonly Stamped[] = [
  ...taskStarted({ taskId: ID, workerId: 'w69', repo: '/demo', brief: 'show the hand where a click lands' }),
  { type: 'worker.tool', id: 'c1', taskId: ID, workerId: 'w69', name: 'Bash', input: { command: 'npm run check' }, parent: null, seq: 3, at: 3, repo: '/demo' },
  { type: 'worker.result', taskId: ID, workerId: 'w69', id: 'c1', tail: 'green', ok: true, lines: ['green'], seq: 4, at: 4, repo: '/demo' },
];

type Cell = { readonly x: number; readonly y: number; readonly t: Target | null };

/** Worker #69 shown in the tab in front, with the keys in its pane or in the dock. */
const withWorker = (s: Session, keys: 'focused' | 'unfocused'): void => {
  for (const e of crew) s.event(e);
  const shown = selectedIn(s.state().ui.cockpit, ID);
  const pane = Object.entries(tabOf(shown).panes).find(([, one]) => one.subject === ID)?.[0] ?? DOCK_PANE;
  s.patch({ selected: ID, cockpit: focusPane(shown, keys === 'focused' ? pane : DOCK_PANE) });
};

/** Tabs enough that the strip scrolls, the first of them in front. */
const withTabs = (s: Session, count: number): void => {
  const c = s.state().ui.cockpit;
  const one = tabOf({ ...c, front: false });
  s.patch({ cockpit: { ...c, front: false, at: 0, tabs: Array.from({ length: count }, (_, i) => ({ ...one, id: `t${String(i + 1)}` })) } });
};

/** A cockpit on a terminal that takes shapes, every handler a press can reach heard by name. */
const cockpit = (o: { readonly caps?: Caps; readonly worker?: 'focused' | 'unfocused'; readonly menu?: boolean; /** Tabs enough that the strip scrolls. */ readonly tabs?: number } = {}) => {
  const p = pointerStand({ size: SIZE, caps: o.caps ?? SEEDED });
  const acted: string[] = [];
  const heard = (what: string) => (): void => { acted.push(what); };
  const onMouse = p.build({ say: heard('say'), call: heard('call'), copy: heard('copy'), attachRepo: heard('repo'), addFolder: heard('add'), runMenu: heard('menu'), attach: heard('attach'), leave: heard('leave'), foldDiff: heard('fold'), exit: heard('exit') });
  if (o.worker !== undefined) withWorker(p.s, o.worker);
  if (o.tabs !== undefined) withTabs(p.s, o.tabs);
  p.painter.paintNow();
  if (o.menu === true) {
    const repo = cellsOf(p.s).find((c) => c.t?.kind === 'repo');
    if (repo !== undefined) onMouse(sgrReport(RIGHT, repo.x, repo.y));
    p.painter.paintNow();
  }
  /** The shape the terminal wears now: the last one it was told, or its own default. */
  const worn = (): string => [...p.term.written.join('').matchAll(OSC_22)].at(-1)?.[1] ?? 'default';
  const move = (c: { readonly x: number; readonly y: number }): string => {
    onMouse(sgrReport(HOVER, c.x, c.y));
    return worn();
  };
  const click = (c: { readonly x: number; readonly y: number }): void => {
    onMouse(sgrReport(0, c.x, c.y));
    onMouse(sgrReport(0, c.x, c.y, 'm'));
  };
  return { ...p, onMouse, acted, worn, move, click };
};

/** Every cell of the frame with what the hit test answers there. */
const cellsOf = (s: Session): readonly Cell[] => {
  const v = cockpitFrom(s.frame());
  const { cols, rows } = s.state().size;
  return Array.from({ length: cols * rows }, (_, i) => ({ x: i % cols, y: Math.floor(i / cols), t: targetAt(v, i % cols, Math.floor(i / cols), { cols, rows }) }));
};
const cellOf = (s: Session, ok: (t: Target) => boolean): Cell => {
  const found = cellsOf(s).find((c) => c.t !== null && ok(c.t));
  if (found === undefined) throw new Error('nothing like that on the frame');
  return found;
};
const kind = (k: Target['kind']) => (t: Target): boolean => t.kind === k;
const nameOf = (t: Target | null): string => t?.kind === 'boardTab' ? `boardTab ${t.tab}` : t?.kind ?? '';

/** What a press may change without acting: where the pointer rests, which pane has the keys, a menu it closes. */
const PASSING: ReadonlySet<string> = new Set(['hover', 'grip', 'dragging', 'selecting', 'selection', 'rowMenu', 'focused']);
const seen = (s: Session): string => JSON.stringify(s.state().ui, (k, v: unknown) => (PASSING.has(k) ? undefined : v));

/** A press on what is already chosen chooses it again — the tab in front, the worker it shows, the project you stand
 *  in, whose press is its board (task row 78): still a control. */
const CHOSEN: Partial<Record<Target['kind'], (s: Session, t: Target) => boolean>> = {
  tab: (s, t) => t.kind === 'tab' && t.id === tabOf(s.state().ui.cockpit).id,
  worker: (s, t) => t.kind === 'worker' && crewOf(s)[t.index]?.taskId === s.state().ui.selected,
  repo: (s, t) => t.kind === 'repo' && s.repos()[t.index]?.repo === s.state().attached.folder,
};
const chosen = (s: Session, t: Target | null): boolean => t !== null && (CHOSEN[t.kind]?.(s, t) ?? false);

/** Whether a press and its release at the cell act: a handler heard, or the cockpit's state other than the above
 *  moved **and the picture with it** — a state that moves nothing you can see (the strip's `<` pinned where it
 *  already stands) is no act — or it chose again what was chosen. */
const acts = (st: ReturnType<typeof cockpit>, c: Cell): boolean => {
  if (chosen(st.s, c.t)) return true;
  st.painter.paintNow();
  const before = { state: seen(st.s), drawn: JSON.stringify(st.painter.lastPlan()), menu: st.s.state().ui.rowMenu };
  st.acted.length = 0;
  st.click(c);
  st.painter.paintNow();
  // A press that **opens** a menu acts — the workers header's filter is one (2026-11-11) — though `rowMenu` is passed
  // over above, where a press only closes one.
  const opened = before.menu === null && st.s.state().ui.rowMenu !== null;
  return st.acted.length > 0 || opened || (seen(st.s) !== before.state && JSON.stringify(st.painter.lastPlan()) !== before.drawn);
};

/** One of each thing on the frame a press could mean: a dialog's parts, a grip and the line you type into have their
 *  own cases below — a grip wears the resize arrows, and the beam marks a field whether or not a press moves its caret. */
const things = (s: Session): readonly Cell[] => {
  const first = new Map<string, Cell>();
  for (const c of cellsOf(s)) {
    const t = c.t;
    if (t === null || t.kind === 'modal' || t.kind === 'composer' || ('handle' in t && t.handle)) continue;
    const key = JSON.stringify(t);
    if (!first.has(key)) first.set(key, c);
  }
  return [...first.values()];
};

/** Each cell: a move there wears the arrow, and a press there is made. */
const pressedEach = (st: ReturnType<typeof cockpit>, cells: readonly { readonly x: number; readonly y: number }[]): void => {
  for (const c of cells) {
    expect(st.move(c)).toBe('default');
    st.click(c);
  }
};

describe('the hand promises what a press does', () => {
  it('over every distinct thing on five cockpits, a hand where a press acts and the arrow where it does not', () => {
    const setups = { plain: {}, 'worker without the keys': { worker: 'unfocused' }, 'worker with the keys': { worker: 'focused' }, 'menu open': { menu: true }, 'strip scrolled to its start': { tabs: 30 } } as const;
    const broken: string[] = [];
    const checked = new Set<string>();
    for (const [name, o] of Object.entries(setups)) {
      for (const c of things(cockpit(o).s)) {
        const st = cockpit(o);
        const shape = st.move(c);
        const acted = acts(st, c);
        checked.add(`${nameOf(c.t)}${shape === 'pointer' ? ' ✋' : ''}`);
        if (shape !== (acted ? 'pointer' : 'default')) broken.push(`${name}: ${JSON.stringify(c.t)} wears ${shape}, a press ${acted ? 'acts' : 'does nothing'}`);
      }
    }
    expect(broken).toEqual([]);
    // What the five cockpits reached, so a case that silently checks nothing cannot pass: each control with the
    // hand, and the things a press only focuses or moves nothing on, with the arrow.
    const reached = [
      'repo', 'worker', 'tab', 'gear', 'agents', 'exit', 'newRepo', 'collapse', 'diffFold',
      'boardTab board', 'boardTab changes', 'boardTab review', 'boardTab checks',
      'dockTitle', 'bar', 'menuItem', 'stripScroll', 'paneRow',
    ].map((k) => `${k} ✋`);
    expect([...checked]).toEqual(expect.arrayContaining([...reached, 'paneRow', 'pane', 'menuAway', 'dockTitle', 'stripScroll', 'sidebarEdge', 'dockEdge', 'divider']));
  });

  it('a press over nothing does nothing, and nothing wears the hand', () => {
    const st = cockpit({ worker: 'focused' });
    const before = seen(st.s);
    pressedEach(st, cellsOf(st.s).filter((one) => one.t === null));
    expect({ acted: st.acted, same: seen(st.s) === before }).toEqual({ acted: [], same: true });
  });
});

describe('the shape as the pointer moves', () => {
  it('a hand over the controls, the beam over the line you type into, the arrow over a pane — said once per change', () => {
    const st = cockpit({ worker: 'unfocused' });
    for (const k of ['repo', 'worker', 'tab', 'gear', 'agents', 'exit', 'newRepo', 'collapse'] as const) expect([k, st.move(cellOf(st.s, kind(k)))]).toEqual([k, 'pointer']);
    // A worker's tab with nothing typed is its bar alone (`breakpoint.ts barAlone`): the line comes with the first key.
    expect(cellsOf(st.s).some((c) => c.t?.kind === 'composer')).toBe(false);
    st.s.updateEditor((e) => ({ ...e, text: 'a', cursor: 1 }));
    st.painter.paintNow();
    expect(st.move(cellOf(st.s, kind('composer')))).toBe('text');
    expect(st.move(cellOf(st.s, kind('pane')))).toBe('default');
    // Along every cell of the tab strip and back onto a pane: one shape said going on, one coming off.
    const said = (): number => [...st.term.written.join('').matchAll(OSC_22)].length;
    const before = said();
    for (const c of cellsOf(st.s).filter((one) => one.t?.kind === 'tab')) st.move(c);
    st.move(cellOf(st.s, kind('pane')));
    expect(said() - before).toBe(2);
  });

  it('a row of a pane without the keys wears the arrow; the press that gives it the keys turns it to the hand where it rests', () => {
    const st = cockpit({ worker: 'unfocused' });
    const row = cellOf(st.s, (t) => t.kind === 'paneRow' && t.pane !== DOCK_PANE && t.hit.kind === 'call');
    expect(st.move(row)).toBe('default');
    st.click(row);
    expect(st.worn()).toBe('pointer');
  });

  it('a dialog: a hand on its answers, the arrow on its border and blank rows and outside it', () => {
    const st = cockpit();
    st.s.patch({ settings: SETTINGS_OPEN });
    st.painter.paintNow();
    const part = (k: string) => (t: Target): boolean => t.kind === 'modal' && t.at.hit.kind === k;
    const said = (words: string): { readonly x: number; readonly y: number } => {
      const y = st.painter.frame().findIndex((r) => r.includes(words));
      return { x: st.painter.frame()[y]?.indexOf(words) ?? -1, y };
    };
    expect(st.move(cellOf(st.s, part('section')))).toBe('pointer');
    expect(st.move(said('Effort'))).toBe('pointer');
    expect(st.move(said('every repo'))).toBe('default');
    expect(st.move(said('esc close'))).toBe('pointer');
    expect(st.move(cellOf(st.s, part('chrome')))).toBe('default');
    expect(st.move(cellOf(st.s, part('away')))).toBe('default');
  });

  it('after a key changes what lies under a resting pointer, the next frame says so', () => {
    const st = cockpit();
    expect(st.move(cellOf(st.s, kind('gear')))).toBe('pointer');
    st.s.patch({ focus: 'help' });
    st.painter.paintNow();
    expect(st.worn()).toBe('default');
  });

  it('over a program’s own terminal, which has the pointer, the arrow', () => {
    const st = cockpit({ worker: 'focused' });
    st.s.patch({ attached: ID, focus: 'pty' });
    const run = [{ t: 'menu', fg: '', bg: '', bold: false, dim: false, italic: false, underline: false, inverse: false, blink: false }];
    const screen = screenResult.parse({ rows: [run], size: { cols: 80, rows: 1 }, cursor: { row: 0, col: 0, visible: false }, last: '', mouse: { tracking: 1003, sgr: true } });
    st.s.setExtra((x) => ({ ...x, screens: { [ID]: screen } }));
    st.painter.paintNow();
    const y = st.painter.frame().findIndex((r) => r.includes('menu'));
    expect(st.move(cellOf(st.s, kind('gear')))).toBe('pointer');
    expect(st.move({ x: st.painter.frame()[y]?.indexOf('menu') ?? -1, y })).toBe('default');
  });

  it('on a terminal that takes no shapes, and in screen-reader mode, where lines are printed and no cockpit is drawn, not a byte of one', () => {
    for (const caps of [TEST_CAPS, { ...SEEDED, reader: true }]) {
      const st = cockpit({ caps, worker: 'focused' });
      for (const c of things(st.s)) st.move(c);
      expect(st.term.written.join('')).not.toContain('\u001b]22;');
    }
  });
});

describe('a named screen over the cockpit', () => {
  it('answers for itself: a press reaches nothing hidden under it, and nothing hidden wears the hand', () => {
    const st = cockpit({ worker: 'focused' });
    const hidden = [cellOf(st.s, kind('repo')), cellOf(st.s, kind('worker')), cellOf(st.s, kind('gear')), cellOf(st.s, kind('exit'))];
    st.s.patch({ focus: 'help' });
    st.painter.paintNow();
    pressedEach(st, hidden);
    // The keys screen let these through: the press under the sidebar's repo moved the session there.
    expect({ acted: st.acted, focus: st.s.state().ui.focus, settings: st.s.state().ui.settings }).toEqual({ acted: [], focus: 'help', settings: null });
  });

  it('wears the hand over the rows it draws that a press picks', () => {
    const st = cockpit();
    st.s.patch({ focus: 'repos' });
    st.painter.paintNow();
    const y = st.painter.lastPlan().findIndex((r) => r.hit?.kind === 'task');
    expect(y).toBeGreaterThanOrEqual(0);
    expect(st.move({ x: 2, y })).toBe('pointer');
    st.click({ x: 2, y });
    expect(st.acted).toEqual(['repo']);
  });
});
