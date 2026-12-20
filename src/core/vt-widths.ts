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
const WIDE = 2 as const;
const pack = (kind: number, width: number, join: boolean): number => ((kind & KIND_MAX) << KIND_SHIFT) | ((width & WIDTH_MASK) << 1) | (join ? 1 : 0);
const widthOf = (state: number): number => (state >> 1) & WIDTH_MASK;
const kindOf = (state: number): number => state >>> KIND_SHIFT;

const ASCII_END = 0x7f;
/** Past this a run of marks is joined by width alone: segmenting it again for every mark would cost its square. */
const CLUSTER_MOST = 64;
const wide = (text: string): 0 | 1 | 2 => {
  const cells = cellsIn(text);
  return cells >= WIDE ? WIDE : cells === 1 ? 1 : 0;
};

export const briefyWidths = (): IUnicodeVersionProvider => {
  let id = 0;
  let cluster = '';
  let ascii = true;
  return {
    version: BRIEFY_WIDTHS,
    wcwidth: (codepoint) => wide(String.fromCodePoint(codepoint)),
    charProperties: (codepoint, preceding) => {
      const ch = String.fromCodePoint(codepoint);
      const plain = codepoint < ASCII_END;
      const own = plain ? 1 : wide(ch);
      if (preceding !== 0 && !(plain && ascii)) {
        const known = kindOf(preceding) === id && cluster.length < CLUSTER_MOST;
        const joined = cluster + ch;
        const one = known && graphemes(joined).length === 1;
        if (one || own === 0) {
          if (known) {
            cluster = joined;
            ascii = false;
          }
          return pack(kindOf(preceding), Math.max(widthOf(preceding), one ? wide(joined) : 0), true);
        }
      }
      id = (id % KIND_MAX) + 1;
      cluster = ch;
      ascii = plain;
      return pack(id, own, false);
    },
  };
};
