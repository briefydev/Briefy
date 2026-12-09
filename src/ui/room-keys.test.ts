// A room's tab is its CLI (the owner, 2026-10-05): one rule hands the keys back whatever path left you on a room's tab
// with them on Briefy's composer — a daemon restart, a project you came back to, a click on its row, `^A h j k l`.
import { describe, expect, it } from 'vitest';
import { keyContext } from '../evals/kit.js';
import { BRIEFY, ON_CLI, ON_TASK } from '../evals/tabs-fixture.js';
import { keysAt } from './breakpoint.js';
import { DOCK_PANE, focusPane, panesIn, split, tabOf, type Cockpit } from './cockpit-tree.js';
import type { Ui } from './keymap.js';
import { giveKeys, keysDue, roomInFront, strayLine } from './room-keys.js';

const rows: Readonly<Record<string, { readonly room?: boolean; readonly state: string; readonly lastAction: string }>> = {
  '57': { room: true, state: 'running', lastAction: 'idle · your turn' },
  '59': { state: 'running', lastAction: 'Edit a.ts' },
};
const task = (id: string): (typeof rows)[string] | undefined => rows[id];
const closed = (id: string): (typeof rows)[string] | undefined => (id === '57' ? { room: true, state: 'running', lastAction: 'closed · its CLI was closed' } : rows[id]);
/** What a re-attach leaves: the layout kept, the keys on the composer (`session.ts reattach`, `derive.ts initialUi`). */
const lost = (cockpit: Cockpit, over: Partial<Ui> = {}): Ui => ({ ...keyContext().ui, cockpit, ...over });
const due = (ui: Ui, o: { readonly up?: boolean; readonly task?: typeof task } = {}): string | null => keysDue(ui, { up: o.up ?? false, task: o.task ?? task });
const roomPane = panesIn(tabOf(ON_CLI).tree)[0] ?? '';

describe('the room in front', () => {
  it('is the room a tab shows, on its pane or on the dock of a tab that shows only it', () => {
    expect(roomInFront(focusPane(ON_CLI, DOCK_PANE), task)).toBe('57');
    expect(roomInFront(focusPane(ON_CLI, roomPane), task)).toBe('57');
  });

  it('is none on the Briefy tab, on Briefy’s own task, or once its CLI is closed', () => {
    expect(roomInFront(BRIEFY, task)).toBeNull();
    expect(roomInFront(ON_TASK, task)).toBeNull();
    expect(roomInFront(ON_CLI, closed)).toBeNull();
  });

  it('is none on the dock of a split with Briefy’s own worker beside it — there the composer is the one you chose', () => {
    const two = split(focusPane(ON_CLI, roomPane), 'beside');
    const made = tabOf(two).focused;
    const beside: Cockpit = { ...two, tabs: two.tabs.map((t, i) => (i === 0 ? { ...t, panes: { ...t.panes, [made]: { subject: '59', back: 0 } } } : t)) };
    expect(roomInFront(focusPane(beside, DOCK_PANE), task)).toBeNull();
    expect(roomInFront(focusPane(beside, roomPane), task)).toBe('57');
  });
});

describe('the keys due', () => {
  it('go back into the room after a re-attach left them on the composer', () => {
    expect(due(lost(ON_CLI))).toBe('57');
    expect(giveKeys(lost(ON_CLI), '57')).toContainEqual({ type: 'call', method: 'task.attach', params: { taskId: '57' } });
  });

  it('go back by focus alone where the room is still addressed — a card answered, Briefy’s line shut', () => {
    expect(giveKeys(lost(ON_CLI, { attached: '57' }), '57')).toEqual([{ type: 'patch', patch: { focus: 'pty' } }]);
  });

  it('leave whatever else was addressed', () => {
    expect(giveKeys(lost(ON_CLI, { attached: '59' }), '57')[0]).toEqual({ type: 'call', method: 'task.detach', params: { taskId: '59' } });
  });

  it('wait while something you opened is up: a dialog or card, Briefy’s line, `?`, `^A`, a row menu, a card you summoned', () => {
    expect(due(lost(ON_CLI), { up: true })).toBeNull();
    expect(due(lost(ON_CLI, { prompting: true, attached: '57' }))).toBeNull();
    expect(due(lost(ON_CLI, { focus: 'help' }))).toBeNull();
    expect(due(lost(ON_CLI, { prefix: true }))).toBeNull();
    expect(due(lost(ON_CLI, { rowMenu: { x: 0, y: 0, kind: 'worker', index: 0, at: 0 } }))).toBeNull();
    expect(due(lost(ON_CLI, { keysBack: '57', attached: '57' }))).toBeNull();
  });

  it('are none while you hold them, or where its CLI is closed — its own reopen line has them', () => {
    expect(due(lost(ON_CLI, { attached: '57', focus: 'pty' }))).toBeNull();
    expect(due(lost(ON_CLI), { task: closed })).toBeNull();
  });
});

describe('the accent border', () => {
  it('is on the CLI’s pane while you hold its keys — not on the dock the tab opened on', () => {
    const tab = focusPane(ON_CLI, DOCK_PANE);
    expect(keysAt({ cockpit: tab, attached: '57', focus: 'pty' })).toBe(roomPane);
    expect(keysAt({ cockpit: tab, attached: null, focus: 'input' })).toBe(DOCK_PANE);
  });
});

describe('Briefy’s line left behind', () => {
  it('stays while its room is the tab in front, and shuts — leaving the room — once a click took you elsewhere', () => {
    expect(strayLine(lost(ON_CLI, { prompting: true, attached: '57' }), task)).toBeNull();
    expect(strayLine(lost(ON_TASK, { prompting: true, attached: '57' }), task)).toEqual([
      { type: 'patch', patch: { prompting: false, attached: null } },
      { type: 'call', method: 'task.detach', params: { taskId: '57' } },
    ]);
    expect(strayLine(lost(ON_TASK), task)).toBeNull();
  });
});
