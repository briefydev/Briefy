// What the terminal says back (task row 7): the questions a program waits on at start are answered in xterm's own
// words — by xterm's terminal itself where it answers, by `vt-talk.ts` where it does not — the ones it may not have
// (the clipboard's contents) are not, and what it tells the terminal — its title,
// its mouse, a copy, a frame drawn whole — is kept for the pane. Each answer is what a real program asks: a
// crossterm program reads the cursor (CPR) and quits without it; a colour-aware one asks the ground (OSC 11).
import { describe, expect, it } from 'vitest';
import { renderGrid } from './cell.js';
import { createTerminal, type Terminal } from './vt.js';
import { mouseBytes, type Ground, type Pointer, type Said } from './vt-talk.js';
import { keysCall, keysIn, keysParams } from './rpc.js';

const E = '\u001b';
const BEL = '\u0007';
const GROUND: Ground = { fg: '#e4ebe6', bg: '#11111d' };

const talking = (cols = 20, rows = 5): { readonly t: Terminal; readonly heard: string[] } => {
  const heard: string[] = [];
  const t = createTerminal({ cols, rows }, null, { reply: (b) => heard.push(b), ground: GROUND });
  return { t, heard };
};

describe('the questions a program waits on', () => {
  it('tells where the cursor is (CPR, and the private form), 1-based, on whichever screen is up', () => {
    const { t, heard } = talking();
    t.write(`${E}[3;7H${E}[6n${E}[?6n`);
    expect(heard).toEqual([`${E}[3;7R`, `${E}[?3;7R`]);
    t.write(`${E}[?1049h${E}[1;2H${E}[6n`);
    expect(heard.at(-1)).toBe(`${E}[1;2R`);
  });

  it('says it is a terminal: status, primary and secondary attributes, version, and its size in cells', () => {
    const { t, heard } = talking(80, 24);
    t.write(`${E}[5n${E}[c${E}[0c${E}[>c${E}[>q${E}[18t`);
    expect(heard).toEqual([`${E}[0n`, `${E}[?1;2c`, `${E}[?1;2c`, `${E}[>0;276;0c`, `${E}P>|briefy${E}\\`, `${E}[8;24;80t`]);
  });

  it('reports a mode as set, reset or unknown (DECRQM), for the modes it keeps', () => {
    const { t, heard } = talking();
    t.write(`${E}[?2004h${E}[?1002h${E}[?2004$p${E}[?1002$p${E}[?1000$p${E}[?2026$p${E}[?9999$p${E}[4$p`);
    // Insert mode (4) is one xterm keeps, and it is off.
    expect(heard).toEqual([`${E}[?2004;1$y`, `${E}[?1002;1$y`, `${E}[?1000;2$y`, `${E}[?2026;2$y`, `${E}[?9999;0$y`, `${E}[4;2$y`]);
  });

  it('answers the colours asked for in the terminator they were asked in, and never the clipboard', () => {
    const { t, heard } = talking();
    t.write(`${E}]11;?${BEL}${E}]10;?${E}\\${E}]52;c;?${BEL}`);
    expect(heard).toEqual([`${E}]11;rgb:1111/1111/1d1d${BEL}`, `${E}]10;rgb:e4e4/ebeb/e6e6${E}\\`]);
  });

  it('answers the kitty keyboard query with the flags in force, and draws none of it (rooms task row 2)', () => {
    const { t, heard } = talking();
    t.write(`${E}[?u${E}[cok`);
    expect(heard).toEqual([`${E}[?0u`, `${E}[?1;2c`]);
    expect(renderGrid(t.grid())[0]?.trimEnd()).toBe('ok');
  });

  it('answers a question split across two writes once it is whole', () => {
    const { t, heard } = talking();
    t.write(`${E}[`);
    expect(heard).toEqual([]);
    t.write('6n');
    expect(heard).toEqual([`${E}[1;1R`]);
  });

  it('answers nothing where nobody is listening: a screen only read back', () => {
    const t = createTerminal({ cols: 10, rows: 2 });
    t.write(`${E}[6nhi`);
    expect(renderGrid(t.grid())[0]?.trimEnd()).toBe('hi');
  });
});

describe('what a program tells its terminal', () => {
  it('keeps the title, the mouse it wants, a frame drawn whole, and each copy counted', () => {
    const { t } = talking();
    t.write(`${E}]0;✳ fixing tests${BEL}${E}[?1003h${E}[?1006h${E}[?2026h`);
    expect(t.said()).toMatchObject({ title: '✳ fixing tests', mouse: 1003, sgr: true, sync: true, clip: null });
    t.write(`${E}]52;c;${Buffer.from('npm test').toString('base64')}${BEL}${E}[?2026l${E}[?1003l`);
    expect(t.said()).toMatchObject({ mouse: 0, sync: false, clip: { seq: 1, text: 'npm test' } });
    t.write(`${E}]52;c;${Buffer.from('again').toString('base64')}${E}\\${E}c`);
    // A full reset is the screen's: the next copy is still counted after the last.
    expect(t.said().clip).toEqual({ seq: 2, text: 'again' });
    // A copy too long to hold is counted, with its length and without its text, so the pane can say it was not copied.
    t.write(`${E}]52;c;${Buffer.from('x'.repeat(70_000)).toString('base64')}${BEL}`);
    expect(t.said().clip).toEqual({ seq: 3, text: '', dropped: 70_000 });
    t.write(`${E}[6n`);
  });

  it('counts a bell and a notification, and keeps the progress bar, for a room to read (rooms task row 4)', () => {
    const { t } = talking();
    t.write(`a${BEL}b${E}]9;done${BEL}${E}]777;notify;title;body${BEL}`);
    expect(t.said()).toMatchObject({ bells: 3, progress: 0 });
    t.write(`${E}]9;4;3;${BEL}`);
    expect(t.said()).toMatchObject({ bells: 3, progress: 3 });
    t.write(`${E}]9;4;0;${BEL}`);
    expect(t.said().progress).toBe(0);
  });

  it('keeps answering after a full reset', () => {
    const { t, heard } = talking();
    t.write(`${E}c${E}[6n`);
    expect(heard).toEqual([`${E}[1;1R`]);
  });
});

describe('the mouse, as the program asked to hear it', () => {
  const at = { col: 4, row: 2 };
  /** The bytes, read as the one-byte characters they are. */
  const said = (said: Pick<Said, 'mouse' | 'sgr'>, p: Pointer): string => Buffer.from(mouseBytes(said, p)).toString('latin1');
  it('encodes a press, a release and the wheel in SGR, 1-based', () => {
    const sgr = { mouse: 1000, sgr: true } as const;
    expect(said(sgr, { kind: 'down', button: 0, ...at })).toBe(`${E}[<0;5;3M`);
    expect(said(sgr, { kind: 'up', button: 0, ...at })).toBe(`${E}[<0;5;3m`);
    expect(said(sgr, { kind: 'wheel', button: 65, ...at })).toBe(`${E}[<65;5;3M`);
  });

  it('reports moves only as asked: none on 1000, drags on 1002, every one on 1003', () => {
    const drag = { kind: 'move', button: 0, ...at } as const;
    const bare = { kind: 'move', button: 3, ...at } as const;
    expect(said({ mouse: 1000, sgr: true }, drag)).toBe('');
    expect(said({ mouse: 1002, sgr: true }, drag)).toBe(`${E}[<32;5;3M`);
    expect(said({ mouse: 1002, sgr: true }, bare)).toBe('');
    expect(said({ mouse: 1003, sgr: true }, bare)).toBe(`${E}[<35;5;3M`);
  });

  it('falls back to the X10 bytes a program that never asked for SGR reads, and says nothing when not asked', () => {
    expect(said({ mouse: 1000, sgr: false }, { kind: 'down', button: 0, ...at })).toBe(`${E}[M ${String.fromCharCode(37, 35)}`);
    expect(said({ mouse: 0, sgr: true }, { kind: 'down', button: 0, ...at })).toBe('');
  });

  it('names every cell one X10 byte can, up to column 223, and none past it', () => {
    const x10 = { mouse: 1000, sgr: false } as const;
    expect([...mouseBytes(x10, { kind: 'down', button: 0, col: 222, row: 1 })]).toEqual([0x1b, 0x5b, 0x4d, 32, 255, 34]);
    expect(said(x10, { kind: 'down', button: 0, col: 223, row: 2 })).toBe('');
    expect(said(x10, { kind: 'down', button: 0, col: 2, row: 223 })).toBe('');
  });

  it('a click at column 150 reaches the daemon as the exact X10 bytes, never re-encoded as text', () => {
    const wire = keysParams.parse(JSON.parse(JSON.stringify(keysCall('7', mouseBytes({ mouse: 1000, sgr: false }, { kind: 'down', button: 0, col: 150, row: 3 })))));
    expect([...keysIn(wire)]).toEqual([0x1b, 0x5b, 0x4d, 32, 150 + 1 + 32, 3 + 1 + 32]);
  });
});

describe('the pane changing colours under the program (row 90)', () => {
  const PAPER: Ground = { fg: '#2b2722', bg: '#f4efe6' };

  it('answers the new ground from then on; tells dark or light where the program asked to hear (2031)', () => {
    const { t, heard } = talking();
    expect(t.said().colours).toBe('unasked');
    t.write(`${E}]11;?${BEL}`);
    expect(t.said().colours).toBe('once');
    // Asked once and never to be told: nothing is pushed, the next question has the new answer.
    t.ground(PAPER);
    expect(heard).toEqual([`${E}]11;rgb:1111/1111/1d1d${BEL}`]);
    t.write(`${E}]11;?${BEL}`);
    expect(heard.at(-1)).toBe(`${E}]11;rgb:f4f4/efef/e6e6${BEL}`);
    t.write(`${E}[?2031h${E}[?2031$p${E}[?996n`);
    expect(t.said().colours).toBe('live');
    expect(heard.slice(-2)).toEqual([`${E}[?2031;1$y`, `${E}[?997;2n`]);
    t.ground(GROUND);
    expect(heard.at(-1)).toBe(`${E}[?997;1n`);
    t.write(`${E}[?2031l`);
    t.ground(PAPER);
    expect(heard.at(-1)).toBe(`${E}[?997;1n`);
  });

  it('keeps what was asked across a reset (RIS), and tells nothing to a screen nobody runs', () => {
    const { t } = talking();
    t.write(`${E}]10;?${BEL}${E}c`);
    expect(t.said().colours).toBe('once');
    const read = createTerminal({ cols: 4, rows: 2 });
    read.write(`${E}[?2031h`);
    expect(() => {
      read.ground(GROUND);
    }).not.toThrow();
  });
});
