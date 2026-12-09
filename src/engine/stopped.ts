// **Briefy stopped on purpose stays stopped in this window** (the first-time walk, 2026-11-28): `briefy stop --force`
// stopped the daemon, and the window still open started a new one three seconds later, saying nothing. A knock that
// finds no daemon is answered `STOPPED_ON_PURPOSE` where the home says you stopped it (`core/stop-mark.ts`, read by
// `revive.ts` here and by `briefy socket --knock` on another machine): the window then says so — the bar's own words
// (`ui/status.ts`) and a card of its own in front of every other (`local-card.ts`) — keeps knocking without starting
// anything, so a daemon you start elsewhere is found, and starts one only when you press S on the card. Nothing has to
// be heard in time: the answer is read at every knock, so a window that slept through the stop, or was mid-reconnect,
// says the same. A restart, an update and a crash leave no such record, and those windows reconnect by themselves.
import { STOPPED_ON_PURPOSE } from '../core/stop-mark.js';
import type { Wake } from '../revive.js';
import { askHere, dropHere } from './local-card.js';
import type { Session } from './session.js';

const STOPPED_CARD = '@briefy/daemon-stopped';
const STOPPED = 'Briefy was stopped — press S to start it again here, or ^C ^C to quit';
const STARTING = 'starting Briefy again…';
/** How many knocks a start asked here is given to answer before the card is back: a daemon's own start gives up after
 *  thirty seconds (`start.ts`), a knock is a second apart, and the record stands until one listens. */
const STARTS_WITHIN = 30;

type Stopped = {
  /** What a knock answered: why none opened, or null where a daemon did — whoever started it. */
  readonly knocked: (error: string | null) => void;
  /** How the next knock may start a daemon (`revive.ts`): at once after S, else as every knock does. */
  readonly wake: () => Wake;
};

/** `knock`: the next try at the socket, soon. `changed`: a frame is due — the card and the bar's words change between
 *  keys, on a knock's answer, and nothing else draws them (the repeat walk, 2026-11-28: the card was up and the screen
 *  still said "reconnecting" until a key was pressed). `within`: the knocks a start is given, the budget's unless a
 *  test says. */
export const createStopped = (s: Session, o: { readonly knock: () => void; readonly say: (text: string) => void; readonly changed: () => void; readonly within?: number }): Stopped => {
  // S was pressed and no knock has carried it yet; then the knocks its start still has to answer in.
  let asked = false;
  let booting = 0;
  /** What the bar says of this outage (`ui/status.ts`): true where that changed. */
  const said = (to: { readonly stopped: boolean }): boolean => {
    if (s.state().extra.stopped === to.stopped) return false;
    s.setExtra((x) => ({ ...x, ...to }));
    return true;
  };
  const down = (): void => {
    const was = said({ stopped: false });
    dropHere(s, STOPPED_CARD);
    if (was) o.changed();
  };
  const woke = (): void => {
    asked = true;
    said({ stopped: false });
    o.say(STARTING);
    o.knock();
    o.changed();
  };
  const up = (): void => {
    if (asked || s.state().extra.stopped) return;
    said({ stopped: true });
    askHere(s, { questionId: STOPPED_CARD, text: STOPPED, options: ['S'], consequences: { S: 'starts Briefy again here' } }, woke, { first: true });
    o.changed();
  };
  return {
    knocked: (error) => {
      if (error === null) asked = false;
      if (error === null) booting = 0;
      if (error !== STOPPED_ON_PURPOSE) down();
      else if (booting > 0) booting -= 1;
      else up();
    },
    wake: () => {
      if (!asked) return {};
      asked = false;
      booting = o.within ?? STARTS_WITHIN;
      return { start: 'now' };
    },
  };
};
