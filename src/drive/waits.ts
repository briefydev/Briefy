// How long an act took and what it was waited for, so a slow one is told by its cause and never by a guess.
const MS_PER_S = 1000;
const secondsOf = (ms: number): string => `${(ms / MS_PER_S).toFixed(1)} s`;
/** An act that took no longer is not worth a line. */
const SLOW_MS = 3000;

type Waits = {
  /** A wait, booked under what it is for. */
  readonly on: <T>(what: string, wait: Promise<T>) => Promise<T>;
  /** The same where only its end tells what it was for. */
  readonly from: () => (what: string) => void;
  /** One act from its start: its answer, and where it was slow, how long it took and for what. */
  readonly timed: <T>(act: () => Promise<T>) => Promise<{ readonly did: T; readonly slow: string | undefined }>;
};
export const waitsOf = (): Waits => {
  const spent = new Map<string, number>();
  const from = (): ((what: string) => void) => {
    const at = Date.now();
    return (what) => { spent.set(what, (spent.get(what) ?? 0) + Date.now() - at); };
  };
  return {
    from,
    on: async (what, wait) => {
      const book = from(), done = await wait;
      book(what);
      return done;
    },
    timed: async (act) => {
      spent.clear();
      const at = Date.now(), did = await act(), ms = Date.now() - at;
      const parts = [...spent].filter(([, of]) => of > 0).toSorted(([, a], [, b]) => b - a).map(([what, of]) => `${what} ${secondsOf(of)}`);
      return { did, slow: ms <= SLOW_MS ? undefined : [secondsOf(ms), ...(parts.length === 0 ? [] : [`waiting: ${parts.join(', ')}`])].join(', ') };
    },
  };
};
