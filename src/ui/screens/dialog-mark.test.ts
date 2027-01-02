// The one marker every dialog sets inline code with. The reference CLI draws a plan step's paths and commands in the
// accent — `LICENSE`, `README.md`, `ls -la` — and a card's command the same way. Ours reads the same two signs
// it can read without a model: a span in backticks, and a token that looks like a path or a file.
import { describe, expect, it } from 'vitest';
import { marked } from './dialog-mark.js';

const said = (cells: readonly { readonly ink: string; readonly text: string }[]): readonly string[] => cells.map((cell) => `${cell.ink}:${cell.text}`);

describe('inline code in a dialog row', () => {
  // In a shell line a backtick runs a command: a card that dropped them showed another command than the one it asked about.
  it('sets a span in backticks in the accent, its backticks and every character in it kept', () => {
    expect(said(marked('run `npm test` first', 'subtext0'))).toEqual(['t2:run ', 'accent:`npm test`', 't2: first']);
    expect(said(marked('run: echo `rm -rf build.` done', 'subtext0'))).toEqual(['t2:run: echo ', 'accent:`rm -rf build.`', 't2: done']);
  });

  it('reads a path and a file name as code, and leaves plain words alone', () => {
    expect(said(marked('extract the limiter into src/limit.ts so both routes reach it', 'subtext0'))).toEqual(['t2:extract the limiter into ', 'accent:src/limit.ts', 't2: so both routes reach it']);
    expect(said(marked('add a short License section to README.md noting it.', 'subtext0'))).toEqual(['t2:add a short License section to ', 'accent:README.md', 't2: noting it.']);
  });

  it('keeps a trailing full stop or comma out of the mark', () => {
    expect(said(marked('copy it to notes/plan.md, then read it.', 'subtext0'))).toEqual(['t2:copy it to ', 'accent:notes/plan.md', 't2:, then read it.']);
  });

  it('marks nothing in a sentence with nothing to mark, and an unmatched backtick stays a backtick', () => {
    expect(said(marked('Do you want to proceed?', 'subtext0'))).toEqual(['t2:Do you want to proceed?']);
    expect(said(marked('a `lone tick here', 'subtext0'))).toEqual(['t2:a `lone tick here']);
  });

  it('a version or a decimal is not a file', () => {
    expect(said(marked('at 2.1 the rate is 0.51', 'subtext0'))).toEqual(['t2:at 2.1 the rate is 0.51']);
  });
});

describe('a path that ends the sentence', () => {
  it('keeps the full stop outside the mark', () => {
    expect(said(marked('put it in src/limit.ts.', 'subtext0'))).toEqual(['t2:put it in ', 'accent:src/limit.ts', 't2:.']);
  });
});
