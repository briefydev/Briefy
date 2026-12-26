// `ctrl+q` between Briefy and the CLI you drive (task row 64): every branch of the toggle, the chord `keys.json` binds
// to leave doing the same, and the bar saying where the key goes.
import { describe, expect, it } from 'vitest';
import { frameInput } from '../evals/frame-fixture.js';
import { BRIEFY, ctrl, holding, ON_CLI, ON_TASK, pressed } from '../evals/tabs-fixture.js';
import { asStamped } from '../core/events.js';
import type { KeyContext, Ui } from './keymap.js';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { openingCockpit, type Cockpit } from './cockpit-tree.js';
import { emptyTree, reduceTree, restoreTree, type Tree } from './tree.js';
import { boardRow } from '../core/board-row.js';
import { actionBar } from './screens/cockpit-bar.js';
import type { StatusLine } from './status.js';

describe('ctrl+q in a CLI you drive', () => {
  // A room's tab is its CLI (2026-10-05): the key opens Briefy's line over it, the CLI still addressed and running.
  const line = [{ type: 'patch', patch: { prompting: true, focus: 'input', answering: null } }];
  it('opens Briefy’s line over it, in place — the CLI keeps running and stays addressed', () => {
    expect(pressed(holding, { focus: 'pty', attachedScreen: true })).toEqual(line);
  });

  it('does the same on the chord keys.json binds to leave', () => {
    expect(pressed({ ...holding, leave: 'e' }, { ...ctrl('e'), focus: 'pty', attachedScreen: true })).toEqual(line);
  });

  it('from that line goes on to the Briefy tab, leaves the CLI the ctrl+q way and remembers it', () => {
    const fromLine = pressed({ ...holding, focus: 'input', prompting: true });
    expect(fromLine).toContainEqual({ type: 'call', method: 'task.detach', params: { taskId: '57' } });
    expect(fromLine).toContainEqual({ type: 'patch', patch: { cockpit: BRIEFY_FROM_CLI, leftRoom: '57', prompting: false } });
  });
});

describe('Briefy’s line over a room', () => {
  const on = { ...holding, focus: 'input' as const, prompting: true };
  const key = (k: Partial<KeyContext['key']>): Partial<KeyContext> => ({ input: '', key: { ...NO_KEYS, ...k } });
  it('shuts on Esc, or on Enter with nothing typed — the keys go back to the CLI', () => {
    expect(pressed(on, key({ escape: true }))).toEqual([{ type: 'patch', patch: { prompting: false } }]);
    expect(pressed(on, key({ return: true }))).toEqual([{ type: 'patch', patch: { prompting: false } }]);
  });

  it('opens a closed CLI you are addressed to again on Enter with nothing typed', () => {
    const rows: KeyContext['rows'] = [{ taskId: '57', adapter: 'gemini', state: 'running', room: true, closed: true }];
    expect(pressed({ ...holding, focus: 'input' }, { ...key({ return: true }), rows })).toEqual([{ type: 'call', method: 'task.attach', params: { taskId: '57' } }, { type: 'say', text: '#57 is opening again' }]);
  });
});

// Sign in on the fly (2026-10-05): the bar's `ctrl+q l` over a room whose CLI shows its login screen.
describe('l on Briefy’s line over a room that is not signed in', () => {
  const on = { ...holding, focus: 'input' as const, prompting: true };
  const out: KeyContext['rows'] = [{ taskId: '57', adapter: 'codex', state: 'running', room: true, signedOut: true }];
  it('signs in for every room: its CLI’s own login, then the room again on it', () => {
    expect(pressed(on, { input: 'l', key: NO_KEYS, rows: out })).toEqual([{ type: 'room-sign-in', taskId: '57' }]);
  });

  it('is a letter of your line anywhere else: a room that is signed in, a line already typed, Briefy’s line shut', () => {
    const signedIn: KeyContext['rows'] = [{ taskId: '57', adapter: 'codex', state: 'running', room: true }];
    expect(pressed(on, { input: 'l', key: NO_KEYS, rows: signedIn })).not.toContainEqual({ type: 'room-sign-in', taskId: '57' });
    expect(pressed(on, { input: 'l', key: NO_KEYS, rows: out, editor: { ...keyContext().editor, text: 'ca' } })).not.toContainEqual({ type: 'room-sign-in', taskId: '57' });
    expect(pressed({ ...on, prompting: false }, { input: 'l', key: NO_KEYS, rows: out })).not.toContainEqual({ type: 'room-sign-in', taskId: '57' });
  });
});
const BRIEFY_FROM_CLI: Cockpit = { ...ON_CLI, front: true };

describe('ctrl+q on the Briefy tab', () => {
  it('goes back to the CLI you left and hands it the keys, as ctrl+a a does', () => {
    expect(pressed({ cockpit: BRIEFY, leftRoom: '57' })).toEqual([
      { type: 'patch', patch: { attached: '57', selected: '57', focus: 'pty', away: null, cockpit: { ...BRIEFY, at: 0, front: false, dockCollapsed: true } } },
      { type: 'call', method: 'task.attach', params: { taskId: '57' } },
    ]);
  });

  it('goes nowhere when nothing was left, when that CLI has closed, or when no tab shows it any more — and says so', () => {
    const said = [{ type: 'say', text: 'no CLI to go back to — ctrl+q in one brings you here' }];
    expect(pressed({ cockpit: BRIEFY })).toEqual(said);
    expect(pressed({ cockpit: BRIEFY, leftRoom: '57' }, { rows: [{ taskId: '57', adapter: 'gemini', state: 'failed', room: true }] })).toEqual(said);
    expect(pressed({ cockpit: { ...openingCockpit }, leftRoom: '57' })).toEqual(said);
  });
});

describe('a leave chord moved in keys.json', () => {
  it('is the way out of a terminal you hold, and keeps its own meaning everywhere else — where ctrl+q toggles', () => {
    expect(pressed({ cockpit: ON_TASK, leave: 'e' }, ctrl('e'))).toEqual([{ type: 'edit-draft' }]);
    expect(pressed({ cockpit: ON_TASK, leave: 'e' })).toEqual([{ type: 'patch', patch: { cockpit: { ...ON_TASK, front: true } } }]);
    expect(pressed({ cockpit: BRIEFY, leftRoom: '57', leave: 'e' })).toContainEqual({ type: 'call', method: 'task.attach', params: { taskId: '57' } });
  });
});

describe('ctrl+q on any other tab', () => {
  it('goes to the Briefy tab, and a tab of Briefy’s own task is not remembered', () => {
    expect(pressed({ cockpit: ON_TASK, leftRoom: '57' })).toEqual([{ type: 'patch', patch: { cockpit: { ...ON_TASK, front: true } } }]);
  });

  it('remembers a CLI tab whose keys you do not hold — one waiting on its sign-in', () => {
    expect(pressed({ cockpit: ON_CLI })).toEqual([{ type: 'patch', patch: { cockpit: { ...ON_CLI, front: true }, leftRoom: '57' } }]);
  });
});

/** The tree with #57 a CLI you drive, running. */
const tree = (): Tree =>
  [
    asStamped({ type: 'task.created', taskId: '57', brief: 'Gemini · yours to drive', compiled: null }, { seq: 1, at: 1, repo: '' }),
    asStamped({ type: 'task.started', taskId: '57', workerId: 'room-57', adapter: 'gemini', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, room: true }, { seq: 2, at: 1, repo: '' }),
  ].reduce(reduceTree, emptyTree());

// Slice 6a (design #286): the bar said `ctrl+q briefy`, `ctrl+q ↩ ✳ #57` and `? for shortcuts` on every frame; the keys
// are `?`'s overlay now, and the bar says facts. The owner, 2026-11-28, put one key back: in a CLI that holds the keys, the
// one that gives them back, as keys.json binds it. The chord itself still goes where it went (the cases above).
describe('the bar names ctrl+q only where a CLI holds the keys', () => {
  const hint = (ui: Partial<Ui>): string => {
    const f = frameInput();
    return frameInput({ ui: { ...f.ui, ...ui }, live: { ...f.live, tree: tree() } }).status.hint.text;
  };

  it('in a CLI, the bound key back to Briefy; on the Briefy tab with that CLI open, no way out and no tab label', () => {
    expect([hint(holding), hint({ ...holding, leave: 'e' })]).toEqual(['ctrl+q to Briefy', 'ctrl+e to Briefy']);
    for (const ui of [{ cockpit: BRIEFY, leftRoom: '57' }, { cockpit: BRIEFY, leftRoom: '57', leave: 'e' }]) expect(hint(ui)).toBe('');
  });

  // The 80 and 120 columns of a window with its sidebar and board open leave the bar about 29 and 54.
  const barAt = (s: StatusLine, cols: number): string => actionBar(s, cols).cells.map((cell) => cell.text).join('').trim();
  const alerted = (t: Tree, detail: string, tab?: string): Tree => reduceTree(t, asStamped({ type: 'task.alert', taskId: '57', kind: 'room', detail, tab }, { seq: 3, at: 2, repo: '' }));
  const statusOn = (t: Tree): StatusLine => {
    const f = frameInput();
    return frameInput({ ui: { ...f.ui, ...holding }, live: { ...f.live, tree: t }, fronts: { chosen: true, fronts: [], roles: [], workers: [{ id: 'gemini', name: 'Gemini', mark: '◇', paid: '' }] } }).status;
  };
  it.each([
    ['starting', 'starting', 'Gemini is starting · ctrl+q to Briefy', 'Gemini is starting · ctrl+q to Briefy', 'starting · ctrl+q to Briefy'],
    ['installing', 'starting', 'Gemini installs first, can take minutes · ctrl+q to Briefy', 'installs first, can take minutes · ctrl+q to Briefy', 'installing · ctrl+q to Briefy'],
    ['hook-off', 'working', 'Briefy’s hook is off · ctrl+q to Briefy', 'Briefy’s hook is off · ctrl+q to Briefy', 'hook off · ctrl+q to Briefy'],
  ] as const)('says %s before the way back, in fewer words where it has less room, and never without the way back', (...[tab, word, whole, at54, at29]) => {
    const noted = alerted(tree(), 'it starts', tab), s = statusOn(noted);
    expect([s.hint.text, s.subject.head.endsWith(word), noted.tasks['57']?.state]).toEqual([whole, true, 'running']);
    expect([barAt(s, 54).includes(at54), barAt(s, 29), barAt(s, 26), barAt(s, 10)]).toEqual([true, at29, 'ctrl+q to Briefy', 'ctrl+q']);
    expect(statusOn(alerted(noted, 'idle · your turn')).hint.text, 'gone with the next line without it').toBe('ctrl+q to Briefy');
  });

  it('says it to a client that reads the board first, and nothing for a note it does not know', () => {
    const row = boardRow.parse({ id: '57', at: 1, updatedAt: 1, brief: 'Gemini', mode: 'implement', state: 'running', workerId: 'room-57', adapter: 'gemini', model: null, contextTokens: 0, costUsd: 0, lastAction: 'it starts', rulesHash: '', cardHash: '', summary: '', room: 's', tab: 'starting' });
    expect(statusOn(restoreTree([row])).hint.text).toBe('Gemini is starting · ctrl+q to Briefy');
    expect(statusOn(alerted(tree(), 'it starts', 'a later word')).hint.text).toBe('ctrl+q to Briefy');
  });

  it('on the Briefy tab with nothing to go back to: no `? for shortcuts` either', () => {
    expect(hint({ cockpit: BRIEFY })).toBe('');
  });
});
