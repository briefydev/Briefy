// **A command's time limit, which does not run while a person is asked** (`runCommand`): their answer on a card is no
// time the command took. Held for `SITE_CARD_MS` at most in all, so an unanswered card never keeps a command for good.
import { SITE_CARD_MS } from '../core/budgets.js';

export type CommandClock = {
  /** Starts the limit: `end` is called once `ms` have run. Answers what stops it. */
  readonly start: (ms: number, end: () => void) => () => void;
  /** Stands still until `until` settles. */
  readonly hold: (until: Promise<unknown>) => void;
};

export const commandClock = (): CommandClock => {
  let left = 0, since = 0, spare = SITE_CARD_MS, holds = 0;
  let state: 'off' | 'runs' | 'held' = 'off';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let end = (): void => undefined;
  const runs = (): void => { state = 'runs'; since = Date.now(); timer = setTimeout(() => { state = 'off'; end(); }, left); };
  const goesOn = (): void => {
    if (state !== 'held') return;
    clearTimeout(timer);
    spare -= Date.now() - since;
    runs();
  };
  const stands = (): void => {
    if (state !== 'runs' || spare <= 0) return;
    clearTimeout(timer);
    left = Math.max(0, left - (Date.now() - since));
    state = 'held';
    since = Date.now();
    timer = setTimeout(goesOn, spare);
  };
  return {
    start: (ms, over) => { left = ms; end = over; runs(); return () => { state = 'off'; clearTimeout(timer); }; },
    hold: (until) => {
      holds += 1;
      stands();
      const settled = (): void => { holds -= 1; if (holds === 0) goesOn(); };
      void until.then(settled, settled);
    },
  };
};
