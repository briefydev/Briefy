// The speed plan's principle 5 (2026-10-27): a phase over its budget was found by a person reading the store hours later.
// Every landing reads its piece's phases; a phase over on three landed pieces files one task for its cause.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordedHarness } from './fixture.js';
import { watchPhases } from './phase-watch.js';
import { flakyOf } from './steady.js';
import { saidTimedOut } from './verify-scope.js';

const MINUTE = 60_000;
const T0 = Date.parse('2026-10-28T12:00:00Z');

type Said = { readonly ok: boolean; readonly evidence: string };

/** One task filed, its checks run for `checkMinutes`, then merged — a landed piece of work of its own. `test`: what its
 *  test check said. */
const landed = (h: ReturnType<typeof recordedHarness>, at: number, checkMinutes: number, test: Said = { ok: true, evidence: '' }): string => {
  const filed = h.store.addTask('add a thing', 'implement');
  if (!filed.ok) throw new Error('not filed');
  const id = filed.value;
  vi.setSystemTime(at);
  h.bus.emit({ type: 'task.verifying', taskId: id, checks: ['test'] });
  vi.setSystemTime(at + checkMinutes * MINUTE);
  h.bus.emit({ type: 'task.verified', taskId: id, passed: true, checks: [{ name: 'test', ...test, rule: '' }] });
  h.bus.emit({ type: 'task.merged', taskId: id, branch: `feat/${id}`, files: [], auto: false });
  return id;
};

/** A watch on a fresh store, on a fake clock, with the lines it filed. */
const watching = (): { readonly h: ReturnType<typeof recordedHarness>; readonly filed: string[]; readonly watch: ReturnType<typeof watchPhases> } => {
  vi.useFakeTimers();
  const h = recordedHarness();
  const filed: string[] = [];
  return { h, filed, watch: watchPhases({ store: h.store, bus: h.bus, repo: '', file: (line) => { filed.push(line); return Promise.resolve('→ implement #9'); } }) };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('a phase over its budget on landed work', () => {
  it('files one task for its cause on the third landed piece over it, with each piece’s evidence, and never twice', () => {
    const { h, filed, watch } = watching();
    // Runs before the budgets were watched — the day their fixes went live — count for nothing.
    landed(h, T0 - 24 * 60 * MINUTE, 9);
    const ids = [landed(h, T0, 4), landed(h, T0 + 10 * MINUTE, 2), landed(h, T0 + 20 * MINUTE, 5)];
    expect(filed).toEqual([]);
    ids.push(landed(h, T0 + 30 * MINUTE, 6));
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatch(/^One task\. Find and fix the root cause \(root-cause:[0-9a-f]{8}\) of a phase over its budget on 3 landed pieces of work: task checks ran over 3 min\./u);
    for (const [id, took] of [[ids[0], '4.0'], [ids[2], '5.0'], [ids[3], '6.0']]) expect(filed[0]).toContain(`#${id ?? ''} (of ${id ?? ''}): ${took ?? ''} min`);
    expect(filed[0]).not.toContain(`#${ids[1] ?? ''} `);
    // A fifth piece over it files nothing more this week, nor does a restart once the cause's task is filed.
    landed(h, T0 + 40 * MINUTE, 7);
    watch.stop();
    h.store.addTask(filed[0] ?? '', 'implement');
    const restarted = watchPhases({ store: h.store, bus: h.bus, repo: '', file: (line) => { filed.push(line); return Promise.resolve('ok'); } });
    landed(h, T0 + 50 * MINUTE, 8);
    expect(filed).toHaveLength(1);
    restarted.stop();
  });

  // #2406, #2412 and #2500 (2026-10-28) each landed green: a case ran past vitest's 20 s under load and passed again, and
  // the steady warning quoting `Test timed out in 20000ms` was counted as their test check timing out.
  it('counts a test check killed at its cap, never a passing one that quotes a case’s own timeout', () => {
    const { h, filed, watch } = watching();
    const red = { name: 'test', ok: false, evidence: ' FAIL  src/a.test.ts > a\nError: Test timed out in 20000ms.' };
    const recovered = flakyOf(red, { name: 'test', ok: true, evidence: 'Tests  4 passed (4)' });
    const green = [0, 1, 2].map((n) => landed(h, T0 + n * 10 * MINUTE, 1, recovered));
    expect(filed).toEqual([]);
    const killed = saidTimedOut({ name: 'test', ok: false, timedOut: true, evidence: 'killed at 300 s' });
    const wider = { ok: true, evidence: 'warning: timed out, not failed — the related pass ran past the rest of the check’s time; the first pass held:\nTests  4 passed (4)' };
    const cut = [killed, wider, killed].map((said, n) => landed(h, T0 + (40 + n * 10) * MINUTE, 1, said));
    expect(filed).toHaveLength(1);
    expect(filed[0]).toContain('a test check timed out');
    for (const id of cut) expect(filed[0]).toContain(`#${id} (of ${id}): timed out`);
    for (const id of green) expect(filed[0]).not.toContain(`#${id} `);
    watch.stop();
  });
});
