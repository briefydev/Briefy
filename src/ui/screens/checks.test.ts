// A narrow window wraps a long note into more lines than its room, and the first ones were dropped with nothing said.
import { describe, expect, it } from 'vitest';
import { asStamped } from '../../core/events.js';
import { verificationRead } from '../verification.js';
import { canvasOf } from './canvas.js';
import { checksPane } from './checks.js';

/** The rows of the screen with one check's evidence open, without their margins. */
const rowsAt = (cols: number, evidence: string): readonly string[] => {
  const read = verificationRead(undefined, '44', [asStamped({ type: 'task.verified', taskId: '44', passed: true, checks: [{ name: 'nested packages', ok: true, warning: true, evidence, rule: '' }] }, { seq: 1, at: 1 })]);
  if (!read.ok) throw new Error(read.error);
  const canvas = canvasOf(cols, 24, 'none');
  checksPane(canvas, { x: 1, y: 1, w: cols - 2, h: 22 }, { taskId: '44', verification: read.value }, { depth: 'truecolor', theme: 'clay' });
  return canvas.rowsOut().map((row) => row.cells.map((cell) => cell.text).join('').trim());
};

describe('evidence in a window of 50 columns', () => {
  it('wraps a note of five folders whole', () => {
    const folders = Array.from({ length: 5 }, (_, i) => `packages/member-${String(i)} (vitest 4.1.12, there 3.2.7)`);
    const evidence = `warning: the checks started on other package versions than the main checkout in ${folders.slice(0, 3).join(', ')} and 2 more\nthe others: ${folders.slice(3).join(', ')}`;
    for (const cols of [120, 80, 50]) {
      const screen = rowsAt(cols, evidence).join(' ').replace(/\s+/gu, ' ');
      expect(screen).toContain(evidence.replace('\n', ' '));
      expect(screen).not.toContain('enlarge window');
    }
  });

  it('says how many lines are above the ones it has room for, and drops no other', () => {
    const rows = rowsAt(50, Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}`).join('\n'));
    // The check's own row above names its first line too; only the evidence's rows are counted.
    const shown = rows.filter((row) => /^(?:△ )?line \d+$/u.test(row));
    expect(shown[0]).toBe(`△ line ${String(31 - shown.length)}`);
    expect(shown.at(-1)).toBe('line 30');
    expect(rows).toContain(`↑ ${String(30 - shown.length)} more · enlarge window`);
    expect(shown.length).toBeGreaterThan(1);
  });
});
