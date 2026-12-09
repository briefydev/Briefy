// Every terminal's interpreter, on one thread beside the daemon's loop (rooms P1a, task row 3: the room engine; task
// row 15: one thread for all of them). The interpreters ran on the daemon's one loop with no limit on a read, so a
// program flooding its terminal held that loop for every chunk it wrote: a key's call waited 26–68 ms behind the
// parse on node and up to 5.9 s on bun, and every other worker and client waited with it (E155). A thread of its own
// for each terminal cost 19 MB a terminal on bun (50 on node) — the runtime a thread carries, where the terminal
// itself is about one — so one thread reads them all: the runtime is paid once, and each terminal after the first
// costs what its screen holds (E154).
//
// It reads what the daemon hands it in slices of `PTY.sliceMs`, the terminals taking turns a piece at a time, so a
// flooding program never starves a quiet one; it answers what it is asked between two slices. What it holds is asked
// for, never pushed: a frame is worked out here when a client asks (`core/frame.ts`), so a terminal nobody looks
// at costs its parse and nothing else. It says when a screen moved (`frame-tick.ts`, which moved here with the parse
// it waits on), and how far it has read each terminal, so the daemon can stop reading a program this thread is
// behind on. Keys never come through here: the daemon types them into the program itself (`room-vt.ts`), so a key
// never waits on a parse.
import { parentPort, type MessagePort } from 'node:worker_threads';
import { PTY } from '../core/budgets.js';
import type { Size } from '../core/cell.js';
import type { FrameSince, FrameWire, ScreenView } from '../core/rpc.js';
import { talkingTerminal, type Terminal } from '../core/vt.js';
import type { Colours, Ground, Said } from '../core/vt-talk.js';
import { frameOf, screenView } from '../core/frame.js';
import { frameTick, type FrameTick } from './frame-tick.js';

/** What the daemon tells the thread about its terminal `k`. `born` is always a terminal's first word; `end` its last. */
export type ToThread = { readonly k: number } & (
  | { readonly t: 'born'; readonly size: Size; readonly ground: Ground }
  | { readonly t: 'bytes'; readonly text: string }
  | { readonly t: 'typed' }
  | { readonly t: 'resize'; readonly size: Size }
  | { readonly t: 'ground'; readonly ground: Ground }
  | { readonly t: 'frame'; readonly id: number; readonly since: FrameSince | null }
  | { readonly t: 'view'; readonly id: number }
  | { readonly t: 'end'; readonly id: number }
);

/** What the program told its terminal that says what it is doing (rooms P1b, the signal ladder): its title, the
 *  bells and notifications it has sent so far, and its progress (`vt-talk.ts`). */
export type Signs = Pick<Said, 'title' | 'bells' | 'progress'>;

/** The last of a terminal: what its pane shows once its program has gone. */
export type Last = { readonly frame: FrameWire; readonly view: ScreenView };

/** What the thread tells the daemon about its terminal `k`: an answer the program asked its terminal for, that the
 *  screen moved, how many characters it has read since it last said, and what it was asked. */
export type FromThread = { readonly k: number } & (
  | { readonly t: 'reply'; readonly bytes: string }
  | { readonly t: 'moved'; readonly paste: boolean; readonly colours: Colours; readonly signs: Signs }
  | { readonly t: 'read'; readonly chars: number }
  | { readonly t: 'frame'; readonly id: number; readonly frame: FrameWire }
  | { readonly t: 'view'; readonly id: number; readonly view: ScreenView }
  | { readonly t: 'end'; readonly id: number; readonly last: Last }
);

/** A frame the program draws whole (mode 2026) is shown once it is drawn — or after this, should it never say so:
 *  a program that dies mid-frame must not freeze its pane. */
const SYNC_HOLD_MS = 150;
const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;

/** Where a piece of `text` ends: `PTY.pieceChars` in, or one short where that would cut a surrogate pair. */
const pieceEnd = (text: string): number => {
  if (text.length <= PTY.pieceChars) return text.length;
  const last = text.charCodeAt(PTY.pieceChars - 1);
  return last >= HIGH_SURROGATE_MIN && last <= HIGH_SURROGATE_MAX ? PTY.pieceChars - 1 : PTY.pieceChars;
};

/** One terminal on the thread: its interpreter, its tick, what it has been handed and not read, and when a slice
 *  last read it — a frame the program draws whole is held from then. */
type Served = { readonly term: Terminal; readonly ticks: FrameTick; readonly unread: string[]; readonly read: { at: number } };

const serveAll = (port: MessagePort): ((m: ToThread) => void) => {
  const post = (m: FromThread): void => {
    port.postMessage(m);
  };
  const terminals = new Map<number, Served>();
  /** Every terminal with something unread, once, in the order they take their turns. */
  const turns: number[] = [];
  let reading = false;

  const born = (k: number, size: Size, ground: Ground): Served => {
    const { term, answerInto } = talkingTerminal(size, ground);
    answerInto((bytes) => {
      post({ k, t: 'reply', bytes });
    });
    const read = { at: performance.now() };
    const ticks = frameTick({
      gapMs: PTY.frameGapMs,
      holdFor: () => {
        const quiet = performance.now() - read.at;
        return term.said().sync && quiet < SYNC_HOLD_MS ? SYNC_HOLD_MS - quiet : 0;
      },
      show: () => {
        const said = term.said();
        post({ k, t: 'moved', paste: term.modes().paste, colours: said.colours, signs: { title: said.title, bells: said.bells, progress: said.progress } });
      },
    });
    return { term, ticks, unread: [], read };
  };

  /** A piece of the unread of the terminal whose turn it is, counted in `chars`; with more to read, it goes to the
   *  back of the line. */
  const piece = (chars: Map<number, number>): void => {
    const k = turns.shift() ?? 0;
    const s = terminals.get(k);
    const text = s?.unread.shift();
    if (s === undefined || text === undefined) return;
    const end = pieceEnd(text);
    if (end < text.length) s.unread.unshift(text.slice(end));
    s.term.write(text.slice(0, end));
    chars.set(k, (chars.get(k) ?? 0) + end);
    if (s.unread.length > 0) turns.push(k);
  };

  /** What a slice read: each terminal it read has moved, and the daemon is told how far it got. */
  const told = (chars: ReadonlyMap<number, number>): void => {
    const now = performance.now();
    for (const [k, read] of chars) {
      const s = terminals.get(k);
      if (s === undefined) continue;
      s.read.at = now;
      s.ticks.moved();
      post({ k, t: 'read', chars: read });
    }
  };

  /** One slice: the terminals' pieces in turn until the slice's time is spent, then whatever was asked meanwhile. */
  const slice = (pieces = Infinity): void => {
    const began = performance.now();
    const chars = new Map<number, number>();
    let read = 0;
    while (turns.length > 0 && read < pieces && performance.now() - began < PTY.sliceMs) { piece(chars); read += 1; }
    told(chars);
    reading = turns.length > 0;
    if (reading) setImmediate(slice);
  };

  /** The terminal's program has gone: everything it was handed is read at once, and nothing after is. */
  const ended = (k: number, s: Served, id: number): void => {
    terminals.delete(k);
    const turn = turns.indexOf(k);
    if (turn >= 0) turns.splice(turn, 1);
    s.ticks.stop();
    for (const text of s.unread.splice(0)) s.term.write(text);
    post({ k, t: 'end', id, last: { frame: frameOf(s.term, null), view: screenView(s.term) } });
  };

  /** What the daemon says about a terminal the thread has. */
  const heard = (s: Served, m: Exclude<ToThread, { readonly t: 'born' }>): void => {
    switch (m.t) {
      case 'bytes':
        if (s.unread.length === 0) turns.push(m.k);
        s.unread.push(m.text);
        // Start with one piece so queued messages from another terminal arrive before a flood's next slice.
        if (!reading) slice(1);
        return;
      case 'typed':
        s.ticks.typed();
        return;
      case 'resize':
        s.term.resize(m.size);
        s.ticks.resized();
        return;
      case 'ground':
        s.term.ground(m.ground);
        return;
      case 'frame':
        post({ k: m.k, t: 'frame', id: m.id, frame: frameOf(s.term, m.since) });
        return;
      case 'view':
        post({ k: m.k, t: 'view', id: m.id, view: screenView(s.term) });
        return;
      case 'end':
        ended(m.k, s, m.id);
        return;
    }
  };

  return (m) => {
    if (m.t === 'born') {
      terminals.set(m.k, born(m.k, m.size, m.ground));
      return;
    }
    // Nothing after the end: bytes that were on their way when the program was closed draw on a screen already kept.
    const s = terminals.get(m.k);
    if (s !== undefined) heard(s, m);
  };
};

const port = parentPort;
if (port !== null) port.on('message', serveAll(port));
