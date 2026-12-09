// The daemon's half of a terminal whose interpreter reads on the terminals' thread (rooms P1a, task rows 3 and 15;
// the thread is `vt-thread.ts`). The daemon reads the program and hands the thread every chunk; it types every key
// into the program itself — the control lane: a key, a Ctrl+C, never waits behind a parse — and asks the thread for
// a frame when a client asks the daemon for one.
//
// **One thread for every terminal** (task row 15). A thread each cost 19 MB a terminal on bun: the runtime a thread
// carries, paid again for every open room. The thread starts with the first terminal and is let go with the last,
// so a daemon with no terminal carries none; every message names the terminal it is about.
//
// **A flood is met by the program waiting, never by a queue that grows.** Once the thread is `PTY.behindChars`
// behind on a terminal, the daemon stops reading that terminal's program until it is back under
// `PTY.caughtUpChars`: the program's terminal fills and it blocks on its next write, as it would on any terminal
// that cannot keep up (VS Code's watermarks; tmux drops output instead). The daemon's own loop, which every client
// and worker shares, is never the one that waits.
import { PTY } from '../core/budgets.js';
import type { Size } from '../core/cell.js';
import { err, ok, type Result } from '../core/result.js';
import type { FrameWire, ScreenView } from '../core/rpc.js';
import type { Colours, Ground } from '../core/vt-talk.js';
import type { WorkerScreen } from './adapter.js';
import { threadHub, type Ear as TheirEar } from './thread-hub.js';
import type { FromThread, Last, Signs, ToThread } from './vt-thread.js';

/** The program behind the terminal: what is typed into it, and whether it is read. */
type Program = { readonly write: (bytes: string) => void; readonly pause: () => void; readonly resume: () => void };

/** The screen's two questions are the worker screen's own, answered by the thread (`WorkerScreen`). */
export type RoomVt = Pick<WorkerScreen, 'frame' | 'view'> & {
  /** What the program wrote, as it arrives. */
  readonly read: (text: string) => void;
  /** A key went into the program: its echo is shown at once. */
  readonly typed: () => void;
  readonly resize: (size: Size) => void;
  /** Whether the program asked for a paste to be bracketed (2004), as of its screen's last move. */
  readonly paste: () => boolean;
  /** The program the terminal answers into and reads from, once it runs. */
  readonly into: (program: Program) => void;
  /** Everything read, the last of the screen kept and the terminal let go: the screen stays, answered from that. */
  readonly close: () => Promise<void>;
};

type Owed<T> = { readonly wait: (id: number) => Promise<Result<T, string>>; readonly pay: (id: number, value: T) => void; readonly fail: (why: string) => void };

/** Answers the thread owes, by request: paid as they come, and failed all at once should the thread go. */
const owed = <T>(): Owed<T> => {
  const waiting = new Map<number, (r: Result<T, string>) => void>();
  return {
    wait: (id) =>
      new Promise((resolve) => {
        waiting.set(id, resolve);
      }),
    pay: (id, value) => {
      waiting.get(id)?.(ok(value));
      waiting.delete(id);
    },
    fail: (why) => {
      for (const settle of waiting.values()) settle(err(why));
      waiting.clear();
    },
  };
};

const CLOSED = 'the terminal has closed';

/** What a terminal hears from the thread, how it is told the thread has gone, and what its program knows of its colours. */
type Ear = TheirEar<FromThread> & { readonly colours: () => Colours };

/** The terminals' thread, started with the first terminal. A thread that fails takes its terminals' screens with it
 *  and the next terminal starts another. */
const hub = threadHub<ToThread, FromThread, Ear>({ path: 'workers/vt-thread', named: "the terminals' interpreter", closed: CLOSED });

/** The pane's colours changed (`/theme`, row 90): every open terminal answers in the new ones and tells a program
 *  that asked to hear of it. The count is the programs that read their colours once and keep them until they start
 *  again — said to the developer, since their panes keep the old look. */
export const regroundAll = (ground: Ground): number => {
  let kept = 0;
  for (const [k, ear] of hub.ears()) {
    hub.post({ k, t: 'ground', ground });
    if (ear.colours() === 'once') kept += 1;
  }
  return kept;
};

export const roomVt = (o: { readonly size: Size; readonly ground: Ground; /** The screen moved: whoever looks asks again; a room reads what the program said with it. */ readonly moved: (signs: Signs) => void }): RoomVt => {
  const frames = owed<FrameWire>();
  const views = owed<ScreenView>();
  const ends = owed<Last>();
  let program: Program | null = null;
  let paste = false;
  let colours: Colours = 'unasked';
  /** Characters handed to the thread and not yet read by it. */
  let unread = 0;
  let paused = false;
  let asked = 0;
  let last: Last | null = null;
  let gone: string | null = null;
  let closing: Promise<void> | null = null;
  const flow = (): void => {
    if (!paused && unread > PTY.behindChars) program?.pause();
    else if (paused && unread < PTY.caughtUpChars) program?.resume();
    else return;
    paused = !paused;
  };
  /** The thread is gone: what it owed fails with why, and a program it was behind on is read again — never left
   *  blocked on a terminal nobody reads. */
  const lost = (why: string): void => {
    gone ??= why;
    for (const debts of [frames, views, ends]) debts.fail(why);
    if (paused) program?.resume();
    paused = false;
  };
  const heard = (m: FromThread): void => {
    switch (m.t) {
      case 'reply':
        program?.write(m.bytes);
        return;
      case 'moved':
        paste = m.paste;
        colours = m.colours;
        o.moved(m.signs);
        return;
      case 'read':
        unread -= m.chars;
        flow();
        return;
      case 'frame':
        frames.pay(m.id, m.frame);
        return;
      case 'view':
        views.pay(m.id, m.view);
        return;
      case 'end':
        ends.pay(m.id, m.last);
        return;
    }
  };
  const seat = hub.join({ heard, lost, colours: () => colours });
  const { k } = seat;
  const send = (m: ToThread): void => {
    if (gone === null) seat.send(m);
  };
  send({ k, t: 'born', size: o.size, ground: o.ground });
  /** A question for the thread, answered from the last screen once it has gone. */
  const ask = <T>(debts: Owed<T>, m: (id: number) => ToThread): Promise<Result<T, string>> => {
    if (gone !== null) return Promise.resolve(err(gone));
    asked += 1;
    const answer = debts.wait(asked);
    send(m(asked));
    return answer;
  };
  return {
    read: (text) => {
      if (gone !== null) return;
      unread += text.length;
      send({ k, t: 'bytes', text });
      flow();
    },
    typed: () => {
      send({ k, t: 'typed' });
    },
    resize: (size) => {
      send({ k, t: 'resize', size });
    },
    frame: (since) => (last === null ? ask(frames, (id) => ({ k, t: 'frame', id, since })) : Promise.resolve(ok(last.frame))),
    view: () => (last === null ? ask(views, (id) => ({ k, t: 'view', id })) : Promise.resolve(ok(last.view))),
    paste: () => paste,
    into: (p) => {
      program = p;
    },
    close: () =>
      (closing ??= (async () => {
        const end = await ask(ends, (id) => ({ k, t: 'end', id }));
        if (end.ok) last = end.value;
        lost(CLOSED);
        await seat.leave();
      })()),
  };
};
