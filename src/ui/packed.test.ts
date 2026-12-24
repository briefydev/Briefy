// 2026-09-25: the store packs a finished answer's words into one row (`store-events.ts packWords`), because 362 of the
// 400 events a client replays on connect were such pieces. The only thing that may not change is the screen: the
// conversation a client rebuilds from the packed stream is the one it rebuilt from the pieces — around an ack under
// a task's block, an ack streamed in pieces, tool calls between words, another task's news mid-answer, and a corner
// command's answer.
import { describe, expect, it } from 'vitest';
import { ackOf, compileIntent } from '../core/intent.js';
import { asStamped, type Stamped } from '../core/events.js';
import { REPLAYED_EVENTS } from '../core/rpc.js';
import { seedStore } from '../memory/fixture.js';
import { initial, reduce } from './state.js';

const said = 'add a health endpoint';
const intent = compileIntent(said);
const ev = (event: Record<string, unknown>, seq: number): Stamped => asStamped(event, { seq, repo: '/r' });

const HISTORY: readonly Stamped[] = [
  // A delegation: the block, words, the ack the block already says (dropped by the client), more words.
  ev({ type: 'turn.started', turnId: 't1', kind: 'task', input: said }, 1),
  ev({ type: 'task.created', taskId: '1', brief: said, compiled: { task: intent.task, constraints: [...intent.constraints], doneWhen: [...intent.doneWhen], mode: intent.mode } }, 2),
  ev({ type: 'turn.delta', turnId: 't1', text: 'Filing ' }, 3),
  ev({ type: 'turn.delta', turnId: 't1', text: 'it.' }, 4),
  ev({ type: 'turn.delta', turnId: 't1', text: ackOf(intent, { said, id: '1' }) }, 5),
  ev({ type: 'turn.delta', turnId: 't1', text: ' Watch ' }, 6),
  ev({ type: 'turn.delta', turnId: 't1', text: 'the pane.' }, 7),
  ev({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2 }, 8),
  // A chat answer with a call in the middle, and another task's news landing between two of its pieces.
  ev({ type: 'turn.started', turnId: 't2', kind: 'chat', input: 'what is running' }, 9),
  ev({ type: 'turn.delta', turnId: 't2', text: 'Let me ' }, 10),
  ev({ type: 'turn.delta', turnId: 't2', text: 'look.' }, 11),
  ev({ type: 'tool.called', turnId: 't2', callId: 'k1', name: 'board', input: {} }, 12),
  ev({ type: 'tool.result', turnId: 't2', callId: 'k1', name: 'board', output: { rows: 1 }, ms: 3 }, 13),
  ev({ type: 'turn.delta', turnId: 't2', text: 'One task ' }, 14),
  ev({ type: 'task.started', taskId: '1', workerId: 'w-1', adapter: 'codex', cwd: '/r', rulesHash: '', cardHash: '', reason: '', light: false }, 15),
  ev({ type: 'turn.delta', turnId: 't2', text: 'is ' }, 16),
  ev({ type: 'turn.delta', turnId: 't2', text: 'running.' }, 17),
  ev({ type: 'turn.done', turnId: 't2', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2 }, 18),
  // An ack that streamed in pieces (the owner's #84): `→` and ` implement…` are each shown, so their join must be too.
  ev({ type: 'turn.started', turnId: 't4', kind: 'task', input: said }, 23),
  ev({ type: 'task.created', taskId: '2', brief: said, compiled: { task: intent.task, constraints: [...intent.constraints], doneWhen: [...intent.doneWhen], mode: intent.mode } }, 24),
  ev({ type: 'turn.delta', turnId: 't4', text: '→' }, 25),
  ev({ type: 'turn.delta', turnId: 't4', text: ' implement #2 · ' }, 26),
  ev({ type: 'turn.delta', turnId: 't4', text: 'done when: it answers' }, 27),
  ev({ type: 'turn.done', turnId: 't4', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2 }, 28),
  // A command the corner answers: its line and its words join the conversation, packed or not.
  ev({ type: 'turn.started', turnId: 't3', kind: 'command', input: '/merge 1' }, 29),
  ev({ type: 'turn.delta', turnId: 't3', text: 'merged ' }, 30),
  ev({ type: 'turn.delta', turnId: 't3', text: '#1' }, 31),
  ev({ type: 'turn.done', turnId: 't3', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 1 }, 32),
];

const screenOf = (events: readonly Stamped[]): ReturnType<typeof initial>['lines'] => events.reduce(reduce, initial('m')).lines;

describe('a packed answer', () => {
  it('rebuilds the same conversation as its pieces did, in fewer rows', () => {
    const store = seedStore([]);
    for (const e of HISTORY) store.appendEvent(e);
    const before = store.recent(REPLAYED_EVENTS, 1000);
    if (!before.ok) throw before.error;
    expect(screenOf(before.value)).toEqual(screenOf(HISTORY));
    store.packWords();
    const after = store.recent(REPLAYED_EVENTS, 1000);
    if (!after.ok) throw after.error;
    expect(after.value.length).toBeLessThan(before.value.length);
    expect(screenOf(after.value)).toEqual(screenOf(before.value));
    store.close();
  });
});
