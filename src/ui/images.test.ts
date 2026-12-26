// T18 row 9: pictures in a pane — the terminal is asked once how it draws them, a picture takes a box where it
// can and one line where it cannot, and each protocol gets the bytes it speaks.
import { describe, expect, it } from 'vitest';
import { pngOf } from '../evals/png-fixture.js';
import { ASK_IMAGES, boxOf, clearPictures, fallbackLine, imagesReply, kittyFrame, kittyIdsOf, pictureBytes } from './images.js';
import { createTerminal } from '../core/vt.js';
import { decodePng } from './paint/png.js';
import { partOf } from './paint/model.js';
import { pictureRows } from './screens/picture-rows.js';

const ESC = String.fromCharCode(27);
const WIDE = 1456;
const TALL = 819;
const shot = { png: pngOf(4, 4, () => [255, 0, 0]).toString('base64'), width: WIDE, height: TALL };

describe('the probe and its answers', () => {
  it('asks the kitty query and DA1 in one write, and reads kitty, sixel or nothing off the replies', () => {
    expect(ASK_IMAGES.startsWith(`${ESC}_Gi=31`)).toBe(true);
    expect(ASK_IMAGES.endsWith(`${ESC}[c`)).toBe(true);
    expect(ASK_IMAGES).toContain(`${ESC}[16t`);
    expect(imagesReply(`${ESC}_Gi=31;OK${ESC}\\`)).toBe('kitty');
    expect(imagesReply(`${ESC}[?62;4;22c`)).toBe('sixel');
    expect(imagesReply(`${ESC}[?62;22c`)).toBeNull();
    expect(imagesReply(`${ESC}[?2026;2$y`)).toBeNull();
    expect(imagesReply(`${ESC}_Gi=31;EINVAL${ESC}\\`)).toBeNull();
    expect(imagesReply(`${ESC}[6;16;8t`)).toEqual({ width: 8, height: 16 });
    expect(imagesReply(`${ESC}[6;0;8t`)).toBeNull();
    expect(imagesReply(`${ESC}[6;16;9007199254740992t`)).toBeNull();
  });
});

describe('the box and the line', () => {
  it('fits the field, keeps the aspect at a cell of two to one, and never takes more than twelve rows', () => {
    expect(boxOf(shot, 200)).toEqual({ cols: 43, rows: 12 });
    expect(boxOf({ ...shot, width: 200, height: 100 }, 200)).toEqual({ cols: 20, rows: 5 });
    expect(boxOf({ ...shot, width: 200, height: 100 }, 10)).toEqual({ cols: 10, rows: 3 });
    expect(boxOf({ ...shot, width: 8, height: 8 }, 200)).toEqual({ cols: 1, rows: 1 });
  });

  it('says the size where the terminal draws nothing', () => {
    expect(fallbackLine(shot)).toBe('picture, 1456×819: cannot be shown here');
  });
});

describe('the bytes each protocol takes', () => {
  const placed = { png: shot.png, cols: 4, rows: 2 };

  it('kitty and iTerm2 take the PNG and the box; sixel takes pixels; none takes nothing', () => {
    expect(pictureBytes('kitty', placed).startsWith(`${ESC}_Gf=100,a=T,c=4,r=2,C=1,`)).toBe(true);
    expect(pictureBytes('iterm2', placed).startsWith(`${ESC}]1337;File=inline=1;width=4;height=2`)).toBe(true);
    const six = pictureBytes('sixel', placed);
    expect(six.startsWith(`${ESC}Pq"1;1;4;4`)).toBe(true);
    expect(six.endsWith(`${ESC}\\`)).toBe(true);
    expect(pictureBytes('none', placed)).toBe('');
    expect(pictureBytes('sixel', { ...placed, png: 'bm90IGEgcG5n' })).toBe('');
  });

  it('clips placements to the screen, restores the cursor and leaves the last row clear for advancing protocols', () => {
    const screen = { cols: 10, rows: 8 };
    const at = { row: 6, column: 9, screen, cell: { width: 8, height: 16 } };
    const large = { ...placed, cols: 20, rows: 20 };
    const kitty = pictureBytes('kitty', large, at);
    const iterm = pictureBytes('iterm2', large, at);
    expect(kitty).toContain('c=2,r=3,C=1,');
    expect(iterm).toContain('width=2;height=2;');
    for (const protocol of ['kitty', 'iterm2', 'sixel'] as const) {
      const bytes = pictureBytes(protocol, large, at);
      expect(bytes.startsWith(`${ESC}7${ESC}[6;9H`)).toBe(true);
      expect(bytes.endsWith(`${ESC}8`)).toBe(true);
      const terminal = createTerminal(screen);
      terminal.write(`${ESC}[2;3H`);
      terminal.write(bytes);
      expect(terminal.cursor()).toMatchObject({ row: 1, col: 2 });
      expect(pictureBytes(protocol, large, { ...at, column: 11 })).toBe('');
      expect(pictureBytes(protocol, { ...large, rows: 0 }, at)).toBe('');
    }
    expect(pictureBytes('kitty', large, { ...at, row: 8 })).toContain('r=1,C=1,');
    expect(pictureBytes('iterm2', large, { ...at, row: 8 })).toBe('');
    expect(pictureBytes('sixel', large, { ...at, row: 8 })).toBe('');
    expect(pictureBytes('sixel', large, { ...at, cell: null })).toBe('');
    const tall = { png: pngOf(40, 400, () => [255, 0, 0]).toString('base64'), cols: 4, rows: 1 };
    expect(pictureBytes('sixel', tall, { ...at, column: 1, cell: { width: 10, height: 20 } })).toContain(`${ESC}Pq"1;1;1;18`);
  });

  it('draws the rows of a cut picture at the size they had, on every protocol, and squeezes none', () => {
    // Four bands of colour, one cell row each: the two rows in the middle are the second band and the third.
    const bands = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]] as const;
    const tall = { png: pngOf(8, 64, (_, y) => bands[Math.floor(y / 16)] ?? bands[0]).toString('base64'), cols: 1, rows: 4, height: 64 };
    const middle = partOf(tall, 1, 2);
    if (middle === null) throw new Error('nothing of the picture was left');
    expect(middle).toMatchObject({ rows: 2, cut: { y: 16, h: 32 } });
    const at = { row: 1, column: 1, screen: { cols: 10, rows: 8 }, cell: { width: 8, height: 16 } };
    expect(pictureBytes('kitty', middle, at)).toContain('y=16,h=32,c=1,r=2,');
    const file = /1337;File=[^:]*:([^\u0007]*)/u.exec(pictureBytes('iterm2', middle, at))?.[1] ?? '';
    const shown = decodePng(Buffer.from(file, 'base64'));
    if (!shown.ok) throw new Error(shown.error);
    expect({ height: shown.value.height, first: [...shown.value.rgba.subarray(0, 3)], last: [...shown.value.rgba.subarray(-4, -1)] }).toEqual({ height: 32, first: [0, 255, 0], last: [0, 0, 255] });
    // Only the two bands in view are among the sixel's colours.
    const colours = [...pictureBytes('sixel', middle, at).matchAll(/#\d+;2;(\d+;\d+;\d+)/gu)].map((m) => m[1]);
    expect(new Set(colours)).toEqual(new Set(['0;100;0', '0;0;100']));
  });

  it('never leaves blank rows for a picture it cannot decode: iTerm2 gets it whole, sixel its size in words', () => {
    const huge = { png: pngOf(2560, 1600, () => [0, 0, 0]).toString('base64'), width: 2560, height: 1600 };
    const cut = partOf({ png: huge.png, cols: 38, rows: 12, height: huge.height }, 4, 8);
    if (cut === null) throw new Error('nothing of the picture was left');
    expect(pictureBytes('iterm2', cut)).toContain(`height=8;preserveAspectRatio=1:${huge.png}`);
    const rows = pictureRows(huge, { to: 80, images: 'sixel', fold: { id: 'x', open: false } });
    expect(rows.map((r) => r.cells.map((cell) => cell.text).join('').trim())).toEqual([expect.stringContaining('picture, 2560×1600')]);
    expect(pictureRows({ ...shot, width: 40, height: 40 }, { to: 80, images: 'sixel', fold: { id: 'x', open: false } })[0]?.picture).toBeDefined();
  });

  it('clears every placement for kitty alone: the other two go with the text', () => {
    expect(clearPictures('kitty')).toBe(`${ESC}_Ga=d,d=A${ESC}\\`);
    expect(clearPictures('iterm2')).toBe('');
    expect(clearPictures('sixel')).toBe('');
  });
});

// The owner, 2026-10-27 22:37: a working pane's pictures flickered "like hail". Step one wrote nothing while nothing moved;
// a picture that moved was cleared with every other and its PNG sent again. Each is now sent once and placed by its id.
describe('kitty pictures sent once, then placed by id', () => {
  const blue = pngOf(4, 4, () => [0, 0, 255]).toString('base64');
  const red = pngOf(4, 4, () => [255, 0, 0]).toString('base64');
  const at = (row: number) => ({ row, column: 2, screen: { cols: 80, rows: 24 }, cell: null });
  const spot = (png: string, row: number) => ({ png, cols: 4, rows: 2, at: at(row) });
  it('sends a picture once, moves it by its id and slot, and lets go of what it no longer draws', () => {
    const ids = kittyIdsOf();
    const first = kittyFrame({ spots: [spot(blue, 3)], before: [], ids, whole: false });
    expect(first.bytes).toBe(`${ESC}_Gf=100,a=t,i=100,q=2,m=0;${blue}${ESC}\\${ESC}7${ESC}[3;2H${ESC}_Ga=p,i=100,p=1,c=4,r=2,C=1,q=2${ESC}\\${ESC}8`);
    // The pane scrolled: the same picture two rows up, placed again by its id and slot — no PNG, no clearing.
    const moved = kittyFrame({ spots: [spot(blue, 1)], before: first.shown, ids, whole: false });
    expect(moved.bytes).toBe(`${ESC}7${ESC}[1;2H${ESC}_Ga=p,i=100,p=1,c=4,r=2,C=1,q=2${ESC}\\${ESC}8`);
    // Another picture in its slot: the old placement let go, the new one sent and placed, the old picture's data freed.
    const swapped = kittyFrame({ spots: [spot(red, 1)], before: moved.shown, ids, whole: false });
    expect(swapped.bytes).toBe(`${ESC}_Ga=d,d=i,i=100,p=1,q=2${ESC}\\${ESC}_Gf=100,a=t,i=101,q=2,m=0;${red}${ESC}\\${ESC}7${ESC}[1;2H${ESC}_Ga=p,i=101,p=1,c=4,r=2,C=1,q=2${ESC}\\${ESC}8${ESC}_Ga=d,d=I,i=100,q=2${ESC}\\`);
    // A grid drawn whole again: everything cleared and sent again, as a terminal that reset holds nothing.
    expect(kittyFrame({ spots: [spot(red, 1)], before: swapped.shown, ids, whole: true }).bytes.startsWith(`${clearPictures('kitty')}${ESC}_Gf=100,a=t,i=101,`)).toBe(true);
  });
});
