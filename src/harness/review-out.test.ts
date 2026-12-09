// Whether a finished row's review is still out, as `board.list` says it and a wait reads it (`clients/wait.ts`).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { boardResult } from '../core/rpc.js';
import type { TaskPatch } from '../memory/store-tasks.js';
import { boardHandlers } from './board-list.js';
import { bootHarness, filedTask, recording } from './fixture.js';
import { rowAgain } from './row-news.js';

const REPO = '/r';
/** Past the longest silence a review is waited on (`review-out.ts`, one hour). */
const LONG_MS = 3_700_000;
afterEach(() => { vi.useRealTimers(); });

type Held = { readonly flying?: boolean; readonly card?: boolean; readonly lastAction?: string; readonly state?: 'running' | 'done'; readonly after?: number };
/** Whether the board says task 1's review is out, with this review row of it and this held by the daemon. */
const out = async (review: TaskPatch | null, o: Held = {}): Promise<boolean> => {
  const h = bootHarness();
  const id = filedTask(h, 'add the line', { repo: REPO, state: o.state ?? 'done', lastAction: o.lastAction ?? '' });
  const reader = review === null ? '' : filedTask(h, 'review it', { repo: REPO, reviewOf: id, mode: 'review', ...review });
  if (o.after !== undefined) vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + o.after });
  const pending = () => (o.card === true ? [{ questionId: 'q1', text: 'allow it?', options: [], taskId: reader }] : []);
  const list = new Map(boardHandlers(h.store, REPO, undefined, { pending, reviewing: (taskId) => o.flying === true && taskId === id })).get('board.list');
  const listed = await list?.(undefined);
  const rows = boardResult.parse(listed?.ok === true ? listed.value : null);
  h.store.close();
  expect(rows.filter((r) => r.id !== id && r.reviewing === true)).toEqual([]);
  return rows.find((r) => r.id === id)?.reviewing === true;
};

describe('a finished row says its review is out', () => {
  it.each([
    ['while this daemon makes it', null, { flying: true }],
    ['while its review row runs', { state: 'running' }, {}],
    ['while its review row waits its turn', { state: 'queued' }, {}],
    ['while its findings go back into its session', null, { lastAction: 'review feedback pending for task #1 — continuing in its saved session' }],
  ] as const)('%s', async (_how, review, held) => {
    expect(await out(review, held)).toBe(true);
  });

  it.each([
    ['none is due', null, {}],
    ['its review row is over', { state: 'failed' }, {}],
    ['its review waits for a /resume, the call it answers still held', { state: 'paused' }, { flying: true }],
    ['its review waits on a card', { state: 'running' }, { card: true, flying: true }],
    ['its review never left the queue, and only a /resume starts it', { state: 'queued', lastAction: 'waiting — /resume 2 starts it' }, {}],
    ['nothing has moved for an hour', { state: 'running' }, { after: LONG_MS }],
    ['the call was lost an hour ago', null, { flying: true, after: LONG_MS }],
    ['it is at work again', null, { state: 'running', flying: true }],
  ] as const)('but not when %s', async (_how, review, held) => {
    expect(await out(review, held)).toBe(false);
  });

  it('and says its row again once the review lets go, though nothing on it changed', () => {
    const h = bootHarness();
    const { bus, seen } = recording();
    const id = filedTask(h, 'add the line', { repo: REPO, state: 'done' });
    rowAgain(h.store, bus, id);
    rowAgain(h.store, bus, 'gone');
    expect(seen).toMatchObject([{ type: 'task.row', taskId: id, repo: REPO, row: { state: 'done', report: null } }]);
    h.store.close();
  });
});
