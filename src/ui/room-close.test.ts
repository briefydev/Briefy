// Leaving Briefy, and closing a room, as two different acts (the owner, 2026-10-05: four presses to leave a room, and a
// room found closed after a restart — its CLI took the ^C meant for Briefy). Quitting says what runs on; a ^C into a
// room at rest is held once; a closed room opens again when you arrive at it; a room's menu says what its calls do.
import { keysCall } from '../core/rpc.js';
import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { BRIEFY, ON_CLI } from '../evals/tabs-fixture.js';
import { closeGuard, arrived } from './room-keys.js';
import { ctrlC } from './keymap-quit.js';
import { openRooms, partingLine, quitAsk } from './parting.js';
import { rowMenuLabels } from './screens/row-menu.js';
import type { Command, KeyContext } from './keymap.js';

const ROOM = { taskId: '57', adapter: 'codex', state: 'running', room: true } as const;
const ctrlCIn = (row: KeyContext['rows'][number], over: Partial<KeyContext> = {}): KeyContext => {
  const c = keyContext({ input: 'c', key: { ...NO_KEYS, ctrl: true }, focus: 'pty', attachedScreen: true, rows: [row], now: 10_000, ...over });
  return { ...c, ui: { ...c.ui, ...over.ui, attached: '57', focus: 'pty' } };
};
const keys = (cmds: readonly Command[] | null): Command | undefined => cmds?.find((x) => x.type === 'call');

describe('a ^C into a room', () => {
  it('at rest is held once, saying what the second does and the key that leaves it running', () => {
    const held = closeGuard(ctrlCIn({ ...ROOM, resting: true }));
    expect(held).toContainEqual({ type: 'say', text: 'ctrl+c again closes codex · ctrl+q leaves it running' });
    expect(keys(held)).toBeUndefined();
  });

  it('goes through on the second press inside the window, and is held again after it', () => {
    const second = closeGuard(ctrlCIn({ ...ROOM, resting: true }, { ui: { ...keyContext().ui, roomCtrlC: 9_000 } }));
    expect(keys(second)).toEqual({ type: 'call', method: 'task.keys', params: keysCall('57', '\u0003') });
    const late = closeGuard(ctrlCIn({ ...ROOM, resting: true }, { ui: { ...keyContext().ui, roomCtrlC: 1_000 } }));
    expect(keys(late)).toBeUndefined();
  });

  it('at work, or asking you, is the CLI’s at once: stopping a turn is never a key away', () => {
    expect(closeGuard(ctrlCIn({ ...ROOM, resting: false }))).toBeNull();
    expect(closeGuard(ctrlCIn(ROOM))).toBeNull();
  });
});

describe('quitting', () => {
  const tasks = {
    '141': { room: true, state: 'running', lastAction: 'idle · your turn' },
    '142': { room: true, state: 'running', lastAction: 'working · Edit a.ts' },
    '143': { room: true, state: 'running', lastAction: 'closed · its CLI was closed' },
    '59': { state: 'running', lastAction: 'Edit a.ts' },
  };

  it('names the rooms that run on, in the ask and in the line left behind', () => {
    expect(openRooms(tasks)).toEqual(['141', '142']);
    expect(quitAsk('^C', ['141', '142'])).toBe('Press ^C again to quit · #141 #142 keep running');
    expect(quitAsk('^C', ['141'])).toBe('Press ^C again to quit · #141 keeps running');
    expect(quitAsk('^C', [])).toBe('Press ^C again to quit');
    expect(partingLine(['141', '142'])).toBe('Left Briefy · #141 #142 keep running · run briefy to come back');
    expect(partingLine(['1', '2', '3', '4', '5'])).toBe('Left Briefy · 5 agents keep running · run briefy to come back');
    // The developer drive, 2026-12-10: `/quit` said nothing, and the daemon ran on unsaid.
    expect(partingLine([])).toBe('Left Briefy · the background service stops after 15 idle minutes · briefy stop ends it now');
    expect(partingLine([], { remote: true })).toBe('');
  });

  // `✕ exit` (2026-10-05): the daemon went too, so nothing runs on — the rooms open again with the next `briefy`.
  it('says Briefy stopped when `✕ exit` took the daemon with it', () => {
    expect(partingLine(['141', '142'], { stopped: true })).toBe('Briefy stopped · #141 #142 open again on their sessions when you run briefy');
    expect(partingLine(['141'], { stopped: true })).toBe('Briefy stopped · #141 opens again on its session when you run briefy');
    expect(partingLine([], { stopped: true })).toBe('Briefy stopped');
  });

  it('asks with the open rooms off the keys’ own rows', () => {
    const c = keyContext({ rows: [{ ...ROOM, resting: true }, { taskId: '58', adapter: 'codex', state: 'running', room: true, closed: true }], now: 5_000 });
    expect(ctrlC(c)).toContainEqual({ type: 'say', text: 'Press ^C again to quit · #57 keeps running', note: 'hint' });
  });
});

describe('a closed room you arrive at', () => {
  const closed = (id: string): { readonly room: true; readonly state: string; readonly lastAction: string } | undefined => (id === '57' ? { room: true, state: 'running', lastAction: 'closed · its CLI was closed' } : undefined);

  it('opens again — on the first reading, and on coming back to its tab', () => {
    expect(arrived(ON_CLI, closed, undefined)).toEqual({ front: '57', reopen: '57' });
    expect(arrived(ON_CLI, closed, null)).toEqual({ front: '57', reopen: '57' });
  });

  it('stays closed while you stay on it: a close you made there is yours to undo', () => {
    expect(arrived(ON_CLI, closed, '57')).toEqual({ front: '57', reopen: null });
  });

  it('waits for the board where it has not told of the room yet, and is nothing on the Briefy tab', () => {
    expect(arrived(ON_CLI, () => undefined, undefined)).toEqual({ front: undefined, reopen: null });
    expect(arrived(BRIEFY, closed, '57')).toEqual({ front: null, reopen: null });
  });
});

const WORKER = { kind: 'worker' as const, index: 0 };

describe('a room’s row menu', () => {
  it('says what its calls do to a room, and a worker’s keeps its own words', () => {
    expect(rowMenuLabels(WORKER, { room: true })).toContain('close');
    expect(rowMenuLabels(WORKER, { room: true })).toContain('stop for good');
    expect(rowMenuLabels(WORKER, { room: true })).not.toContain('pause');
    expect(rowMenuLabels(WORKER, { room: false })).toContain('pause');
    expect(rowMenuLabels(WORKER, { room: true })).toHaveLength(rowMenuLabels(WORKER, { room: false }).length);
  });
});
