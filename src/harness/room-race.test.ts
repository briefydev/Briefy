// Two CLIs on one prompt (rooms P4, task row 6): the evidence picks the winner, in order — a room stopped at its checks
// is out, then the fewest blocking findings, then the quicker, then the smaller change — and says why the other lost.
import { describe, expect, it } from 'vitest';
import { createBus, type KeptFile } from '../core/events.js';
import { ok } from '../core/result.js';
import { asPersonFor } from '../memory/work-origin.js';
import { emptyReport } from '../workers/report.js';
import { createRoomRace, judgeRace } from './room-race.js';
import { deckKept } from './task-fixture.js';

const at = (taskId: string, o: { readonly passed?: boolean; readonly unknown?: string; readonly blocking?: number; readonly found?: number; readonly tested?: number; readonly ms?: number; readonly lines?: number } = {}): Parameters<typeof judgeRace>[0][number] => ({ taskId, passed: o.passed ?? true, unknown: o.unknown ?? '', blocking: o.blocking ?? 0, found: o.found ?? 0, tested: o.tested ?? 0, ms: o.ms ?? 1000, lines: o.lines ?? 10 });

describe('judging a race', () => {
  it('puts a room stopped at its checks out, whatever else it did better', () => {
    expect(judgeRace([at('1', { passed: false, ms: 1 }), at('2', { ms: 9000, blocking: 3 })])).toEqual({ winner: '2', lost: new Map([['1', 'its checks passed and the other’s did not']]) });
  });

  it('never lets a room whose review did not come whole beat one that was read, and says why it lost', () => {
    expect(judgeRace([at('1', { unknown: 'the review did not finish: it stopped', ms: 1 }), at('2', { blocking: 2, ms: 9000 })])).toEqual({ winner: '2', lost: new Map([['1', 'its review was read whole and the other’s was not: the review did not finish: it stopped']]) });
  });

  it('then the fewest blocking findings, then the fewest notes, then the more tested, then the quicker, then the smaller', () => {
    expect(judgeRace([at('1', { blocking: 2 }), at('2', { blocking: 0, ms: 9000 })])?.lost.get('1')).toBe('fewer blocking findings (0 vs 2)');
    expect(judgeRace([at('1', { ms: 30_000 }), at('2', { ms: 12_000 })])?.lost.get('1')).toBe('done sooner (12 s vs 30 s)');
    // Two clean rooms are told apart by the work before the clock (play-test, 2026-09-30).
    expect(judgeRace([at('1', { found: 2, ms: 1000 }), at('2', { found: 0, ms: 9000 })])?.lost.get('1')).toBe('fewer review notes (0 vs 2)');
    expect(judgeRace([at('1', { tested: 10, ms: 1000 }), at('2', { tested: 40, ms: 9000 })])?.lost.get('1')).toBe('more tested (40 vs 10 lines of tests)');
    expect(judgeRace([at('1', { lines: 90 }), at('2', { lines: 12 })])?.lost.get('1')).toBe('a smaller change (12 vs 90 lines)');
  });

  it('names no winner when no room passed its checks', () => {
    expect(judgeRace([at('1', { passed: false }), at('2', { passed: false })])).toBeNull();
  });
});

/** A race on `bus` over rooms opened one by one at base abc123, numbered as they open: `opening` is told each number. */
const roomsOn = (bus: ReturnType<typeof createBus>, o: Omit<Parameters<typeof createRoomRace>[0], 'bus' | 'base' | 'open'> & { readonly opening?: (opened: number) => void }): ReturnType<typeof createRoomRace> => {
  const { opening, ...deps } = o;
  let opened = 0;
  return createRoomRace({ ...deps, bus, base: () => Promise.resolve(ok('abc123')), open: () => { opened += 1; opening?.(opened); return Promise.resolve(ok(String(opened))); } });
};

describe('a race as its rooms run', () => {
  /** A race over rooms the test drives: what went to its checks, and a room's turn told the way a room tells it. */
  const racing = (during?: (opened: number, turn: (taskId: string) => void) => void): { readonly race: ReturnType<typeof createRoomRace>; readonly sent: string[]; readonly bus: ReturnType<typeof createBus>; readonly turn: (taskId: string) => void } => {
    const bus = createBus();
    const sent: string[] = [];
    // The prompt's hook, then the rest its turn ends at.
    const turn = (taskId: string): void => {
      race.asked(taskId);
      bus.emit({ type: 'room.state', taskId, state: 'working' });
      bus.emit({ type: 'room.state', taskId, state: 'idle' });
    };
    const race = roomsOn(bus, {
      opening: (opened) => { during?.(opened, turn); },
      done: (taskId) => {
        sent.push(taskId);
        return Promise.resolve(ok(''));
      },
      card: () => undefined,
      say: () => undefined,
    });
    return { race, sent, bus, turn };
  };

  it('sends a room whose turn ended while the other was still opening, and each other room as its turn ends', async () => {
    // The first room's whole turn runs while the second one is being opened.
    const r = racing((opened, turn) => {
      if (opened === 2) turn('1');
    });
    expect((await r.race.start(['codex', 'gemini'], 'add a login page')).ok).toBe(true);
    expect(r.sent).toEqual(['1']);
    r.turn('2');
    expect(r.sent).toEqual(['1', '2']);
    r.race.close();
  });

  it('opens both rooms as the person’s where they started it, and neither where they did not', async () => {
    const asPerson = asPersonFor('here'), opened: unknown[] = [];
    const race = createRoomRace({ bus: createBus(), base: () => Promise.resolve(ok('abc123')), open: (_cli, how) => { opened.push(how.asPerson); return Promise.resolve(ok(String(opened.length))); }, done: () => Promise.resolve(ok('')), card: () => undefined, say: () => undefined });
    await race.start(['codex', 'gemini'], 'add a login page', asPerson);
    await race.start(['codex', 'gemini'], 'add a login page');
    expect(opened).toEqual([asPerson, asPerson, undefined, undefined]);
    race.close();
  });

  it('never takes a CLI starting — its spinner, then a dialog of its own at rest — for its turn (2026-09-30)', async () => {
    const r = racing();
    expect((await r.race.start(['codex', 'gemini'], 'add a login page')).ok).toBe(true);
    r.bus.emit({ type: 'room.state', taskId: '2', state: 'working' });
    r.bus.emit({ type: 'room.state', taskId: '2', state: 'idle' });
    expect(r.sent).toEqual([]);
    r.turn('2');
    expect(r.sent).toEqual(['2']);
    r.race.close();
  });
});

describe('a race of two results to look at', () => {
  /** A room's verdict: its checks passed, another model read it and found `found` notes, and its `deck` check kept `kept`. */
  const passed = (kept: readonly KeptFile[], found = 0, severity = 'nit'): Parameters<ReturnType<typeof createRoomRace>['judged']>[1] => ({
    checked: { passed: true, checks: [{ name: 'deck', ok: true, evidence: 'built', kept }], report: emptyReport(), changed: [{ file: 'deck/deck.html', added: 4, removed: 1 }] },
    read: { by: 'another model', findings: Array.from({ length: found }, (_, i) => ({ path: 'deck/deck.html', line: i + 1, claim: 'a note', severity })), blocking: severity === 'nit' ? 0 : found, found },
  });
  // The count is the verdict's own, not the length of the list its event shows.
  it('judges notes by the whole count: twenty lose to twelve though each event shows twelve', async () => {
    const r = await raced();
    const shown = (found: number): Parameters<ReturnType<typeof createRoomRace>['judged']>[1] => ({ ...passed([]), read: { by: 'another model', findings: Array.from({ length: 12 }, (_, i) => ({ path: 'a.ts', line: i + 1, claim: 'a note', severity: 'nit' })), blocking: 0, found } });
    r.race.judged('1', shown(20));
    r.race.judged('2', shown(12));
    await r.settled();
    expect([r.carded, r.said[0]]).toEqual([['2'], '#1 race rr1: lost to #2 — fewer review notes (12 vs 20); the agent stays yours']);
    r.race.close();
  });

  /** Both rooms judged: the first with two notes of `severity` and seven pages, the second clean with six. */
  const judgedBoth = async (r: Awaited<ReturnType<typeof raced>>, severity?: string): Promise<void> => {
    r.race.judged('1', passed([deckKept('ab', 7)], 2, severity));
    r.race.judged('2', passed([deckKept('cd', 6)]));
    await r.settled();
  };
  /** Two rooms opened on one prompt; what was said to each, the card raised, and the card you were asked to pick from. */
  const raced = async (answer?: string | Error) => {
    const bus = createBus();
    const said: string[] = [], carded: string[] = [], asked: { readonly text: string; readonly options: readonly string[] }[] = [];
    const race = roomsOn(bus, {
      done: () => Promise.resolve(ok('')),
      card: (taskId) => { carded.push(taskId); },
      say: (taskId, line) => { said.push(`#${taskId} ${line}`); },
      ...(answer === undefined ? {} : { pick: (text: string, options: readonly string[]) => { asked.push({ text, options }); return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer); } }),
    });
    await race.start(['codex', 'gemini'], 'make the title slide bolder');
    return { race, said, carded, asked, settled: () => new Promise((resolve) => { setImmediate(resolve); }) };
  };

  it('asks you, each result with where its sheet is, and your pick wins whatever the clock and the notes say', async () => {
    const r = await raced('#1');
    // The second room is the evidence's winner: no must-fix, where the first's review left two. The card says so.
    await judgedBoth(r, 'must-fix');
    expect(r.asked).toEqual([{ options: ['#1', '#2'], text: [
      'race rr1: each result passed its checks, and each is drawn on a sheet. Which is the better one is yours to say: open each sheet, then pick.',
      '#1 (codex) — out/deck.pdf 7 pages · its pages → artifacts/ab/x/sheet.png · 2 must-fix left',
      '#2 (gemini) — out/deck.pdf 6 pages · its pages → artifacts/cd/x/sheet.png · 0 must-fix left',
    ].join('\n') }]);
    expect([r.carded, r.said]).toEqual([['1'], ['#2 race rr1: lost to #1 — you picked #1; the agent stays yours', '#1 race rr1: won over #2']]);
    r.race.close();
  });

  it.each([['an answer that is no room', 'later'], ['a card that came down', new Error('withdrawn')]])('leaves it to the evidence on %s, and says so', async (_what, answer) => {
    const r = await raced(answer);
    await judgedBoth(r);
    expect([r.carded, r.said[0]]).toEqual([['2'], '#1 race rr1: lost to #2 — nobody picked, so the evidence did: fewer review notes (0 vs 2); the agent stays yours']);
    r.race.close();
  });

  it('is the evidence’s alone where a room made nothing to look at, failed its checks, or no card can be raised', async () => {
    // One room kept a workbook with no sheet: nothing to look at there, so nothing to pick between.
    const book: KeptFile = { path: 'out/model.xlsx', sha256: 'ef'.repeat(32), bytes: 1, facts: { sheets: 1, formulas: 1, errors: 0, unworked: 0 } };
    const some = await raced('#1');
    some.race.judged('1', passed([book], 2));
    some.race.judged('2', passed([deckKept('cd', 6)]));
    const failed = await raced('#1');
    failed.race.judged('1', { failed: 'its checks failed' });
    failed.race.judged('2', passed([deckKept('cd', 6)]));
    const cardless = await raced();
    cardless.race.judged('1', passed([deckKept('ab', 7)], 2));
    cardless.race.judged('2', passed([deckKept('cd', 6)]));
    await cardless.settled();
    expect([some.asked, failed.asked, some.carded, failed.carded, cardless.carded]).toEqual([[], [], ['2'], ['2'], ['2']]);
  });
});
