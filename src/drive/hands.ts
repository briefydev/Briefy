// What the driver holds (T5, T22): one pair of hands on one screen — a tab in the paired Chrome
// (`browser/execute.ts`) or an app on a phone simulator (`device/hands.ts`) — read as a tree and as words, handed
// a batch of steps to run, sent on to a URL, and closed when the goal is over. The driver (`drive.ts`) never
// asks which; the planner is told by the hands' words (`plan.ts Words`).
import type { Result } from '../core/result.js';
import type { Request } from './flows.js';
import type { PlanStep, RunStep } from './plan.js';
import type { DialogKind, Field } from '../browser/protocol.js';
import type { Trees } from './tree.js';

/** A screen as the driver sees it after a look: the tree kept under its route, the diff from the look before,
 *  the words, and where it is — a URL, or an app and the view in front. */
export type Look = { readonly kept: ReturnType<Trees['took']>['kept']; readonly diff: readonly string[]; readonly text: string; readonly title: string; readonly where: string; /** Every row of the screen, those the list had no room for among them, where the hands say it. */ readonly all?: readonly string[] };
/** How a run ended: how many steps completed — every one, or the count before the one that failed — and why it
 *  stopped (`''` when it did not). */
export type Ran = { readonly done: number; readonly error: string; /** The failed step's original target was refused before input. */ readonly needsObservation?: true | undefined; /** The failed step had begun, so its input may have reached the page. */ readonly sent?: true | undefined };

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
  /** Whether a file it saves would be reported: without that, none reported says nothing. */
  readonly reportsFiles?: () => boolean;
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

/** One act of a batch. `expect` is a text the screen shows once the act worked, `gone` one it no longer shows.
 *  `mayPay` is the caller's own word that this press was cleared to pay, never the model's: without it a press found
 *  to submit a payment field is held. */
export type ActStep = (RunStep | Extract<PlanStep, { step: 'navigate' }>) & { readonly expect?: string | undefined; readonly gone?: string | undefined; readonly mayPay?: true | undefined };

/** What an act was seen to do, as facts of the screen and never a reading of them:
 *  - `changed`, `nothing changed`: whether anything moved, focus, a field's value and a scroll included. Also the
 *    answer where the expectation proved nothing, its text there before the act or, for `gone`, not there; `note` says so;
 *  - `expected`: the text came, or stands in more places than before the act; for `gone`, it was there and is not now;
 *    `not as expected`: it could have been met and was not;
 *  - `held`: a press found to submit a payment field that was not cleared to pay. Nothing was sent;
 *  - `failed`: the act could not be made. Nothing was sent;
 *  - `unknown`: input went out, or may have, and nothing can say what came of it: the act broke off half way, the
 *    connection went, or the screen is drawn and lists no element that could change. Never sent again unasked. */
export type Outcome =
  | { readonly outcome: 'changed' | 'nothing changed' | 'expected' | 'not as expected' }
  | { readonly outcome: 'held' | 'failed' | 'unknown'; readonly why: string };

/** What came with an act: another document or tab, which ends the batch as a dialog does; a route changed inside the
 *  document and a file saved, which do not. `anew`: the same page, whose rows have new refs, which ends it too. */
export type ActEvent =
  | { readonly kind: 'page' | 'tab' | 'route'; readonly url: string }
  | { readonly kind: 'anew' }
  | { readonly kind: 'dialog'; readonly type: DialogKind; readonly text: string }
  | { readonly kind: 'download'; readonly name: string; readonly path?: string | undefined };

/** `said`: what the step answered, such as the value of code run in the page. `note`: what else the reader needs, such
 *  as a screen still moving when the wait ended. */
export type Receipt = Outcome & { readonly step: ActStep; readonly events: readonly ActEvent[]; readonly said?: string | undefined; readonly note?: string | undefined; /** How long a slow act took and what for, for the log alone. */ readonly slow?: string | undefined };

/** A look with every visible text and control value on the screen in `all`, uncut, its frames and open shadow roots
 *  among them and never what a password field holds: what code checks a claim against. `kept.lines` is what the reader
 *  is shown. `fields` is every one of them that holds a value or is typed into, none left out. */
export type FullLook = Look & { readonly all: readonly string[]; readonly fields: readonly Field[]; /** The browser's error page, or one nothing can be read of: the lines are Briefy's word on it. */ readonly unread?: true;
  /** The page as Briefy's scripts named it, and as the browser did (`Reading`): the same `load` with another `document`
   *  is the same page whose rows got new refs. Absent where the hands do not say. */
  readonly document?: string | undefined; readonly load?: string | undefined };

/** A batch's answer. It stops at a `failed`, a `held`, an `unknown` that broke off, a `not as expected`, a press with
 *  `nothing changed` (`gate.ts mayChangeNothing` says which may), another document or tab, and a dialog: the steps after
 *  the last receipt were not run. `page` is for the reader, every line after a new document or tab and else only what
 *  changed; `look` is the same screen for code. `pictures` are kept files, whose x and y are the CSS pixels a pointer
 *  step takes. `lost` says why the hands went during the batch: the receipts still stand, and `look` is the last one
 *  read. */
export type Acted = {
  readonly receipts: readonly Receipt[];
  readonly page: { readonly full: boolean; readonly lines: readonly string[]; /** How many more lines changed among those the caps left out of `lines`. */ readonly past?: number | undefined; /** Rows that stood past the caps and are listed now, with nothing else changed on them. */ readonly risen?: number | undefined };
  readonly look: FullLook;
  readonly pictures: readonly string[];
  readonly lost?: string | undefined;
};

/** Hands that answer each act. `basis` is the look the steps were judged on: a ref means what it meant there. An error
 *  is a batch of which nothing was sent; one that ran in part is always an answer, with `lost`. */
export type ActingHands = Omit<Hands, 'look'> & {
  readonly act: (steps: readonly ActStep[], basis: FullLook) => Promise<Result<Acted, string>>;
  /** `find`: only the lines that hold these words, those the cap left out among them. */
  readonly look: (o?: { readonly find?: string | undefined }) => Promise<Result<FullLook, string>>;
  /** How long they waited so far for a browser that went away, which is no time of the goal's. */
  readonly awayMs?: () => number;
  /** What became of code an earlier goal left running on this screen, for the first message. */
  readonly left?: string;
};
