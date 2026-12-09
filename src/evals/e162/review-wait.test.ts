import { asStamped, type Stamped } from '../../core/events.js';
import { freshStore } from '../../harness/fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RIVAL_MS } from './arms.js';
import { reviewWait } from './arm-briefy.js';

afterEach(() => { vi.useRealTimers(); });

const MINUTE_MS = 60_000;
/** A move on the board: a verdict on task 7, the kind a review ends with. */
const move = (at: number, seq: number): Stamped =>
  asStamped({ type: 'task.reviewed', taskId: '7', reviewTaskId: '8', adapter: 'a', blockers: 0, blocking: 0, fixTaskId: '', findings: [] }, { seq, at });

/** A board with nothing live on it, and a review loop that says whether task 7's review is still being made. */
const stillBoard = () => {
  const store = freshStore();
  const asked: string[] = [];
  const said = { reviewing: true };
  const b = { store, tasks: { reviewing: (id: string): boolean => { asked.push(id); return said.reviewing; } } };
  return { b, store, asked, said };
};

describe('the runner arm waits for the review and its fixes before the run is scored', () => {
  it('is not over while a review is being made with the board still, and is charged up to the review’s last move', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const { b, store, asked, said } = stillBoard();
    try {
      const doneAt = Date.now();
      const seen: Stamped[] = [move(doneAt, 1)];
      let over = false;
      const wait = reviewWait(b, seen, { taskId: '7', doneAt }).then((r) => { over = true; return r; });
      await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
      expect(over).toBe(false);
      seen.push(move(Date.now(), 2));
      said.reviewing = false;
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      expect(await wait).toEqual({ seconds: 300, settled: true });
      expect(asked).toContain('7');
    } finally { store.close(); }
  });

  it('stops at the arm’s time with a review still being made, and says it did not settle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const { b, store } = stillBoard();
    try {
      const doneAt = Date.now();
      const wait = reviewWait(b, [move(doneAt, 1)], { taskId: '7', doneAt });
      await vi.advanceTimersByTimeAsync(RIVAL_MS + MINUTE_MS);
      expect(await wait).toEqual({ seconds: 0, settled: false });
    } finally { store.close(); }
  });
});
