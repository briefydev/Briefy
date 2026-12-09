// What a test counts of the threads (`thread-hub.ts`): every question put to one, by its kind (`t`) — what a test mocks
// the hub with (`vi.mock('…/thread-hub.js', …)`) to see that asks which meet share one read, or which one was dropped.
import type * as Hub from './thread-hub.js';

export const threadAsksCounted = async (load: () => Promise<typeof Hub>, asked: Map<string, number>): Promise<typeof Hub> => {
  const real = await load();
  const askThread: typeof real.askThread = (hub, question, limit) => real.askThread(hub, (k, send) => {
    const q = question(k, send);
    const t = typeof q === 'object' && q !== null && 't' in q ? String(q.t) : '';
    asked.set(t, (asked.get(t) ?? 0) + 1);
    return q;
  }, limit);
  return { ...real, askThread };
};
