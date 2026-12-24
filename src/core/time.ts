// The one sleep (R7): evals pace scripted workers with it, the CLI waits for the daemon with it.
export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** What `p` gives within `ms`, else null — its timer cleared either way, so a long limit never holds the process. */
export const within = async <T>(p: Promise<T>, ms: number): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => { resolve(null); }, ms);
  });
  return Promise.race([p, expired]).finally(() => { clearTimeout(timer); });
};

/** `within` for a slow read of something named: whoever asks while one is under way shares it, `slow` hears it is still
 *  awaited after `saidMs`, and null is the answer once `moreMs` have passed too. */
export const sharedWithin = <T>(read: (name: string) => Promise<T>, o: { readonly saidMs: number; readonly moreMs: number }): ((name: string, slow: () => void) => Promise<T | null>) => {
  const going = new Map<string, Promise<T>>();
  return async (name, slow) => {
    const asked = going.get(name) ?? read(name).finally(() => { going.delete(name); });
    going.set(name, asked);
    const soon = await within(asked, o.saidMs);
    if (soon !== null) return soon;
    slow();
    return within(asked, o.moreMs);
  };
};

// The wall clock, **in the viewer's own zone** — and one owner of it (R7). Five surfaces each sliced
// `toISOString()`, which is UTC whatever the terminal's zone is: the owner read a screenshot taken at 04:39 IST
// with worker lines stamped 23:08, five and a half hours behind (2026-09-14). `Date`'s own local getters read
// `TZ` and the machine's zone; nothing here consults a locale, so the shape is fixed wherever it is drawn.
const TWO = 2;
/** `hh:mm` out of `hh:mm:ss`. */
const MINUTE_CHARS = 5;
const pad = (n: number): string => String(n).padStart(TWO, '0');

/** `2026-09-14`, the date where the viewer is. */
export const localDate = (at: number): string => {
  const d = new Date(at);
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** `14 Sep`: the day a person would say, for a label that names when something was last true. */
export const localDay = (at: number): string => {
  const d = new Date(at);
  return `${String(d.getDate())} ${MONTHS[d.getMonth()] ?? ''}`;
};

/** `04:39:12`, the clock where the viewer is. */
export const localClock = (at: number): string => {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** `04:39`: the clock to the minute where the viewer is — what a finished turn's line says it was done at. */
export const localTime = (at: number): string => localClock(at).slice(0, MINUTE_CHARS);

/** `2026-09-14 04:39`: the date and the minute, nothing finer. */
export const localMinute = (at: number): string => `${localDate(at)} ${localTime(at)}`;

const NOON = 12;
const DAYS: readonly string[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** `3:40 pm`: the minute on a twelve-hour face, where the viewer is — how a plan's window says when it starts over
 *  (task row 115: the vendors' own usage screens say `resets 2:30pm`). */
export const localHour = (at: number): string => {
  const d = new Date(at);
  const h = d.getHours() % NOON;
  return `${String(h === 0 ? NOON : h)}:${pad(d.getMinutes())} ${d.getHours() < NOON ? 'am' : 'pm'}`;
};

/** `Nov 4, 2026 2:01 PM`: the vendor CLI's own "try again at" date, which `harness/quota.ts resetIn` reads back. */
export const localTryAgain = (at: number): string => {
  const d = new Date(at);
  return `${MONTHS[d.getMonth()] ?? ''} ${String(d.getDate())}, ${String(d.getFullYear())} ${localHour(at).toUpperCase()}`;
};

/** `Tue`: the weekday where the viewer is. */
export const localWeekday = (at: number): string => DAYS[new Date(at).getDay()] ?? '';
