// A recorded transcript of the vendor CLI on the pseudo-terminal (M17 17.2, R23: dated), replayed into the
// interpreter in chunks cut at random — what the daemon's grid must show of a real session: the prompt, the
// tool lines, the answer, the modes the CLI sets, the cursor inside the rectangle.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderGrid } from '../core/cell.js';
import { createTerminal } from '../core/vt.js';

/** The size the transcript was recorded at (17.2's rectangle); the worker's own size moved with the floor (17.3). */
const RECORDED_SIZE = { cols: 96, rows: 28 };

const RECORDED = new URL('./transcripts/claude-code-2026-09-03.txt', import.meta.url);
const CHUNK_MAX = 97;

/** The bytes in chunks of an arbitrary length: a sequence, a wide glyph or a surrogate pair cut anywhere. */
const chunks = (text: string, seed: number): string[] => {
  const out: string[] = [];
  let at = 0;
  let x = seed;
  while (at < text.length) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const n = 1 + (x % CHUNK_MAX);
    out.push(text.slice(at, at + n));
    at += n;
  }
  return out;
};

describe('the recorded vendor transcript (2026-09-03)', () => {
  const bytes = readFileSync(RECORDED, 'utf8');

  it('replays to the same screen whatever the chunking, with the prompt, the tool lines and the answer on it', () => {
    const whole = createTerminal({ cols: RECORDED_SIZE.cols, rows: RECORDED_SIZE.rows });
    whole.write(bytes);
    const rows = renderGrid(whole.grid()).map((l) => l.trimEnd());
    const text = rows.join('\n');
    expect(text).toContain('❯');
    expect(text).toContain('report.json');
    expect(text).toContain('Done.');
    expect(text).toContain('esc to interrupt');
    // The CLI draws on the alternate screen with bracketed paste on: what the worker types into it is a paste.
    expect(whole.modes()).toEqual({ alt: true, paste: true });
    expect(whole.cursor().row).toBeLessThan(RECORDED_SIZE.rows);
    expect(whole.cursor().col).toBeLessThan(RECORDED_SIZE.cols);
    for (const seed of [1, 7, 42]) {
      const cut = createTerminal({ cols: RECORDED_SIZE.cols, rows: RECORDED_SIZE.rows });
      for (const chunk of chunks(bytes, seed)) cut.write(chunk);
      expect(renderGrid(cut.grid())).toEqual(renderGrid(whole.grid()));
      expect(cut.cursor()).toEqual(whole.cursor());
    }
  });

  it('never lets a row exceed the rectangle', () => {
    const t = createTerminal({ cols: RECORDED_SIZE.cols, rows: RECORDED_SIZE.rows });
    t.write(bytes);
    for (const row of renderGrid(t.grid())) expect(row.length).toBeLessThanOrEqual(RECORDED_SIZE.cols);
  });
});
