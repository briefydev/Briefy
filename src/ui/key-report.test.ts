// `briefy keys` (developer drive, 2026-12-10): ~70 rows, each ending in `(input)` or `(always)`, padded to a column long
// keys ran into (`^Jnewline`, `type onthe caret`), and nothing said how to start a CLI. It prints the `?` sheet now.
import { describe, expect, it } from 'vitest';
import { capsOf } from './caps.js';
import { keyReport } from './key-report.js';
import { widthOf } from './paint/model.js';

describe('briefy keys', () => {
  const rows = keyReport(capsOf({}, { tty: false }), 120);
  const at = (head: string): number => rows.findIndex((r) => r.startsWith(` ${head} ─`));

  it('starts with the keys a first day needs, then each place under its own heading', () => {
    expect(at('start here')).toBeGreaterThan(0);
    expect(at('input')).toBeGreaterThan(at('start here'));
    expect(rows.some((r) => /\((?:input|always)\)$/u.test(r))).toBe(false);
  });

  it('keeps a gap after every key and every row inside the terminal', () => {
    expect(rows.some((r) => r.includes('^Jnewline') || r.includes('onthe caret'))).toBe(false);
    expect(rows.filter((r) => widthOf(r) > 120)).toEqual([]);
  });

  it('says how to start a CLI, beside the way back from one', () => {
    const start = rows.findIndex((r) => r.trimStart().startsWith('click ▸ agents · /drive'));
    expect(start).toBeGreaterThan(at('start here'));
    expect(rows[start + 1]?.trimStart().startsWith('^Q')).toBe(true);
  });
});
