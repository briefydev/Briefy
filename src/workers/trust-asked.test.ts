// What waits while a session's CLI asks the user about trust, and when it goes on.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrustSaid } from './own-start.js';
import { NOT_HEARD, TEXT_KEPT, TEXT_TYPED, TEXT_UNSENT, trustAsked } from './trust-asked.js';

const LONG_MS = 60_000, LATE_MS = 30_000;
const asked = ({ types = true, begins = 'asks', opens = true, ...o }: { readonly types?: boolean; readonly opens?: boolean; readonly begins?: TrustSaid; readonly answers?: boolean; readonly unheard?: boolean } = {}) => {
  // A second session keeps the clock of the first, and its timers.
  if (!vi.isFakeTimers()) vi.useFakeTimers();
  const record: { said: TrustSaid } = { said: begins }, rows: string[] = [], drafts: string[] = [];
  const waits = trustAsked({ ...o, waitMs: LATE_MS, said: () => record.said, say: (line) => { rows.push(line ?? 'as it was'); }, draft: ({ evidence, typed }) => { drafts.push(evidence); typed?.(types); return true; } });
  if (opens) waits.opened();
  return { rows, drafts, record, waits };
};
afterEach(() => { vi.useRealTimers(); });

describe('text for a session whose CLI asks about trust', () => {
  it('goes into its input line once, at the start that follows a yes, and at no other time', async () => {
    const { rows, drafts, record, waits } = asked();
    waits.keep('one'); waits.keep('two');
    waits.started();
    record.said = 'trusted';
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect([drafts, waits.undecided()]).toEqual([[], false]);
    waits.started(); waits.started();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect([drafts, rows, vi.getTimerCount()]).toEqual([['one\n\ntwo'], [TEXT_TYPED], 0]);
  });

  it.each([['goes there after a no too, which no new start follows', false, ['one'], [TEXT_TYPED]], ['goes with the next start where this one failed', true, [], []]])('%s', async (_what, failed, typed, said) => {
    const { rows, drafts, record, waits } = asked();
    waits.keep('one');
    if (failed) waits.forget();
    record.said = 'untrusted';
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect([drafts, rows, vi.getTimerCount()]).toEqual([typed, said, 0]);
  });

  it('goes there at the first start of a CLI that tells none before the answer', async () => {
    const { rows, drafts, waits } = asked({ answers: true });
    waits.keep('one');
    expect(waits.undecided()).toBe(true);
    waits.started();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect([waits.undecided(), drafts, rows]).toEqual([false, ['one'], [TEXT_TYPED]]);
  });

  it.each([['the user’s yes to trust', { answers: true, begins: 'asks' }], ['a question Briefy cannot read', { answers: true, unheard: true, begins: 'trusted' }]] as const)('is kept after %s until the program tells its start, and one row says that none was told in time', async (_what, how) => {
    const { rows, drafts, record, waits } = asked(how);
    await vi.advanceTimersByTimeAsync(how.begins === 'asks' ? 2 * LONG_MS : 0);
    expect(rows).toEqual([]);
    record.said = 'trusted';
    waits.keep('one');
    await vi.advanceTimersByTimeAsync(2 * LONG_MS);
    expect([waits.undecided(), drafts, rows]).toEqual([true, [], [`${NOT_HEARD} · ${TEXT_KEPT}`]]);
    waits.started();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect([waits.undecided(), drafts, rows.slice(1), vi.getTimerCount()]).toEqual([false, ['one'], [TEXT_TYPED], 0]);
  });

  it('has the time for its start counted from when its program is open', async () => {
    const { rows, waits } = asked({ answers: true, unheard: true, begins: 'trusted', opens: false });
    await vi.advanceTimersByTimeAsync(LONG_MS);
    expect(rows).toEqual([]);
    waits.opened();
    await vi.advanceTimersByTimeAsync(LATE_MS);
    expect(rows).toEqual([]);
    await vi.advanceTimersByTimeAsync(LATE_MS);
    expect(rows).toEqual([NOT_HEARD]);
  });

  it('leaves the row as it was once a late start is told, and no timer once the session is over', async () => {
    const late = asked({ answers: true, unheard: true, begins: 'trusted' }), over = asked({ answers: true, unheard: true, begins: 'trusted' });
    over.waits.forget();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    late.waits.started();
    expect([late.rows, over.rows, vi.getTimerCount()]).toEqual([[NOT_HEARD, 'as it was'], [], 0]);
  });

  it('is named in the row where it was not typed, or the program ended first', async () => {
    const over = asked(), untyped = asked({ types: false });
    over.waits.keep('one'); over.waits.ended(); over.waits.ended();
    untyped.waits.keep('one'); untyped.record.said = 'trusted'; untyped.waits.started();
    await vi.advanceTimersByTimeAsync(LONG_MS);
    for (const { rows, waits } of [over, untyped]) expect([rows, waits.line()]).toEqual([[`${TEXT_UNSENT}: one`], `${TEXT_UNSENT}: one`]);
    expect([over.drafts, vi.getTimerCount()]).toEqual([[], 0]);
  });
});
