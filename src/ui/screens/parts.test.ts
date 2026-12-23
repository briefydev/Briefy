// The parts every screen shares: the gauge's lit/unlit split has one owner, and the instruments row is the row
// it always was — the split moved out of it, the bytes did not move (R7).
import { describe, expect, it } from 'vitest';
import { c } from '../paint/model.js';
import { bandOf } from '../paint/lay.js';
import { contextBar, contextCells, instruments, resultRows, tool, toolRows } from './parts.js';

const GAUGE_CELLS = 8;

describe('contextBar', () => {
  it('lights nothing at zero and everything at one, eight cells either way', () => {
    expect(contextBar(0)).toEqual([c('accent', ''), c('t4', '▱▱▱▱▱▱▱▱')]);
    expect(contextBar(1)).toEqual([c('accent', '▰▰▰▰▰▰▰▰'), c('t4', '')]);
  });

  it('lights at least one segment for anything above zero, and lit plus unlit is always the gauge', () => {
    for (const fraction of [0.01, 0.18, 0.5, 0.99]) {
      const [lit, unlit] = contextBar(fraction);
      expect(lit?.text.length).toBeGreaterThanOrEqual(1);
      expect((lit?.text.length ?? 0) + (unlit?.text.length ?? 0)).toBe(GAUGE_CELLS);
    }
  });
});

describe('contextCells', () => {
  it('draws no gauge where the share is not known: the count alone, and `?` where nobody said one', () => {
    expect(contextCells({ share: null, used: '84k', window: '' }, 't2')).toEqual([c('t2', '84k')]);
    expect(contextCells({ share: null, used: '', window: '200k' }, 't2')).toEqual([c('t2', '?')]);
  });
});

describe('instruments', () => {
  it('is the same row it was before the gauge split moved out of it', () => {
    const row = instruments({ surface: 'sink', indent: 1, gap: 4, context: { share: 0.18, used: '36k', window: '200k' }, burn: [1, 3, 6], tokens: '12.4k', spend: '$0.02', pct: 't2' });
    expect(row.surface).toBe('sink');
    expect(row.cells).toEqual([
      c('plain', ' '), c('t3', 'context'), c('plain', '   '), c('accent', '▰'), c('t4', '▱▱▱▱▱▱▱'), c('plain', ' '), c('t2', '18%'),
      c('plain', '    '), c('t3', 'burn'), c('plain', ' '), c('meter', '⣄⣦⣿'), c('plain', '    '), c('t2', '12.4k'), c('plain', '    '), c('t2', '$0.02'),
    ]);
  });
});

const textOf = (r: { readonly cells: readonly { readonly text: string }[] }): string => r.cells.map((cell) => cell.text).join('');
const LONG = 'rewrite the token bucket in src/server/limits/limiter.ts so a burst refills at its own rate and never starves the queue behind it';

describe('the pane width bands (design #286, slice 5)', () => {
  it('reads wide from 100 columns, medium from 60 to 99 and narrow under 60', () => {
    expect([bandOf(120), bandOf(100), bandOf(99), bandOf(60), bandOf(59), bandOf(50)]).toEqual(['wide', 'wide', 'medium', 'medium', 'narrow', 'narrow']);
  });

  it('wraps a call to the pane and never cuts it at a count: every word is drawn, no row is wider than the pane', () => {
    for (const to of [50, 80, 120]) {
      const rows = toolRows({ ink: 't3', verb: '#12', subject: [c('t3', LONG)], fact: [c('t3', '+94 −3')], to });
      const words = rows.map(textOf).join(' ');
      for (const word of ['rewrite', 'starves', 'behind', 'it', 'limiter.ts', '+94', '−3']) expect(words).toContain(word);
      for (const r of rows) expect(textOf(r).length).toBeLessThanOrEqual(to);
    }
  });

  it('shows the whole path when wide and names it by its file when medium or narrow', () => {
    const at = (to: number): string => toolRows({ ink: 't3', verb: '#12', subject: [c('t3', LONG)], fact: [], to }).map(textOf).join(' ');
    expect(at(120)).toContain('src/server/limits/limiter.ts');
    expect(at(80)).toContain('limiter.ts');
    expect(at(80)).not.toContain('src/server/limits/limiter.ts');
  });

  it('wraps a result under its words and keeps the duration beside the last line', () => {
    const rows = resultRows([c('t3', LONG)], [c('t3', '1.4s')], 50);
    expect(rows.length).toBeGreaterThan(1);
    expect(textOf(rows[0] ?? { cells: [] })).toMatch(/^ {2}⎿ {2}rewrite/u);
    expect(textOf(rows.at(-1) ?? { cells: [] })).toMatch(/^ {5}\S.* {2}1\.4s$/u);
    expect(rows.map(textOf).join(' ')).toContain('never starves the queue');
  });

  it('names a live line’s file before it wraps when medium, and shows the whole path when wide', () => {
    const live = [c('t2', 'bash npm test -- src/server/http/limiter.test.ts'), c('t4', ' · 3m12s'), c('t4', ' · $0.84')];
    expect(resultRows(live, [], 60).map(textOf)).toEqual(['  ⎿  bash npm test -- src/…/limiter.test.ts · 3m12s · $0.84']);
    expect(resultRows(live, [], 120).map(textOf)).toEqual(['  ⎿  bash npm test -- src/server/http/limiter.test.ts · 3m12s · $0.84']);
  });

  it('names the file of a path in a call’s own brackets before its one row is cut: `Update(src/…/limiter.ts)`', () => {
    const subject = [c('t3', 'Update'), c('t3', '('), c('t3', 'src/server/limits/limiter.ts'), c('t3', ')')];
    const at = (to: number): string => textOf(tool({ ink: 't3', verb: '', subject, fact: [c('t4', '+1 −1  500 ms')], to }));
    expect(at(120)).toMatch(/^⏺ Update\(src\/server\/limits\/limiter\.ts\) +\+1 −1 {2}500 ms$/u);
    expect(at(50)).toMatch(/^⏺ Update\(src\/…\/limiter\.ts\) +\+1 −1 {2}500 ms$/u);
    expect(at(36)).toBe('⏺ Update(…/limiter.ts) +1 −1  500 ms');
  });

  it('puts a fact wider than half the room on a row of its own', () => {
    const rows = toolRows({ ink: 't3', verb: '#12', subject: [c('t3', 'merged')], fact: [c('t3', 'answered from memory with a long sentence')], to: 50 });
    expect(rows.map(textOf)).toEqual(['⏺ #12   merged', '        answered from memory with a long sentence']);
  });
});
