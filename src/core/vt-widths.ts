// The widths a worker's terminal lays its cells out by: Briefy's own (`width.ts`), a grapheme at a time, so the pane
// is drawn by the same table the terminal placed it with. xterm asks one code point at a time and keeps what it is
// told of the cell before as a number; the cluster's text is kept here, under an id in that number.
import type { IUnicodeVersionProvider } from '@xterm/headless';
import { cellsIn, graphemes } from './width.js';

export const BRIEFY_WIDTHS = 'briefy';

/** xterm's packing of a code point's properties: a kind of 24 bits, its width, and whether it joins the cell before. */
const KIND_SHIFT = 3;
const KIND_MAX = 0xffffff;
const WIDTH_MASK = 3;
const JOIN = 1;
const WIDE = 2;
const pack = (kind: number, width: number): number => ((kind & KIND_MAX) << KIND_SHIFT) | ((width & WIDTH_MASK) << 1);
const widthOf = (state: number): number => (state >> 1) & WIDTH_MASK;
const kindOf = (state: number): number => state >>> KIND_SHIFT;

const ASCII_END = 0x7f;
/** Past this a run of marks is joined by width alone: segmenting it again for every mark would cost its square. */
const CLUSTER_MOST = 64;
const wide = (text: string): ReturnType<IUnicodeVersionProvider['wcwidth']> => {
  const cells = cellsIn(text);
  return cells >= WIDE ? WIDE : cells === 1 ? 1 : 0;
};

export const briefyWidths = (): IUnicodeVersionProvider => {
  let id = 0;
  let cluster = '';
  let ascii = true;
  /** The cell before, grown by `ch`, where `ch` joins it: one grapheme with it, or a mark of no width. */
  const joined = (preceding: number, ch: string, own: number): number | null => {
    const known = kindOf(preceding) === id && cluster.length < CLUSTER_MOST;
    const grown = cluster + ch;
    const single = known && graphemes(grown).length === 1;
    const cells = single ? cellsIn(grown) : 0;
    // An xterm cell spans at most two columns, so a code point that would widen its cluster past that starts a cell.
    const one = single && cells <= WIDE;
    if (!one && own !== 0) return null;
    if (known) {
      cluster = grown;
      ascii = false;
    }
    return pack(kindOf(preceding), Math.max(widthOf(preceding), one ? cells : 0)) | JOIN;
  };
  return {
    version: BRIEFY_WIDTHS,
    wcwidth: (codepoint) => wide(String.fromCodePoint(codepoint)),
    charProperties: (codepoint, preceding) => {
      const ch = String.fromCodePoint(codepoint);
      const plain = codepoint < ASCII_END;
      const own = plain ? 1 : wide(ch);
      const joins = preceding !== 0 && !(plain && ascii) ? joined(preceding, ch, own) : null;
      if (joins !== null) return joins;
      id = (id % KIND_MAX) + 1;
      cluster = ch;
      ascii = plain;
      return pack(id, own);
    },
  };
};
