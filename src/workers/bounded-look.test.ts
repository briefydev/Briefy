import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boundedLook } from './bounded-look.js';

/** The processes that ask whether a folder answers: each stands until the test ends it. */
const asked = vi.hoisted((): { readonly all: { readonly close: (signal: string | null) => void }[] } => ({ all: [] }));
vi.mock('node:child_process', async (real) => ({
  ...await real<typeof import('node:child_process')>(),
  spawn: () => {
    const child = new EventEmitter();
    asked.all.push({ close: (signal) => { child.emit('close', signal === null ? 0 : null, signal); } });
    return child;
  },
}));

const HOME = '/home/of/no/one', TOLD = 'it did not answer';
/** A look whose every beginning is left for the test to end. */
const held = () => {
  const begun: PromiseWithResolvers<string>[] = [];
  const looks = boundedLook<string>('a folder', () => 'without it', TOLD);
  const look = (): Promise<void> => looks.look(HOME, () => { const one = Promise.withResolvers<string>(); begun.push(one); return one.promise; }, () => []);
  /** The process asking now ends, by `signal` or with an answer, and `then` have begun. */
  const answered = async (nth: number, signal: string | null, then: number): Promise<void> => {
    await vi.waitFor(() => { expect(asked.all).toHaveLength(nth); });
    asked.all[nth - 1]?.close(signal);
    await vi.waitFor(() => { expect(begun).toHaveLength(then); });
  };
  return { begun, looks, look, answered };
};

beforeEach(() => { vi.spyOn(process.stderr, 'write').mockReturnValue(true); });
afterEach(() => { asked.all.length = 0; vi.restoreAllMocks(); });

describe('a look at a folder that may never answer', () => {
  it('asks with one process at a time, though that one outlives its limit, and asks again once it is gone', async () => {
    const { begun, looks, look, answered } = held();
    await look();
    await Promise.all([look(), look()]);
    expect([begun.length, asked.all.length, looks.said(HOME)]).toEqual([1, 1, TOLD]);
    // Asked while the folder was stuck and ended by the limit at last: its no is not the answer to a look begun since.
    const next = look();
    await answered(1, 'SIGKILL', 1);
    await answered(2, null, 2);
    begun[1]?.resolve('new');
    await next;
    // All who waited on that answer share the one look it began.
    expect([looks.last(HOME), looks.said(HOME), asked.all.length, begun.length]).toEqual(['new', '', 2, 2]);
  });

  it('keeps what a newer look found where an older one ends after it', async () => {
    const { begun, looks, look, answered } = held();
    await look();
    const next = look();
    await answered(1, null, 2);
    begun[1]?.resolve('new');
    await next;
    begun[0]?.resolve('old');
    await new Promise((resolve) => { setImmediate(resolve); });
    // A third begins at once only where none is left going: the older one has ended.
    const last = look();
    expect([begun.length, looks.last(HOME), looks.said(HOME)]).toEqual([3, 'new', '']);
    begun[2]?.resolve('newest');
    await last;
    expect(looks.last(HOME)).toBe('newest');
  });
});
