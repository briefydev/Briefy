// The character sets a program designates (`ESC ( 0`): DEC's line-drawing set, which ncurses and older full-screen
// programs draw their boxes with (terminfo's `smacs` for xterm), as the glyphs xterm draws for it. G0 and G1, shifted
// in and out with SI and SO; any other set is ASCII here, as no program a room runs asks for one (the capture
// oracle found the gap, rooms task row 6).
import type { State } from './vt-state.js';

export type Glyphs = Readonly<Record<string, string>>;

/** DEC Special Graphics: the letters `` ` `` to `~` as the glyphs a VT100 drew for them — `lqk` is `┌─┐`. */
const DEC_GRAPHICS: Glyphs = {
  '`': '◆', a: '▒', b: '␉', c: '␌', d: '␍', e: '␊', f: '°', g: '±', h: '␤', i: '␋', j: '┘', k: '┐', l: '┌', m: '└', n: '┼', o: '⎺',
  p: '⎻', q: '─', r: '⎼', s: '⎽', t: '├', u: '┤', v: '┴', w: '┬', x: '│', y: '≤', z: '≥', '{': 'π', '|': '≠', '}': '£', '~': '·',
};

const G0 = '(';
const G1 = ')';
const LINE_DRAWING = '0';

/** `ESC ( F` and `ESC ) F`: the set `F` names, into G0 or G1; the other intermediates designate nothing drawn. */
export const designate = (st: State, slot: string, final: string): void => {
  const glyphs = final === LINE_DRAWING ? DEC_GRAPHICS : null;
  if (slot === G0) st.sets = [glyphs, st.sets[1]];
  else if (slot === G1) st.sets = [st.sets[0], glyphs];
  st.glyphs = st.sets[st.level];
};

/** SO puts G1 in use, SI G0 again. */
export const shift = (st: State, level: 0 | 1): void => {
  st.level = level;
  st.glyphs = st.sets[level];
};
