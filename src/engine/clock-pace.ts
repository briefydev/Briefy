// **The client's clock** (2.1d iv), split out of `loop.ts` at its 300-line cap: it runs at the pace the screen needs and
// stops when nothing moves — thirty a second while a value is mid-flight, eight while a glyph lives, four while work runs.
//
// **Stopped, it still wakes once for the next words a clock on screen reads** (`living.ts clockKeyed next`). With no
// tick at all, an idle client after a chat answer drew "back to your size in 20s" and held it there for 36 seconds — the
// countdown never moved and the dock never went back — until a key happened to repaint it (the first-time walk,
// 2026-11-28). The wake is one timer, set for the time the drawn picture next changes by the clock alone, so a quiet
// screen still costs nothing between those times.

/** What the clock reads: the pace the screen asks for (null: stopped), and when a stopped one must wake to draw again. */
export type Pacing = { readonly tick: () => void; readonly cadence: () => number | null; readonly wakeAt: () => number; readonly now: () => number };

export const createPace = (o: Pacing): { readonly pace: () => void; readonly stop: () => void } => {
  let clock: { readonly every: number; readonly timer: ReturnType<typeof setInterval> } | null = null;
  let wake: { readonly at: number; readonly timer: ReturnType<typeof setTimeout> } | null = null;
  const unwake = (): void => {
    if (wake !== null) clearTimeout(wake.timer);
    wake = null;
  };
  /** One wake, for the first time after now that anything drawn asked for; none while the clock runs. */
  const rewake = (): void => {
    const at = o.wakeAt();
    const now = o.now();
    if (!(at > now && Number.isFinite(at))) {
      unwake();
      return;
    }
    if (wake?.at === at) return;
    unwake();
    wake = { at, timer: setTimeout(() => { wake = null; o.tick(); }, at - now) };
  };
  const pace = (): void => {
    const every = o.cadence();
    if (every === null) rewake();
    else unwake();
    if (clock?.every === every) return;
    if (clock !== null) clearInterval(clock.timer);
    clock = every === null ? null : { every, timer: setInterval(o.tick, every) };
  };
  const stop = (): void => {
    unwake();
    if (clock !== null) clearInterval(clock.timer);
    clock = null;
  };
  return { pace, stop };
};
