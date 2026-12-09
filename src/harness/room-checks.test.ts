import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { createAsker } from './ask.js';
import { checksRan, draftOf, quietChecks, type QuietRoom } from './room-checks.js';
import type { Turn } from './room-ledger.js';
import type { Check } from './verify.js';

const turn = (n: number): Turn => ({ n, asked: `turn ${String(n)}`, at: 0, before: 'b', after: 'a', endedAt: 1, said: '', undone: null });
const red: Check = { name: 'test', ok: false, evidence: 'expected 2, got 3' };
const green: Check = { name: 'test', ok: true, evidence: 'ok' };

/** Quiet checks on a stand-in: what the row was told, what ran, and a run that finishes when the test says. */
const standIn = (o: { readonly changed?: boolean } = {}) => {
  const words: string[] = [];
  const ran: { readonly n: number; readonly failed: readonly string[] }[] = [];
  const pending: ((checks: readonly Check[]) => void)[] = [];
  const quiet = quietChecks({
    changed: () => Promise.resolve(o.changed ?? true),
    run: () =>
      new Promise((resolve) => {
        pending.push(resolve);
      }),
    told: () => {
      words.push(quiet.word());
    },
    ran: (n, failed) => ran.push({ n, failed: failed.map((c) => c.name) }),
  });
  const finish = async (checks: readonly Check[]): Promise<void> => {
    await Promise.resolve();
    pending.shift()?.(checks);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { quiet, words, ran, finish };
};

describe('quiet checks after a room’s turn (rooms task row 6)', () => {
  it('run when a turn that changed a file ends, and tell the row running, then ✓ or ✗ with the check’s name', async () => {
    const s = standIn();
    s.quiet.after(turn(1));
    await s.finish([red]);
    expect(s.words).toEqual(['checks running', 'checks ✗ test']);
    expect(s.ran).toEqual([{ n: 1, failed: ['test'] }]);
    s.quiet.after(turn(2));
    await s.finish([green]);
    expect(s.words.at(-1)).toBe('checks ✓');
    expect(s.ran.at(-1)).toEqual({ n: 2, failed: [] });
  });

  it('say nothing of a run a newer turn overtook, and nothing for a turn that only talked', async () => {
    const s = standIn();
    s.quiet.after(turn(1));
    await Promise.resolve();
    s.quiet.began();
    await s.finish([red]);
    expect(s.ran).toEqual([]);
    expect(s.quiet.word()).toBe('');
    const talked = standIn({ changed: false });
    talked.quiet.after(turn(1));
    await talked.finish([red]);
    expect(talked.words).toEqual([]);
  });

  it('draft what failed and how for the agent — the last lines of each check, and what to do', () => {
    const long: Check = { name: 'lint', ok: false, evidence: Array.from({ length: 30 }, (_, i) => `line ${String(i)}`).join('\n') };
    const draft = draftOf([red, long]);
    // The ask is one line, typed as yours; the evidence goes under it as a paste — a paste alone a CLI reads as data.
    expect(draft.ask).toBe("The repo's checks failed after your last turn (test, lint) — fix it so they pass. What they said:");
    expect(draft.evidence).toContain('test:\nexpected 2, got 3');
    expect(draft.evidence).toContain('line 29');
    expect(draft.evidence).not.toContain('line 17\n');
  });
});

describe('a failed-checks card (row 53)', () => {
  /** A room no draft is ever put into: only the card and its withdrawal are under test. */
  const room = (asker: QuietRoom['asker']): QuietRoom => ({ taskId: '7', asker, lease: () => null, base: () => '', resting: () => false, closed: () => false, told: () => undefined, say: () => undefined });

  // It went up under no key `withdraw` matches, so a card for turn 3's failure stood while turn 4 passed.
  it('comes down when the next run of the checks passes, and is replaced when it fails again', async () => {
    const asker = createAsker(createBus());
    const r = room(asker);
    checksRan(r, 3, [red]);
    await Promise.resolve();
    expect(asker.pending().map((q) => q.text.split('\n')[0])).toEqual(["#7's checks failed after turn 3"]);
    checksRan(r, 4, [red]);
    await Promise.resolve();
    expect(asker.pending().map((q) => q.text.split('\n')[0])).toEqual(["#7's checks failed after turn 4"]);
    checksRan(r, 5, []);
    expect(asker.pending()).toEqual([]);
  });
});
