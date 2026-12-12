// The supervisor's ladder (M17 E6): when the cheapest thing that can answer is unsure, climb one rung — never
// retry the same model hoping for a different sentence, and never climb for ever. After the last rung the
// caller's own default stands, which is what "park with a default" means: the task carries on with something
// honest written down rather than waiting on a human who is not there (the full-auto research §3).
//
// It is a primitive on purpose. The spec compiler climbs it; the answerer and the judge of items 2 and 3 are the
// next two callers, and each brings its own "unsure" and its own default.
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { LADDER } from '../core/budgets.js';
import { datedOutputPrice, outputPrice } from '../providers/models.js';
import type { Billing } from '../providers/types.js';
import type { Once as Timed } from './answerer.js';
import type { Once } from './answerer.js';

/** One rung: what it is called on a row, and the call it makes. */
export type Rung = { readonly name: string; readonly ask: Once };

/** **Whose money a rung's call is** (the 2026-09-22 drive, row 6). An aside is the front's own by default and
 *  belongs to no task — a spec compile, a judge, an arbiter's reading. A call made *on a task's behalf* is that
 *  task's: the one-call review (`review-call.ts`) is the only review some changes get, and booked as an aside it
 *  was money no task could see and no `/report` could name. */
export type Bill = { readonly taskId?: string; readonly taskAt?: number; readonly goalId?: string; readonly goalAt?: number; readonly role?: string; readonly request?: RequestIdentity };

/** What a climb did: the answer, the rung that gave it, and every rung it spent getting there. `PARKED` when the
 *  ladder ran out — the caller's default is the answer then, and the row says which it was. */
export type Climbed<T> = { readonly answer: T | null; readonly rung: string; readonly tried: readonly string[] };

export const PARKED = 'parked';

/** One attempt on one rung. `last` is what the rung below said when it failed — the repair prompt a stronger
 *  model is worth handing. `null` is "unsure": not an error, a rung declining to answer. */
export type Attempt<T> = (rung: Rung, last: string) => Promise<{ readonly answer: T | null; readonly said: string }>;

export const climb = async <T>(rungs: readonly Rung[], attempt: Attempt<T>): Promise<Climbed<T>> => {
  const tried: string[] = [];
  let last = '';
  for (const rung of rungs.slice(0, LADDER.rungs)) {
    tried.push(rung.name);
    const step = await attempt(rung, last);
    if (step.answer !== null) return { answer: step.answer, rung: rung.name, tried };
    last = step.said;
  }
  return { answer: null, rung: PARKED, tried };
};

/** **Whose bill a candidate is on**: a key the developer pasted, or a plan login. Read off the candidate's own
 *  `quota`; a local model is on neither, and `null` says so rather than guessing. */
export type Paid = 'key' | 'plan';

export const billingOf = (c: { readonly quota: Billing }): Paid | null => {
  if (c.quota === 'api') return 'key';
  if (c.quota === 'plan') return 'plan';
  return null;
};

/** **Which login a candidate's call goes out on** (S116): its id's path ahead of the model — one key, one plan sign-in,
 *  one server of the developer's own. `billingOf` alone said `plan` of every vendor's plan, so a supervisor on one
 *  vendor's plan climbed onto the other's, the one detection happened to find first (2026-10-15, 14:17:09). Null where
 *  the billing cannot be told, or the id does not end in its model: a login nothing can name is not shown to match. */
export const loginOf = (c: { readonly id: string; readonly model: string; readonly quota: Billing }): string | null => {
  const tail = `:${c.model}`;
  if (billingOf(c) === null || c.model === '' || !c.id.endsWith(tail) || c.id.length === tail.length) return null;
  return c.id.slice(0, -tail.length);
};

type Named = { readonly id: string; readonly model: string; readonly quota: Billing };

/** **Where a call of the supervisor's may go** — the one filter the ladder and the quick door share: billed as the
 *  supervisor is (task 190) and on its own login (S116). A supervisor whose billing or login cannot be told has none. */
const onOwnLogin = <C extends Named>(supervisor: C): ((c: C) => boolean) => {
  const [own, login] = [billingOf(supervisor), loginOf(supervisor)];
  return (c) => own !== null && login !== null && billingOf(c) === own && loginOf(c) === login;
};

/** What the machine can answer on, cheapest first — **on the supervisor's own billing only** (task 190), **and on its
 *  own login** (S116): the same key, or the same plan sign-in, never another vendor's nor another key.
 *
 *  Plan or key is the developer's choice, and a climb must never switch it: on the drive of 2026-10-14 every role
 *  was on the key, the spec's rung failed, and the next rung — a plan login, the cheapest by this very order —
 *  wrote task 189's spec on the plan. So a rung is a candidate billed as `supervisor` is; one whose billing cannot be told
 *  (`billingOf` null) cannot be shown to match and stays off, and a supervisor whose own cannot be told gets none.
 *
 *  Cheapest is the only ordering a program can defend here. A metered model is ordered by its price per million
 *  output tokens from the R23 table, or the fetched price list where the table has no row (task row 63); a model
 *  neither prices goes **last**, because unknown is not cheap. A plan login costs nothing inside its own window, so
 *  within one plan every model is priced the same and the order is the detection order — said plainly rather than
 *  dressed up as a tier list, and R18 forbids a tracked file naming the tiers in the first place. */
export const rungsOf = <C extends Named>(candidates: readonly C[], ask: (candidate: C) => Once, supervisor: C): readonly Rung[] =>
  candidates
    .filter(onOwnLogin(supervisor))
    .map((c) => ({ c, price: c.quota === 'api' ? (outputPrice(c.model) ?? Number.POSITIVE_INFINITY) : 0 }))
    .sort((a, b) => a.price - b.price)
    .map(({ c }) => ({ name: c.id, ask: ask(c) }));

/** **The model the developer chose answers first** (T60 row 2). Cheapest-first is the right order among models
 *  nobody has chosen between, and it was the whole order — so the ladder had never heard of `/use`. On the drive
 *  of 2026-09-21 the developer switched the front to the second vendor, `/models` said *supervisor · follows the
 *  model you chose*, and the spec calls for the next two tasks went on climbing to the first: two logins, both
 *  free inside their window, sorted by the order detection happened to find them in.
 *
 *  One truth, and the cheap ordering kept behind it: the chosen rung is the first attempt, and a climb past it —
 *  a rung that could not answer with the schema — falls to the cheapest of the rest exactly as before. Where the
 *  choice is not a rung at all (a local model, a candidate with no sealed session) the ladder is unchanged, and
 *  `/models` says which rung will answer instead rather than repeating a choice nothing honours. */
export const chosenFirst = (rungs: readonly Rung[], chosen: string): readonly Rung[] => {
  const head = rungs.find((r) => r.name === chosen);
  return head === undefined ? rungs : [head, ...rungs.filter((r) => r.name !== chosen)];
};

/** **The quick door** (browser speed, 2026-10-05): a goal's small calls — the validator, the choose rung, a routine's
 *  pick — on the smallest model signed in, not the supervisor's. Jev's pick is 178 ms on a small model; ours went to
 *  the supervisor (`chosenFirst`), a vendor CLI at 3.6–5 s a call, and the choose rung's 5 s ran out on it. Smallest
 *  is read off the dated table's output price — the one size a program can read without naming a tier (R18) — and
 *  only below the supervisor's own: a model nobody measured is not small. **Only on the supervisor's own login**, as
 *  every rung is (S116, `onOwnLogin`): a key supervisor's small calls went to another vendor's plan, the smallest
 *  signed in, and a plan's to a key. The supervisor itself where nothing smaller is on its login. */
export const quickest = <C extends Named>(candidates: readonly C[], supervisor: C): C => {
  const own = datedOutputPrice(supervisor.model);
  if (own === null) return supervisor;
  const smaller = candidates
    .filter(onOwnLogin(supervisor))
    .map((c) => ({ c, price: datedOutputPrice(c.model) }))
    .filter((x): x is { readonly c: C; readonly price: number } => x.price !== null && x.price < own)
    .sort((a, b) => a.price - b.price);
  return smaller[0]?.c ?? supervisor;
};

/** The quick door as a front holds it: the call on `quick()`'s model, said to `called` so its session is kept ahead
 *  from then on, and the supervisor's own seal where that model is the supervisor or did not answer. */
export const quickDoor = <C extends { readonly id: string }>(o: { readonly quick: () => C; readonly supervisor: () => C; readonly on: (who: C) => Timed; readonly sealed: Timed; readonly called: () => void }): Timed => async (prompt, maxOutputTokens, ms) => {
  const who = o.quick();
  if (who.id === o.supervisor().id) return o.sealed(prompt, maxOutputTokens, ms);
  o.called();
  const said = await o.on(who)(prompt, maxOutputTokens, ms);
  return said.ok ? said : o.sealed(prompt, maxOutputTokens, ms);
};
