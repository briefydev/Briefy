import { describe, expect, it } from 'vitest';
import { keyContext } from '../evals/kit.js';
import { atBreakpoint, barAlone, barRows, barSubject, holdingKeys, lineRises, takesKeys } from './breakpoint.js';
import { cardShown, overTerminal, viewShown } from './modal-stack.js';
import { MEMORY_DEMO } from './screens/opened-demo.js';
import { asStamped, type Stamped } from '../core/events.js';
import { showIn } from './cockpit-tree.js';
import { inviting } from './derive.js';
import { ASKING_WHY } from './review.js';
import { emptyTree, reduceTree } from './tree.js';

/** Worker 7's tab in front, its dock folded to the bar, its task no room, the line on Briefy's composer. */
const workerTab = () => {
  const base = keyContext().ui;
  const cockpit = { ...showIn({ ...base.cockpit, front: false }, '7'), dockCollapsed: true };
  return { ui: { ...base, focus: 'input' as const, attached: null, cockpit }, cockpit, tasks: { '7': { room: false } } };
};

describe('the breakpoint inbox (rooms task row 6)', () => {
  it('holds a terminal’s keys only while one has them', () => {
    expect(holdingKeys({ focus: 'pty', attached: '7' })).toBe(true);
    expect(holdingKeys({ focus: 'input', attached: '7' })).toBe(false);
    expect(holdingKeys({ focus: 'pty', attached: null })).toBe(false);
  });

  // The owner, 2026-10-13: "why do i still see briefy composer by default when an agent is working".
  it('a worker’s tab with no terminal is its bar alone while its line is quiet — a room, a word to say, an open dock or the Briefy tab keep the line', () => {
    const { ui, cockpit, tasks } = workerTab();
    expect(barAlone(ui, { quiet: true, tasks })).toBe(true);
    // Typed, or saying more than the invitation: the review's question, a card, a worker addressed.
    expect(barAlone(ui, { quiet: false, tasks })).toBe(false);
    expect(barAlone(ui, { quiet: true, tasks: { '7': { room: true } } })).toBe(false);
    expect(barAlone(ui, { quiet: true, tasks: {} })).toBe(false);
    expect(barAlone({ ...ui, search: { query: '', index: 0 } }, { quiet: true, tasks })).toBe(false);
    expect(barAlone({ ...ui, deck: true }, { quiet: true, tasks })).toBe(false);
    expect(barAlone({ ...ui, cockpit: { ...cockpit, dockCollapsed: false } }, { quiet: true, tasks })).toBe(false);
    expect(barAlone({ ...ui, cockpit: { ...cockpit, front: true } }, { quiet: true, tasks })).toBe(false);
    // A terminal whose keys you hold is the bar alone whatever is typed.
    expect(barAlone({ ...ui, focus: 'pty', attached: '7' }, { quiet: false, tasks })).toBe(true);
    expect([inviting('Ask Briefy, or / for commands'), inviting('Add a follow-up, or / for commands'), inviting(ASKING_WHY), inviting('Message #7')]).toEqual([true, true, false, false]);
  });

  // The owner, 2026-10-14: after ^Q the card grows from the bar over the agent's last rows — never resizing it — and on
  // a worker's tab the same; on the Briefy tab it grows in the chat.
  it('raises the line over the pane for a card summoned over a terminal, or on a worker’s tab folded to its bar — never on the Briefy tab', () => {
    const { ui, cockpit, tasks } = workerTab();
    expect(lineRises(ui, tasks)).toBe(true);
    expect(lineRises({ ...ui, cockpit: { ...cockpit, dockCollapsed: false } }, tasks)).toBe(false);
    expect(lineRises({ ...ui, cockpit: { ...cockpit, front: true } }, tasks)).toBe(false);
    // A room's tab: only the card you summoned over its CLI (`keysBack`) — never the line ^Q opened on its own.
    const room = { '7': { room: true } };
    expect(lineRises(ui, room)).toBe(false);
    expect(lineRises({ ...ui, keysBack: '7' }, room)).toBe(true);
    // And the terminal keeps its rows the whole time: held, then summoned over, then held again.
    expect(barRows({ focus: 'pty', attached: '7' })).toBe(true);
    expect(barRows({ focus: 'input', attached: '7', keysBack: '7' })).toBe(true);
    expect(barRows({ focus: 'input', attached: '7', keysBack: null })).toBe(false);
  });

  it('never draws a card over the terminal whose keys you hold — ^Q brings it up', () => {
    const ui = keyContext().ui;
    const question = { questionId: 'q1', text: 'allow npm test?', options: ['y', 'n'] };
    expect(cardShown({ ui: { ...ui, focus: 'pty', attached: '7' }, question })).toBeNull();
    expect(cardShown({ ui: { ...ui, focus: 'input', attached: null }, question })).toBe(question);
  });

  it('is a breakpoint when the agent there rests, or when you have not typed for ten seconds', () => {
    const typing = { now: 20_000, typedAt: 15_000 };
    expect(atBreakpoint({ ...typing, room: { lastAction: 'working · Edit a.ts' } })).toBe(false);
    expect(atBreakpoint({ ...typing, room: { lastAction: 'idle · your turn' } })).toBe(true);
    expect(atBreakpoint({ ...typing, room: { lastAction: 'needs you · allow Bash npm test?' } })).toBe(true);
    // A worker's own terminal has no reading to rest on: the clock alone.
    expect(atBreakpoint({ ...typing, room: null })).toBe(false);
    expect(atBreakpoint({ now: 25_000, typedAt: 15_000, room: null })).toBe(true);
  });

  it('is not one for a room blocked on a card of Briefy’s own: the card leaves its row’s reading as it was', () => {
    // Checked for cards follow their work (2026-10-05): a browser permission #141's CLI asked through Briefy holds the
    // task's clock (`tree.ts`) and says nothing on its row, and the CLI itself reads `working` — it waits inside a call.
    // So only the ten seconds untyped make it a breakpoint, and then the bar names the card.
    const filed = asStamped({ type: 'task.created', taskId: '141', brief: 'room · cli', compiled: null }, { seq: 1, at: 0, repo: '' });
    const at = asStamped({ type: 'task.alert', taskId: '141', kind: 'room', detail: 'working · browser navigate' }, { seq: 2, at: 1, repo: '' });
    const asked = asStamped({ type: 'question.asked', questionId: 'q1', text: 'run code on linkedin.com?', options: ['allow', 'deny'], taskId: '141', kind: 'permission' }, { seq: 3, at: 2, repo: '' });
    const tree = [filed, at, asked].reduce(reduceTree, emptyTree());
    const room = { lastAction: tree.tasks['141']?.lastAction ?? '' };
    expect(room.lastAction).toBe('working · browser navigate');
    expect(atBreakpoint({ now: 20_000, typedAt: 15_000, room })).toBe(false);
    expect(atBreakpoint({ now: 25_000, typedAt: 15_000, room })).toBe(true);
  });
});

describe('nothing unasked takes a room you are in (the review, 2026-10-01)', () => {
  const ui = keyContext().ui;
  const inRoom = { ...ui, focus: 'pty' as const, attached: '110' };
  const turn = (kind: 'chat' | 'event'): Stamped => ({ type: 'turn.started', turnId: 't', kind, input: 'hi', seq: 1, at: 1 });

  it('a view that arrives waits behind the room, as a card does', () => {
    const screen = { kind: 'memory' as const, memory: MEMORY_DEMO };
    expect(viewShown({ ui: { ...inRoom, screen }, question: null })).toBeNull();
    expect(viewShown({ ui: { ...ui, screen }, question: null })).toBe(screen);
  });

  it('a turn from another window or the phone never takes the keys out of the room', () => {
    expect(takesKeys(turn('chat'), inRoom)).toBe(false);
    expect(takesKeys(turn('chat'), ui)).toBe(true);
    expect(takesKeys(turn('event'), ui)).toBe(false);
  });

  it('a dialog you opened over the room counts as over it; one over the composer does not', () => {
    const facts = { question: null, popup: null, fronts: null };
    expect(overTerminal({ ...facts, ui: { ...inRoom, newTask: '' } })).toBe(true);
    expect(overTerminal({ ...facts, ui: { ...inRoom, rowMenu: { x: 0, y: 0, kind: 'worker', index: 0, at: 0 } } })).toBe(true);
    expect(overTerminal({ ...facts, ui: inRoom })).toBe(false);
    expect(overTerminal({ ...facts, ui: { ...ui, newTask: '' } })).toBe(false);
  });
});

// The board's selection survives a tab switch. It must never supply the Briefy chat's context.
describe('context belongs to the active tab', () => {
  it('Briefy ignores a selected or attached worker from the previous tab', () => {
    const ui = keyContext().ui;
    expect(barSubject({ ...ui, selected: '164', attached: '164', focus: 'pty', cockpit: { ...ui.cockpit, front: true } })).toEqual({ subject: null, held: false });
    expect(barSubject({ ...ui, selected: '164', cockpit: { ...ui.cockpit, front: false } })).toEqual({ subject: '164', held: false });
    expect(barSubject({ ...ui, selected: 'other', cockpit: showIn({ ...ui.cockpit, front: false }, '164') })).toEqual({ subject: '164', held: false });
  });
});
