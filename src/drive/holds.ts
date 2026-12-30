// What stands before a step goes out: the sites the goal may write on, the files the user named, and the presses that
// are theirs to allow. The loop sends nothing past `cleared`; a step none of these reads goes out with the batch.
import { isBlank } from '../browser/protocol.js';
import { isLoopbackUrl } from '../core/hosts.js';
import { ok, type Result } from '../core/result.js';
import { worldChangeReach } from '../workers/describe.js';
import { own, sameWhole, signsIn } from './addresses.js';
import { goalCards, type CardSaid } from './cards.js';
import type { Ask, DriveDeps } from './drive.js';
import { filesUnasked, gated, landsSame, onlyReads, paysOf, targetOf, unreading } from './gate.js';
import type { FullLook } from './hands.js';
import type { PersonWait } from './person-wait.js';
import { stepSaid, type PlanStep, type RunStep } from './plan.js';
import { yourWords } from './removal.js';
import { inScope, isWrite, scopeOf, scopeSaid, siteOf, urlsIn, writesAfter } from './scope.js';
import { stepConsequence } from './simulate.js';
import { declaredOf } from './steps.js';

/** Let through; said to the model, with nothing sent; or the goal's end. */
type Cleared =
  | { readonly as: 'go'; readonly mayPay: boolean }
  | { readonly as: 'told'; readonly why: string }
  | { readonly as: 'ended'; readonly why: string; readonly by: 'refused' | 'needs user' };

type At = { readonly steps: readonly PlanStep[]; readonly at: number; readonly look: FullLook };
export type Holds = {
  /** The goal's money, asked once: null to go on. */
  readonly money: (where: string) => Promise<Cleared | null>;
  /** Whether a step is read before it goes out, and so goes out alone. */
  readonly stops: (at: At) => boolean;
  /** `pays`: the page was found to take a payment as the press was made. */
  /** An address first reached by an act that may have changed something: opened again only as such an act is. */
  readonly led: (where: string) => void;
  readonly clear: (at: At, o: { readonly pays: boolean }) => Promise<Cleared>;
};

type Deps = Pick<DriveDeps, 'card' | 'profile' | 'words' | 'log'>;
export type HoldsOf = {
  readonly ask: Ask;
  readonly person: Pick<PersonWait, 'long'>;
  /** Every address this goal has been on. */
  readonly been: ReadonlySet<string>;
  readonly downloaded: () => readonly string[];
  /** The site or the app the hands are on. */
  readonly where: () => string;
  /** The screen read again. */
  readonly relook: () => Promise<Result<FullLook, string>>;
};

type Navigate = Extract<PlanStep, { step: 'navigate' }>;
const GO: Cleared = { as: 'go', mayPay: false };

export const holdsOf = (d: Deps, o: HoldsOf): Holds => {
  let last: CardSaid = 'allowed', paid = false, claimTold = false;
  /** The addresses opened to change something, or first reached by an act that may have. */
  const changing = new Set<string>();
  const cards = goalCards({ ...d, card: async (req) => { last = await d.card(req); return last; } }, o.ask.goal);
  const scope = scopeOf({ goal: o.ask.goal, start: o.ask.start, mode: o.ask.mode });
  const said = (why: string): Cleared => { d.log(`${d.words.hands}: ${why}`); return { as: 'told', why }; };
  // On full-auto the dial says no, never the user.
  const ended = (why: string): Cleared => ({ as: 'ended', why, by: last === 'refused' && d.profile() !== 'full-auto' ? 'refused' : 'needs user' });
  /** A tab that has not said where it is: nothing can be judged there. */
  const nowhere = ({ steps, at, look }: At): boolean => { const s = steps[at]; return s !== undefined && isBlank(look.where) && isWrite(s); };
  const unasked = ({ steps, at }: Omit<At, 'look'>): readonly string[] => { const s = steps[at]; return s === undefined ? [] : filesUnasked(o.ask, s, o.downloaded()); };

  /** A claim is read off the page, so an act that would be asked about goes back to the model once before the user is. */
  const forClaim = (step: PlanStep): Cleared | null => {
    if (o.ask.kind !== 'check' || claimTold) return null;
    claimTold = true;
    return said(onlyReads(step));
  };

  const outside = async (url: string, { steps, at }: At): Promise<Cleared> => {
    const refused = `navigate ${url} was not made: it is outside the goal's sites (${scopeSaid(scope)})`;
    if (o.ask.reads === true) return said(refused);
    // Full-auto asks nobody, and a write off the goal's sites is what a page's words would steer a model to.
    if (!writesAfter(steps, at) || d.profile() === 'full-auto') return said(refused);
    const held = await cards.write(siteOf(url), steps.slice(at + 1).filter(isWrite).map(stepSaid).join(', '));
    return held === null ? GO : ended(held);
  };
  /** Whether an address on the goal's sites can be asked for: one on exactly a site of the goal, or one the page prints. */
  const reachable = (url: string, { look }: At): boolean => scope.origins.has(siteOf(url)) || urlsIn(look.all.join('\n')).some((k) => sameWhole(k, url));
  /** Opening an address can act as a press can, so it is judged by what it is declared to do: always one that nobody the
   *  goal is for gave, and one opened before to change something. */
  const opening = async (step: Navigate): Promise<Cleared> => {
    const { url, does } = step, origin = siteOf(url);
    if (does === undefined) return said(`navigate ${url} was not made: the user did not give that address, so say in "does" what opening it does, as for a click`);
    if (does === 'reads') return GO;
    if (o.ask.reads === true) return said(onlyReads(step));
    changing.add(url);
    if (does !== 'removes' && isLoopbackUrl(url)) return GO;
    const back = forClaim(step);
    if (back !== null) return back;
    const { said: what, reach } = stepConsequence(step, { pays: false, asked: yourWords(o.ask) });
    const held = await cards.press(step, { line: null, origin, said: what, reach: reach(origin) });
    return held === null ? GO : ended(held);
  };
  const navigation = (step: Navigate, at: At): Promise<Cleared> => {
    const { url, does } = step, given = own(url, { goal: o.ask.goal, ...(o.ask.said === undefined ? {} : { said: o.ask.said }), been: o.been });
    if (signsIn(url) && !given) return Promise.resolve(said(`navigate to ${siteOf(url)} was not made: the address carries a sign-in the user did not give`));
    if (!inScope(scope, url)) return outside(url, at);
    if (given && does === undefined && ![...changing].some((c) => sameWhole(c, url))) return Promise.resolve(GO);
    return given || reachable(url, at) ? opening(step) : Promise.resolve(said(`navigate ${url} was not made: nobody gave that address; click the link that goes there`));
  };

  /** A yes that took a person's time was to the page as it was then. */
  const allowed = async (held: string | null, { steps, at, look }: At, { mayPay }: { readonly mayPay: boolean }): Promise<Cleared> => {
    if (held !== null) return ended(held);
    const now = o.person.long() ? await o.relook() : ok(look);
    if (!now.ok) return { as: 'told', why: now.error };
    return landsSame(steps, at, { was: look, now: now.value }) ? { as: 'go', mayPay } : said('the page changed there while the user was asked, so nothing was pressed');
  };
  const files = async (step: RunStep, named: readonly string[], at: At): Promise<Cleared> => {
    const origin = siteOf(o.where()), what = `${stepSaid(step)} at ${origin} — ${named.join(', ')}: a file your words never named`;
    if (d.profile() === 'full-auto') return { as: 'ended', why: `not put in: ${what}, and full-auto asks nobody — name it in your own line`, by: 'needs user' };
    return allowed(await cards.files(step, what, worldChangeReach(origin)), at, { mayPay: false });
  };
  const press = async (step: RunStep, at: At, known: { readonly pays: boolean }): Promise<Cleared> => {
    const pays = known.pays || paysOf(at.steps, at.at, at.look), origin = siteOf(o.where());
    const back = forClaim(step);
    if (back !== null) return back;
    const does = stepConsequence(step, { pays, asked: yourWords(o.ask) });
    const held = await cards.press(step, { line: targetOf(at.steps, at.at, at.look), origin, said: does.said, reach: does.reach(origin) });
    return allowed(held, at, { mayPay: pays || declaredOf(step) === 'pays' });
  };
  const act = async (step: RunStep, at: At, { pays }: { readonly pays: boolean }): Promise<Cleared> => {
    const against = unreading(o.ask, at.steps, at.at, at.look) ?? (pays && o.ask.reads === true ? onlyReads(step) : null);
    if (against !== null) return said(against);
    const named = unasked(at);
    if (named.length > 0) {
      const put = await files(step, named, at);
      if (put.as !== 'go') return put;
    }
    return pays || gated(at.steps, at.at, at.look, { own: isLoopbackUrl(at.look.where) }) ? press(step, at, { pays }) : GO;
  };
  return {
    money: async (where) => {
      if (paid || d.profile() === 'plan' || o.ask.reads === true) return null;
      const held = await cards.pays(siteOf(where));
      paid = held === null;
      return held === null ? null : ended(held);
    },
    stops: ({ steps, at, look }) => steps[at]?.step === 'navigate' || nowhere({ steps, at, look }) || unreading(o.ask, steps, at, look) !== null || gated(steps, at, look, { own: isLoopbackUrl(look.where) }) || unasked({ steps, at }).length > 0,
    led: (where) => { changing.add(where); },
    clear: async (at, found) => {
      const step = at.steps[at.at];
      if (step === undefined || step.step === 'ask') return GO;
      if (nowhere(at)) {
        const now = await o.relook();
        return said(now.ok ? `${stepSaid(step)} was not made: the tab had not said its address yet; it was read again` : now.error);
      }
      return step.step === 'navigate' ? navigation(step, at) : act(step, at, found);
    },
  };
};
