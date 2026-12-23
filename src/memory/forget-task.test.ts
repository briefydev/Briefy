// Task row 76: a task's work taken back — `/drop`, an undone merge — puts back what its decisions had corrected, as it
// was. Before it, undoing #N left no decision at all where the one #N corrected had stood.
import { describe, expect, it, vi } from 'vitest';
import type { EventBus, Stamped } from '../core/events.js';
import { freshStore, recording } from '../harness/fixture.js';
import { createCurator } from './curator.js';
import { forgetTaught, putBackLine } from './forget-task.js';
import type { Store } from './store.js';
import { creditUndone, tookBack } from './undo-credit.js';

const REPO = '/r';
const SAID = 'auth tokens are kept in redis so every api server can read the same session';
const CORRECTED = 'auth tokens are no longer kept in redis so every api server can read the same session';
const WHY = 'sessions must survive a restart';

/** A store whose bus is kept, as the daemon's is (`keep-log.ts`): the log is what a put-back reads. */
const kept = (): { readonly store: Store; readonly bus: EventBus; readonly seen: readonly Stamped[] } => {
  const store = freshStore();
  const { bus, seen } = recording();
  bus.subscribe((e) => void store.appendEvent(e));
  return { store, bus, seen };
};

/** `over`: the decision this one corrects, by its words. */
const decide = (k: { readonly store: Store; readonly bus: EventBus }, text: string, task: string, over?: string): number => {
  const rows = k.store.byKind('decision', REPO);
  const old = rows.ok ? rows.value.find((m) => m.text === over) : undefined;
  const r = createCurator(k.store, k.bus, REPO).propose({ text, why: WHY, kind: 'decision', source: `task:${task}`, provenance: 'worker', ...(old === undefined ? {} : { replaces: old.id }) });
  if (!r.ok) throw new Error(r.error);
  return r.value.id;
};

const decisions = (store: Store): readonly { readonly text: string; readonly source: string; readonly at: number; readonly expiresAt: number | null; readonly repo: string | null }[] => {
  const r = store.byKind('decision', REPO);
  return r.ok ? r.value.map((m) => ({ text: m.text, source: m.source, at: m.at, expiresAt: m.expiresAt, repo: m.repo })) : [];
};

/** Task 1 decided; task 2 corrected it, and the correction took its row. */
const corrected = (): ReturnType<typeof kept> => {
  const k = kept();
  decide(k, SAID, '1');
  decide(k, CORRECTED, '2', SAID);
  return k;
};

describe('what a taken-back task corrected comes back', () => {
  it('an undone merge puts back the decision it had replaced, as it was', () => {
    const { store, bus, seen } = kept();
    decide({ store, bus }, SAID, '1');
    const [before] = decisions(store);
    decide({ store, bus }, CORRECTED, '2', SAID);
    expect(decisions(store).map((d) => d.text)).toEqual([CORRECTED]);
    const settled = creditUndone(store, bus, '2', { repo: REPO, now: Date.now() });
    expect(settled).toEqual({ forgot: 1, back: 1, disputed: 0 });
    expect(decisions(store)).toEqual([before]);
    expect(tookBack(settled)).toBe(' · took back 1 decision it made · put back the decision it had replaced');
    expect(seen.filter((e) => e.type === 'memory.written' && e.back).map((e) => (e.type === 'memory.written' ? [e.text, e.source] : []))).toEqual([[SAID, 'task:1']]);
  });

  it('/drop puts it back the same way', () => {
    const { store, bus } = corrected();
    expect(forgetTaught({ store, bus }, '2')).toEqual({ forgot: 1, back: 1 });
    expect(decisions(store).map((d) => d.text)).toEqual([SAID]);
  });

  it('puts back only the step taken back: undoing the last of three corrections leaves the middle one', () => {
    const { store, bus } = corrected();
    decide({ store, bus }, `${CORRECTED} again`, '3', CORRECTED);
    expect(forgetTaught({ store, bus }, '3')).toEqual({ forgot: 1, back: 1 });
    expect(decisions(store).map((d) => d.text)).toEqual([CORRECTED]);
    // …and the task whose row went first stays gone: its decision was corrected by work that still stands.
    expect(forgetTaught({ store, bus }, '1')).toEqual({ forgot: 0, back: 0 });
  });

  it('never puts back the task’s own earlier word, one that ran out, or one a later row already says', () => {
    const own = kept();
    decide(own, SAID, '2');
    decide(own, CORRECTED, '2', SAID);
    expect(forgetTaught(own, '2')).toEqual({ forgot: 1, back: 0 });
    expect(decisions(own.store)).toEqual([]);

    const ran = kept();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      decide(ran, SAID, '1');
      ran.store.setExpiry(decide(ran, CORRECTED, '2', SAID), null);
      vi.setSystemTime(Date.now() + 15 * 86_400_000);
      expect(forgetTaught(ran, '2')).toEqual({ forgot: 1, back: 0 });
    } finally {
      vi.useRealTimers();
    }

    const again = corrected();
    again.store.insertMemory({ text: SAID, kind: 'decision', source: 'you', why: WHY, repo: REPO });
    expect(forgetTaught(again, '2')).toEqual({ forgot: 1, back: 0 });
  });

  it('says nothing where nothing came back', () => {
    expect(putBackLine(0)).toBe('');
    expect(putBackLine(2)).toBe('put back the 2 decisions it had replaced');
  });
});

