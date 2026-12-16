import { describe, expect, it } from 'vitest';
import { renderTable } from './report.js';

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
});
