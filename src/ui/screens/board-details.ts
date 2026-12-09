// The existing inspector's heading and aligned facts, shared by its measured and drawn layout.
import { bold, c, p, widthOf, type Cell, type RowHit } from '../paint/model.js';
import { between, clipWords, padEnd } from '../paint/lay.js';
import type { BoardRow } from './board-model.js';
import { wrapRuns } from './wrap.js';

type Line = readonly Cell[];
const PAD = 3;
const WIDE = 50;
const TITLE_FLOOR = 8;
const LABEL = 7;
const GAP = 2;
type Disclosure = { readonly expanded?: boolean; readonly air?: boolean };
const detailsWord = (o: Disclosure): string => o.expanded === true ? 'less' : 'details';
export const detailsHit = (key: string, w: number, o: Disclosure): RowHit =>
  ({ kind: 'board-details', key, span: { from: Math.max(0, w - detailsWord(o).length), to: w } });

export const inspectorHeading = (r: BoardRow, w: number, o: Disclosure): readonly Line[] => {
  if (o.expanded === true) {
    const title = wrapRuns([bold(c('accent', r.title))], Math.max(1, w - PAD));
    return title.map((line, i) => {
      const prefix = i === 0 ? [p(' '), r.mark, p(' ')] : [p(' '.repeat(PAD))];
      return [...prefix, ...line];
    });
  }
  const words = r.title;
  const titleRoom = Math.min(TITLE_FLOOR, widthOf(words.split(/\s/u)[0] ?? '') + 1);
  const head = w < WIDE ? [c('t3', r.head[0]?.text.split(' · ')[0] ?? '')] : r.head;
  const meta = between(head, 0, Math.max(0, w - PAD - titleRoom - 1));
  const metaWidth = meta.reduce((n, cell) => n + widthOf(cell.text), 0);
  const title = clipWords(words, Math.max(0, w - PAD - metaWidth - 1));
  return [[p(' '), r.mark, p(' '), bold(c('t1', title)), p(' '.repeat(Math.max(1, w - PAD - widthOf(title) - metaWidth))), ...meta]];
};

/** Use existing air or trailing room; the action never shortens the selected title or a fact. */
export const discloseDetails = (lines: readonly Line[], w: number, o: Disclosure): { readonly lines: readonly Line[]; readonly at: number } => {
  const word = detailsWord(o);
  const widths = lines.map((line) => line.reduce((n, cell) => n + widthOf(cell.text), 0));
  const at = o.air === true && (widths[0] ?? w) + word.length <= w ? 0 : lines.findLastIndex((_, i) => (widths[i] ?? w) + GAP + word.length <= w);
  return {
    at,
    lines: lines.map((line, i) => i === at ? [...line, p(' '.repeat(w - (widths[i] ?? 0) - word.length)), c(o.expanded === true ? 'accent' : 't4', word)] : line),
  };
};
/** Labels and continuation lines share one value column, including when a fact wraps. */
export const detailFacts = (facts: readonly { readonly label: string; readonly value: string }[], w: number): readonly Line[] =>
  facts.flatMap(({ label, value }) => wrapRuns([c('t3', value)], Math.max(1, w - PAD - LABEL - GAP)).map((line, i) =>
    [p(' '.repeat(PAD)), c('t4', i === 0 ? padEnd(label, LABEL) : ' '.repeat(LABEL)), p(' '.repeat(GAP)), ...line]));
