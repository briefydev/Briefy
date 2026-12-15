// The terminal's bytes read as they come, with the two waits that end what never finished (`input.ts createDecoder`).
import { createDecoder, type Input } from './input.js';

/** The decoder wired to a clock, so an unfinished sequence gives up on its own: a half escape in milliseconds,
 *  a bracketed paste that never closed in seconds. Without the second one every byte after the start marker was
 *  held for a paste that would never end — the developer's ^C and ^D with them — and the client was deaf until
 *  kill(1) (measured 2026-09-04, R27). Its own file: decoding is `input.ts`'s business, and the clock this one's. */
export type Stream = { readonly feed: (bytes: string) => void; readonly stop: () => void };

export const decodeStream = (o: { readonly onInput: (i: Input) => void; readonly onSettle: () => void; readonly escapeMs: number; readonly pasteMs: number }): Stream => {
  const decoder = createDecoder();
  const waits: ReturnType<typeof setTimeout>[] = [];
  const takeLater = (take: () => readonly Input[]): void => {
    for (const i of take()) o.onInput(i);
    o.onSettle();
  };
  const giveUp = (w: { readonly after: number; readonly open: boolean; readonly take: () => readonly Input[] }): void => {
    if (!w.open) return;
    waits.push(
      setTimeout(() => {
        takeLater(w.take);
      }, w.after),
    );
  };
  const stop = (): void => {
    for (const t of waits.splice(0)) clearTimeout(t);
  };
  return {
    stop,
    feed: (bytes) => {
      for (const i of decoder.feed(bytes)) o.onInput(i);
      stop();
      giveUp({ after: o.escapeMs, open: decoder.pending(), take: decoder.flush });
      giveUp({ after: o.pasteMs, open: decoder.pendingPaste(), take: decoder.flushPaste });
      o.onSettle();
    },
  };
};
