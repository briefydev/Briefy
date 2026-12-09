// A waiting row's typed wait, read off the kept row (E4): what the board row, its `task.row` and `/status` carry beside
// the words — the same after a restart as before one, since the row is what a restart keeps.
import { describe, expect, it } from 'vitest';
import { heldLine, queuedLine } from '../core/limits.js';
import { waitsSaid, type Wait } from '../core/wait.js';
import { afterRow } from '../core/words.js';
import { pausedOutcome } from './legs.js';
import { heldByTheDay } from './park.js';
import { cardsOf, rowWait } from './row-wait.js';

const row = (state: string, lastAction: string, o: { readonly summary?: string; readonly dependsOn?: string; readonly landed?: string } = {}) => ({ id: '9', state, lastAction, summary: o.summary ?? '', dependsOn: o.dependsOn ?? null, landed: o.landed ?? null });
const slot = queuedLine({ here: { running: 1, limit: 4 }, all: { taken: 4, limit: 4 }, place: 2, holds: 8 });
const repo = queuedLine({ here: { running: 2, limit: 2 }, all: { taken: 2, limit: 4 }, place: 1, holds: 8 });
const memory = queuedLine({ here: { running: 1, limit: 4 }, all: { taken: 1, limit: 4 }, place: 1, holds: 8, blocked: 'memory' });

describe('a waiting row says what holds it and what lifts it', () => {
  it.each([
    ['a slot', row('queued', slot), { kind: 'capacity', on: 'slot', wake: 'wip.changed' }],
    ['the repo’s own cap', row('queued', repo), { kind: 'capacity', on: 'repo', wake: 'wip.changed' }],
    ['memory', row('queued', memory), { kind: 'capacity', on: 'memory', wake: 'wip.changed' }],
    ['a vendor’s window', row('queued', 'quota: waiting 4 min'), { kind: 'quota', on: '', wake: 'clock' }],
    ['a stalled vendor', row('running', 'vendor: waiting for model-a — can’t connect; resumes from its checkout in a fresh session'), { kind: 'vendor', on: 'model-a', wake: 'clock' }],
    ['the tasks it builds on', row('queued', afterRow(['131', '132'])), { kind: 'dependency', on: '131,132', wake: 'task.merged' }],
    ['a failed predecessor', row('blocked', '', { dependsOn: '["7"]' }), { kind: 'dependency', on: '7', wake: 'task.merged' }],
    ['a paused goal', row('queued', heldLine('goal g3 paused')), { kind: 'held', on: '', wake: 'task.resumed' }],
    ['your pause', row('paused', '', { summary: pausedOutcome('by you') }), { kind: 'held', on: '', wake: 'task.resumed' }],
    ['the day’s ceiling', row('paused', '', { summary: pausedOutcome(heldByTheDay('$9 spent today', 'spend up to $10 a day')) }), { kind: 'quota', on: 'day', wake: 'task.resumed' }],
    ['the merge queue’s full run', row('done', '', { landed: 'abc123' }), { kind: 'evidence', on: 'queue/task-9', wake: 'task.merged' }],
  ] as const)('%s', (_, r, want) => {
    expect(rowWait(r)).toEqual(want);
  });

  it('waits on your card where one is open on it, whatever else would hold it, and never once it is over', () => {
    const cards = cardsOf([{ questionId: 'q1', taskId: '9' }, { questionId: 'q2' }, { questionId: 'q3', taskId: '' }]);
    const card: Wait = { kind: 'card', on: 'q1', wake: 'question.answered' };
    expect([rowWait(row('running', ''), cards), rowWait(row('queued', slot), cards), rowWait(row('done', '', { landed: 'abc123' }), cards)]).toEqual([card, card, card]);
    expect([rowWait(row('merged', ''), cards), rowWait(row('failed', ''), cards), rowWait({ ...row('running', ''), id: '10' }, cards)]).toEqual([undefined, undefined, undefined]);
    expect(waitsSaid([card])).toBe('waiting · 1 card (you answer)');
  });

  it('says nothing of a row on its way to a worker, running, or done', () => {
    expect([rowWait(row('queued', 'starting')), rowWait(row('queued', '')), rowWait(row('running', slot)), rowWait(row('done', ''))]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('counts the waits by kind for /status, each with what lifts it', () => {
    const waits = [row('queued', slot), row('queued', memory), row('queued', afterRow(['4'])), row('paused', '', { summary: pausedOutcome('by you') })].flatMap((r) => rowWait(r) ?? []);
    expect([waitsSaid(waits), waitsSaid([])]).toEqual(['waiting · 2 capacity (a slot frees) · 1 dependency (the tasks they build on land) · 1 held (you /resume)', '']);
  });
});
