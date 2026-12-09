// A click while you hold a room's keys (the review of 2026-10-01): one that shows something else leaves the room the
// `^Q` way first, so no key goes on into a room nobody can see; one on the room itself keeps it.
import { describe, expect, it } from 'vitest';
import { newTab, selectedIn, tabOf, type Cockpit } from '../ui/cockpit-tree.js';
import { asStamped } from '../core/events.js';
import { heldClicks } from './held-clicks.js';
import { stand } from './loop-fixture.js';

const ROOM = '7';

const holding = (held = true) => {
  const { s } = stand();
  // A tab, and a second in front showing the room — as `/room` leaves it. A client opens with no worker tab.
  const cockpit = selectedIn(newTab(newTab(s.state().ui.cockpit)), ROOM);
  s.patch({ cockpit, ...(held ? { attached: ROOM, focus: 'pty' as const } : {}) });
  const left: string[] = [];
  const entered: string[] = [];
  const looks = heldClicks(s, { leave: () => left.push('left'), plus: () => true, patch: (c: Cockpit) => { s.patch({ cockpit: c }); return true; }, enter: (taskId) => entered.push(taskId) });
  return { s, looks, left, cockpit, entered };
};

describe('a click while you hold a room’s keys', () => {
  it('on another tab leaves the room first; on the room’s own tab it does not', () => {
    const { looks, left, cockpit } = holding();
    const first = cockpit.tabs[0]?.id ?? '';
    looks.tab(tabOf(cockpit).id, cockpit);
    expect(left).toEqual([]);
    looks.tab(first, cockpit);
    expect(left).toEqual(['left']);
  });

  it('on the pane that shows the room keeps it', () => {
    const { looks, left, cockpit } = holding();
    const panes = tabOf(cockpit).panes;
    const room = Object.keys(panes).find((id) => panes[id]?.subject === ROOM) ?? '';
    expect(room).not.toBe('');
    looks.pane(room, cockpit);
    expect(left).toEqual([]);
  });

  it('on another worker’s row, a repo or the keys’ help leaves it; on the room’s own row it does not', () => {
    const { looks, left } = holding();
    looks.lookAway(ROOM);
    expect(left).toEqual([]);
    looks.lookAway('8');
    looks.lookAway(null);
    expect(left).toEqual(['left', 'left']);
  });

  it('leaves nothing when no terminal holds the keys', () => {
    const { looks, left, cockpit } = holding(false);
    looks.tab(cockpit.tabs[0]?.id ?? '', cockpit);
    looks.lookAway('8');
    expect(left).toEqual([]);
  });

  it('back on a room’s tab goes into the room; a tab with no room is only shown (the owner, 2026-10-01)', () => {
    const { s, looks, cockpit, entered } = holding(false);
    s.event(asStamped({ type: 'task.created', taskId: ROOM, brief: 'a room', compiled: null, mode: 'implement' }, { seq: 1, repo: '/demo' }));
    s.event(asStamped({ type: 'task.started', taskId: ROOM, workerId: 'w7', adapter: 'vendor-cli', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, room: true }, { seq: 2, repo: '/demo' }));
    const first = cockpit.tabs[0]?.id ?? '';
    looks.tab(first, s.state().ui.cockpit);
    expect(entered).toEqual([]);
    looks.tab(tabOf(cockpit).id, s.state().ui.cockpit);
    expect(entered).toEqual([ROOM]);
  });
});
