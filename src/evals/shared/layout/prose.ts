// E76 — B7 and B8 over the supervisor transcript, and B9 over the source that paints it.
//
// The transcript is judged on the rows the client wraps, not on the cockpit's grid: a block is a thing the
// conversation knows about and the grid does not, and `transcriptBlocks` is the conversation's own answer to
// where one starts (`ui/conversation.ts`). Reading it is the point — a gate that found blocks by looking for
// blank rows would be asserting the blank rows it was sent to check.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Line } from '../../../ui/markdown.js';
import type { Row } from '../../../ui/paint/model.js';
import type { Failure } from './rules.js';

const textOf = (l: Line): string => l.map((s) => s.text).join('');

/** B7 — **one blank row between blocks, none inside one**: the reference CLI's spacing of lines, which the owner
 *  asked for by name (2026-09-16). It was "between turns", and a turn's tool rows, its answer and the task lines
 *  under it ran together. The blocks are the conversation's own (`transcriptBlocks`), so what is asserted is that
 *  the rows laid out are those blocks with exactly one blank row laid between each two: a blank row inside a
 *  block is a defect, and so is a block opening on a row that is not blank. A block's own rows may be blank —
 *  a reply keeps one between two of its paragraphs — and those are the block's, not the rhythm's. */
export const b7 = (lines: readonly Line[], blocks: readonly (readonly Row[])[]): readonly Failure[] => {
  const out: Failure[] = [];
  const blank = (i: number): boolean => textOf(lines[i] ?? []).trim() === '';
  let at = 0;
  for (const [n, block] of blocks.entries()) {
    if (n > 0) {
      if (!blank(at)) out.push({ row: at, col: 0, rule: 'B7 no blank row between blocks' });
      at += 1;
    }
    if (block.length > 0 && blank(at)) out.push({ row: at, col: 0, rule: 'B7 a block opening on a blank row' });
    at += block.length;
  }
  if (at !== lines.length) out.push({ row: at, col: 0, rule: `B7 ${String(lines.length - at)} rows laid out that no block owns` });
  return out;
};

/** A duration or a clock — the one thing T1 lets sit at the right margin. */
const CLOCK = /^(\d+(\.\d+)?(ms|s|m|h)|\d+m\d+s|\d{1,2}:\d{2})$/u;

/** B8 — nothing in the transcript is right-aligned but a timestamp (T1). A run that ends at the last column with
 *  air before it has been pushed there; a line that simply reaches the edge has not. */
export const b8 = (lines: readonly Line[], width: number): readonly Failure[] => {
  const out: Failure[] = [];
  lines.forEach((l, row) => {
    const text = textOf(l);
    if (text.length < width || text.trimEnd().length !== width) return;
    const run = text.slice(text.trimEnd().lastIndexOf('  ') + 1).trim();
    if (run === '' || run === text.trim() || CLOCK.test(run)) return;
    out.push({ row, col: width - run.length, rule: `B8 “${run}” right-aligned in the transcript` });
  });
  return out;
};

/** Every `.ts` and `.tsx` under a directory. */
const walk = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return walk(path);
    return /\.tsx?$/u.test(e.name) && !/\.test\.tsx?$/u.test(e.name) ? [path] : [];
  });

const HEX = /#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?\b/gu;

/** What a comment writes just before a task number: `task #145`, `(#496)`, or a label word and its number
 *  (`row #145`, `issue #496`, `PR #110`). */
const CITES = /(?:\(|\b(?:task|row|issue|pr|item|case|step|leg) )$/iu;

/** Whether a line starts inside a block comment. */
type Block = { readonly inBlock: boolean };

/** Where a line's comment starts — at 0 inside a block comment — or Infinity when it has none. */
const commentFrom = (line: string, o: Block): number => {
  if (o.inBlock) return 0;
  const at = [line.indexOf('//'), line.indexOf('/*')].filter((i) => i >= 0);
  return at.length > 0 ? Math.min(...at) : Infinity;
};

/** Whether a block comment is still open once the line ends. */
const stillOpen = (line: string, o: Block): Block => {
  const open = line.lastIndexOf('/*');
  const close = line.lastIndexOf('*/');
  return { inBlock: open > close || (close < 0 && o.inBlock) };
};

/** A hex a comment cites as a task number (S181): all digits, after one of `CITES`. */
const citesTask = (line: string, at: number, hex: string): boolean => /^#\d+$/u.test(hex) && CITES.test(line.slice(0, at));

/** The hexes of a file, row by row, less the task numbers its comments cite. */
const hexesOf = (text: string): readonly Failure[] => {
  const out: Failure[] = [];
  let block: Block = { inBlock: false };
  for (const [row, line] of text.split('\n').entries()) {
    const comment = commentFrom(line, block);
    for (const m of line.matchAll(HEX)) {
      if (m.index >= comment && citesTask(line, m.index, m[0])) continue;
      out.push({ row, col: m.index, rule: `B9 the hex ${m[0]}` });
    }
    block = stillOpen(line, block);
  }
  return out;
};

/** B9 — the nineteen tokens are the only colours (§8). One file names them and every other file asks it.
 *
 *  Three exemptions, each for the same reason and none of them a convenience: the hex is not a Briefy colour.
 *  `palettes.ts` is where the nineteen live. `vendor-ink.ts` holds xterm's own sixteen — `#cd0000` and the rest
 *  — which it reads a *worker's* terminal through, and a worker's colours are the worker's (W1). A test names a
 *  colour to assert one, which is the opposite of painting with it. And a comment citing a task — `(#496)`,
 *  `task #145` — names a number that only looks like a hex (S181); a hex with a letter in it, or digits in code
 *  or anywhere else in a comment, is still read as a colour.
 *
 *  What this cannot see, and does not claim to: a token used in the wrong role. That is section 8's table, and
 *  no scan of the source can read it — it is what the captures are for. */
export const b9 = (root: string, exempt: readonly string[]): readonly { readonly file: string; readonly failures: readonly Failure[] }[] =>
  walk(root)
    .filter((path) => !exempt.some((e) => path.endsWith(e)))
    .map((path) => ({ file: path, failures: hexesOf(readFileSync(path, 'utf8')) }))
    .filter((f) => f.failures.length > 0);
