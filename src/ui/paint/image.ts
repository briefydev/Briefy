// Inline images where the terminal admits to them (§0e 13.8): the kitty graphics protocol (kitty, WezTerm,
// Ghostty, Konsole) and iTerm2's inline images (iTerm2, WezTerm). Both take the PNG as it is; neither is
// probed — `caps.ts` decides from the environment, and a terminal that says nothing gets braille instead.
export type ImageProtocol = 'kitty' | 'iterm2' | 'sixel' | 'none';

const ESC = '';
const BEL = '';
const KITTY_CHUNK = 4096;
const PNG_FORMAT = 100;

/** The PNG in kitty's chunks, `head` on the first of them. */
const kittyChunks = (head: string, base64: string): string => {
  const chunks = base64.match(new RegExp(`.{1,${String(KITTY_CHUNK)}}`, 'gu')) ?? [];
  return chunks
    .map((chunk, i) => {
      const last = i === chunks.length - 1 ? 0 : 1;
      return `${ESC}_G${i === 0 ? `${head},m=${String(last)}` : `m=${String(last)}`};${chunk}${ESC}\\`;
    })
    .join('');
};

/** The kitty form: the PNG transmitted in chunks and displayed at the cursor, scaled into `cols` × `rows` cells. */
const kitty = (base64: string, cols: number, rows: number): string => kittyChunks(`f=${String(PNG_FORMAT)},a=T,c=${String(cols)},r=${String(rows)},C=1`, base64);

/** **Kitty's picture by id** (`images.ts kittyFrame`): sent once and kept (`a=t`), placed by its id and a slot (`a=p`), a
 *  slot or the picture itself let go (`d=i` keeps the data, `d=I` frees it). `q=2`: a command with an id is answered, and
 *  the answers would arrive as keys. */
export const kittySent = (id: number, base64: string): string => kittyChunks(`f=${String(PNG_FORMAT)},a=t,i=${String(id)},q=2`, base64);
export const kittyPut = (id: number, slot: number, box: { readonly cols: number; readonly rows: number }): string =>
  `${ESC}_Ga=p,i=${String(id)},p=${String(slot)},c=${String(box.cols)},r=${String(box.rows)},C=1,q=2${ESC}\\`;
export const kittyLetGo = (id: number, slot?: number): string =>
  `${ESC}_Ga=d,${slot === undefined ? `d=I,i=${String(id)}` : `d=i,i=${String(id)},p=${String(slot)}`},q=2${ESC}\\`;

/** The iTerm2 form: one OSC 1337 with the file inline, sized in cells. */
const iterm2 = (base64: string, cols: number, rows: number): string => `${ESC}]1337;File=inline=1;width=${String(cols)};height=${String(rows)};preserveAspectRatio=1:${base64}${BEL}`;

/** The escape sequence that draws the image at the cursor, or '' where the terminal cannot. */
export const inlineImage = (protocol: ImageProtocol, base64: string, box: { readonly cols: number; readonly rows: number }): string =>
  protocol === 'kitty' ? kitty(base64, box.cols, box.rows) : protocol === 'iterm2' ? iterm2(base64, box.cols, box.rows) : '';

/** Move to a cell (1-based), draw, come back: the picture lands in the preview's rectangle under Ink's frame. */
export const placedAt = (row: number, column: number, sequence: string): string => sequence === '' ? '' : `${ESC}7${ESC}[${String(row)};${String(column)}H${sequence}${ESC}8`;
