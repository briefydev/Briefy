// The folded chat opens by itself only for the answer to a line you typed (2026-09-24): never for the daemon's news,
// a note of the client's own, a quiet command's answer that went to the corner, or another repo's turn.
import { describe, expect, it } from 'vitest';
import { initial, reduceClient, type ClientAction } from '../ui/state.js';
import type { Stamped } from '../core/events.js';
import { emptyCockpit } from '../ui/cockpit-tree.js';
import { keyContext } from '../evals/kit.js';
import { unfolding, unfoldRule } from './unfold.js';

type Kind = Extract<Stamped, { readonly type: 'turn.started' }>['kind'];
const started = (turnId: string, kind: Kind, input = 'x'): ClientAction => ({ type: 'turn.started', turnId, kind, input, seq: 1, at: 1 } as const satisfies ClientAction);
const delta = (turnId: string): ClientAction => ({ type: 'turn.delta', turnId, text: 'words', seq: 2, at: 2 } as const satisfies ClientAction);
const error = (turnId: string): ClientAction => ({ type: 'turn.error', turnId, message: 'no', seq: 3, at: 3 } as const satisfies ClientAction);
const done = (turnId: string): ClientAction => ({ type: 'turn.done', turnId, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 4, at: 4 } as const satisfies ClientAction);

/** The rule fed a run of events as the session feeds it: each seen against the screen before it lands. */
const opened = (actions: readonly ClientAction[], room = true): readonly boolean[] => {
  const rule = unfoldRule();
  let screen = initial('fake:model');
  return actions.map((a) => {
    const opens = rule(a, { screen, room });
    screen = reduceClient(screen, a);
    return opens;
  });
};

describe('what opens a folded chat', () => {
  it('opens for the answer to a line you typed, and for its refusal', () => {
    expect(opened([started('t1', 'chat'), delta('t1')])).toEqual([false, true]);
    expect(opened([started('t1', 'command'), error('t1')])).toEqual([false, true]);
  });

  it('leaves it folded for the daemon’s news, all the way through its turn — and forgets the turn after', () => {
    expect(opened([started('n1', 'event'), delta('n1'), delta('n1'), done('n1')])).toEqual([false, false, false, false]);
    expect(opened([started('n1', 'event'), error('n1'), started('n1', 'chat'), delta('n1')])).toEqual([false, false, false, true]);
  });

  it('leaves it folded for a note of the client’s own, and for another repo’s turn', () => {
    expect(opened([{ type: 'local.note', text: 'a chord that reached nothing' }])).toEqual([false]);
    expect(opened([started('t1', 'chat'), delta('t1')], false)).toEqual([false, false]);
  });

  it('leaves it folded for a quiet command whose answer went to the corner, but opens for its refusal, which is kept', () => {
    expect(opened([started('q1', 'command', '/merge 2'), delta('q1')])).toEqual([false, false]);
    expect(opened([started('q1', 'command', '/merge 2'), error('q1')])).toEqual([false, true]);
  });
});

describe('history never opens it', () => {
  /** The session's own use: a folded worker tab, events arriving, and whether each one opened the chat. */
  const session = () => {
    let screen = initial('fake:model');
    const ui = { ...keyContext().ui, cockpit: { ...emptyCockpit, dockCollapsed: true } };
    const patch = unfolding(() => ({ screen, ui }));
    return (a: ClientAction, o: { readonly replayed?: boolean } = {}): boolean => {
      const opened = patch(a, o).ui !== undefined;
      screen = reduceClient(screen, a);
      return opened;
    };
  };

  it('reads an old answer to an old line back without opening the chat', () => {
    const see = session();
    expect([see(started('old', 'chat'), { replayed: true }), see(delta('old'), { replayed: true })]).toEqual([false, false]);
    // …and a line typed now still opens it when its answer lands.
    expect([see(started('now', 'chat')), see(delta('now'))]).toEqual([false, true]);
  });

  it('still learns from history: a news turn open at connect stays news when it goes on live', () => {
    const see = session();
    see(started('n1', 'event'), { replayed: true });
    expect(see(delta('n1'))).toBe(false);
  });
});

describe('a room you are in', () => {
  it('is never folded open under you by an answer — it waits in the chat for ^Q (the review, 2026-10-01)', () => {
    let screen = initial('fake:model');
    const ui = { ...keyContext().ui, focus: 'pty' as const, attached: '110', cockpit: { ...emptyCockpit, dockCollapsed: true } };
    const patch = unfolding(() => ({ screen, ui }));
    const see = (a: ClientAction): boolean => {
      const opened = patch(a).ui !== undefined;
      screen = reduceClient(screen, a);
      return opened;
    };
    expect([see(started('phone', 'chat')), see(delta('phone'))]).toEqual([false, false]);
  });
});
