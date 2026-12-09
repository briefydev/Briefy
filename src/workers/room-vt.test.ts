// The room engine (rooms P1a, task row 3): a terminal's interpreter reads on a thread of its own. The daemon's loop
// hands it a flood and stays free; a program the thread is behind on is not read; what the program asks its
// terminal is answered into it; and the screen outlives the thread.
import { describe, expect, it } from 'vitest';
import { PTY } from '../core/budgets.js';
import { DARK_GROUND } from '../core/vt-talk.js';
import { weighed } from '../harness/speed-fixture.js';
import { screenText, until } from './fixture.js';
import { regroundAll, roomVt, type RoomVt } from './room-vt.js';

/** Wide and short: little to scroll, so the thread's reading stays light beside the tests running with it. */
const SIZE = { cols: 200, rows: 5 } as const;
const ESC = '\u001b';
const WAIT_MS = 10_000;
const CHUNK = 65_536;
/** Eight chunks of a flood: read on the daemon's loop by this same interpreter, they held it 32–38 ms on bun and
 *  40–45 on node (measured 2026-09-26). Handing them over is eight messages, far under any read of them. */
const FLOOD_CHUNKS = 8;

/** A program behind the terminal, recording what the terminal did to it. */
const program = (answered?: () => void): { readonly typed: string[]; readonly pauses: () => number; readonly resumes: () => number; readonly into: (vt: RoomVt) => void } => {
  const typed: string[] = [];
  let pauses = 0;
  let resumes = 0;
  return {
    typed,
    pauses: () => pauses,
    resumes: () => resumes,
    into: (vt) => {
      vt.into({ write: (bytes) => { typed.push(bytes); answered?.(); }, pause: () => (pauses += 1), resume: () => (resumes += 1) });
    },
  };
};

const opened = (answered?: () => void): { readonly vt: RoomVt; readonly p: ReturnType<typeof program> } => {
  const vt = roomVt({ size: SIZE, ground: DARK_GROUND, moved: () => undefined });
  const p = program(answered);
  p.into(vt);
  return { vt, p };
};

describe('a terminal read on a thread of its own', () => {
  it('draws what the program wrote, and answers what it asks into its input', async () => {
    const { vt, p } = opened();
    vt.read(`hello${ESC}[6n`);
    expect(await until(() => p.typed.length > 0, WAIT_MS)).toBe(true);
    expect(p.typed).toEqual([`${ESC}[1;6R`]);
    expect(await screenText(vt)).toContain('hello');
    await vt.close();
  });

  it('only hands a flood over: the daemon’s loop never reads it', async () => {
    const { vt } = opened();
    const line = `${'x'.repeat(SIZE.cols - 1)}\r\n`;
    const flood = line.repeat(Math.ceil((CHUNK * FLOOD_CHUNKS) / line.length));
    const chunks = Array.from({ length: Math.ceil(flood.length / CHUNK) }, (_, i) => flood.slice(i * CHUNK, (i + 1) * CHUNK));
    // Handing is a message a chunk: the loop reads not one chunk's worth of characters, where an interpreter on it
    // would read every one of the flood's (rule 3: weighed in reads, not timed).
    expect(weighed(() => { for (const chunk of chunks) vt.read(chunk); })).toBeLessThan(CHUNK);
    // …and the thread has read all of it by the time it answers.
    expect(await screenText(vt)).toContain('x'.repeat(SIZE.cols - 1));
    await vt.close();
  });

  it('stops reading a program the thread is behind on, and reads it again once it has caught up', async () => {
    const { vt, p } = opened();
    // Handed over with no turn of the loop between: nothing the thread read can have been heard yet.
    for (let i = 0; i < 3; i += 1) vt.read('y'.repeat(PTY.behindChars));
    expect(p.pauses()).toBe(1);
    expect(await until(() => p.resumes() === 1, WAIT_MS)).toBe(true);
    await vt.close();
  });

  it('keeps the last of its screen once closed, with nothing left unread', async () => {
    const { vt } = opened();
    vt.read('the last words');
    await vt.close();
    const frame = await vt.frame(null);
    expect(frame.ok && frame.value.whole).toBe(true);
    expect(await screenText(vt)).toContain('the last words');
  });
});

/** A flood long enough that the thread is still reading it well after a quiet terminal's few bytes are drawn. */
const LONG_FLOOD_CHUNKS = 64;

describe('one thread for every terminal (task row 15)', () => {
  it('draws each terminal’s own program and answers each into its own input', async () => {
    const a = opened();
    const b = opened();
    a.vt.read(`first${ESC}[6n`);
    b.vt.read('second');
    expect(await until(() => a.p.typed.length > 0, WAIT_MS)).toBe(true);
    expect([a.p.typed, b.p.typed]).toEqual([[`${ESC}[1;6R`], []]);
    expect([await screenText(a.vt), await screenText(b.vt)]).toEqual([expect.stringContaining('first'), expect.not.stringContaining('first')]);
    expect(await screenText(b.vt)).toContain('second');
    await Promise.all([a.vt.close(), b.vt.close()]);
  });

  it('never lets a flooding terminal starve a quiet one: they take turns a piece at a time', async () => {
    const order: string[] = [];
    const loud = opened(() => { order.push('loud'); });
    const quiet = opened(() => { order.push('quiet'); });
    const line = `${'z'.repeat(SIZE.cols - 1)}\r\n`;
    const flood = `${line.repeat(Math.ceil((CHUNK * LONG_FLOOD_CHUNKS) / line.length))}the end of the flood${ESC}[6n`;
    for (let at = 0; at < flood.length; at += CHUNK) loud.vt.read(flood.slice(at, at + CHUNK));
    quiet.vt.read(`a quiet line${ESC}[6n`);
    // Replies mark parse order on the thread; a later frame RPC can arrive after the flood has already ended.
    expect(await until(() => order.length > 0, WAIT_MS)).toBe(true);
    expect(order[0]).toBe('quiet');
    await Promise.all([loud.vt.close(), quiet.vt.close()]);
    expect(await screenText(loud.vt)).toContain('the end of the flood');
    expect(order).toEqual(['quiet', 'loud']);
  });

  it('lets the thread go with the last terminal, and the next terminal starts another', async () => {
    const first = opened();
    first.vt.read('before');
    await first.vt.close();
    const next = opened();
    next.vt.read(`after${ESC}[6n`);
    expect(await until(() => next.p.typed.length > 0, WAIT_MS)).toBe(true);
    expect(await screenText(next.vt)).toContain('after');
    await next.vt.close();
  });
});

describe('the pane changing colours under its programs (row 90)', () => {
  /** A terminal and a count of its screen's moves: what its program said is the daemon's once it has moved. */
  const moving = (): { readonly vt: RoomVt; readonly p: ReturnType<typeof program>; readonly moves: () => number } => {
    let moves = 0;
    const vt = roomVt({ size: SIZE, ground: DARK_GROUND, moved: () => (moves += 1) });
    const p = program();
    p.into(vt);
    return { vt, p, moves: () => moves };
  };

  it('tells every open terminal, pushes where a program asked to hear, and counts the ones that keep the old look', async () => {
    const once = moving();
    const live = moving();
    once.vt.read(`${ESC}]11;?${ESC}\\codex`);
    live.vt.read(`${ESC}[?2031h${ESC}]11;?${ESC}\\claude`);
    expect(await until(() => once.moves() > 0 && live.moves() > 0, WAIT_MS)).toBe(true);
    expect(regroundAll({ fg: '#2b2722', bg: '#f4efe6' })).toBe(1);
    expect(await until(() => live.p.typed.includes(`${ESC}[?997;2n`), WAIT_MS)).toBe(true);
    // The one that asked once hears nothing, and its next question has the new ground.
    once.vt.read(`${ESC}]11;?${ESC}\\`);
    expect(await until(() => once.p.typed.length === 2, WAIT_MS)).toBe(true);
    expect(once.p.typed).toEqual([`${ESC}]11;rgb:0000/0000/0000${ESC}\\`, `${ESC}]11;rgb:f4f4/efef/e6e6${ESC}\\`]);
    await Promise.all([once.vt.close(), live.vt.close()]);
  });
});
