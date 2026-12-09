// The adapter's half of a park (P15) and the vendor's cancel (2026-10-01): a call the vendor stopped waiting on takes
// its card down, but a park closes the session under every call it holds — the client aborts each one — and those
// cards are the park's, answered into the resume. A question's card the same as a permission's (row 41).
import { describe, expect, it } from 'vitest';
import { cuttable } from './parking.js';

/** The two channels a park cuts. */
type Channel = 'onPermission' | 'onAsk';

/** One worker waiting on one card through `channel`, as a park cuts it: the vendor's abort for the call, and the signal
 *  the card was handed. */
const waiting = (channel: Channel): { readonly held: ReturnType<typeof cuttable>; readonly vendor: AbortController; readonly handed: () => AbortSignal | undefined } => {
  let handed: AbortSignal | undefined;
  const hand = (signal: AbortSignal | undefined): Promise<never> => {
    handed = signal;
    return new Promise(() => undefined);
  };
  const held = cuttable({ onPermission: (_req, signal) => hand(signal), onAsk: (_question, _options, signal) => hand(signal) });
  const vendor = new AbortController();
  if (channel === 'onPermission') void held.onPermission({ tool: 'Write', input: { file_path: 'notes.md' }, what: 'Write notes.md', blastRadius: 'the worktree', reversible: true }, vendor.signal);
  else void held.onAsk('which limiter?', ['shared', 'per-route'], vendor.signal);
  return { held, vendor, handed: () => handed };
};

describe.each<Channel>(['onPermission', 'onAsk'])('the vendor’s cancel, on the way to the card (%s)', (channel) => {
  it('is passed on while the worker waits', () => {
    const w = waiting(channel);
    expect(w.handed()?.aborted).toBe(false);
    w.vendor.abort();
    expect(w.handed()?.aborted).toBe(true);
  });

  it('is never passed on once a park has cut the call: that card waits for the resume', () => {
    const w = waiting(channel);
    w.held.cut();
    w.vendor.abort();
    expect(w.handed()?.aborted).toBe(false);
  });
});
