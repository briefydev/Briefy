// A terminal for tests and evals (UITodo WP-B5): the same `Term` the loop drives, over nothing — bytes in are
// what a test types, bytes out are kept, the size is whatever the test says. The loop's own last grid is what a
// test reads back (`Client.frame`), so a frame is compared as cells, never by parsing the bytes twice.
import type { Program } from '../ui/handover.js';
import { ok, type Result } from '../core/result.js';
import type { Size } from './grid.js';
import type { Term } from './terminal.js';
import { createListeners } from './listeners.js';

export type FakeTerm = Term & {
  /** Everything the loop wrote, in order. */
  readonly written: string[];
  /** Type these bytes: what a terminal would hand the loop. */
  readonly feed: (bytes: string) => void;
  /** Told of every write as it lands: what T21's replay samples a region's place on, frame by frame. */
  readonly onWrite: (f: (bytes: string) => void) => () => void;
  readonly resize: (size: Size) => void;
  /** The window changed while nobody was told — a resize that went to a program the terminal was handed to. */
  readonly grow: (size: Size) => void;
  /** How many hand-overs happened, and to what. */
  readonly handedOver: Program[];
  /** A bug nothing caught, as the process would hand it over: what the client's listener answered (task row 117). */
  readonly crash: (e: unknown) => string | null;
};

export const fakeTerm = (size: Size): FakeTerm => {
  let now = size;
  const written: string[] = [];
  const inputs = createListeners<string>();
  const writes = createListeners<string>();
  const resizes = createListeners<Size>();
  const handedOver: Program[] = [];
  let heard: (e: unknown) => string | null = (e) => String(e);
  return {
    written,
    handedOver,
    size: () => now,
    write: (bytes) => {
      if (bytes === '') return;
      written.push(bytes);
      writes.emit(bytes);
    },
    onWrite: writes.add,
    onInput: inputs.add,
    onResize: resizes.add,
    setMouse: () => undefined,
    onCrash: (listener) => {
      heard = listener;
    },
    crash: (e) => heard(e),
    handOver: (p): Promise<Result<number, string>> => {
      handedOver.push(p);
      return Promise.resolve(ok(0));
    },
    close: () => undefined,
    feed: inputs.emit,
    resize: (s) => {
      now = s;
      resizes.emit(s);
    },
    grow: (s) => {
      now = s;
    },
  };
};
