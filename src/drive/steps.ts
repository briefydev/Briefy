// The step grammar the two hands share (T5, T22): a program is a list of steps the hands run one after the other
// with no round trip, and the driver (`drive.ts`) never asks which hands it is holding. The verbs that name an
// element — by `ref`, an `e<n>` from the tree the planner read, or by `name` (+ `role`) for a screen the planner
// has not seen — and `type`, `key`, `wait` and `expect` are the same shape on a page and on a phone; only the
// signals a wait can wait on and the facts an expect can read differ, so those two are made here from the list
// each hands' contract gives (`browser/protocol.ts`, `device/protocol.ts`). `navigate` and `ask` are the
// planner's own two steps, done by the daemon and never by the hands.
import { z } from 'zod';

/** A step's wait is ten seconds at most (T5): a signal that has not come in ten is not coming, and the ladder is
 *  the answer, never a longer wait. Enforced by the schema on the daemon's side, so no runner ever sees more. */
const WAIT_MAX_MS = 10_000;
/** …and five when the step names none: a route or an idle that takes longer is a slow page, and the planner
 *  says so with its own `timeoutMs`. */
export const WAIT_DEFAULT_MS = 5000;

/** How an act names its element. */
export const named = { ref: z.string().optional(), name: z.string().optional(), role: z.string().optional() };

/** What a press does, as the model that plans it declares: `reads` leaves the site as it was, `changes` changes it
 *  (a send, a save, a booking), `removes` takes something away (a delete, a discard, an unfollow, a revoke), `pays`
 *  spends money. Briefy reads this field, never the control's words. */
export const pressDoes = z.enum(['reads', 'changes', 'removes', 'pays']);
export type Does = z.infer<typeof pressDoes>;
/** A declaration left out, or one no value names, is a change: nothing says the press only reads. */
export const declaredOf = (s: object): Does => {
  const declared = pressDoes.safeParse('does' in s ? s.does : undefined);
  return declared.success ? declared.data : 'changes';
};

/** Each press carries its declared consequence, and where it is not `reads` what the site will do when it runs: one
 *  sentence the planner writes in the plan's own turn (T48), which its card shows. */
export const foreseen = { does: pressDoes.optional().catch(undefined), outcome: z.string().optional() };

/** `type` replaces what a field holds; `key` is one key or a chord (`Enter`, `Escape`, `ctrl+a`) on what has focus.
 *  `secret` (T43): the site's kept username or password in place of `text` — the value goes from the store into
 *  the field on the daemon's side, and the plan, the kept flow and the site module carry the word alone. */
const secretOf = z.enum(['username', 'password']);
export const typeStep = z.object({ step: z.literal('type'), ...named, text: z.string().default(''), secret: secretOf.optional() });
export const keyStep = z.object({ step: z.literal('key'), text: z.string(), ...foreseen });

/** `wait` waits on one of the hands' signals — each contract adds its own `signal` — for `timeoutMs` at most,
 *  never on time alone. */
export const waitShape = { step: z.literal('wait'), value: z.string().optional(), timeoutMs: z.number().int().positive().max(WAIT_MAX_MS).optional() };
/** `expect` reads one of the hands' facts — each contract adds its own `fact` — and fails the program when it
 *  does not hold: a check, which is a finding (D9). */
export const expectShape = { step: z.literal('expect'), value: z.string(), n: z.number().int().optional() };

/** The screen as it is now, kept as a file whoever asked for the goal is handed. */
export const pictureStep = z.object({ step: z.literal('picture') });

/** The daemon's two: `navigate` to a URL — the daemon holds the scope (D6) — and `ask`, when the goal needs
 *  something the screen and the goal do not hold. Opening an address can change a site as a press can, so it carries
 *  the same declaration. */
export const navigateStep = z.object({ step: z.literal('navigate'), url: z.string(), ...foreseen });
/** `for`: who answers it. `login` the site's sign-in, typed by Briefy where one is kept; `code` a code or CAPTCHA only the
 *  person holds; `page` a screen not drawn yet or a tree to read again, the driver's own to wait for; `choice` a decision
 *  the person's words leave open, made alone on full-auto. Left out, a choice. */
export const askStep = z.object({ step: z.literal('ask'), what: z.string(), for: z.enum(['login', 'code', 'page', 'choice']).catch('choice') });

/** How long a run may take on top of the call's own timeout: its waits, each at its own `timeoutMs`. */
export const runExtraMs = (steps: readonly { readonly step: string; readonly timeoutMs?: number | undefined }[]): number => steps.reduce((ms, s) => ms + (s.step === 'wait' ? (s.timeoutMs ?? WAIT_DEFAULT_MS) : 0), 0);
