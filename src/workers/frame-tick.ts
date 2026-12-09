// When a worker's screen is said to have moved (rooms P1a, task row 1). A trailing 33 ms tick sat on every echo —
// half of the 79 ms a key took to reach the screen — where herdr draws on the first byte and caps only a stream.
// So: the first byte is shown on the next turn of the loop, with every chunk already read in it; under a stream,
// one frame gap after the last one — 60 a second at most, never a wait for nothing. A frame the program draws
// whole (mode 2026) holds the tick until it ends, and the chunk that ends it is shown at once.
//
// **A key's echo skips the gap** (mosh's rule: the keystroke's echo is what a person waits on). For one gap after
// a key is typed, output is shown on the next turn whatever the stream around it: a person types at most a dozen
// keys a second, so the stream keeps its cap and the echo never waits behind it.
//
// **So does a resize** (task row 15; the reference's R8). The program's drawing at its new size is what the pane
// waits on: it is shown on the turn it arrives, and a program that draws nothing on its signal still has its screen
// shown at the new size one gap later. A frame held for the program to finish (2026) is let go: that frame was
// drawn for the old size, and libghostty ends synchronized output on a resize for the same reason.

export type FrameTick = {
  /** Bytes arrived: the screen moved. */
  readonly moved: () => void;
  /** A key was typed into the program: its echo is on its way. */
  readonly typed: () => void;
  /** The terminal took a new size: the program's drawing at it is on its way. */
  readonly resized: () => void;
  readonly stop: () => void;
};

type Pending = { readonly kind: 'now'; readonly id: ReturnType<typeof setImmediate> } | { readonly kind: 'later'; readonly id: ReturnType<typeof setTimeout> };

const cancel = (p: Pending): void => {
  if (p.kind === 'now') clearImmediate(p.id);
  else clearTimeout(p.id);
};

export const frameTick = (o: { readonly gapMs: number; /** How much longer the frame on screen must be held, in ms; 0 once it may be shown. */ readonly holdFor: () => number; readonly show: () => void }): FrameTick => {
  let tick: Pending | null = null;
  /** The tick waits on a frame the program is drawing, not on the gap: the next chunk may end it. */
  let held = false;
  let shownAt = -o.gapMs;
  let typedAt = -o.gapMs;
  const arm = (ms: number): void => {
    tick = ms <= 0 ? { kind: 'now', id: setImmediate(shown) } : { kind: 'later', id: setTimeout(shown, ms) };
  };
  const shown = (): void => {
    tick = null;
    const hold = o.holdFor();
    held = hold > 0;
    if (held) {
      arm(hold);
      return;
    }
    shownAt = performance.now();
    o.show();
  };
  return {
    moved: () => {
      const now = performance.now();
      const echo = now - typedAt < o.gapMs;
      if (tick !== null && !held && !(echo && tick.kind === 'later')) return;
      if (tick !== null) cancel(tick);
      held = false;
      arm(echo ? 0 : shownAt + o.gapMs - now);
    },
    typed: () => {
      typedAt = performance.now();
    },
    resized: () => {
      typedAt = performance.now();
      if (tick !== null) cancel(tick);
      held = false;
      arm(o.gapMs);
    },
    stop: () => {
      if (tick !== null) cancel(tick);
      tick = null;
    },
  };
};
