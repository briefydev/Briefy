// The scale steps are gated on this histogram (design §4.1): a hold put in the wrong kind, day or cause would pass or
// fail a step on a misreading.
import { describe, expect, it } from 'vitest';
import { histogramOf } from './hold-histogram.js';

const utcDay = (at: number): string => new Date(at).toISOString().slice(0, 10);
type Said = { readonly stamp: string; readonly pid: number; readonly ms: number; readonly cpuMs: number; readonly spanMs: number; readonly running: string };
/** The line `serve.ts watchLoop` writes for one hold, opened by the stamp `core/log.ts` puts first (or none). */
const hold = (h: Said): string =>
  `${h.stamp}slow loop in the daemon (pid ${String(h.pid)}): held ${String(h.ms)}ms, over the 100ms ceiling — ${String(h.cpuMs)}ms of CPU in the ${String(h.spanMs)}ms since the tick before; running: ${h.running}`;

describe('the loop-hold histogram', () => {
  it('splits the daemons’ holds by kind, day and cause, a repo host’s apart', () => {
    const log = [
      '2026-10-19T23:59:00.000Z relay: dialing',
      hold({ stamp: '2026-10-20T10:00:00.000Z ', pid: 101, ms: 8400, cpuMs: 8300, spanMs: 8410, running: 'look edited-after' }), // CPU-bound, alone
      hold({ stamp: '2026-10-20T11:00:00.000Z ', pid: 101, ms: 200, cpuMs: 20, spanMs: 250, running: 'look edited-after, rpc board.list' }), // waiting, shared
      hold({ stamp: '2026-10-20T12:00:00.000Z ', pid: 102, ms: 300, cpuMs: 175, spanMs: 350, running: 'nothing marked' }), // mixed: another daemon's
      '2026-10-21T09:00:00.000Z slow loop in a repo host (pid 202): held 140ms, over the 100ms ceiling — 20ms of CPU in the 150ms since the tick before; running: nothing marked',
      '2026-10-21T09:00:01.000Z slow rpc repo.state: 9700ms, over the 500ms ceiling',
      hold({ stamp: '', pid: 103, ms: 150, cpuMs: 160, spanMs: 200, running: 'rpc board.list' }), // 80% of its span: CPU-bound at the edge
    ].join('\n');
    const h = histogramOf(log, utcDay);

    expect([h.from, h.to]).toEqual([Date.parse('2026-10-19T23:59:00.000Z'), Date.parse('2026-10-21T09:00:01.000Z')]);
    expect([h.all.holds, h.all.ms, h.all.kinds]).toEqual([4, 9050, { 'cpu-bound': { holds: 2, ms: 8550 }, mixed: { holds: 1, ms: 300 }, waiting: { holds: 1, ms: 200 } }]);
    expect([h.all.p50, h.all.p90, h.all.p99, h.all.max]).toEqual([200, 8400, 8400, 8400]);
    // A day the log wrote on with no hold is still a day: "no CPU-bound hold for two days" must be readable.
    expect(h.days.map((d) => [d.day, d.holds, d.kinds['cpu-bound'].holds])).toEqual([['2026-10-19', 0, 0], ['2026-10-20', 3, 1], ['2026-10-21', 0, 0], ['unstamped', 1, 1]]);
    expect(h.causes.map((c) => [c.cause, c.all.holds, c.all.ms, c.alone.holds, c.alone.ms])).toEqual([
      ['look edited-after', 2, 8600, 1, 8400],
      ['rpc board.list', 2, 350, 1, 150],
      ['nothing marked', 1, 300, 1, 300],
    ]);
    expect(h.hosts).toEqual({ holds: 1, ms: 140 });
  });
});
