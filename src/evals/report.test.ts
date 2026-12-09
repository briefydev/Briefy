import { describe, expect, it } from 'vitest';
import { ms, renderTable } from './report.js';

describe('report', () => {
  it('pads columns to the widest cell and right-aligns numbers', () => {
    const out = renderTable(
      [
        { key: 'name', label: 'name', align: 'left' },
        { key: 'n', label: 'n', align: 'right' },
      ],
      [
        { name: 'a', n: '1' },
        { name: 'longer', n: '10' },
      ],
    );
    expect(out.split('\n')).toEqual(['name     n', '------  --', 'a        1', 'longer  10']);
  });
  it('renders NaN as a dash', () => {
    expect(ms(Number.NaN)).toBe('—');
    expect(ms(12.6)).toBe('13');
  });
});
