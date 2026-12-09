// When a worker's screen is said to have moved (rooms P1a, task row 1): at once on the first byte, at most once a
// frame under a stream, and never in the middle of a frame the program draws whole.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coalesce } from '../ui/coalesce.js';
import { frameTick } from './frame-tick.js';

const GAP = 16;
const STREAM_MS = 200;
const HOLD_MS = 150;

/** A tick whose shows are counted, with the frame held for as long as `holdFor` says. */
const ticking = (holdFor: () => number = () => 0): { readonly show: ReturnType<typeof vi.fn>; readonly t: ReturnType<typeof frameTick> } => {
  const show = vi.fn();
  return { show, t: frameTick({ gapMs: GAP, holdFor, show }) };
};

const nextTurn = (show: ReturnType<typeof vi.fn>, before: number, after: number): void => {
  expect(show).toHaveBeenCalledTimes(before);
  vi.advanceTimersByTime(0);
  expect(show).toHaveBeenCalledTimes(after);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'performance'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a worker’s screen tick', () => {
  it('shows the first byte on the next turn of the loop, not a tick later', () => {
    const { show, t } = ticking();
    t.moved();
    t.moved();
    nextTurn(show, 0, 1);
    vi.advanceTimersByTime(GAP);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it('shows a stream at most once a frame, and never waits longer than one', () => {
    // Each byte is controlled: a missing or extra show fails before or at its frame boundary.
    const { show, t } = ticking();
    for (let byte = 0; byte < STREAM_MS; byte += 1) {
      t.moved();
      if (byte === 0) {
        nextTurn(show, 0, 1);
      }
      expect(show).toHaveBeenCalledTimes(1 + Math.floor(byte / GAP));
      vi.advanceTimersByTime(1);
      expect(show).toHaveBeenCalledTimes(1 + Math.floor((byte + 1) / GAP));
    }
    vi.advanceTimersByTime(GAP - STREAM_MS % GAP - 1);
    expect(show).toHaveBeenCalledTimes(13);
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledTimes(14);
    vi.advanceTimersByTime(STREAM_MS);
    expect(show).toHaveBeenCalledTimes(14);
  });

  it('holds a frame drawn whole until its last chunk, then shows it at once', () => {
    let drawing = true;
    const { show, t } = ticking(() => (drawing ? HOLD_MS : 0));
    t.moved();
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(show).not.toHaveBeenCalled();
    drawing = false;
    t.moved();
    nextTurn(show, 0, 1);
    vi.advanceTimersByTime(HOLD_MS);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it('shows a typed key’s echo at once, even inside a stream’s frame gap', () => {
    const { show, t } = ticking();
    t.moved();
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledTimes(1);
    t.moved();
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledTimes(1);
    t.typed();
    t.moved();
    nextTurn(show, 1, 2);
    vi.advanceTimersByTime(GAP);
    expect(show).toHaveBeenCalledTimes(2);
  });

  // Task row 15: a resize shows the program's new size on the next frame.
  it('shows a resized screen the turn the program draws it, and a gap later should it draw nothing', () => {
    const shown = vi.fn();
    const t = frameTick({ gapMs: GAP, holdFor: () => 0, show: shown });
    t.moved();
    nextTurn(shown, 0, 1);
    // Inside the gap that screen opened: the resize, and the program's drawing at its new size.
    t.resized();
    t.moved();
    nextTurn(shown, 1, 2);
    t.resized();
    vi.advanceTimersByTime(GAP - 1);
    expect(shown).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(shown).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(GAP);
    expect(shown).toHaveBeenCalledTimes(3);
  });

  it('lets go of a frame held for the program to finish when the terminal is resized', () => {
    let hold = HOLD_MS;
    const shown = vi.fn();
    const t = frameTick({ gapMs: GAP, holdFor: () => hold, show: shown });
    t.moved();
    vi.advanceTimersByTime(GAP);
    expect(shown).not.toHaveBeenCalled();
    // The terminal ends the program's frame on a resize (`vt-state.ts resize`): nothing is left to hold for.
    hold = 0;
    t.resized();
    vi.advanceTimersByTime(GAP - 1);
    expect(shown).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(shown).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HOLD_MS);
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it('shows nothing after it is stopped', () => {
    const { show, t } = ticking();
    t.moved();
    t.stop();
    vi.advanceTimersByTime(GAP);
    expect(show).not.toHaveBeenCalled();
  });
});

describe('the client’s event buffer', () => {
  it('drains a lone event at once, and a burst a frame after the last drain', () => {
    const drained: number[][] = [];
    const buffer = coalesce<number>(GAP * 2, (items) => drained.push([...items]));
    buffer.push(1);
    buffer.push(2);
    vi.advanceTimersByTime(0);
    expect(drained).toEqual([[1, 2]]);
    buffer.push(3);
    vi.advanceTimersByTime(GAP);
    expect(drained).toHaveLength(1);
    vi.advanceTimersByTime(GAP);
    expect(drained).toEqual([[1, 2], [3]]);
  });

  it('drains at once for an urgent item, with what was queued before it, in order', () => {
    const drained: number[][] = [];
    const buffer = coalesce<number>(GAP * 2, (items) => drained.push([...items]), (n) => n < 0);
    buffer.push(1);
    vi.advanceTimersByTime(0);
    buffer.push(2);
    buffer.push(-1);
    vi.advanceTimersByTime(0);
    expect(drained).toEqual([[1], [2, -1]]);
  });
});
