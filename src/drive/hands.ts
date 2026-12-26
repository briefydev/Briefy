// What the driver holds (T5, T22): one pair of hands on one screen — a tab in the paired Chrome
// (`browser/execute.ts`) or an app on a phone simulator (`device/hands.ts`) — read as a tree and as words, handed
// a batch of steps to run, sent on to a URL, and closed when the goal is over. The driver (`drive.ts`) never
// asks which; the planner is told by the hands' words (`plan.ts Words`).
import type { Result } from '../core/result.js';
import type { Request } from './flows.js';
import type { PlanStep, RunStep } from './plan.js';
import type { Trees } from './tree.js';

/** A screen as the driver sees it after a look: the tree kept under its route, the diff from the look before,
 *  the words, and where it is — a URL, or an app and the view in front. */
export type Look = { readonly kept: ReturnType<Trees['took']>['kept']; readonly diff: readonly string[]; readonly text: string; readonly title: string; readonly where: string };
/** How a run ended: how many steps completed — every one, or the count before the one that failed — and why it
 *  stopped (`''` when it did not). */
export type Ran = { readonly done: number; readonly error: string; /** The failed step's original target was refused before input. */ readonly needsObservation?: true | undefined };

export type Hands = {
  readonly where: () => string;
  /** To a URL, then the first idle after it — or the settle budget; false when it never settled. */
  readonly navigate: (url: string) => Promise<Result<boolean, string>>;
  readonly look: () => Promise<Result<Look, string>>;
  readonly run: (steps: readonly RunStep[], basis?: Look) => Promise<Result<Ran, string>>;
  /** Every fact the screen pushed since the hands were opened, one line each, oldest first. */
  readonly facts: () => readonly string[];
  /** Every request the screen made since the hands were opened (T8): what rung B replays. Hands that make
   *  none — a phone — leave it out. */
  readonly requests?: () => readonly Request[];
  /** Every file the screen saved since the hands were opened, by its path: what the goal may put elsewhere
   *  (`gate.ts`). Hands that save none leave it out. */
  readonly downloaded?: () => readonly string[];
  /** Every picture of the screen kept since the hands were opened, by its path, oldest first. Hands that take none
   *  leave it out. */
  readonly pictures?: () => readonly string[];
  /** The same screen with what the eye has since found (T6): the looks started when it was read, awaited now
   *  because a step names an element the page left unnamed. Hands with no eye leave it out. */
  readonly named?: (look: Look) => Promise<Look>;
  /** How many times the wire was crossed since the hands were opened (T49): one per message to the backend, one
   *  per call to the device. Hands that count nothing leave it out. */
  readonly calls?: () => number;
  readonly close: () => void;
};

/** The hands, telling `stepping` each batch before it runs. */
export const told = (h: Hands, tell: ((steps: readonly PlanStep[]) => void) | undefined): Hands =>
  tell === undefined
    ? h
    : {
        ...h,
        navigate: (url) => {
          tell([{ step: 'navigate', url }]);
          return h.navigate(url);
        },
        run: (steps, basis) => {
          tell(steps);
          return h.run(steps, basis);
        },
      };
