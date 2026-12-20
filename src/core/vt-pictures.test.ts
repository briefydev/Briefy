// The pictures a program draws in its terminal (`vt-pictures.ts`): read from each of the three protocols, anchored to
// their cell, moved with their row into the scrollback, bounded, and never left on the screen as bytes.
import { deflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { WORKER } from './budgets.js';
import { renderGrid } from './cell.js';
import { kittyPicture, sixel, walkSixel, type Canvas } from './vt-picture-decode.js';
import { createTerminal, talkingTerminal } from './vt.js';
import { decodePng, encodePng } from '../ui/paint/png.js';

const E = '\u001b';
const ST = `${E}\\`;
const red = (width: number, height: number): string => encodePng({ width, height, rgba: new Uint8Array(width * height * 4).fill(255) });
const iterm = (png: string, size = ''): string => `${E}]1337;File=inline=1${size}:${png}\u0007`;
const shown = (t: ReturnType<typeof createTerminal>): readonly string[] => renderGrid(t.grid()).map((l) => l.trimEnd());

describe('a picture a program draws in its pane', () => {
  it('reads an iTerm2 inline picture at its cell, sized in cells, with the cursor beside its last row and no bytes left on screen', () => {
    const t = createTerminal({ cols: 20, rows: 6 });
    t.write(`ab${iterm(red(30, 40), ';width=3;height=2')}cd`);
    expect(t.pictures()).toMatchObject([{ at: 0, col: 2, cols: 3, rows: 2, width: 30, height: 40 }]);
    expect(t.pictures()[0]?.png).toBe(red(30, 40));
    expect(shown(t)).toEqual(['ab', '     cd', '', '', '', '']);
  });

  it('reads a kitty picture sent in pieces, answers a query by its id, and puts a sent picture where it is placed', () => {
    const replies: string[] = [];
    const { term: t, answerInto } = talkingTerminal({ cols: 20, rows: 6 }, { fg: '#ffffff', bg: '#000000' });
    answerInto((bytes) => { replies.push(bytes); });
    const png = red(20, 20);
    t.write(`${E}_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA${ST}`);
    expect(replies).toEqual([`${E}_Gi=31;OK${ST}`]);
    t.write(`${E}_Ga=T,f=100,c=4,r=1,m=1;${png.slice(0, 10)}${ST}${E}_Gm=0;${png.slice(10)}${ST}x`);
    t.write(`\r\n${E}_Ga=t,f=100,i=7,q=2;${png}${ST}${E}_Ga=p,i=7,c=2,r=1,C=1${ST}`);
    expect(t.pictures()).toMatchObject([{ at: 0, col: 0, cols: 4, rows: 1, png }, { at: 1, col: 0, cols: 2, rows: 1, png }]);
    expect(shown(t)[0]).toBe('    x');
    t.write(`${E}_Ga=d,d=i,i=7${ST}`);
    expect(t.pictures()).toHaveLength(1);
  });

  it('reads sixel bands into pixels, its colour from the palette, the cursor under the picture', () => {
    const t = createTerminal({ cols: 20, rows: 6 });
    t.write(`${E}Pq#1;2;100;0;0#1~~-~~${ST}z`);
    const [pic] = t.pictures();
    expect(pic).toMatchObject({ at: 0, col: 0, width: 2, height: 12, cols: 1, rows: 1 });
    const pixels = decodePng(Buffer.from(pic?.png ?? '', 'base64'));
    expect(pixels.ok ? [...pixels.value.rgba.slice(0, 4)] : []).toEqual([255, 0, 0, 255]);
    expect(shown(t)[1]).toBe('z');
  });

  it('keeps reading a picture whose sequence a chunk cuts anywhere, its opening too', () => {
    const t = createTerminal({ cols: 20, rows: 4 });
    const whole = `ok${iterm(red(10, 20))}!`;
    for (const at of [3, 9, 30]) {
      t.write(`${E}[2J${E}[H`);
      t.write(whole.slice(0, at));
      t.write(whole.slice(at));
      expect(t.pictures()).toHaveLength(1);
      expect(shown(t)[0]).toBe('ok !');
    }
  });

  it('moves a picture with its row into the scrollback, and lets it go with the scrollback or a cleared screen', () => {
    const t = createTerminal({ cols: 20, rows: 3 });
    t.write(`top${iterm(red(10, 20))}\r\n1\r\n2\r\n3`);
    expect(t.retired()).toBe(1);
    expect(t.pictures()).toMatchObject([{ at: 0, col: 3 }]);
    t.write(`\r\n${iterm(red(10, 20))}${E}[2J`);
    expect(t.pictures()).toMatchObject([{ at: 0 }]);
    t.write('\r\n'.repeat(WORKER.scrollbackRows + 3));
    expect(t.pictures()).toEqual([]);
  });

  it('holds at most its bound, letting the oldest go and saying so in its place', () => {
    const t = createTerminal({ cols: 20, rows: 10 });
    const big = Buffer.concat([Buffer.from(red(1, 1), 'base64'), Buffer.alloc(Math.ceil((WORKER.paneImageChars / 2) * 0.75))]).toString('base64');
    for (let i = 0; i < 3; i += 1) t.write(`${iterm(big)}\r\n`);
    const pics = t.pictures();
    expect(pics.map((p) => p.png === undefined)).toEqual([true, true, false]);
    expect(pics[0]?.held).toMatch(/^let go: a pane keeps at most \d+ MB of pictures$/u);
  });
});

describe('a picture costs no more to read than the picture itself', () => {
  const keys = (k: Readonly<Record<string, string>>): ReadonlyMap<string, string> => new Map(Object.entries(k));
  const pixelsOf = (d: { readonly png: string | null }): readonly number[] => {
    const read = decodePng(Buffer.from(d.png ?? '', 'base64'));
    return read.ok ? [...read.value.rgba] : [];
  };

  it('paints a sixel only within its width and its budget of pixels, and holds one that paints past it', () => {
    let puts = 0;
    const counted = (left: number): Canvas => ({ put: () => { puts += 1; }, width: 100, left });
    walkSixel('!100~$!1000000~', counted(Number.MAX_SAFE_INTEGER));
    expect(puts).toBe(2 * 6 * 100);
    puts = 0;
    const repaints = `!100~${'$!100~'.repeat(10_000)}`;
    const canvas = counted(3 * 6 * 100);
    walkSixel(repaints, canvas);
    expect([puts, canvas.left]).toEqual([3 * 6 * 100, -1]);
    expect(sixel(repaints)).toMatchObject({ png: null, held: 'a sixel picture that paints more than it may' });
  });

  it('inflates a kitty picture no further than the pixels it declares, whole numbers only, and reads one that fits the same', () => {
    const z = (bytes: Buffer): string => deflateSync(bytes).toString('base64');
    const rgba = keys({ f: '32', s: '2', v: '1', o: 'z' });
    expect(pixelsOf(kittyPicture(rgba, z(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]))))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(pixelsOf(kittyPicture(keys({ f: '24', s: '1', v: '1' }), Buffer.from([1, 2, 3]).toString('base64')))).toEqual([1, 2, 3, 255]);
    for (const [k, bytes] of [[rgba, 2 * 4 + 1], [rgba, 2 * 4 * 100_000], [keys({ f: '100', o: 'z' }), WORKER.paneImageChars]] as const) {
      expect(kittyPicture(k, z(Buffer.alloc(bytes)))).toMatchObject({ png: null, held: 'a kitty picture that does not inflate within its size' });
    }
    for (const [s, v] of [['1.5', '2'], ['-2', '2'], ['Infinity', '1'], ['5000000', '1']] as const) {
      expect(kittyPicture(keys({ f: '24', s, v }), 'A'.repeat(64))).toMatchObject({ png: null, held: 'a kitty picture whose size does not match its pixels' });
    }
  });

  it('holds a picture sent in pieces past the bound, and moves the cursor no further than the pane keeps', () => {
    const t = createTerminal({ cols: 20, rows: 4 });
    const half = 'A'.repeat(WORKER.paneImageChars / 2 + 4);
    t.write(`${E}_Ga=T,f=100,m=1;${half}${ST}${E}_Gm=1;${half}${ST}${E}_Gm=0;AAAA${ST}`);
    expect(t.pictures()[0]?.held).toMatch(/^let go: /u);
    for (const r of ['99999999', 'Infinity']) {
      const tall = createTerminal({ cols: 20, rows: 4 });
      tall.write(`${E}_Ga=T,f=100,r=${r};${red(1, 1)}${ST}`);
      expect([tall.pictures()[0]?.rows, tall.retired()]).toEqual([4 + WORKER.scrollbackRows, WORKER.scrollbackRows]);
    }
  });

  it('holds a picture whose decoder throws, with the reason, and goes on reading the pane', async () => {
    vi.resetModules();
    vi.doMock('./vt-picture-decode.js', async (real) => ({ ...(await real<typeof import('./vt-picture-decode.js')>()), sixel: () => { throw new RangeError('no sixel'); } }));
    const fresh = await import('./vt.js');
    vi.doUnmock('./vt-picture-decode.js');
    vi.resetModules();
    const t = fresh.createTerminal({ cols: 20, rows: 4 });
    t.write(`${E}Pq~${ST}ok`);
    expect(t.pictures()).toMatchObject([{ held: 'a picture Briefy cannot read: no sixel' }]);
    expect(shown(t)[1]).toBe('ok');
  });
});
