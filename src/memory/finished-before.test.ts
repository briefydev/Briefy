// Finished work a start leaves where it is: each row said once with what `/merge` would meet. The answer reads git, so
// rows are asked one at a time, and a row that changed while its answer was read keeps its newer word.
import { describe, expect, it } from 'vitest';
import { valuesOf } from '../core/result.js';
import { finishedBefore, finishedBeforeNews } from '../core/words.js';
import { filedTask, freshStore, keepingIn, settled } from '../harness/fixture.js';
import { sayFinishedLeft } from './finished-before.js';
import type { Store } from './store.js';

const REPO = '/repo';

/** `n` done rows of the repo whose review is over, and the bus that keeps their events. */
const finished = (n: number): { readonly store: Store; readonly bus: ReturnType<typeof keepingIn>; readonly ids: readonly string[] } => {
  const store = freshStore(), bus = keepingIn(store);
  const ids = Array.from({ length: n }, () => filedTask({ store }, 'finished work', { state: 'done', repo: REPO }));
  for (const taskId of ids) bus.emit({ type: 'task.reviewed', taskId, reviewTaskId: '', adapter: 'one call', blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
  return { store, bus, ids };
};
/** Every alert said: the rows' own, then the news. */
const alerts = (store: Store): readonly (readonly string[])[] =>
  valuesOf(store.recent(['task.alert'], 50)).flatMap((e) => (e.type === 'task.alert' ? [[e.taskId, e.detail]] : []));

describe('finished work a start leaves', () => {
  it('asks what /merge would meet one row at a time', async () => {
    const { store, bus, ids } = finished(3);
    let open = 0, most = 0;
    const ahead = async (): Promise<string> => { open += 1; most = Math.max(most, open); await settled(); open -= 1; return ''; };
    await sayFinishedLeft({ store, bus }, { repo: REPO, waits: () => false, ahead, on: () => true });
    expect([most, alerts(store).length]).toEqual([1, ids.length + 1]);
  });

  it('says no row that changed while its answer was read, and counts only the rows said', async () => {
    const { store, bus, ids: [merged = '', other = ''] } = finished(2);
    const ahead = (id: string): Promise<string> => {
      if (id === merged) store.updateTask(merged, { state: 'merged' });
      return Promise.resolve(id === other ? 'it conflicts with main in a.txt' : '');
    };
    await sayFinishedLeft({ store, bus }, { repo: REPO, waits: () => false, ahead, on: () => true });
    expect(alerts(store)).toEqual([[other, finishedBefore(other, 'it conflicts with main in a.txt')], ['', finishedBeforeNews([other], 1)]]);
  });

  it('says nothing once the dial left full-auto while the answers were read', async () => {
    const { store, bus } = finished(2);
    await sayFinishedLeft({ store, bus }, { repo: REPO, waits: () => false, ahead: () => Promise.resolve(''), on: () => false });
    expect(alerts(store)).toEqual([]);
  });
});
