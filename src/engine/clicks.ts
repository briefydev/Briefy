// How many clicks one press is (1.38): a second press on the same cell soon after the first is a double, a
// third is a triple, and a fourth starts again at one. Its own module because `pointing.ts` is the file every
// other gesture already lives in, and because this is a clock — the one thing a pointer test cannot assert
// without being able to set the time.
//
// **The clock is the caller's**, the same injected `now` the wheel's smoothing already reads (R7): a test feeds
// two presses eighty milliseconds apart without sleeping, and there is one answer in this client to "what time
// is it for the pointer".
//
// **Not `DOUBLE_MS`.** That one is a *thousand* milliseconds and is right for what it names — `Esc Esc`, and the
// quitting chords for as long as their ask stands — where the second press is a deliberate confirmation and hesitating
// must not lose it. Clicking the
// same word twice a second apart is ordinary and must not silently select it, so a gesture gets the interval a
// gesture has. Two numbers because they answer two questions, not because one was missed.
const MULTI_MS = 400;
/** Past this a press starts the count again: a triple is the most any gesture here means. */
const MOST = 3;

export type Clicks = {
  /** How many this press is — 1, 2 or 3 — counted and remembered. */
  readonly count: (at: { readonly row: number; readonly column: number }) => number;
};

export const clickClock = (now: () => number): Clicks => {
  let last = { row: -1, column: -1, at: -Infinity, n: 0 };
  return {
    count: (at) => {
      const when = now();
      // The **same cell**, not merely nearby: a press that moved is a new gesture, because a drag that ended a
      // cell away and was clicked again is not a person asking for the word under it.
      const again = at.row === last.row && at.column === last.column && when - last.at < MULTI_MS && last.n < MOST;
      const n = again ? last.n + 1 : 1;
      last = { ...at, at: when, n };
      return n;
    },
  };
};
