// What stands before a step goes out: the sites the goal may write on, the files the user named, and the presses that
// are theirs to allow. The loop sends nothing past `cleared`; a step none of these reads goes out with the batch.
import { isLoopbackUrl } from '../core/hosts.js';
import { ok, type Result } from '../core/result.js';
import { worldChangeReach } from '../workers/describe.js';
import { given } from './addresses.js';
import { goalCards, type CardSaid } from './cards.js';
import type { Ask, DriveDeps } from './drive.js';
import { filesUnasked, gated, landsSame, paysOf, targetOf } from './gate.js';
import type { FullLook } from './hands.js';
import type { PersonWait } from './person-wait.js';
import { stepSaid, type PlanStep, type RunStep } from './plan.js';
import { yourWords } from './removal.js';
import { inScope, isWrite, scopeOf, scopeSaid, siteOf, writesAfter } from './scope.js';
import { isPress, stepConsequence } from './simulate.js';
import { declaredOf } from './steps.js';

/** Let through; said to the model, with nothing sent; or the goal's end. */
export type Cleared =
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
  readonly clear: (at: At, o: { readonly pays: boolean }) => Promise<Cleared>;
};

type Deps = Pick<DriveDeps, 'card' | 'profile' | 'words' | 'log'>;
export type HoldsOf = {
  readonly ask: Ask;
  readonly person: Pick<PersonWait, 'long'>;
  /** Every address this goal has been on. */
  readonly been: ReadonlySet<string>;
  readonly downloaded: () => readonly string[];
  /** The screen read again. */
  readonly relook: () => Promise<Result<FullLook, string>>;
};

const GO: Cleared = { as: 'go', mayPay: false };

export const holdsOf = (d: Deps, o: HoldsOf): Holds => {
  let last: CardSaid = 'allowed', paid = false;
  const cards = goalCards({ ...d, card: async (req) => { last = await d.card(req); return last; } }, o.ask.goal);
  const scope = scopeOf({ goal: o.ask.goal, start: o.ask.start, mode: o.ask.mode });
  const said = (why: string): Cleared => { d.log(`${d.words.hands}: ${why}`); return { as: 'told', why }; };
  // On full-auto the dial says no, never the user.
  const ended = (why: string): Cleared => ({ as: 'ended', why, by: last === 'refused' && d.profile() !== 'full-auto' ? 'refused' : 'needs user' });
  /** Whether a goal that only reads would change something here. On any page, the user's own app included. */
  const barred = ({ steps, at, look }: At): boolean => {
    const s = steps[at];
    return o.ask.reads === true && s !== undefined && isPress(s) && (declaredOf(s) !== 'reads' || paysOf(steps, at, look));
  };
  const unasked = ({ steps, at }: Omit<At, 'look'>): readonly string[] => { const s = steps[at]; return s === undefined ? [] : filesUnasked(o.ask, s, o.downloaded()); };

  const outside = async (url: string, { steps, at }: At): Promise<Cleared> => {
    const refused = `navigate ${url} was not made: it is outside the goal's sites (${scopeSaid(scope)})`;
    if (o.ask.reads === true) return said(refused);
    // Full-auto asks nobody, and a write off the goal's sites is what a page's words would steer a model to.
    if (!writesAfter(steps, at) || d.profile() === 'full-auto') return said(refused);
    const held = await cards.write(siteOf(url), steps.slice(at + 1).filter(isWrite).map(stepSaid).join(', '));
    return held === null ? GO : ended(held);
  };
  const navigation = (url: string, at: At): Promise<Cleared> => {
    if (!inScope(scope, url)) return outside(url, at);
    const known = given(url, { goal: o.ask.goal, ...(o.ask.said === undefined ? {} : { said: o.ask.said }), been: o.been, text: at.look.all.join('\n') });
    return Promise.resolve(known ? GO : said(`navigate ${url} was not made: nobody gave that address; click the link that goes there`));
  };

  /** A yes that took a person's time was to the page as it was then. */
  const allowed = async (held: string | null, { steps, at, look }: At, { mayPay }: { readonly mayPay: boolean }): Promise<Cleared> => {
    if (held !== null) return ended(held);
    const now = o.person.long() ? await o.relook() : ok(look);
    if (!now.ok) return { as: 'told', why: now.error };
    return landsSame(steps, at, { was: look, now: now.value }) ? { as: 'go', mayPay } : said('the page changed there while the user was asked, so nothing was pressed');
  };
  const files = async (step: RunStep, named: readonly string[], at: At): Promise<Cleared> => {
    const origin = siteOf(at.look.where), what = `${stepSaid(step)} at ${origin} — ${named.join(', ')}: a file your words never named`;
    if (d.profile() === 'full-auto') return { as: 'ended', why: `not put in: ${what}, and full-auto asks nobody — name it in your own line`, by: 'needs user' };
    return allowed(await cards.files(step, what, worldChangeReach(origin)), at, { mayPay: false });
  };
  const press = async (step: RunStep, at: At, known: { readonly pays: boolean }): Promise<Cleared> => {
    const pays = known.pays || paysOf(at.steps, at.at, at.look), origin = siteOf(at.look.where);
    const does = stepConsequence(step, { pays, asked: yourWords(o.ask) });
    const held = await cards.press(step, { line: targetOf(at.steps, at.at, at.look), origin, said: does.said, reach: does.reach(origin) });
    return allowed(held, at, { mayPay: pays || declaredOf(step) === 'pays' });
  };
  const act = async (step: RunStep, at: At, { pays }: { readonly pays: boolean }): Promise<Cleared> => {
    if (barred(at) || (pays && o.ask.reads === true)) return said(`${stepSaid(step)} was not made: this goal only reads, and that press changes, removes or pays`);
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
    stops: ({ steps, at, look }) => steps[at]?.step === 'navigate' || barred({ steps, at, look }) || gated(steps, at, look, { own: isLoopbackUrl(look.where) }) || unasked({ steps, at }).length > 0,
    clear: async (at, found) => {
      const step = at.steps[at.at];
      if (step === undefined || step.step === 'ask') return GO;
      return step.step === 'navigate' ? navigation(step.url, at) : act(step, at, found);
    },
  };
};
